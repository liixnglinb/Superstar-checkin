package com.liixnglinb.chaoxingcheckin;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.Window;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 系统栏跟随主题（状态栏 + 导航栏）。
 *
 * 为什么需要它：深色模式下 App 顶栏和底栏是黑的，但状态栏 / 导航栏仍然按
 * 系统浅色画（白条）——Capacitor 把 WebView 用 margin 挤在系统栏之间，
 * 系统栏后面露的是窗口背景，而窗口背景跟着「系统」深浅色走，不跟「应用内」主题走。
 * 主题由用户在设置里手动选（可能与系统相反），所以必须运行时改系统栏颜色。
 *
 * @capacitor/status-bar 只能改状态栏，导航栏改不了，所以写这个最小插件。
 */
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    /**
     * @param background 状态栏 / 导航栏 / 窗口背景色，形如 #RRGGBB
     * @param darkIcons  true = 浅色背景上的深色图标；false = 深色背景上的浅色图标
     */
    @PluginMethod
    public void setStyle(PluginCall call) {
        final String background = call.getString("background", "#FFFFFF");
        final boolean darkIcons = Boolean.TRUE.equals(call.getBoolean("darkIcons", true));
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("activity 不可用");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                int color;
                try {
                    color = Color.parseColor(background);
                } catch (IllegalArgumentException e) {
                    color = Color.parseColor("#FFFFFF");
                }
                Window window = activity.getWindow();
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
                // 边到边模式下系统栏是透明的，露出的就是窗口背景：一起改掉
                window.setBackgroundDrawable(new ColorDrawable(color));

                WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, window.getDecorView());
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(darkIcons);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        controller.setAppearanceLightNavigationBars(darkIcons);
                    }
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("设置系统栏失败：" + e.getMessage());
            }
        });
    }
}
