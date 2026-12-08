package com.liixnglinb.chaoxingcheckin;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;

/**
 * 应用内更新：后台下载 APK + 拉起系统安装器。
 *
 * 为什么必须写原生插件：WebView 里的 JS 既不能写文件到公共目录，也不能发起
 * 「安装 APK」的 Intent（那需要 REQUEST_INSTALL_PACKAGES 权限）。所以下载交给
 * 系统 DownloadManager（带通知栏进度、断开可续），安装用 ACTION_VIEW +
 * DownloadManager 的 content URI（拿不到时退回 FileProvider）。
 *
 * Android 8+ 首次安装前，用户必须给本应用「安装未知应用」权限：
 * install() 发现没权限时返回 needPermission=true，由前端引导去授权页。
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String MIME_APK = "application/vnd.android.package-archive";

    /** 启动后台下载，返回下载 id 与落盘绝对路径 */
    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        final String fileName = call.getString("fileName", "SuperstarCheckin-update.apk");
        if (url == null || url.isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }
        try {
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) {
                call.reject("系统下载器不可用");
                return;
            }
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            File target = new File(dir, fileName);
            if (target.exists()) {
                // 同名旧包先清掉，避免装到上一版
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }

            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle("学习通自动签到 · 更新");
            req.setDescription(fileName);
            req.setMimeType(MIME_APK);
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
            req.setAllowedOverMetered(true);
            req.setAllowedOverRoaming(true);

            long id = dm.enqueue(req);

            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("path", target.getAbsolutePath());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("启动下载失败：" + e.getMessage());
        }
    }

    /** 轮询下载进度：status = pending | running | paused | success | failed */
    @PluginMethod
    public void progress(PluginCall call) {
        final Object raw = call.getData().opt("id");
        if (!(raw instanceof Number)) {
            call.reject("缺少下载 id");
            return;
        }
        final long id = ((Number) raw).longValue();
        try {
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) {
                call.reject("系统下载器不可用");
                return;
            }
            Cursor c = dm.query(new DownloadManager.Query().setFilterById(id));
            JSObject ret = new JSObject();
            if (c == null || !c.moveToFirst()) {
                if (c != null) {
                    c.close();
                }
                ret.put("status", "failed");
                ret.put("downloaded", 0);
                ret.put("total", 0);
                ret.put("reason", -1);
                call.resolve(ret);
                return;
            }
            long downloaded = longOf(c, DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
            long total = longOf(c, DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
            int status = intOf(c, DownloadManager.COLUMN_STATUS);
            int reason = intOf(c, DownloadManager.COLUMN_REASON);
            c.close();

            String s;
            switch (status) {
                case DownloadManager.STATUS_PENDING:
                    s = "pending";
                    break;
                case DownloadManager.STATUS_RUNNING:
                    s = "running";
                    break;
                case DownloadManager.STATUS_PAUSED:
                    s = "paused";
                    break;
                case DownloadManager.STATUS_SUCCESSFUL:
                    s = "success";
                    break;
                default:
                    s = "failed";
                    break;
            }
            ret.put("status", s);
            ret.put("downloaded", downloaded);
            ret.put("total", total);
            ret.put("reason", reason);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("查询下载进度失败：" + e.getMessage());
        }
    }

    /**
     * 拉起系统安装器。
     * Android 8+ 没有「安装未知应用」权限时返回 needPermission=true（不抛错），由前端引导授权。
     */
    @PluginMethod
    public void install(PluginCall call) {
        final String path = call.getString("path");
        final Object rawId = call.getData().opt("id");
        if (path == null || path.isEmpty()) {
            call.reject("缺少安装包路径");
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !canRequestPackageInstalls()) {
                JSObject ret = new JSObject();
                ret.put("needPermission", true);
                call.resolve(ret);
                return;
            }
            File apk = new File(path);
            if (!apk.exists()) {
                call.reject("安装包不存在：" + path);
                return;
            }

            Uri uri = null;
            if (rawId instanceof Number) {
                // DownloadManager 自己给的 content URI 最稳（Android 7+ 都能装）
                DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm != null) {
                    try {
                        uri = dm.getUriForDownloadedFile(((Number) rawId).longValue());
                    } catch (Exception ignored) {
                        uri = null;
                    }
                }
            }
            if (uri == null) {
                uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, MIME_APK);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);

            JSObject ret = new JSObject();
            ret.put("needPermission", false);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("拉起安装器失败：" + e.getMessage());
        }
    }

    /** 打开「安装未知应用」授权页（Android 8+） */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("打开授权页失败：" + e.getMessage());
        }
    }

    private boolean canRequestPackageInstalls() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    private static long longOf(Cursor c, String column) {
        int idx = c.getColumnIndex(column);
        return idx >= 0 ? c.getLong(idx) : 0L;
    }

    private static int intOf(Cursor c, String column) {
        int idx = c.getColumnIndex(column);
        return idx >= 0 ? c.getInt(idx) : 0;
    }
}
