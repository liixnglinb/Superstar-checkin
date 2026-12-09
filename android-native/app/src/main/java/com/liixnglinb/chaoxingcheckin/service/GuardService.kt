package com.liixnglinb.chaoxingcheckin.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.liixnglinb.chaoxingcheckin.notify.Notifier

/**
 * 前台服务：常驻通知「正在守护签到」，让系统在后台不清掉进程（国产 ROM 仍需用户开自启动 / 电池白名单）。
 *
 * 类型是 `specialUse`（Manifest 里已声明），Android 14+ 需要对应权限。
 */
class GuardService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureChannel()
        startForeground(GUARD_NOTIFICATION_ID, buildNotification())
        return START_STICKY
    }

    private fun ensureChannel() {
        val system = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (system.getNotificationChannel(Notifier.CHANNEL_GUARD) != null) return
        system.createNotificationChannel(
            NotificationChannel(
                Notifier.CHANNEL_GUARD,
                "后台守护",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "常驻通知：正在守护签到"
                setShowBadge(false)
            },
        )
    }

    private fun buildNotification(): Notification = NotificationCompat.Builder(this, Notifier.CHANNEL_GUARD)
        .setSmallIcon(android.R.drawable.ic_popup_reminder)
        .setContentTitle("正在守护签到")
        .setContentText("发现位置签到或二维码签到会第一时间提醒")
        .setOngoing(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .build()

    companion object {
        const val GUARD_NOTIFICATION_ID = 1001

        fun start(context: Context) {
            val intent = Intent(context, GuardService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, GuardService::class.java))
        }
    }
}
