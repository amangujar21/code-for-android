package dev.amang.codeandroid.gemini

import android.accounts.AccountManager
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import dev.amang.codeandroid.App
import kotlin.concurrent.thread

/**
 * One-time Gemini connection: pick the Google account whose Gemini chat limits to use, and allow this app
 * to lend its web session to the Gemini writer. Opened by [GeminiWeb] the first time it is needed.
 */
class GeminiConnectActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        @Suppress("DEPRECATION")
        val pick = AccountManager.newChooseAccountIntent(null, null, arrayOf("com.google"), false, null, null, null, null)
        startActivityForResult(pick, PICK)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val web = (application as App).geminiWeb
        val name = data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
        val type = data?.getStringExtra(AccountManager.KEY_ACCOUNT_TYPE)
        if (requestCode != PICK || resultCode != RESULT_OK || name == null || type == null) {
            web.connected(false)
            finish()
            return
        }
        val account = android.accounts.Account(name, type)
        val manager = AccountManager.get(this)
        thread {
            // Asking for a session once shows Android's consent prompt; later sessions need no prompt.
            val ok = runCatching {
                manager.getAuthToken(account, GeminiWeb.SCOPE, null, this, null, null).result
                    .getString(AccountManager.KEY_AUTHTOKEN)
                    ?.also { manager.invalidateAuthToken(type, it) } != null
            }.getOrDefault(false)
            runOnUiThread {
                if (ok) web.accountName = name
                Toast.makeText(this, if (ok) "Gemini connected" else "Gemini was not connected", Toast.LENGTH_SHORT).show()
                web.connected(ok)
                finish()
            }
        }
    }

    companion object {
        private const val PICK = 1
    }
}
