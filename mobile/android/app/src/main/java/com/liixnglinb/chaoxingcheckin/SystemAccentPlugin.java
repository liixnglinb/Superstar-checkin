package com.liixnglinb.chaoxingcheckin;

import android.content.Context;
import android.graphics.Color;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 系统强调色（Material You）。
 *
 * 主题页色板第一格「跟随系统」用它当主色：Android 12（API 31）起系统提供一组跟随壁纸的
 * 动态强调色（system_accent1_*），用户换壁纸主色就跟着变。
 * 低版本没有这组颜色，返回空串，前端回落设计系统默认主色。
 */
@CapacitorPlugin(name = "SystemAccent")
public class SystemAccentPlugin extends Plugin {

    /**
     * @return { hex, supported } hex 形如 #RRGGBB；不支持或读取失败时 hex 为空串
     */
    @PluginMethod
    public void get(PluginCall call) {
        JSObject ret = new JSObject();
        String hex = "";
        boolean supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
        if (supported) {
            try {
                Context context = getContext();
                int color = context.getColor(android.R.color.system_accent1_500);
                hex = String.format("#%02X%02X%02X", Color.red(color), Color.green(color), Color.blue(color));
            } catch (Exception e) {
                // 极少数定制 ROM 删掉了这组系统色：当作不支持，前端回落默认主色
                hex = "";
            }
        }
        ret.put("hex", hex);
        ret.put("supported", supported);
        call.resolve(ret);
    }
}
