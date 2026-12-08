package com.liixnglinb.chaoxingcheckin

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.liixnglinb.chaoxingcheckin.spike.ImSpike
import com.liixnglinb.chaoxingcheckin.spike.LegacyData
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 阶段 0 验证包：只做三件事——读旧版数据、验证 IM（REST + 自解 protobuf）链路、导出诊断。
 * 全程只读，不改旧版任何数据；验证完重新安装正式版即可。
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { SpikeApp() }
    }
}

@Composable
fun SpikeApp() {
    val context = LocalContext.current
    val logs = remember { mutableStateListOf<String>() }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
                Text("学习通签到助手 · 原生验证包", fontSize = 18.sp)
                Spacer(Modifier.height(4.dp))
                Text("只读验证，不会修改旧版数据；验证完请重新安装正式版。", fontSize = 12.sp)
                Spacer(Modifier.height(10.dp))

                Button(
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        busy = true
                        scope.launch {
                            val s = withContext(Dispatchers.IO) { LegacyData.summarize(context) }
                            logs.add("—— 旧数据 ——")
                            logs.add("文件数=${s.fileCount}")
                            s.files.forEach { logs.add("  $it") }
                            logs.add(
                                "账号=${s.accounts} 课程预设=${s.geoLocations} " +
                                    "常用位置=${s.commonLocations} 已处理活动=${s.processedAids}",
                            )
                            logs.add("坐标口径=${s.coordSystem ?: "未标记（旧 WGS-84）"}")
                            logs.add("安全存储密钥=${if (s.secureKeyFound) "读到" else "没读到"}")
                            logs.add(
                                "密码解密=" + when (s.passwordDecryptOk) {
                                    null -> "无可解密码"
                                    true -> "成功"
                                    false -> "失败"
                                },
                            )
                            busy = false
                        }
                    },
                ) { Text("读旧数据") }

                Spacer(Modifier.height(8.dp))

                Button(
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        busy = true
                        scope.launch {
                            val acc = withContext(Dispatchers.IO) { LegacyData.firstAccount(context) }
                            if (acc == null) {
                                logs.add("没有可用账号（先在正式版里登录一次）")
                            } else {
                                logs.add("—— IM 链路 ——")
                                ImSpike.run(acc) { line -> logs.add(line) }
                            }
                            busy = false
                        }
                    },
                ) { Text("测 IM 链路") }

                Spacer(Modifier.height(8.dp))

                Button(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("诊断", logs.joinToString("\n")))
                    },
                ) { Text("复制诊断") }

                Spacer(Modifier.height(12.dp))

                LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(logs) { line -> Text(line, fontSize = 12.sp) }
                }
            }
        }
    }
}
