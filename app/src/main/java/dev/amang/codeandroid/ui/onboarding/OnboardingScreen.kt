package dev.amang.codeandroid.ui.onboarding

import android.app.Application
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dev.amang.codeandroid.App
import dev.amang.codeandroid.bridge.BridgeStatus
import dev.amang.codeandroid.bridge.ConnectionState
import dev.amang.codeandroid.data.Settings
import dev.amang.codeandroid.runtime.Agents
import dev.amang.codeandroid.runtime.InstallState
import dev.amang.codeandroid.runtime.SignInState
import dev.amang.codeandroid.ui.theme.extraColors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.put

/** The one thing the setup screen is waiting on. */
enum class SetupAction { Install, Working, UpdateBridge, SignIn, Done }

/** A setup step, with the share of the whole setup done when it starts and when it ends. */
private class SetupStep(val label: String, val from: Float, val to: Float)

private val setupSteps = mapOf(
    "binaries" to SetupStep("Preparing…", 0f, 0.01f),
    "rootfs" to SetupStep("Downloading Debian", 0.01f, 0.12f),
    "packages" to SetupStep("Installing Node.js, git and other tools. This takes a few minutes…", 0.12f, 0.40f),
    "bridge" to SetupStep("Installing the bridge…", 0.40f, 0.50f),
    "claude" to SetupStep("Downloading Claude Code", 0.50f, 0.92f),
    "unpack" to SetupStep("Unpacking Claude Code…", 0.92f, 0.97f),
    "done" to SetupStep("Finishing…", 0.97f, 1f),
    "starting" to SetupStep("Starting Claude Code…", 0.97f, 1f),
)

/** Steps that report their own percentage. */
private val measuredSteps = setOf("rootfs", "claude")

/** Label and overall progress for an install state; progress is null during an update, which skips most steps. */
internal fun describe(state: InstallState.Running): Pair<String, Float?> {
    val step = setupSteps[state.step] ?: return "Working…" to null
    val label = when {
        state.step !in measuredSteps -> step.label
        state.percent != null -> "${step.label} (${state.percent}%)…"
        else -> "${step.label}…"
    }
    val progress = if (state.update) null else step.from + (step.to - step.from) * (state.percent ?: 0) / 100f
    return label to progress
}

data class OnboardingUi(
    val install: InstallState = InstallState.Idle,
    val installed: Boolean = false,
    /** Claude's sign-in; Antigravity's is shown by its own step. */
    val signIn: SignInState = SignInState.Idle,
    val antigravityInstall: InstallState = InstallState.Idle,
    val antigravityInstalled: Boolean = false,
    val antigravitySignedIn: Boolean = false,
    /** Null until settings have loaded. */
    val alreadyOnboarded: Boolean? = null,
    val connection: ConnectionState = ConnectionState.Idle,
    val status: BridgeStatus? = null,
    val statusError: String? = null,
    val host: String = Settings.DEFAULT_HOST,
    val port: Int = Settings.DEFAULT_PORT,
    val message: String? = null,
) {
    val connected: Boolean get() = connection is ConnectionState.Connected
    val signedIn: Boolean get() = status?.account?.signedIn == true
    val bridgeOutdated: Boolean get() = (connection as? ConnectionState.Connected)?.hello?.outdated == true
    val installing: Boolean get() = install is InstallState.Running

    val action: SetupAction
        get() = when {
            installing -> SetupAction.Working
            !installed && !connected -> SetupAction.Install
            bridgeOutdated -> SetupAction.UpdateBridge
            connected && signedIn -> SetupAction.Done
            connected && status == null && statusError == null -> SetupAction.Working
            connected && signIn is SignInState.Waiting -> SetupAction.Working
            connected -> SetupAction.SignIn
            // Installed, and the bridge is starting.
            else -> SetupAction.Working
        }
}

class OnboardingViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as App
    private val runtime = app.runtime

    private val _ui = MutableStateFlow(
        OnboardingUi(
            installed = runtime.installed,
            antigravityInstalled = runtime.antigravityInstalled,
            antigravitySignedIn = runtime.antigravitySignedIn,
        ),
    )
    val ui: StateFlow<OnboardingUi> = _ui

    init {
        viewModelScope.launch {
            app.settings.ensureToken()
            val settings = app.settings.current()
            _ui.update { it.copy(host = settings.host, port = settings.port, alreadyOnboarded = settings.onboarded) }
            if (runtime.installed) runtime.startBridge()
        }
        viewModelScope.launch {
            app.bridge.state.collect { state ->
                _ui.update { it.copy(connection = state) }
                if (state is ConnectionState.Connected) checkAccount()
            }
        }
        viewModelScope.launch {
            runtime.install.collect { state ->
                _ui.update { it.copy(install = state, installed = runtime.installed) }
                if (state is InstallState.Idle) app.bridge.retryNow()
            }
        }
        viewModelScope.launch {
            runtime.signIn.collect { state ->
                _ui.update {
                    it.copy(
                        signIn = if (state.agent == Agents.ANTIGRAVITY) SignInState.Idle else state,
                        antigravitySignedIn = runtime.antigravitySignedIn,
                    )
                }
            }
        }
        viewModelScope.launch {
            runtime.antigravityInstall.collect { state ->
                _ui.update { it.copy(antigravityInstall = state, antigravityInstalled = runtime.antigravityInstalled) }
            }
        }
    }

    fun refresh() {
        _ui.update {
            it.copy(
                installed = runtime.installed,
                antigravityInstalled = runtime.antigravityInstalled,
                antigravitySignedIn = runtime.antigravitySignedIn,
            )
        }
        if (_ui.value.connected) checkAccount() else app.bridge.retryNow()
    }

    fun checkAccount() {
        // The bridge caches its answer; ask it to look again while we wait for the user to sign in.
        val fresh = !_ui.value.signedIn
        viewModelScope.launch {
            runCatching {
                app.bridge.request("bridge.status", BridgeStatus.serializer(), timeoutMs = 60_000) { put("fresh", fresh) }
            }
                .onSuccess { status -> _ui.update { it.copy(status = status, statusError = null) } }
                .onFailure { e -> _ui.update { it.copy(statusError = e.message) } }
        }
    }

    fun install(update: Boolean = false) {
        _ui.update { it.copy(message = null) }
        runtime.startInstall(update)
    }

    fun signIn() = runtime.startSignIn(Agents.CLAUDE)

    fun installAntigravity() = runtime.installAntigravity()

    fun signInAntigravity() = runtime.startSignIn(Agents.ANTIGRAVITY)

    fun restartBridge() {
        runtime.startBridge(restart = true)
        _ui.update { it.copy(message = "Restarting Claude Code…") }
    }

    fun removeEverything() {
        runtime.uninstall()
        _ui.update { it.copy(installed = false, status = null, message = "Removed. Tap Set up to install again.") }
    }

    fun readLog(name: String) = runtime.readLog(name)

    fun saveEndpoint(host: String, port: Int, token: String?) {
        viewModelScope.launch {
            app.settings.setConnection(host.trim().ifEmpty { Settings.DEFAULT_HOST }, port, token?.trim()?.takeIf { it.isNotEmpty() })
            _ui.update { it.copy(host = host, port = port, message = "Saved") }
        }
    }

    fun finish(onDone: () -> Unit) {
        viewModelScope.launch {
            app.settings.setOnboarded(true)
            onDone()
        }
    }
}

@Composable
fun OnboardingScreen(viewModel: OnboardingViewModel, onDone: () -> Unit) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    val extra = extraColors
    val app = LocalContext.current.applicationContext as App
    var advanced by rememberSaveable { mutableStateOf(false) }

    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose { }
    }

    val next = {
        when (ui.action) {
            SetupAction.Install -> viewModel.install()
            SetupAction.UpdateBridge -> viewModel.install(update = true)
            SetupAction.SignIn -> viewModel.signIn()
            SetupAction.Done -> viewModel.finish(onDone)
            SetupAction.Working -> Unit
        }
    }

    // First-time setup moves on by itself once the user has signed in.
    LaunchedEffect(ui.action, ui.alreadyOnboarded) {
        if (ui.action == SetupAction.Done && ui.alreadyOnboarded == false) viewModel.finish(onDone)
    }

    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Set up Claude Code", fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
        Text(
            "This app is an unofficial client. Claude Code runs on your phone, in a small Linux environment inside this app; " +
                "the app installs it there and talks to it over a private local connection.",
            color = extra.muted,
            fontSize = 14.sp,
        )

        Step(1, "Install Claude Code", ui.installed && !ui.installing && !ui.bridgeOutdated) {
            when (val install = ui.install) {
                is InstallState.Running -> SetupProgress(install)
                is InstallState.Failed -> {
                    Text("Setup did not finish:", color = MaterialTheme.colorScheme.error, fontSize = 14.sp)
                    CodeBox(install.detail)
                }
                InstallState.Idle -> Unit
            }
            Text(
                when {
                    ui.installing -> "Keep the app open until this finishes; switching away for a moment is fine."
                    ui.bridgeOutdated -> "This app was updated. Tap Update so Claude Code's side matches. It takes about a minute " +
                        "(longer when it needs a newer Claude Code) and ends any running sessions."
                    ui.installed -> listOfNotNull("Installed", ui.status?.claudeCodeVersion?.let { "Claude Code $it" }).joinToString(" · ")
                    else -> "Downloads a minimal Debian, Node.js, git and Claude Code (about 200 MB in all) and needs about 1 GB of " +
                        "free space. Use Wi-Fi if you can; it takes a few minutes."
                },
                color = extra.muted,
                fontSize = 14.sp,
            )
        }

        Step(2, "Sign in to Claude", ui.signedIn) {
            val account = ui.status?.account
            Text(
                when {
                    ui.signedIn -> listOfNotNull(account?.email, account?.subscriptionType).joinToString(" · ").ifEmpty { "Signed in" }
                    !ui.connected -> "Available once Claude Code is installed and running."
                    ui.bridgeOutdated -> "Available once the update is done."
                    ui.statusError != null -> "Could not check: ${ui.statusError}"
                    ui.status == null -> "Checking…"
                    ui.signIn is SignInState.Waiting -> "Signing in…"
                    else -> "Tap Sign in. Claude's sign-in page opens in your browser."
                },
                color = extra.muted,
                fontSize = 14.sp,
            )
            SignInProgress(app.runtime, Agents.CLAUDE, onSignedIn = viewModel::checkAccount)
            if (ui.connected && !ui.signedIn && ui.signIn !is SignInState.Waiting) {
                TextButton(onClick = viewModel::checkAccount) { Text("Check again") }
            }
        }

        if (ui.installed && !ui.installing) Step(3, "Antigravity CLI (optional)", ui.antigravityInstalled && ui.antigravitySignedIn) {
            AntigravityStep(ui, viewModel, app)
        }

        ConnectionLine(ui)
        ui.message?.let { Text(it, color = extra.muted, fontSize = 13.sp) }

        Button(enabled = ui.action != SetupAction.Working, onClick = next, modifier = Modifier.fillMaxWidth()) {
            Text(
                when (ui.action) {
                    SetupAction.Install -> if (ui.install is InstallState.Failed) "Try again" else "Set up"
                    SetupAction.UpdateBridge -> if (ui.install is InstallState.Failed) "Try again" else "Update"
                    SetupAction.Working -> when {
                        ui.installing && ui.bridgeOutdated -> "Updating…"
                        ui.installing -> "Setting up…"
                        ui.signIn is SignInState.Waiting -> "Signing in…"
                        ui.connected -> "Checking…"
                        else -> "Starting…"
                    }
                    SetupAction.SignIn -> if (ui.signIn is SignInState.Failed) "Try again" else "Sign in"
                    SetupAction.Done -> "Continue"
                },
            )
        }

        TextButton(onClick = { advanced = !advanced }) { Text(if (advanced) "Hide advanced" else "Advanced") }
        if (advanced) Advanced(ui, viewModel)
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun AntigravityStep(ui: OnboardingUi, viewModel: OnboardingViewModel, app: App) {
    val extra = extraColors
    when (val install = ui.antigravityInstall) {
        is InstallState.Running -> {
            Text("Installing Antigravity CLI…", fontSize = 14.sp)
            LinearProgressIndicator(Modifier.fillMaxWidth())
            if (install.log.isNotEmpty()) CodeBox(install.log)
        }
        is InstallState.Failed -> {
            Text("Antigravity did not install:", color = MaterialTheme.colorScheme.error, fontSize = 14.sp)
            CodeBox(install.detail)
        }
        InstallState.Idle -> Unit
    }
    Text(
        if (ui.antigravityInstalled && ui.antigravitySignedIn) {
            "Installed and signed in. Tap New session and choose Antigravity to use it."
        } else if (ui.antigravityInstalled) {
            "Installed. Sign in with your Google account to use it. Antigravity waits only 60 seconds for the code, " +
                "so have the app ready to paste it."
        } else {
            "Google's coding agent, in the same chat screen. Downloads about 100 MB with Google's own installer."
        },
        color = extra.muted,
        fontSize = 14.sp,
    )
    SignInProgress(app.runtime, Agents.ANTIGRAVITY, onSignedIn = viewModel::refresh)
    val busy = ui.antigravityInstall is InstallState.Running || app.runtime.signIn.value is SignInState.Waiting
    if (!ui.antigravityInstalled) {
        OutlinedButton(enabled = !busy, onClick = viewModel::installAntigravity) {
            Text(if (ui.antigravityInstall is InstallState.Failed) "Try again" else "Install Antigravity")
        }
    } else {
        OutlinedButton(enabled = !busy, onClick = viewModel::signInAntigravity) {
            Text(if (ui.antigravitySignedIn) "Sign in again" else "Sign in with Google")
        }
    }
}

@Composable
private fun SetupProgress(state: InstallState.Running) {
    val extra = extraColors
    val (label, progress) = describe(state)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, fontSize = 14.sp)
        if (progress == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
        } else {
            val shown by animateFloatAsState(progress, label = "setup progress")
            LinearProgressIndicator(progress = { shown }, modifier = Modifier.fillMaxWidth())
        }
        // The latest output, so a slow step can be told apart from a stuck one.
        if (state.log.isNotEmpty()) {
            Text(
                state.log,
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                lineHeight = 15.sp,
                color = extra.muted,
                maxLines = 6,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(extra.codeBackground)
                    .padding(10.dp),
            )
        }
    }
}

@Composable
private fun CodeBox(text: String) {
    val extra = extraColors
    Text(
        text,
        fontFamily = FontFamily.Monospace,
        fontSize = 12.sp,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(extra.codeBackground)
            .border(1.dp, extra.divider, RoundedCornerShape(10.dp))
            .padding(12.dp),
    )
}

@Composable
private fun ConnectionLine(ui: OnboardingUi) {
    val (color, text) = when (val c = ui.connection) {
        is ConnectionState.Connected -> extraColors.success to "Connected to bridge ${c.hello.bridgeVersion}"
        is ConnectionState.Unauthorized -> MaterialTheme.colorScheme.error to "The bridge rejected this app's token. Tap Restart under Advanced."
        is ConnectionState.Unreachable -> extraColors.muted to
            if (ui.installed) "Claude Code is starting (${c.reason})" else "Claude Code is not installed yet"
        else -> extraColors.muted to "Looking for Claude Code…"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(10.dp))
        Text(text, fontSize = 13.sp, color = extraColors.muted)
    }
}

@Composable
private fun Advanced(ui: OnboardingUi, viewModel: OnboardingViewModel) {
    var host by remember(ui.host) { mutableStateOf(ui.host) }
    var port by remember(ui.port) { mutableStateOf(ui.port.toString()) }
    var token by remember { mutableStateOf("") }
    var log by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(enabled = ui.installed && !ui.installing, onClick = viewModel::restartBridge) { Text("Restart") }
            OutlinedButton(onClick = { log = viewModel.readLog("bridge.log") }) { Text("Bridge log") }
            OutlinedButton(onClick = { log = viewModel.readLog("setup.log") }) { Text("Setup log") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { log = viewModel.readLog("antigravity.log") }) { Text("Antigravity log") }
        }
        log?.let { CodeBox(it.ifEmpty { "(empty)" }) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(enabled = ui.installed && !ui.installing, onClick = { viewModel.install(update = true) }) { Text("Reinstall bridge") }
            OutlinedButton(enabled = !ui.installing, onClick = { confirmRemove = true }) { Text("Remove everything") }
        }
        Text(
            "Only change these if the bridge runs somewhere else, for example while developing against an emulator.",
            color = extraColors.muted,
            fontSize = 13.sp,
        )
        OutlinedTextField(host, { host = it }, label = { Text("Host") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(
            port, { port = it.filter(Char::isDigit).take(5) }, label = { Text("Port") }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            token, { token = it }, label = { Text("Pairing token (leave empty to keep)") }, singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(onClick = { viewModel.saveEndpoint(host, port.toIntOrNull() ?: Settings.DEFAULT_PORT, token) }) { Text("Save") }
    }
    if (confirmRemove) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            title = { Text("Remove everything?") },
            text = {
                Text(
                    "Deletes the Linux environment with Claude Code, its sign-in and settings, and every session stored in it. " +
                        "Folders in phone storage are not touched.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmRemove = false
                    viewModel.removeEverything()
                }) { Text("Remove") }
            },
            dismissButton = { TextButton(onClick = { confirmRemove = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun Step(number: Int, title: String, done: Boolean, content: @Composable () -> Unit) {
    val extra = extraColors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            .border(1.dp, extra.divider, RoundedCornerShape(16.dp))
            .padding(14.dp),
    ) {
        Box(
            Modifier.size(26.dp).clip(CircleShape).background(if (done) extra.success else extra.chip),
            contentAlignment = Alignment.Center,
        ) {
            if (done) Icon(Icons.Outlined.Check, "Done", tint = MaterialTheme.colorScheme.surface, modifier = Modifier.size(16.dp))
            else Text(number.toString(), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.width(12.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            content()
        }
    }
}
