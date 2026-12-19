package com.liixnglinb.chaoxingcheckin;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Debug;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;

/**
 * 正式包防护核心。
 *
 * 双层结构：
 *   · Java 层：系统属性 / 包管理器里的常规检测（便宜，作为第一道与兜底层）；
 *   · 原生层 libguard.so：独立从 APK 文件本身解析签名证书（v2/v3 签名块 + v1 签名文件）
 *     并解压校验 guard-manifest.json 及全部前端资源，同时对调试器/root/模拟器/注入做原生检测。
 *
 * 期望的证书指纹与清单指纹在 CI 构建时通过 Gradle -> CMake 注入原生库，源码里不保存。
 * 本地开发包 guard.enabled=false，全部跳过。
 */
final class GuardCore {

    private static final String TAG = "AppGuard";
    private static final String META_ENABLED = "guard.enabled";

    static final String BLOCK_TITLE = "无法运行";
    static final String BLOCK_MESSAGE = "应用完整性校验未通过，请从官方渠道下载正版安装包。";

    /** meta-data 开关缓存（同一进程内不会变化） */
    private static volatile Boolean enabledCache = null;
    /** 静态校验结果缓存：同一进程只校验一次 */
    private static volatile Result staticResult = null;

    static final class Result {
        final boolean ok;
        final String code;

        Result(boolean ok, String code) {
            this.ok = ok;
            this.code = code;
        }
    }

    private GuardCore() {}

    private static Bundle metaData(Context context) {
        try {
            ApplicationInfo ai = context.getPackageManager()
                    .getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            return ai.metaData;
        } catch (Throwable t) {
            return null;
        }
    }

    static boolean isEnabled(Context context) {
        Boolean cached = enabledCache;
        if (cached != null) return cached;
        boolean v = false;
        try {
            Bundle meta = metaData(context);
            if (meta != null) {
                Object raw = meta.get(META_ENABLED);
                v = raw != null && "true".equalsIgnoreCase(String.valueOf(raw).trim());
            }
        } catch (Throwable ignored) {
            v = false;
        }
        enabledCache = v;
        return v;
    }

    static Result check(Context context) {
        Context app = context.getApplicationContext();
        if (!isEnabled(app)) return new Result(true, "disabled");

        Result env = checkEnvironment(app);
        if (!env.ok) {
            logDeny(env.code);
            return env;
        }

        Result st = staticResult;
        if (st != null) return st;
        synchronized (GuardCore.class) {
            if (staticResult == null) {
                staticResult = checkStatic(app);
            }
            st = staticResult;
        }
        if (!st.ok) logDeny(st.code);
        return st;
    }

    private static void logDeny(String code) {
        try {
            Log.w(TAG, "deny: " + code);
        } catch (Throwable ignored) {
            /* 打不了日志也不影响拦截 */
        }
    }

    /** 运行环境检测：每次复检都跑（Java 层 + 原生层都要通过） */
    private static Result checkEnvironment(Context context) {
        try {
            ApplicationInfo ai = context.getApplicationInfo();
            if ((ai.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                return new Result(false, "debuggable");
            }
            if (Debug.isDebuggerConnected()
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Debug.waitingForDebugger())) {
                return new Result(false, "debugger");
            }
            if (detectRoot()) return new Result(false, "root");
            if (detectEmulator()) return new Result(false, "emulator");
            if (detectHooks()) return new Result(false, "hook");
            if (!GuardNative.isLoaded()) return new Result(false, "native-missing");
            int rc = GuardNative.checkEnvironment();
            if (rc != 0) return new Result(false, "native-env:" + rc);
            return new Result(true, "ok");
        } catch (Throwable t) {
            return new Result(false, "env-error");
        }
    }

    /** 静态校验：全部交给原生层直接读 APK 文件本身完成 */
    private static Result checkStatic(Context context) {
        try {
            if (!GuardNative.isLoaded()) return new Result(false, "native-missing");
            String apkPath = context.getPackageCodePath();
            int rc = GuardNative.verifyApk(apkPath == null ? "" : apkPath);
            if (rc != 0) return new Result(false, "native-static:" + rc);
            return new Result(true, "ok");
        } catch (Throwable t) {
            return new Result(false, "static-error");
        }
    }

    private static boolean detectRoot() {
        String[] paths = {
                "/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su",
                "/system/bin/failsafe/su", "/data/local/su", "/data/local/bin/su",
                "/data/local/xbin/su", "/system/sd/xbin/su",
                "/system/bin/magisk", "/data/adb/magisk", "/data/adb/modules", "/sbin/.magisk",
                "/data/adb/ksu", "/data/adb/ap",
                "/system/app/Superuser.apk", "/system/app/SuperSU",
                "/data/local/tmp/frida-server", "/data/local/tmp/frida"
        };
        for (String p : paths) {
            try {
                if (new File(p).exists()) return true;
            } catch (Throwable ignored) {
            }
        }
        String tags = Build.TAGS;
        if (tags != null && tags.contains("test-keys")) return true;
        if ("1".equals(getSystemProperty("ro.debuggable"))) return true;
        if ("0".equals(getSystemProperty("ro.secure"))) return true;
        String vb = getSystemProperty("ro.boot.verifiedbootstate");
        if ("orange".equals(vb) || "red".equals(vb)) return true;
        return "0".equals(getSystemProperty("ro.boot.flash.locked"));
    }

    private static String getSystemProperty(String key) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Object v = sp.getMethod("get", String.class).invoke(null, key);
            return v == null ? "" : String.valueOf(v).trim();
        } catch (Throwable t) {
            return "";
        }
    }

    private static boolean detectEmulator() {
        String fp = lower(Build.FINGERPRINT);
        String model = lower(Build.MODEL);
        String brand = lower(Build.BRAND);
        String device = lower(Build.DEVICE);
        String product = lower(Build.PRODUCT);
        String hardware = lower(Build.HARDWARE);
        String manufacturer = lower(Build.MANUFACTURER);

        if (fp.startsWith("generic") || fp.contains("emulator")) return true;
        if (model.contains("sdk_gphone") || model.contains("emulator") || model.contains("android sdk built for")
                || model.contains("google_sdk")) {
            return true;
        }
        if (product.contains("sdk") || product.contains("emulator") || product.contains("simulator")
                || product.contains("vbox86")) {
            return true;
        }
        if (hardware.contains("goldfish") || hardware.contains("ranchu") || hardware.contains("vbox86")
                || hardware.contains("qemu")) {
            return true;
        }
        if (manufacturer.contains("genymotion")) return true;
        if (brand.contains("generic") && device.contains("generic")) return true;
        if (device.startsWith("generic") || device.contains("emulator")) return true;
        return false;
    }

    private static boolean detectHooks() {
        InputStream in = null;
        try {
            in = new FileInputStream("/proc/self/maps");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = in.read(buf)) > 0) {
                bos.write(buf, 0, n);
                total += n;
                if (total > 2 * 1024 * 1024) break;
            }
            String maps = lower(bos.toString("UTF-8"));
            String[] marks = {"frida", "xposed", "lsposed", "libsubstrate", "libgadget"};
            for (String m : marks) {
                if (maps.contains(m)) return true;
            }
        } catch (Throwable ignored) {
            // 读不到 maps 不当作注入，交给其它检查
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Throwable ignored) {
                }
            }
        }
        String[] classes = {
                "de.robv.android.xposed.XposedBridge",
                "de.robv.android.xposed.XposedHelpers",
                "com.saurik.substrate.MS"
        };
        for (String c : classes) {
            try {
                Class.forName(c);
                return true;
            } catch (Throwable ignored) {
            }
        }
        return false;
    }

    private static String lower(String s) {
        return s == null ? "" : s.toLowerCase();
    }
}
