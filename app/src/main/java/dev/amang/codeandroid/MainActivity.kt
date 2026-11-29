package dev.amang.codeandroid

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.amang.codeandroid.bridge.ConnectionState
import dev.amang.codeandroid.ui.chat.ChatScreen
import dev.amang.codeandroid.ui.onboarding.OnboardingScreen
import dev.amang.codeandroid.ui.sessions.SessionsScreen
import dev.amang.codeandroid.ui.theme.AppTheme
import kotlinx.coroutines.flow.first

class MainActivity : ComponentActivity() {
    /** Session to open because the user tapped a notification. */
    private var pendingSession by mutableStateOf<String?>(null)

    override fun onDestroy() {
        (application as App).geminiWeb.detach(this)
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) pendingSession = intent.getStringExtra(EXTRA_SESSION_ID)
        val app = application as App
        app.geminiWeb.attach(this)
        setContent {
            AppTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val onboarded by produceState<Boolean?>(null) { value = app.settings.flow.first().onboarded }
                    onboarded?.let { ready ->
                        val nav = rememberNavController()
                        AppNavigation(nav, start = if (ready) "sessions" else "onboarding")
                        BridgeAutoStart(app)
                        LaunchedEffect(pendingSession) {
                            val id = pendingSession ?: return@LaunchedEffect
                            pendingSession = null
                            if (ready) nav.navigate(chatRoute(id, null, null)) { launchSingleTop = true }
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pendingSession = intent.getStringExtra(EXTRA_SESSION_ID)
    }

    companion object {
        const val EXTRA_SESSION_ID = "session_id"
    }
}

private fun chatRoute(sessionId: String?, cwd: String?, title: String?, agent: String? = null) =
    "chat/${Uri.encode(sessionId ?: "new")}?cwd=${Uri.encode(cwd.orEmpty())}&title=${Uri.encode(title.orEmpty())}" +
        "&agent=${Uri.encode(agent.orEmpty())}"

@Composable
private fun AppNavigation(nav: NavHostController, start: String) {
    NavHost(nav, startDestination = start) {
        composable("onboarding") {
            OnboardingScreen(viewModel()) {
                nav.navigate("sessions") {
                    popUpTo(0) { inclusive = true }
                }
            }
        }
        composable("sessions") {
            SessionsScreen(
                viewModel = viewModel(),
                onOpen = { nav.navigate(chatRoute(it.sessionId, it.cwd, it.title, it.agent)) },
                onNew = { cwd, agent -> nav.navigate(chatRoute(null, cwd, null, agent)) },
                onSettings = { nav.navigate("onboarding") },
            )
        }
        composable(
            "chat/{sessionId}?cwd={cwd}&title={title}&agent={agent}",
            arguments = listOf(
                navArgument("sessionId") { type = NavType.StringType },
                navArgument("cwd") { type = NavType.StringType; defaultValue = "" },
                navArgument("title") { type = NavType.StringType; defaultValue = "" },
                navArgument("agent") { type = NavType.StringType; defaultValue = "" },
            ),
        ) {
            ChatScreen(
                viewModel = viewModel(),
                onBack = { if (!nav.popBackStack()) nav.navigate("sessions") },
                onNewSession = { cwd, agent ->
                    nav.navigate(chatRoute(null, cwd, null, agent)) {
                        popUpTo("sessions")
                    }
                },
            )
        }
    }
}

/**
 * If the bridge isn't running (after a reboot, or Android stopped it), start it.
 * Runs while the app is on screen; starting an already running bridge does nothing.
 */
@Composable
private fun BridgeAutoStart(app: App) {
    val state by app.bridge.state.collectAsStateWithLifecycle()
    LaunchedEffect(state) {
        if (state is ConnectionState.Unreachable) app.wakeBridge()
    }
}
