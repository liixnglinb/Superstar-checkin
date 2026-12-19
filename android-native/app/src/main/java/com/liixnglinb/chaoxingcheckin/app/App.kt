package com.liixnglinb.chaoxingcheckin.app

import android.app.Application
import android.util.Log
import java.util.Collections

/** 应用入口：建依赖容器、起通知渠道、后台启动签到监听 */
class App : Application() {

    lateinit var container: AppContainer
        private set

    /** 诊断日志（界面「日志」页展示；只含状态与业务字段，不含任何凭据） */
    val logs: MutableList<String> = Collections.synchronizedList(mutableListOf<String>())

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this) { line ->
            logs.add(line)
            Log.i(TAG, line)
        }
        // 前台服务由 MainActivity 在拿到通知权限后启动（Android 12+ 不允许在后台随便起前台服务）
        container.start()
    }

    companion object {
        private const val TAG = "ChaoxingCheckin"
    }
}
