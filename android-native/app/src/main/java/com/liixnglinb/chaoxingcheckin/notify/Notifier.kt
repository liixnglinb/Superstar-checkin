package com.liixnglinb.chaoxingcheckin.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * 通知器：签到提醒与结果推送。
 *
 * 去重与限流：
 *  - 同一「标题 + 正文」在 [DEDUPE_MS] 内只发一次（多账号同时签到时避免刷屏）；
 *  - 没开通知权限时只写日志，不抛错。
 */
class Notifier(private val context: Context, private val log: (String) -> Unit = {}) {

    private val manager = NotificationManagerCompat.from(context)
    private val recent = LinkedHashMap<String, Long>()
    private var seq = 0

    /** 建通知渠道（Application 启动时调一次；重复调用无害） */
    fun ensureChannels() {
        val system = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (system.getNotificationChannel(CHANNEL_ALERT) == null) {
            system.createNotificationChannel(
                NotificationChannel(CHANNEL_ALERT, "签到提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "发现签到、签到结果、需要选择签到位置等提醒"
                },
            )
        }
        if (system.getNotificationChannel(CHANNEL_GUARD) == null) {
            system.createNotificationChannel(
                NotificationChannel(CHANNEL_GUARD, "后台守护", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "常驻通知：正在守护签到"
                    setShowBadge(false)
                },
            )
        }
    }

    /** 发一条提醒；权限没开或内容刚发过都会静默跳过（只记日志） */
    fun notify(title: String, body: String) {
        val key = "$title|$body"
        val now = System.currentTimeMillis()
        synchronized(recent) {
            val last = recent[key]
            if (last != null && now - last < DEDUPE_MS) return
            recent[key] = now
            while (recent.size > MAX_RECENT) {
                val oldest = recent.keys.firstOrNull() ?: break
                recent.remove(oldest)
            }
        }
        if (!manager.areNotificationsEnabled()) {
            log("通知权限没开，提醒只写日志：$title — $body")
            return
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_ALERT)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .build()
        try {
            manager.notify(NOTIFICATION_BASE + (seq++ % 1000), notification)
        } catch (e: Exception) {
            log("发通知失败：${e.javaClass.simpleName}")
        }
    }

    companion object {
        const val CHANNEL_ALERT = "checkin_alert"
        const val CHANNEL_GUARD = "guard_service"

        private const val NOTIFICATION_BASE = 2000
        private const val DEDUPE_MS = 60_000L
        private const val MAX_RECENT = 200
    }
}
