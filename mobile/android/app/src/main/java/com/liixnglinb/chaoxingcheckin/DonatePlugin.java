package com.liixnglinb.chaoxingcheckin;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 打赏收款码保存到系统相册。
 *
 * Android 10+ 走 MediaStore，不需要任何存储权限；
 * Android 6~9 需要 WRITE_EXTERNAL_STORAGE（清单里限制 maxSdkVersion=28），保存后触发媒体扫描。
 */
@CapacitorPlugin(
    name = "Donate",
    permissions = {
        @Permission(
            alias = DonatePlugin.STORAGE_ALIAS,
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        )
    }
)
public class DonatePlugin extends Plugin {

    static final String STORAGE_ALIAS = "storage";
    private static final String ALBUM_DIR = "学习通签到助手";

    @PluginMethod
    public void saveQr(PluginCall call) {
        String file = call.getString("file", "");
        if (!"donate-alipay.jpg".equals(file) && !"donate-wechat.jpg".equals(file)) {
            call.reject("未知的收款码文件");
            return;
        }
        // Android 10+ 写 MediaStore 不需要权限；旧系统先要存储权限
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            requestPermissionForAlias(STORAGE_ALIAS, call, "storagePermissionCallback");
            return;
        }
        saveToGallery(call, file);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            call.reject("未授予存储权限，无法保存到相册", "PERMISSION_DENIED");
            return;
        }
        saveToGallery(call, call.getString("file", ""));
    }

    private void saveToGallery(PluginCall call, String file) {
        if (!"donate-alipay.jpg".equals(file) && !"donate-wechat.jpg".equals(file)) {
            call.reject("未知的收款码文件");
            return;
        }
        byte[] data;
        try (InputStream in = getContext().getAssets().open("public/" + file)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            data = bos.toByteArray();
        } catch (Throwable t) {
            call.reject("收款码图片读取失败");
            return;
        }

        String displayName = "donate-alipay.jpg".equals(file)
                ? "学习通签到助手-支付宝打赏码.jpg"
                : "学习通签到助手-微信打赏码.jpg";
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = ctx.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                values.put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/" + ALBUM_DIR);
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
                Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    call.reject("创建相册文件失败");
                    return;
                }
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new IllegalStateException("无法写入相册");
                    out.write(data);
                    out.flush();
                } catch (Throwable t) {
                    try {
                        resolver.delete(uri, null, null);
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                    call.reject("保存失败，请重试");
                    return;
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                resolver.update(uri, done, null, null);
            } else {
                File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                        ALBUM_DIR);
                if (!dir.exists() && !dir.mkdirs()) {
                    call.reject("创建相册目录失败");
                    return;
                }
                File outFile = new File(dir, displayName);
                try (FileOutputStream out = new FileOutputStream(outFile)) {
                    out.write(data);
                    out.flush();
                }
                MediaScannerConnection.scanFile(
                        ctx,
                        new String[] { outFile.getAbsolutePath() },
                        new String[] { "image/jpeg" },
                        null);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("message", "已保存到相册");
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("保存失败，请重试");
        }
    }
}
