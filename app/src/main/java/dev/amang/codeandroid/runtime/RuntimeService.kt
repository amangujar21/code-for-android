package dev.amang.codeandroid.runtime

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat
import dev.amang.codeandroid.App
import dev.amang.codeandroid.MainActivity
import dev.amang.codeandroid.R

/**
 * Foreground service that keeps the app's process, and so proot, the bridge and Claude Code inside it,
 * alive and online while the app is not on screen. Without it Android cuts a background app's network
 * (Battery Saver, app standby) and freezes or kills its processes.
 *
 * Runs while the bridge should be running or an install is in progress; [RuntimeController] starts and stops it.
 */
class RuntimeService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            (application as App).runtime.stopBridge()
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, buildNotification())
        return START_STICKY
    }

    private fun buildNotification() = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_prompt)
        .setContentTitle(
            when {
                (application as App).runtime.install.value is InstallState.Running -> "Setting up Claude Code"
                working -> "Claude is working"
                else -> "Claude Code is ready"
            },
        )
        .setOngoing(true)
        .setContentIntent(
            PendingIntent.getActivity(
                this, 0,
                Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        .addAction(
            0, "Stop",
            PendingIntent.getService(
                this, 1, Intent(this, RuntimeService::class.java).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        .build()

    companion object {
        private const val CHANNEL = "runtime"
        const val NOTIFICATION_ID = 1
        private const val ACTION_STOP = "dev.amang.codeandroid.STOP"

        @Volatile private var running = false

        /** Whether a turn is in progress, for the notification's wording. */
        @Volatile var working = false
            private set

        fun createChannel(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Claude Code running", NotificationManager.IMPORTANCE_LOW),
            )
        }

        fun start(context: Context) {
            running = true
            context.startForegroundService(Intent(context, RuntimeService::class.java))
        }

        fun stop(context: Context) {
            running = false
            context.stopService(Intent(context, RuntimeService::class.java))
        }

        fun setWorking(context: Context, value: Boolean) {
            if (working == value) return
            working = value
            // Refreshes the notification; the app targets SDK 28, so this is allowed from the background.
            if (running) start(context)
        }
    }
}
