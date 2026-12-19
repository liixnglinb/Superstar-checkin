plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.liixnglinb.chaoxingcheckin"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.liixnglinb.chaoxingcheckin"
        minSdk = 24
        targetSdk = 35
        // 版本号由 CI 传入（与 mobile/version.json、mobile/src/version.ts 保持一致）；
        // 本地直接构建时用这里的默认值。
        versionCode = (project.findProperty("versionCode") as String?)?.toInt() ?: 19
        versionName = (project.findProperty("versionName") as String?) ?: "3.18.0"
    }

    // 签名固定用仓库里的 mobile/debug.keystore：与已发布的 Capacitor 版同一个签名，
    // 否则覆盖安装会被系统拒绝（INSTALL_FAILED_UPDATE_INCOMPATIBLE）。
    signingConfigs {
        create("shared") {
            // 路径相对 app 模块目录：仓库根在 ../../，keystore 在 仓库根/mobile/debug.keystore
            val ks = (project.findProperty("keystorePath") as String?) ?: "../../mobile/debug.keystore"
            storeFile = file(ks)
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("shared")
        }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("shared")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.10.01"))
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("org.yaml:snakeyaml:2.2")
    // 环信 IM Android SDK（长连接实时推送）；官方仓库域名已不可用，走阿里云镜像
    implementation("com.hyphenate:hyphenate-chat:3.8.0")
    // 扫码签到：CameraX 取景 + ZXing 解码（不依赖 GMS，无 Google 服务的手机也能用）
    implementation("androidx.camera:camera-core:1.3.4")
    implementation("androidx.camera:camera-camera2:1.3.4")
    implementation("androidx.camera:camera-lifecycle:1.3.4")
    implementation("androidx.camera:camera-view:1.3.4")
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
    // 单元测试里没有 Android 的 org.json，用官方纯 Java 实现顶替
    testImplementation("org.json:json:20231013")
}
