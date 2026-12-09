package com.liixnglinb.chaoxingcheckin.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.liixnglinb.chaoxingcheckin.app.AppContainer
import com.liixnglinb.chaoxingcheckin.data.net.CourseInfo
import com.liixnglinb.chaoxingcheckin.scan.QrAnalyzer
import com.liixnglinb.chaoxingcheckin.scan.QrPayloadParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors

/**
 * 最小可用界面：状态 / 扫码 / 预设位置 / 日志四个页签。
 *
 * UI 后续再优化，这里只保证三个功能都能用上：看得到提醒与状态、扫得了码、存得了预设位置。
 */
@Composable
fun AppRoot(container: AppContainer, logs: List<String>, lifecycleOwner: LifecycleOwner) {
    var tab by remember { mutableStateOf(0) }
    val names = listOf("状态", "扫码", "预设位置", "日志")
    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column(modifier = Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    names.forEachIndexed { index, name ->
                        Button(onClick = { tab = index }, modifier = Modifier.weight(1f)) {
                            Text(name, fontSize = 12.sp)
                        }
                    }
                }
                when (tab) {
                    0 -> StatusScreen(container)
                    1 -> ScanScreen(container, lifecycleOwner)
                    2 -> PresetScreen(container)
                    else -> LogScreen(logs)
                }
            }
        }
    }
}

@Composable
private fun StatusScreen(container: AppContainer) {
    val imState by container.imManager.state.collectAsState()
    val accounts = remember { container.accountManager.getAccounts() }
    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
        Text("签到通道：${imState.status}（${imState.reason}）", fontSize = 13.sp)
        Spacer(modifier = Modifier.height(10.dp))
        Text("账号（${accounts.size}）", fontSize = 14.sp)
        if (accounts.isEmpty()) {
            Text("没有读到账号：请先在旧版里登录一次，再打开本应用", fontSize = 12.sp)
        }
        accounts.forEach { account ->
            val meta = container.accountManager.getMeta(account.username)
            val label = account.alias.ifEmpty { meta.name.ifEmpty { account.username } }
            Text(
                "· $label（${account.username}）登录态=${container.accountManager.getCookieState(account.username)}",
                fontSize = 12.sp,
            )
        }
    }
}

@Composable
private fun ScanScreen(container: AppContainer, lifecycleOwner: LifecycleOwner) {
    val context = LocalContext.current
    val recognized = remember { MutableStateFlow("") }
    val message = remember { MutableStateFlow("把签到码对准屏幕任意位置") }
    val text by recognized.collectAsState()
    val resultText by message.collectAsState()
    var hasCamera by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCamera = granted
    }
    val executor = remember { Executors.newSingleThreadExecutor() }

    DisposableEffect(Unit) {
        onDispose { executor.shutdown() }
    }

    // 识别到新内容就解析并给所有账号签到；同一张码反复识别不会重复提交（内容没变就不触发）
    LaunchedEffect(text) {
        if (text.isEmpty()) return@LaunchedEffect
        val payload = QrPayloadParser.extract(text)
        if (payload == null) {
            message.value = "这不是签到二维码（没解析出 enc）"
            return@LaunchedEffect
        }
        message.value = "已识别，正在给所有账号签到…"
        message.value = container.signWithQr(payload)
    }

    Column(modifier = Modifier.fillMaxSize()) {
        if (!hasCamera) {
            Button(
                onClick = { launcher.launch(Manifest.permission.CAMERA) },
                modifier = Modifier.padding(12.dp),
            ) { Text("授予相机权限") }
        } else {
            AndroidView(
                modifier = Modifier.fillMaxWidth().weight(1f),
                factory = { ctx ->
                    val previewView = PreviewView(ctx)
                    val future = ProcessCameraProvider.getInstance(ctx)
                    future.addListener({
                        try {
                            val provider = future.get()
                            val preview = Preview.Builder().build()
                            preview.setSurfaceProvider(previewView.surfaceProvider)
                            val analysis = ImageAnalysis.Builder()
                                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                .build()
                            analysis.setAnalyzer(executor, QrAnalyzer { value -> recognized.value = value })
                            provider.unbindAll()
                            provider.bindToLifecycle(
                                lifecycleOwner,
                                CameraSelector.DEFAULT_BACK_CAMERA,
                                preview,
                                analysis,
                            )
                        } catch (_: Exception) {
                            message.value = "相机启动失败，请重试"
                        }
                    }, ContextCompat.getMainExecutor(ctx))
                    previewView
                },
            )
        }
        Text(resultText, fontSize = 12.sp, modifier = Modifier.padding(12.dp))
    }
}

@Composable
private fun PresetScreen(container: AppContainer) {
    var courses by remember { mutableStateOf<List<CourseInfo>>(emptyList()) }
    var selected by remember { mutableStateOf<CourseInfo?>(null) }
    var lat by remember { mutableStateOf("") }
    var lon by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    val commons = remember { container.locationStore.listCommonLocations() }

    LaunchedEffect(Unit) {
        courses = withContext(Dispatchers.IO) { container.loadCourses() }
        selected = courses.firstOrNull()
        if (courses.isEmpty()) message = "没有拉到课程（可能还没有可用登录态）"
    }

    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
        Text("课程（点一个）", fontSize = 13.sp)
        LazyColumn(modifier = Modifier.fillMaxWidth().height(140.dp)) {
            items(courses) { course ->
                val mark = if (selected?.courseId == course.courseId) " ← 已选" else ""
                Text(
                    text = "${course.courseName}（${course.courseId}）$mark",
                    fontSize = 12.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { selected = course }
                        .padding(vertical = 4.dp),
                )
            }
        }
        if (commons.isNotEmpty()) {
            Text("常用位置（点一个填入）", fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
            LazyColumn(modifier = Modifier.fillMaxWidth().height(90.dp)) {
                items(commons) { loc ->
                    Text(
                        text = "${loc.name}（${loc.lat}, ${loc.lon}）",
                        fontSize = 12.sp,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                lat = loc.lat.toString()
                                lon = loc.lon.toString()
                                address = loc.address
                            }
                            .padding(vertical = 4.dp),
                    )
                }
            }
        }
        OutlinedTextField(
            value = lat,
            onValueChange = { lat = it },
            label = { Text("纬度（高德 GCJ-02 口径）") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = lon,
            onValueChange = { lon = it },
            label = { Text("经度") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = address,
            onValueChange = { address = it },
            label = { Text("地址（可空）") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            onClick = {
                val course = selected
                if (course == null) {
                    message = "先选一门课"
                    return@Button
                }
                val la = lat.toDoubleOrNull()
                val lo = lon.toDoubleOrNull()
                if (la == null || lo == null) {
                    message = "经纬度要填数字"
                    return@Button
                }
                message = container.savePresetLocation(course.courseId, la, lo, address)
            },
            modifier = Modifier.padding(top = 8.dp),
        ) { Text("保存预设位置（保存后自动重放挂起的签到）") }
        if (message.isNotEmpty()) {
            Text(message, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
        }
    }
}

@Composable
private fun LogScreen(logs: List<String>) {
    var tick by remember { mutableStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1_000L)
            tick++
        }
    }
    val lines = remember(tick) { logs.toList().asReversed().take(200) }
    LazyColumn(modifier = Modifier.fillMaxSize().padding(8.dp)) {
        items(lines) { line -> Text(line, fontSize = 11.sp) }
    }
}
