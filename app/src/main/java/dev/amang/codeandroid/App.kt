package dev.amang.codeandroid

import android.app.Activity
import android.app.Application
import android.os.Bundle
import dev.amang.codeandroid.bridge.BridgeClient
import dev.amang.codeandroid.bridge.ConnectionState
import dev.amang.codeandroid.bridge.Endpoint
import dev.amang.codeandroid.data.Settings
import dev.amang.codeandroid.gemini.GeminiWeb
import dev.amang.codeandroid.gemini.GeminiWriter
import dev.amang.codeandroid.runtime.RuntimeController
import dev.amang.codeandroid.runtime.RuntimeService
import dev.amang.codeandroid.service.TurnTracker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class App : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    lateinit var settings: Settings
        private set
    lateinit var bridge: BridgeClient
        private set
    lateinit var turns: TurnTracker
        private set
    lateinit var runtime: RuntimeController
        private set
    /** The hidden Gemini web app that Claude's `gemini` tool writes through. */
    lateinit var geminiWeb: GeminiWeb
        private set

    /** True while any activity is visible; used to decide whether a notification is worth posting. */
    var inForeground = false
        private set

    /**
     * Starts the bridge inside the app's Linux environment when it is installed and not answering
     * (after the app was stopped, or the bridge crashed), then reconnects.
     */
    fun wakeBridge(force: Boolean = false) {
        val state = bridge.state.value
        if (!force && (state is ConnectionState.Connected || state is ConnectionState.Unauthorized)) return
        scope.launch {
            if (runtime.installed && (settings.current().onboarded || force)) runtime.startBridge()
            bridge.retryNow()
        }
    }

    override fun onCreate() {
        super.onCreate()
        settings = Settings(this)
        bridge = BridgeClient(scope)
        RuntimeService.createChannel(this)
        runtime = RuntimeController(this)
        turns = TurnTracker(this)
        geminiWeb = GeminiWeb(this)
        val geminiWriter = GeminiWriter(bridge, geminiWeb, scope)
        bridge.onGeminiWrite = geminiWriter::handle

        scope.launch {
            settings.flow
                .map { Endpoint(it.host, it.port, it.token) }
                .distinctUntilChanged()
                .collect { if (it.token.isNotEmpty()) bridge.connect(it) }
        }

        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            private var started = 0
            override fun onActivityStarted(activity: Activity) {
                started++
                inForeground = true
                turns.clearNotifications()
            }
            override fun onActivityStopped(activity: Activity) {
                started--
                inForeground = started > 0
            }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }
}
