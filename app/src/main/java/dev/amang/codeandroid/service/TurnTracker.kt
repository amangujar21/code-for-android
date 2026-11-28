package dev.amang.codeandroid.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import dev.amang.codeandroid.App
import dev.amang.codeandroid.MainActivity
import dev.amang.codeandroid.R
import dev.amang.codeandroid.chat.RunState
import dev.amang.codeandroid.runtime.RuntimeService

private const val CHANNEL_ALERTS = "alerts"

/**
 * Tells the user when a turn finishes or needs a permission decision while the app is not on screen,
 * and keeps the runtime notification's wording current. [RuntimeService] keeps the process alive.
 */
class TurnTracker(private val app: App) {
    private val states = HashMap<String, RunState>()

    init {
        val manager = app.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, "Finished and needs attention", NotificationManager.IMPORTANCE_DEFAULT),
        )
    }

    fun onRunState(sessionId: String, title: String, state: RunState) {
        val previous = states[sessionId] ?: RunState.Idle
        if (previous == state) return
        if (state == RunState.Idle) states.remove(sessionId) else states[sessionId] = state

        if (!app.inForeground) {
            when {
                state == RunState.WaitingPermission -> alert(sessionId, title, "Needs your permission to continue")
                state == RunState.Idle && previous != RunState.Idle -> alert(sessionId, title, "Finished")
            }
        }

        // Waiting for a permission answer counts as working: the turn is not over.
        RuntimeService.setWorking(app, states.isNotEmpty())
    }

    fun forget(sessionId: String) = onRunState(sessionId, "", RunState.Idle)

    fun clearNotifications() {
        val manager = NotificationManagerCompat.from(app)
        manager.activeNotifications.filter { it.id != RuntimeService.NOTIFICATION_ID }.forEach { manager.cancel(it.id) }
    }

    private fun alert(sessionId: String, title: String, text: String) {
        // The app targets SDK 28, so Android asks about notifications itself; this reflects the answer.
        if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return
        val notification = NotificationCompat.Builder(app, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_prompt)
            .setContentTitle(title.ifBlank { "Claude Code" })
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(openApp(app, sessionId))
            .build()
        NotificationManagerCompat.from(app).notify(sessionId.hashCode(), notification)
    }
}

private fun openApp(context: Context, sessionId: String?): PendingIntent {
    val intent = Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        .putExtra(MainActivity.EXTRA_SESSION_ID, sessionId)
    return PendingIntent.getActivity(
        context,
        sessionId?.hashCode() ?: 0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}
