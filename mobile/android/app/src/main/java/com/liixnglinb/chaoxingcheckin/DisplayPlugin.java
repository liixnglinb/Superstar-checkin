package com.liixnglinb.chaoxingcheckin;

import android.app.Activity;
import android.os.Build;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 显示模式：让 App 跑在屏幕支持的最高刷新率上（60 / 90 / 120Hz），并让内容延伸到挖孔区。
 *
 * 为什么需要它：
 * 1. 高刷屏默认只给「系统认为该高刷」的 App 跑满帧，其余按 60Hz 跑。WebView 的每一帧都由
 *    系统按窗口的显示模式送显，窗口不申请高刷，页面再轻也只有 60 帧——用户说的「帧率不高」就是它。
 * 2. 全面屏（内容画到系统栏下面）之后，横屏时挖孔会盖住内容：要把窗口设成
 *    LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES，再由 SystemBarsPlugin 把挖孔算进安全区。
 *
 * 只挑「分辨率与当前一致」里刷新率最高的模式：换分辨率会触发整个界面重排，不能为了高刷去动它。
 * 这只是向系统申请，最终跑多少由系统决定（省电策略 / 其它窗口占用时会降档）。
 */
@CapacitorPlugin(name = "Display")
public class DisplayPlugin extends Plugin {

    /** 实际申请到的刷新率（0 = 没申请成功，交给系统默认） */
    private float appliedRefreshRate = 0f;

    @Override
    public void load() {
        applyHighestRefreshRate();
    }

    /** 屏幕当前刷新率 / 同分辨率下支持的最高刷新率 / 实际申请到的值（诊断页显示用） */
    @PluginMethod
    public void getInfo(PluginCall call) {
        float current = 0f;
        float max = 0f;
        Activity activity = getActivity();
        if (activity != null) {
            Display display = currentDisplay(activity);
            if (display != null) {
                current = display.getRefreshRate();
                Display.Mode mode = display.getMode();
                for (Display.Mode m : display.getSupportedModes()) {
                    if (sameSize(m, mode) && m.getRefreshRate() > max) {
                        max = m.getRefreshRate();
                    }
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("refreshRate", current);
        ret.put("maxRefreshRate", max);
        ret.put("applied", appliedRefreshRate);
        call.resolve(ret);
    }

    private static Display currentDisplay(Activity activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Display d = activity.getDisplay();
            if (d != null) return d;
        }
        return activity.getWindowManager().getDefaultDisplay();
    }

    private static boolean sameSize(Display.Mode a, Display.Mode b) {
        return a.getPhysicalWidth() == b.getPhysicalWidth() && a.getPhysicalHeight() == b.getPhysicalHeight();
    }

    private void applyHighestRefreshRate() {
        final Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            try {
                Window window = activity.getWindow();
                Display display = currentDisplay(activity);
                if (display == null) return;

                Display.Mode current = display.getMode();
                Display.Mode best = current;
                for (Display.Mode mode : display.getSupportedModes()) {
                    if (sameSize(mode, current) && mode.getRefreshRate() > best.getRefreshRate()) {
                        best = mode;
                    }
                }

                WindowManager.LayoutParams lp = window.getAttributes();
                lp.preferredDisplayModeId = best.getModeId();
                lp.preferredRefreshRate = best.getRefreshRate();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    lp.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                }
                window.setAttributes(lp);
                appliedRefreshRate = best.getRefreshRate();
            } catch (Exception e) {
                // 拿不到显示模式就保持系统默认：只是帧率没拉满，不影响功能
            }
        });
    }
}
