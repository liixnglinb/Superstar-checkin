package com.liixnglinb.chaoxingcheckin

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.core.content.ContextCompat
import com.liixnglinb.chaoxingcheckin.app.App
import com.liixnglinb.chaoxingcheckin.service.GuardService
import com.liixnglinb.chaoxingcheckin.ui.AppRoot

/**
 * 主界面：四个页签（状态 / 扫码 / 预设位置 / 日志）。
 *
 * 前台服务在拿到通知权限后启动（Android 12+ 不允许在后台随便起前台服务，所以放在 Activity 里）。
 */
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as App
        setContent { AppRoot(app.container, app.logs, this) }
        startGuardServiceWithPermission()
    }

    private fun startGuardServiceWithPermission() {
        val needsNotify = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        if (needsNotify) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
        } else {
            GuardService.start(this)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        // 无论授权与否都把服务起起来：没授权时只是常驻通知不显示，监听照常工作
        if (requestCode == REQ_NOTIFY) GuardService.start(this)
    }

    companion object {
        private const val REQ_NOTIFY = 1001
    }
}
