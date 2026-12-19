package com.liixnglinb.chaoxingcheckin;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 后台保活：启动前台服务 + 引导用户关闭电池优化。
 *
 * 用户诉求：后台被清理后也要能收到签到推送（像 QQ 那样）。安卓上要达到这个效果需要三层：
 *   ① 前台服务（常驻通知）—— 本插件 start()
 *   ② 关闭电池优化（允许后台运行）—— requestIgnore() 引导用户去系统设置里开
 *   ③ 各厂商的自启动 / 后台活动白名单 —— 只能提示用户手动开，接口层不做
 * 任何一步失败都不影响签到主流程，调用方按「尽力而为」处理。
 */
@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(context, KeepAliveService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("reason", e.getMessage() == null ? "未知错误" : e.getMessage());
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            getContext().stopService(new Intent(getContext(), KeepAliveService.class));
            call.resolve();
        } catch (Exception e) {
            call.resolve();
        }
    }

    /** 是否已经被用户排除在电池优化之外（true = 后台不会被系统冻结） */
    @PluginMethod
    public void isIgnoring(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                ret.put("ignoring", true);
            } else {
                PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                ret.put("ignoring", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
            }
        } catch (Exception e) {
            ret.put("ignoring", false);
        }
        call.resolve(ret);
    }

    /** 拉起系统「忽略电池优化」授权页（用户点允许后本应用就能长期驻留后台） */
    @PluginMethod
    public void requestIgnore(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Activity activity = getActivity();
                if (activity != null) {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                    activity.startActivity(intent);
                }
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("打开电池优化设置失败：" + (e.getMessage() == null ? "未知错误" : e.getMessage()));
        }
    }
}
