package com.liixnglinb.chaoxingcheckin;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.content.res.ResourcesCompat;

/**
 * 后台保活前台服务。
 *
 * 目的：让 App 在后台 / 被划掉之后仍能保持 IM 长连接，收到签到推送（用户诉求：像 QQ 那样
 * 后台被清理了也照样收消息）。前台服务 + 常驻通知是安卓上唯一「系统不主动杀」的方式。
 *
 * 注意：前台服务只能降低被杀概率，真正不被杀还要用户在系统设置里给本应用「允许后台运行 /
 * 关闭电池优化」，这部分由 KeepAlivePlugin 的 requestIgnore 引导用户去开。
 */
public class KeepAliveService extends Service {

    private static final String CHANNEL_ID = "keep_alive";
    /**
     * 通知 ID 换新号：旧版（4101）的常驻通知在覆盖安装后可能还留在通知栏里，
     * 沿用旧 ID 时部分 ROM 不会重画图标，看起来还是旧图标。
     * 启动时先取消旧 ID，再用新 ID 挂前台服务。
     */
    private static final int NOTIFICATION_ID = 4102;
    private static final int LEGACY_NOTIFICATION_ID = 4101;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            NotificationManager manager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                // 旧版常驻通知（图标是旧的）可能还留在通知栏：按旧 ID 取消，
                // 再把旧频道整个删掉（频道下的通知会一起清掉），随后 buildNotification 重建频道
                manager.cancel(LEGACY_NOTIFICATION_ID);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    manager.deleteNotificationChannel(CHANNEL_ID);
                }
            }
            startForeground(NOTIFICATION_ID, buildNotification(this));
        } catch (Exception e) {
            // Android 14+ 没给前台服务类型或通知权限时会抛异常：保活失败不影响签到主流程
            stopSelf();
            return START_NOT_STICKY;
        }
        // START_STICKY：被系统杀掉后系统会重新拉起服务
        return START_STICKY;
    }

    static Notification buildNotification(Context context) {
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager != null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "签到守护",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("保持签到监听在后台运行");
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }

        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        int flags = PendingIntentFlags.updateCurrent();

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            // 专用单色小图标（当前应用图标的书 + 对勾）；以前用 applicationInfo.icon，
            // 通知栏会显示成旧版彩色图标
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle("学习通签到助手")
            .setContentText("正在守护签到，收到签到会立刻提醒")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(
                launch == null
                    ? null
                    : android.app.PendingIntent.getActivity(context, 0, launch, flags)
            );

        // 大图标由 App 自己给：部分 ROM 通知卡片左侧显示的是系统按包名缓存的应用图标，
        // 覆盖安装后那个缓存不会刷新（换版本号、换通知 ID、换频道都试过），
        // 通知里就会一直是旧版图标。显式带一张当前图标，保证通知里出现的是新版。
        Bitmap large = appIconBitmap(context);
        if (large != null) {
            builder.setLargeIcon(large);
        }
        return builder.build();
    }

    /**
     * 把当前应用图标画成位图。
     *
     * 不能直接 BitmapFactory.decodeResource(R.mipmap.ic_launcher)：Android 8.0+ 上这个资源
     * 指向的是自适应图标 XML，decodeResource 只认位图文件，会静默返回 null（大图标等于没设）。
     */
    private static Bitmap appIconBitmap(Context context) {
        try {
            Drawable icon = ResourcesCompat.getDrawable(
                context.getResources(), R.mipmap.ic_launcher, context.getTheme());
            if (icon == null) return null;
            int w = icon.getIntrinsicWidth();
            int h = icon.getIntrinsicHeight();
            if (w <= 0 || h <= 0) return null;
            Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            icon.setBounds(0, 0, w, h);
            icon.draw(canvas);
            return bitmap;
        } catch (Exception e) {
            // 画不出来就退回只用小图标，不能让保活服务起不来
            return null;
        }
    }

    /** PendingIntent 的 FLAG 常量（兼容旧 SDK，避免直接引高版本常量） */
    private static final class PendingIntentFlags {
        static int updateCurrent() {
            int flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= android.app.PendingIntent.FLAG_IMMUTABLE;
            }
            return flags;
        }
    }
}
