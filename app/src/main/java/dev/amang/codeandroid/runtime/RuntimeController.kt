package dev.amang.codeandroid.runtime

import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.util.Log
import dev.amang.codeandroid.App
import dev.amang.codeandroid.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File

sealed interface InstallState {
    data object Idle : InstallState

    /** [step] is a key of the setup's progress steps; [percent] is that step's own progress, when known. */
    data class Running(val step: String, val percent: Int? = null, val log: String = "", val update: Boolean = false) : InstallState

    data class Failed(val detail: String) : InstallState
}

/** The two agents the app can run. Values match the bridge protocol's `agent` field. */
object Agents {
    const val CLAUDE = "claude"
    const val ANTIGRAVITY = "antigravity"

    fun label(agent: String) = if (agent == ANTIGRAVITY) "Antigravity" else "Claude"
}

/** A sign-in to [Agents.CLAUDE] or [Agents.ANTIGRAVITY]; one runs at a time. */
sealed interface SignInState {
    val agent: String? get() = null

    data object Idle : SignInState

    /** The browser has been sent to [url]. Some sign-ins end on a page with a code to paste back. */
    data class Waiting(override val agent: String, val url: String?, val acceptsCode: Boolean) : SignInState

    data class Failed(override val agent: String, val detail: String) : SignInState

    data class Done(override val agent: String) : SignInState
}

/**
 * Owns the embedded Linux environment: installs and updates it, keeps the bridge running inside it, and
 * runs Claude Code's sign-in there. One per process, held by [App].
 */
class RuntimeController(private val app: App) {
    val runtime = Runtime(app)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Mutex()

    private val _install = MutableStateFlow<InstallState>(InstallState.Idle)
    val install: StateFlow<InstallState> = _install

    private val _signIn = MutableStateFlow<SignInState>(SignInState.Idle)

    private val _antigravityInstall = MutableStateFlow<InstallState>(InstallState.Idle)
    val antigravityInstall: StateFlow<InstallState> = _antigravityInstall
    val signIn: StateFlow<SignInState> = _signIn

    @Volatile private var bridge: GuestProcess? = null
    private var supervisor: Job? = null
    @Volatile private var wanted = false
    private var signInProcess: GuestProcess? = null
    @Volatile private var signInNewline = "\n"

    private val wakeLock: PowerManager.WakeLock =
        app.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "code-android:session")
            .apply { setReferenceCounted(false) }

    val installed: Boolean get() = runtime.installed

    val antigravityInstalled: Boolean get() = runtime.installed && runtime.guestFile(AGY_BIN).exists()

    /** Antigravity keeps its Google sign-in in a file (there is no keyring in the rootfs). */
    val antigravitySignedIn: Boolean get() = runtime.guestFile(AGY_TOKEN).exists()

    /**
     * Installs the Antigravity CLI with Google's own installer (it puts agy in ~/.local/bin). The bridge
     * notices it without a restart. Progress is in [antigravityInstall].
     */
    fun installAntigravity() {
        if (!runtime.installed || _antigravityInstall.value is InstallState.Running) return
        _antigravityInstall.value = InstallState.Running("antigravity")
        RuntimeService.start(app)
        scope.launch {
            val log = File(runtime.logs.apply { mkdirs() }, "antigravity.log").apply { writeText("") }
            val tail = ArrayDeque<String>()
            val result = runCatching {
                val process = runtime.start("curl -fsSL https://antigravity.google/cli/install.sh | bash && agy --version")
                process.output.bufferedReader().useLines { lines ->
                    lines.forEach { raw ->
                        val text = raw.replace(ANSI, "").trim()
                        if (text.isEmpty()) return@forEach
                        log.appendText(text + "\n")
                        tail.addLast(text)
                        while (tail.size > 6) tail.removeFirst()
                        _antigravityInstall.update { (it as? InstallState.Running)?.copy(log = tail.joinToString("\n")) ?: it }
                    }
                }
                val code = process.waitFor()
                if (code != 0 || !antigravityInstalled) error(tail.joinToString("\n").ifEmpty { "The installer exited with code $code" })
            }
            _antigravityInstall.value = result.fold({ InstallState.Idle }, { InstallState.Failed(it.message ?: it.toString()) })
            if (!wanted) RuntimeService.stop(app)
        }
    }

    /** The app was updated since the bridge inside the rootfs was installed. */
    val outdated: Boolean get() = runtime.installed && runtime.installedBridgeVersion != BuildConfig.VERSION_NAME

    /**
     * Installs everything (or, with [update], replaces only the bridge and the Claude Code it needs), then
     * starts the bridge. Progress is in [install]. Does nothing while an install is already running.
     */
    fun startInstall(update: Boolean = false) {
        if (_install.value is InstallState.Running) return
        _install.value = InstallState.Running("binaries", update = update)
        RuntimeService.start(app)
        scope.launch {
            val result = runCatching { lock.withLock { runInstall(update) } }
            result.onSuccess {
                _install.value = InstallState.Idle
                startBridge(restart = true)
            }.onFailure { e ->
                Log.w(TAG, "install failed", e)
                _install.value = InstallState.Failed(e.message ?: e.toString())
                if (!wanted) RuntimeService.stop(app)
            }
        }
    }

    private suspend fun runInstall(update: Boolean) {
        runtime.logs.mkdirs()
        val log = File(runtime.logs, "setup.log").apply { writeText("") }
        val tail = ArrayDeque<String>()
        fun line(text: String) {
            log.appendText(text + "\n")
            tail.addLast(text)
            while (tail.size > 6) tail.removeFirst()
            _install.update { (it as? InstallState.Running)?.copy(log = tail.joinToString("\n")) ?: it }
        }
        fun step(name: String, percent: Int? = null) =
            _install.update { (it as? InstallState.Running)?.copy(step = name, percent = percent) ?: it }

        runtime.installBinaries()
        if (!runtime.rootfsReady) {
            step("rootfs", 0)
            line("Downloading Debian")
            RootfsInstaller(::line) { step("rootfs", it) }.install(runtime.rootfs)
            runtime.prepareRootfs()
        }

        // The setup script and the bridge bundle go where the guest can read them.
        val payload = runtime.guestFile("/tmp/code-setup").apply { deleteTree(); mkdirs() }
        for (name in listOf("setup-debian.sh", "bridge.tgz")) {
            app.assets.open(name).use { input -> File(payload, name).outputStream().use { input.copyTo(it) } }
        }

        // The bridge keeps the old Claude Code binary open; replacing it underneath a session is fine, but the
        // bridge itself is swapped out, so stop it first.
        stopBridgeProcess()
        step(if (update) "bridge" else "packages")
        val mode = if (update && runtime.guestFile("/usr/bin/node").exists()) "bridge" else "full"
        val process = runtime.start("bash /tmp/code-setup/setup-debian.sh $mode")
        process.output.bufferedReader().useLines { lines ->
            lines.forEach { raw ->
                val text = raw.replace(ANSI, "")
                if (text.startsWith("@@progress ")) {
                    val parts = text.removePrefix("@@progress ").trim().split(' ')
                    step(parts[0], parts.getOrNull(1)?.toIntOrNull())
                } else if (text.isNotBlank()) {
                    line(text)
                }
            }
        }
        val code = process.waitFor()
        if (code != 0) error(tail.joinToString("\n").ifEmpty { "Setup exited with code $code" })
        step("starting")
    }

    /** Keeps the bridge running (restarting it when it exits) until [stopBridge]. Safe to call repeatedly. */
    fun startBridge(restart: Boolean = false) {
        if (!runtime.installed) return
        if (outdated) {
            startInstall(update = true)
            return
        }
        wanted = true
        RuntimeService.start(app)
        if (restart) bridge?.terminate()
        if (supervisor?.isActive == true) return
        supervisor = scope.launch { supervise() }
    }

    fun stopBridge() {
        wanted = false
        supervisor?.cancel()
        supervisor = null
        scope.launch { stopBridgeProcess() }
        releaseWakeLock()
        if (_install.value !is InstallState.Running) RuntimeService.stop(app)
    }

    val bridgeWanted: Boolean get() = wanted

    private fun stopBridgeProcess() {
        bridge?.terminate()
        bridge = null
    }

    private suspend fun supervise() {
        var backoff = 1000L
        val logFile = File(runtime.logs.apply { mkdirs() }, "bridge.log")
        while (scope.isActive && wanted) {
            val started = System.currentTimeMillis()
            if (logFile.length() > 1_000_000) logFile.renameTo(File(runtime.logs, "bridge.log.1"))
            logFile.appendText("--- bridge starting ${java.util.Date()}\n")
            val process = try {
                lock.withLock { runtime.start(BRIDGE_SCRIPT, bridgeEnv(), cwd = Runtime.BRIDGE_DIR) }
            } catch (e: Exception) {
                logFile.appendText("could not start: $e\n")
                delay(5000)
                continue
            }
            bridge = process
            process.output.bufferedReader().useLines { lines ->
                lines.forEach { text ->
                    when (text.trim()) {
                        "@@wakelock on" -> acquireWakeLock()
                        "@@wakelock off" -> releaseWakeLock()
                        else -> logFile.appendText(text + "\n")
                    }
                }
            }
            val code = process.waitFor()
            if (bridge === process) bridge = null
            releaseWakeLock()
            logFile.appendText("--- bridge exited with code $code ${java.util.Date()}\n")
            if (!wanted) break
            // Back off when it keeps failing straight away (a broken install, say); reset after a good run.
            backoff = if (System.currentTimeMillis() - started > 60_000) 1000L else (backoff * 2).coerceAtMost(30_000L)
            delay(backoff)
        }
    }

    private suspend fun bridgeEnv(): Map<String, String> {
        val settings = app.settings.current()
        return CLAUDE_ENV + mapOf(
            "CODE_ANDROID" to "1",
            "CLAUDE_BRIDGE_TOKEN" to app.settings.ensureToken(),
            "CLAUDE_BRIDGE_PORT" to settings.port.toString(),
            "CLAUDE_BRIDGE_HOME" to "/root/.code-bridge",
            "CLAUDE_BIN" to Runtime.CLAUDE_BIN,
            "AGY_BIN" to AGY_BIN,
        )
    }

    private fun acquireWakeLock() {
        // Bounded, in case the bridge dies without saying "off"; it says "on" again for every new session.
        wakeLock.acquire(6 * 60 * 60 * 1000L)
    }

    private fun releaseWakeLock() {
        if (wakeLock.isHeld) wakeLock.release()
    }

    /**
     * Runs `claude auth login` inside the rootfs and opens its sign-in page in the browser. Claude Code's
     * callback lands on localhost, which is this phone, so most sign-ins finish by themselves; otherwise the
     * page shows a code for [submitSignInCode].
     */
    fun startSignIn(agent: String = Agents.CLAUDE) {
        if (_signIn.value is SignInState.Waiting) return
        _signIn.value = SignInState.Waiting(agent, url = null, acceptsCode = false)
        signInNewline = if (agent == Agents.ANTIGRAVITY) "\r" else "\n"
        scope.launch {
            val process = try {
                // Antigravity has no sign-in command and only asks for its code on a terminal, so a one-line
                // prompt runs under script(1), which gives it one. Its Enter key is a carriage return.
                val command = if (agent == Agents.ANTIGRAVITY) "script -qfec 'agy -p \"$AGY_SIGN_IN_PROMPT\"' /dev/null"
                else "claude auth login"
                runtime.start(command, CLAUDE_ENV)
            } catch (e: Exception) {
                _signIn.value = SignInState.Failed(agent, e.message ?: e.toString())
                return@launch
            }
            signInProcess = process
            val tail = ArrayDeque<String>()
            var opened = false
            // Read character by character: the code prompt has no newline after it.
            val reader = process.output.bufferedReader()
            val current = StringBuilder()
            fun handle(text: String, complete: Boolean) {
                val clean = text.replace(ANSI, "")
                URL.find(clean)?.value?.let { url ->
                    if (complete && !opened) {
                        opened = true
                        _signIn.value = SignInState.Waiting(agent, url, acceptsCode = false)
                        openBrowser(url)
                    }
                }
                if (clean.contains("code", ignoreCase = true) && clean.contains("paste", ignoreCase = true)) {
                    _signIn.update { (it as? SignInState.Waiting)?.copy(acceptsCode = true) ?: it }
                }
                if (complete && clean.isNotBlank()) {
                    tail.addLast(clean)
                    while (tail.size > 8) tail.removeFirst()
                }
            }
            while (true) {
                val c = reader.read()
                if (c < 0) break
                if (c == '\n'.code || c == '\r'.code) {
                    handle(current.toString(), complete = true)
                    current.clear()
                } else {
                    current.append(c.toChar())
                    if (current.endsWith("> ") || current.endsWith(": ")) handle(current.toString(), complete = false)
                }
            }
            if (current.isNotEmpty()) handle(current.toString(), complete = true)
            val code = process.waitFor()
            signInProcess = null
            _signIn.value = if (code == 0) SignInState.Done(agent)
            else SignInState.Failed(agent, tail.joinToString("\n").ifEmpty { "Sign-in exited with code $code" })
        }
    }

    fun submitSignInCode(code: String) {
        val process = signInProcess ?: return
        scope.launch {
            runCatching {
                process.input.write((code.trim() + signInNewline).toByteArray())
                process.input.flush()
            }
        }
    }

    fun cancelSignIn() {
        signInProcess?.terminate()
        signInProcess = null
        _signIn.value = SignInState.Idle
    }

    fun resetSignIn() {
        if (_signIn.value !is SignInState.Waiting) _signIn.value = SignInState.Idle
    }

    private fun openBrowser(url: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { app.startActivity(intent) }.onFailure { Log.w(TAG, "could not open the browser", it) }
    }

    /** The tail of a log in [Runtime.logs], for the setup screen's Advanced section. */
    fun readLog(name: String, maxChars: Int = 6000): String =
        runCatching { File(runtime.logs, name).readText().takeLast(maxChars) }.getOrDefault("")

    /** Deletes the whole Linux environment, including sessions and sign-in. */
    fun uninstall() {
        stopBridge()
        scope.launch {
            lock.withLock {
                stopBridgeProcess()
                runtime.rootfs.deleteTree()
            }
        }
    }

    companion object {
        private const val TAG = "RuntimeController"

        /** Where Antigravity's installer puts the CLI. */
        const val AGY_BIN = "/root/.local/bin/agy"
        private const val AGY_TOKEN = "/root/.gemini/antigravity-cli/antigravity-oauth-token"

        /** Sign-in runs this prompt; the bridge hides the conversation it leaves (keep in step with acp.js). */
        private const val AGY_SIGN_IN_PROMPT = "code-android sign-in check: reply OK"
        private val ANSI = Regex("\u001B\\[[0-9;?]*[ -/]*[@-~]")
        private val URL = Regex("https://\\S+")

        /**
         * Stops a bridge an earlier app process left behind (it would hold the port), then becomes the bridge.
         * Goes by pid file: matching the command line (pkill -f) would also match this shell, whose own
         * command line names server.js.
         */
        private const val BRIDGE_SCRIPT = """
            pidfile=/root/.code-bridge/bridge.pid
            if [ -f "${'$'}pidfile" ]; then
              old=${'$'}(cat "${'$'}pidfile")
              if [ -n "${'$'}old" ] && [ "${'$'}old" != "${'$'}${'$'}" ] && tr '\0' ' ' 2>/dev/null < /proc/${'$'}old/cmdline | grep -q '^node .*server[.]js'; then
                kill "${'$'}old"; sleep 0.5
              fi
            fi
            mkdir -p /root/.code-bridge
            echo ${'$'}${'$'} > "${'$'}pidfile"
            exec node ${Runtime.BRIDGE_DIR}/server.js
        """

        /** For everything that runs Claude Code. */
        private val CLAUDE_ENV = mapOf(
            // The app installs the version its Agent SDK was built for; an update would break that pairing.
            "DISABLE_AUTOUPDATER" to "1",
            // proot's fake root is a sandbox: without this Claude Code refuses bypassPermissions as "root".
            "IS_SANDBOX" to "1",
        )
    }
}
