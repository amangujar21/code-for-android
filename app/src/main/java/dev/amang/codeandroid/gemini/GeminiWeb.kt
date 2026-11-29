package dev.amang.codeandroid.gemini

import android.accounts.Account
import android.accounts.AccountManager
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.MutableContextWrapper
import android.content.SharedPreferences
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.net.URLEncoder

/**
 * The Gemini web app (gemini.google.com) in a 1x1 px WebView, signed in with the phone's own Google
 * account. Writing through it uses the account's Gemini chat limits, and nothing appears on screen. The page
 * is driven by assets/gemini/writer.js.
 *
 * While it writes, the WebView sits in a 1x1 px untouchable overlay window ("Display over other apps", asked for once),
 * which Android keeps running whichever app is in front. Between writes, and without that permission, it
 * sits in the app's own window, where it only runs while the app is open.
 *
 * Sign-in: the account picked once in [GeminiConnectActivity] lends this WebView a web session
 * (AccountManager "weblogin:" token, consent asked once); when Google ends the session, a new one is
 * fetched the same way, without asking.
 */
class GeminiWeb(private val context: Context) {
    class Fail(val code: String, message: String) : Exception(message)
    data class Reply(val text: String, val words: Int, val seconds: Long, val label: String)

    private val main = Handler(Looper.getMainLooper())
    private val prefs: SharedPreferences = context.getSharedPreferences("gemini_web", Context.MODE_PRIVATE)
    private val script by lazy { context.assets.open("gemini/writer.js").bufferedReader().use { it.readText() } }
    private val lock = Mutex()
    /** The WebView the current write runs in (one of the two below). */
    private var web: WebView? = null
    /** Lives only in the overlay window. Never touches an activity, so leaving the app does not pause it. */
    private var overlayWeb: WebView? = null
    /** Fallback without the overlay permission: inside the app's window, running only while the app is open. */
    private var activityWeb: WebView? = null
    private var host: Activity? = null
    private var pageLoaded: CompletableDeferred<String>? = null
    private var connecting: CompletableDeferred<Boolean>? = null

    var accountName: String?
        get() = prefs.getString("account", null)
        set(value) = prefs.edit().putString("account", value).apply()

    @SuppressLint("SetJavaScriptEnabled")
    private fun newWebView(base: Context) = WebView(base).also { v ->
        v.settings.javaScriptEnabled = true
        v.settings.domStorageEnabled = true
        v.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(v, true)
        // Before Gemini's own scripts run: animation frames from a timer and a "visible" page, because
        // this WebView is never on screen (see writer.js). Falls back to writer.js doing it after load.
        if (androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) {
            androidx.webkit.WebViewCompat.addDocumentStartJavaScript(v, FRAMES_PATCH, setOf("https://gemini.google.com"))
        }
        v.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                if (view === web) pageLoaded?.complete(url)
            }
        }
    }

    /** Remembers the app's activity: it hosts the account picker and, without the overlay permission, the page. */
    fun attach(activity: Activity) {
        host = activity
    }

    fun detach(activity: Activity) {
        if (host !== activity) return
        host = null
        activityWeb?.let { (it.parent as? ViewGroup)?.removeView(it); it.destroy() }
        activityWeb = null
    }

    private val windows get() = context.getSystemService(android.view.WindowManager::class.java)

    /**
     * Picks where this write runs: a transparent, untouchable, phone-sized overlay window when the app may
     * display over other apps (keeps running whatever is in front), else a 1x1 px view in the app's window.
     * Main thread.
     */
    private fun placeWebView(): Boolean {
        if (android.provider.Settings.canDrawOverlays(context)) {
            val view = overlayWeb ?: newWebView(context.applicationContext).also { overlayWeb = it }
            if (view.parent == null) {
                // 1x1 px and opaque: Android treats a fully transparent window as not shown, and the page
                // then stops rendering. One pixel in the corner is invisible in practice.
                val params = android.view.WindowManager.LayoutParams(
                    1, 1,
                    android.view.WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                        android.view.WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    android.graphics.PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = android.view.Gravity.TOP or android.view.Gravity.START
                }
                if (runCatching { windows.addView(view, params) }.isFailure) return placeInActivity()
            }
            web = view
            return true
        }
        return placeInActivity()
    }

    private fun placeInActivity(): Boolean {
        val activity = host ?: return false
        val view = activityWeb ?: newWebView(activity).also { activityWeb = it }
        if (view.parent == null) (activity.window.decorView as ViewGroup).addView(view, FrameLayout.LayoutParams(1, 1))
        web = view
        return true
    }

    /** Takes the overlay window down between writes. Main thread. */
    private fun releaseWebView() {
        overlayWeb?.let { v ->
            if (v.parent != null) runCatching { windows.removeViewImmediate(v) }
        }
        web = null
    }

    /** Asks once for "Display over other apps", and waits a while for the user to switch it on. */
    private suspend fun askForOverlay() {
        if (android.provider.Settings.canDrawOverlays(context) || prefs.getBoolean("overlay_asked", false)) return
        val activity = host ?: return
        prefs.edit().putBoolean("overlay_asked", true).apply()
        withContext(Dispatchers.Main) {
            activity.startActivity(
                android.content.Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}")),
            )
        }
        val end = System.currentTimeMillis() + 120_000
        while (System.currentTimeMillis() < end && !android.provider.Settings.canDrawOverlays(context)) delay(500)
    }

    /** Writes [prompt] in a fresh temporary chat. [model]: auto/hydrogen/neon/carbon; [thinking]: low/medium/high. */
    suspend fun write(prompt: String, model: String?, thinking: String?, timeoutMs: Long): Reply = lock.withLock {
        if (prompt.isBlank()) throw Fail("usage", "empty prompt")
        askForOverlay()
        if (!withContext(Dispatchers.Main) { placeWebView() }) {
            throw Fail("app_closed", "open Code for Android, or allow it to display over other apps so Gemini can write in the background")
        }
        try {
            return@withLock writeInPage(prompt, model, thinking, timeoutMs)
        } finally {
            withContext(Dispatchers.Main) { releaseWebView() }
        }
    }

    private suspend fun writeInPage(prompt: String, model: String?, thinking: String?, timeoutMs: Long): Reply {
        val started = System.currentTimeMillis()
        openGemini()
        val prep = call("__gemini.prepare(${q(model)}, ${q(thinking)})", 30_000)
        prep.optString("error").takeIf { it.isNotEmpty() }?.let { throw Fail(it, prep.optString("message")) }
        val label = listOfNotNull(prep.optString("model").takeIf { it.isNotEmpty() && it != "null" },
            prep.optString("thinking").takeIf { it.isNotEmpty() && it != "null" }?.let { "$it thinking" }).joinToString(", ")
        val sent = call("__gemini.send(${JSONObject.quote(prompt)})", 30_000)
        sent.optString("error").takeIf { it.isNotEmpty() }?.let { throw Fail(it, sent.optString("message")) }

        // Done when the reply has text, nothing is generating, and the text has held still for 3 s.
        val end = started + timeoutMs
        var last = ""
        var still = 0
        while (System.currentTimeMillis() < end) {
            delay(1000)
            val p = call("__gemini.poll()", 10_000)
            val text = p.optString("text")
            if (text.isBlank()) continue
            still = if (text == last && !p.optBoolean("busy")) still + 1 else 0
            last = text
            if (still >= 3) {
                return Reply(text.trim(), text.split(Regex("\\s+")).count { it.isNotBlank() },
                    (System.currentTimeMillis() - started) / 1000, label.ifEmpty { "Gemini" })
            }
        }
        throw Fail("timeout", if (last.isBlank()) "Gemini did not answer in time" else "Gemini did not finish in time")
    }

    /** Loads a new chat, signing the WebView in first if Google ended its session. */
    private suspend fun openGemini() {
        repeat(2) { attempt ->
            load(APP_URL)
            val end = System.currentTimeMillis() + 30_000
            while (System.currentTimeMillis() < end) {
                val s = call("__gemini.state()", 10_000)
                if (s.optString("host") == "gemini.google.com" && s.optBoolean("signedIn") && s.optBoolean("editor")) return
                if (s.optString("host") == "accounts.google.com" || (s.optBoolean("signInLink") && !s.optBoolean("signedIn"))) break
                delay(500)
            }
            if (attempt == 0) signIn()
        }
        throw Fail("signed_out", "Gemini is not signed in; open Code for Android > Connect Gemini")
    }

    /** Called by [GeminiConnectActivity] when the user has picked an account (or backed out). */
    fun connected(ok: Boolean) {
        connecting?.complete(ok)
    }

    /** Opens [GeminiConnectActivity] (account picker and consent, once) and waits for it. */
    private suspend fun connect(): String {
        val activity = host ?: throw Fail("not_connected", "open Code for Android to connect Gemini")
        val done = CompletableDeferred<Boolean>()
        connecting = done
        withContext(Dispatchers.Main) {
            activity.startActivity(android.content.Intent(activity, GeminiConnectActivity::class.java))
        }
        val ok = runCatching { withTimeout(180_000) { done.await() } }.getOrDefault(false)
        return accountName.takeIf { ok } ?: throw Fail("not_connected", "Gemini was not connected (no Google account was picked)")
    }

    /** Lends the WebView a fresh web session for the chosen account. */
    private suspend fun signIn() {
        val name = accountName ?: connect()
        val manager = AccountManager.get(context)
        val account = manager.getAccountsByType("com.google").firstOrNull { it.name == name }
            ?: throw Fail("not_connected", "the Google account picked for Gemini is no longer on this phone; connect Gemini again")
        // A weblogin link works once, and AccountManager caches it: drop the cached one, then ask again.
        token(manager, account)?.let { manager.invalidateAuthToken(account.type, it) }
        val url = token(manager, account) ?: throw Fail("signed_out", "Google did not lend a Gemini session; connect Gemini again")
        load(url)
        delay(2000)
    }

    private suspend fun token(manager: AccountManager, account: Account): String? = withContext(Dispatchers.IO) {
        val bundle = manager.getAuthToken(account, SCOPE, null, host, null, null).result
        bundle.getString(AccountManager.KEY_AUTHTOKEN)
    }

    private suspend fun load(url: String) {
        val loaded = CompletableDeferred<String>()
        withContext(Dispatchers.Main) {
            pageLoaded = loaded
            web?.loadUrl(url) ?: throw Fail("app_closed", "open Code for Android (the Gemini writer runs inside it)")
        }
        runCatching { withTimeout(30_000) { loaded.await() } }
        delay(1500)
    }

    /** Runs a writer.js call (injecting the script first) and returns its JSON result. */
    private suspend fun call(expression: String, timeoutMs: Long): JSONObject {
        val key = "r${System.nanoTime()}"
        evaluate("$script;window.__geminiOut=window.__geminiOut||{};Promise.resolve($expression)" +
            ".then(v=>window.__geminiOut['$key']=JSON.stringify(v),e=>window.__geminiOut['$key']=JSON.stringify({error:'ui',message:String(e)}));0")
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            val raw = evaluate("(()=>{const o=window.__geminiOut||{};const v=o['$key'];delete o['$key'];return v??null})()")
            if (raw != null && raw != "null") {
                // evaluateJavascript hands back a JSON-encoded string holding our JSON.
                return JSONObject(JSONObject("{\"v\":$raw}").getString("v"))
            }
            delay(250)
        }
        throw Fail("timeout", "the Gemini page stopped responding")
    }

    private suspend fun evaluate(js: String): String? {
        val result = CompletableDeferred<String?>()
        main.post {
            val view = web
            if (view == null) result.complete(null) else view.evaluateJavascript(js) { result.complete(it) }
        }
        return withTimeout(15_000) { result.await() }
    }

    private fun q(s: String?) = if (s == null) "null" else JSONObject.quote(s)

    companion object {
        private const val APP_URL = "https://gemini.google.com/app"
        private const val FRAMES_PATCH = """(() => {
  if (window.__geminiFrames) return;
  window.__geminiFrames = true;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
})();"""
        val SCOPE = "weblogin:continue=" + URLEncoder.encode(APP_URL, "UTF-8")

        @Suppress("unused")
        fun hostOf(url: String) = Uri.parse(url).host
    }
}
