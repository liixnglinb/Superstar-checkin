package com.liixnglinb.chaoxingcheckin;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 前端可调用的防护复检插件：启动前与运行中周期调用，
 * 返回 { ok }；不通过时前端立即盖阻断页。
 *
 * 除 GuardCore 外这里再直接调一次原生环境检测（多调用点冗余，
 * 只改掉一处 Java 逻辑不足以绕过）。
 */
@CapacitorPlugin(name = "AppGuard")
public class AppGuardPlugin extends Plugin {

    @PluginMethod
    public void check(PluginCall call) {
        GuardCore.Result r = GuardCore.check(getContext());
        boolean ok = r.ok;
        if (ok) {
            if (!GuardNative.isLoaded() || GuardNative.checkEnvironment() != 0) {
                ok = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }
}
