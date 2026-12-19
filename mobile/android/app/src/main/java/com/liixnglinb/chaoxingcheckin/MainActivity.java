package com.liixnglinb.chaoxingcheckin;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 正式包显式关闭 WebView 远程调试（防止 adb 附加调试 WebView）
        try {
            WebView.setWebContentsDebuggingEnabled(false);
        } catch (Throwable ignored) {
        }
        // 必须在 super.onCreate 之前注册：桥在 onCreate 里创建，晚了就收不到调用
        registerPlugin(SystemBarsPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(SystemAccentPlugin.class);
        registerPlugin(DisplayPlugin.class);
        registerPlugin(LocationPlugin.class);
        registerPlugin(AppGuardPlugin.class);
        registerPlugin(DonatePlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onResume() {
        super.onResume();
        // 回到前台复检：运行期间环境变化（注入/调试）同样拉回闸门显示阻断页
        if (GuardCore.isEnabled(this)) {
            boolean bad = !GuardCore.check(this).ok;
            if (!bad && (!GuardNative.isLoaded() || GuardNative.checkEnvironment() != 0)) {
                bad = true;
            }
            if (bad) {
                Intent gate = new Intent(this, GateActivity.class);
                gate.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                startActivity(gate);
                finish();
            }
        }
    }
}
