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
import com.liixnglinb.chaoxingcheckin.spike.EmSdkSpike
import com.liixnglinb.chaoxingcheckin.spike.ImSpike
import com.liixnglinb.chaoxingcheckin.spike.LegacyData
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 阶段 0 验证包：只读验证，不改旧版任何数据。
 *   · 读旧数据：快照文件、账号数、坐标口径、密码密钥能否解开
 *   · 测 IM 全链路：换 token → 环信 SDK 长连接实时推送 + 班级群漫游 + 课程单聊漫游
 * 验证完重新安装正式版即可。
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
    val logger: (String) -> Unit = { line -> logs.add(line) }

    // 环信 SDK 只能初始化一次，放在这里；消息监听器会把收到的签到打到界面上
    androidx.compose.runtime.LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) { EmSdkSpike.init(context, logger) }
    }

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
                                logs.add("—— IM 全链路 ——")
                                val session = ImSpike.fetchSession(acc, logger)
                                if (session != null) {
                                    // 长连接实时推送：课程签到靠它第一时间收到
                                    withContext(Dispatchers.IO) {
                                        EmSdkSpike.login(context, session.uid, session.token, logger)
                                    }
                                    // 兜底：班级群 + 课程单聊的漫游消息
                                    ImSpike.pollGroups(session, logger)
                                    ImSpike.pollCourseChats(acc, session, logger)
                                    logs.add("实时通道已开启，让老师发一次签到看是否立刻收到")
                                }
                            }
                            busy = false
                        }
                    },
                ) { Text("测 IM 全链路（含长连接）") }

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
