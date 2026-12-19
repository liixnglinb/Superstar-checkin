# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# —— 2026-12-10：正式版开启 R8 后必须保留的东西 ——
# Capacitor 插件靠反射注册、JS 桥靠 @JavascriptInterface，R8 默认会把它们裁掉，
# 表现为「装上后白屏 / 插件全部失效」。宁可多 keep 一点也不冒险：
# 本工程自己的 Java 代码很少，APK 体积的大头是 WebView 里的 JS 资源，
# R8 的主要收益是 debuggable=false 与运行时优化，不是代码体积。

-keep class com.getcapacitor.** { *; }
-keep class com.getcapacitor.annotation.** { *; }
-keep class org.apache.cordova.** { *; }
-keep class com.liixnglinb.chaoxingcheckin.** { *; }
# JNI 按名字查找 GuardNative.checkEnvironment / verifyApk，不能改名
-keep class com.liixnglinb.chaoxingcheckin.GuardNative { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod, SourceFile, LineNumberTable

# 保留行号，方便线上崩溃栈定位（体积代价很小）
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
