pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // 环信 Android SDK 只在阿里云镜像上有（官方 Maven 域名已解析不了），版本 3.8.0
        maven { url = uri("https://maven.aliyun.com/repository/public") }
    }
}

rootProject.name = "superstar-checkin-native"
include(":app")
