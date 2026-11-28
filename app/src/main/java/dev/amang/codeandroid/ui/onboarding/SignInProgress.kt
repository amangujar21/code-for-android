package dev.amang.codeandroid.ui.onboarding

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.amang.codeandroid.runtime.RuntimeController
import dev.amang.codeandroid.runtime.SignInState
import dev.amang.codeandroid.ui.theme.extraColors

/**
 * What a sign-in started with [RuntimeController.startSignIn] is waiting for: the browser, or a code from
 * the page it ended on. Shows nothing while no sign-in is running. Calls [onSignedIn] once it succeeds.
 */
@Composable
fun SignInProgress(runtime: RuntimeController, agent: String, onSignedIn: () -> Unit) {
    val all by runtime.signIn.collectAsStateWithLifecycle()
    // Another agent's sign-in is not this one's business.
    val state = if (all.agent == null || all.agent == agent) all else SignInState.Idle
    val context = LocalContext.current
    val extra = extraColors

    LaunchedEffect(state) {
        if (state is SignInState.Done) {
            onSignedIn()
            runtime.resetSignIn()
        }
    }

    when (val s = state) {
        SignInState.Idle, is SignInState.Done -> Unit
        is SignInState.Failed -> Text(
            "Sign-in did not finish:\n${s.detail}",
            color = MaterialTheme.colorScheme.error,
            fontSize = 13.sp,
            fontFamily = FontFamily.Monospace,
        )
        is SignInState.Waiting -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                if (s.url == null) "Starting Claude's sign-in…"
                else "Finish signing in in your browser. Most sign-ins come back here by themselves.",
                color = extra.muted,
                fontSize = 14.sp,
            )
            if (s.acceptsCode) {
                var code by remember { mutableStateOf("") }
                Text("If the page shows a code instead, paste it here:", color = extra.muted, fontSize = 14.sp)
                OutlinedTextField(
                    code, { code = it },
                    label = { Text("Code") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (code.isNotBlank()) runtime.submitSignInCode(code) }),
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(enabled = code.isNotBlank(), onClick = { runtime.submitSignInCode(code) }) { Text("Submit code") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                s.url?.let { url ->
                    TextButton(onClick = {
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                    }) { Text("Open the page again") }
                }
                TextButton(onClick = runtime::cancelSignIn) { Text("Cancel") }
            }
        }
    }
}
