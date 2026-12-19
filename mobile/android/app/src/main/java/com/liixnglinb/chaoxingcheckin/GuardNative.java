package com.liixnglinb.chaoxingcheckin;

/**
 * 原生防护库（libguard.so）的 Java 入口。
 *
 * 类名 / 方法名必须保持原样（JNI 按名字查找），R8 已用 keep 规则保留。
 * 环境检测与静态校验（APK 签名证书 + 资源清单哈希）都在 C++ 层独立完成，
 * 不依赖 Java 传进去的证书或哈希。
 */
final class GuardNative {

    private static final boolean LOADED;

    static {
        boolean ok = false;
        try {
            System.loadLibrary("guard");
            ok = true;
        } catch (Throwable t) {
            ok = false;
        }
        LOADED = ok;
    }

    private GuardNative() {}

    static boolean isLoaded() {
        return LOADED;
    }

    /** 0 = 正常；1 = 调试器；2 = root/解锁；3 = 模拟器；4 = Frida/Xposed/Substrate 注入 */
    static native int checkEnvironment();

    /** 0 = 通过；非 0 见 C++ guard_verify.h 的 VerifyCode（2 证书不符、4 清单不符、6 资源被改） */
    static native int verifyApk(String apkPath);
}
