package com.liixnglinb.chaoxingcheckin;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.Window;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 系统栏跟随主题 + 全面屏（edge-to-edge）。
 *
 * 为什么需要它：
 * 1. 深色模式下 App 顶栏和底栏是黑的，但状态栏 / 导航栏仍按系统浅色画（白条）；
 *    主题由用户手动选（可能与系统相反），必须运行时改。
 * 2. 之前 Capacitor 把 WebView 用 margin 挤在系统栏之间，系统栏区域露的是窗口背景，
 *    于是上下各有一条与内容不一致的白带（用户截图反馈）。现在改成内容画到系统栏下面，
 *    再把真实系统栏高度返回给前端写进 --safe-top / --safe-bottom 做内边距。
 *
 * @capacitor/status-bar 只能改状态栏，导航栏改不了，所以写这个最小插件。
 */
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    /**
     * @param background 窗口背景色，形如 #RRGGBB（系统栏透明后露出的就是它）
     * @param darkIcons  true = 浅色背景上的深色图标；false = 深色背景上的浅色图标
     * @return { top, bottom } 系统栏内边距（px），前端写进 CSS 变量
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
                // 全面屏：内容画到系统栏下面，系统栏本身透明
                WindowCompat.setDecorFitsSystemWindows(window, false);
                window.setStatusBarColor(Color.TRANSPARENT);
                window.setNavigationBarColor(Color.TRANSPARENT);
                // 窗口背景 = 当前主题画布色（启动瞬间 / 最近任务卡片里露出的就是它）
                window.setBackgroundDrawable(new ColorDrawable(color));

                WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, window.getDecorView());
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(darkIcons);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        controller.setAppearanceLightNavigationBars(darkIcons);
                    }
                }

                // WebView 的 env(safe-area-inset-*) 在安卓上不含状态栏 / 导航栏高度，所以自己量。
                // 挖孔（displayCutout）也要算进来：横屏时内容会画到挖孔下面，不留边就被刘海盖住。
                int top = 0;
                int bottom = 0;
                int left = 0;
                int right = 0;
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(window.getDecorView());
                if (insets != null) {
                    Insets sys = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    top = sys.top;
                    bottom = sys.bottom;
                    left = sys.left;
                    right = sys.right;
                }
                JSObject ret = new JSObject();
                ret.put("top", top);
                ret.put("bottom", bottom);
                ret.put("left", left);
                ret.put("right", right);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("设置系统栏失败：" + e.getMessage());
            }
        });
    }
}
