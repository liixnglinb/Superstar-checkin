package com.liixnglinb.chaoxingcheckin.im

import android.content.Context
import com.hyphenate.chat.EMMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

/**
 * IM 层统一入口：环信长连接（实时推送）+ 漫游轮询（兜底），统一产出 [ImCheckinDetect.CheckinMessage]。
 *
 * 分层：
 *   网络层 [ImConnection]  —— 环信 SDK 初始化 / 登录 / 连接状态 / 消息监听 + 心跳活性探测
 *   网络层 [ImRoaming]     —— REST 漫游：队列枚举、失败重试、按游标增量与翻页
 *   数据层 [ImStore]       —— 消息落地、队列 → 课程映射、aid 去重、排序、本地缓存读写
 *   识别   [ImCheckinDetect] —— 从附件里认出签到活动
 *
 * 链路：
 *   init(context) → 建数据层缓存 + 初始化环信 SDK（appKey cx-dev#cxstudy，关闭自动登录与 GMS 推送）
 *   start(cookie, uid) → 换 token → loginWithToken 建长连接 → 注册消息监听；
 *                        长连接没连上时由独立的漫游循环降级兜底（班级群队列 + 课程单聊队列）
 *   stop() → 取消循环、摘掉监听、登出
 *
 * 断线重连走指数退避；token 定期重新换取（只刷新缓存，连接断了由外层循环用新 token 重登）。
 *
 * 安全：日志只写状态、原因、aid / atype / 课程名 / 队列名，绝不输出 token、口令、Cookie、密钥。
 */
class ImManager(
    private val log: (String) -> Unit = {},
    private val tokenRefreshIntervalMs: Long = DEFAULT_TOKEN_REFRESH_MS,
    private val roamingIntervalMs: Long = DEFAULT_ROAMING_INTERVAL_MS,
) {

    /** 连接状态 */
    enum class ImStatus { DISCONNECTED, CONNECTING, CONNECTED, FAILED }

    /** 状态 + 一句面向用户的原因（不含任何凭据） */
    data class ImState(val status: ImStatus, val reason: String)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val connection = ImConnection(log)

    private val _messages = MutableSharedFlow<ImCheckinDetect.CheckinMessage>(
        replay = 0,
        extraBufferCapacity = 32,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** 签到消息流（实时推送与漫游轮询统一从这里出；同一 aid 在去重窗口内只发一次） */
    val messages: SharedFlow<ImCheckinDetect.CheckinMessage> = _messages.asSharedFlow()

    private val _state = MutableStateFlow(ImState(ImStatus.DISCONNECTED, "未启动"))
    val state: StateFlow<ImState> = _state.asStateFlow()

    /** 可选回调：与 [messages] 二选一使用（两个都接会收到两份） */
    var onCheckin: ((ImCheckinDetect.CheckinMessage) -> Unit)? = null

    @Volatile
    private var running = false

    @Volatile
    private var session: ImToken.ImSession? = null

    private var mainJob: Job? = null
    private var roamingJob: Job? = null
    private var cookie = ""
    private var uid = 0L

    /** 数据层：init 时创建；没初始化时 start 直接拒绝 */
    private var store: ImStore? = null

    /** 初始化数据层缓存与环信 SDK（进程内 SDK 只初始化一次） */
    fun init(context: Context) {
        if (store == null) {
            val s = ImStore(File(context.filesDir, CACHE_FILE_NAME), log)
            s.load()
            store = s
        }
        connection.onMessages = { list -> for (msg in list) handleSdkMessage(msg) }
        connection.init(context)
    }

    /** 启动：换 token → 长连接登录 → 注册消息监听；长连接没连上时自动靠漫游轮询兜底 */
    fun start(accountCookie: String, uid: Long) {
        if (running) stop()
        if (store == null) {
            updateState(ImStatus.FAILED, "还没初始化（先调用 init）")
            return
        }
        if (!connection.isInited()) {
            updateState(ImStatus.FAILED, "环信 SDK 还没初始化（先调用 init）")
            return
        }
        this.cookie = accountCookie
        this.uid = uid
        running = true
        connection.registerListener()
        mainJob = scope.launch { connectionLoop() }
        roamingJob = scope.launch { roamingLoop() }
    }

    /** 停止：取消循环、摘掉监听、登出长连接 */
    fun stop() {
        running = false
        mainJob?.cancel()
        mainJob = null
        roamingJob?.cancel()
        roamingJob = null
        session = null
        connection.unregisterListener()
        connection.logout()
        updateState(ImStatus.DISCONNECTED, "已停止")
    }

    // ===================== 连接循环 =====================

    private suspend fun connectionLoop() {
        var attempt = 0
        var idleWarned = false
        while (running) {
            try {
                val result = ImToken.fetchSession(cookie, uid, log)
                val s = result.sessionOrNull
                if (s == null) {
                    updateState(ImStatus.FAILED, result.failureReasonOrNull ?: "换不到环信 token")
                    delay(backoffMs(attempt++))
                    continue
                }
                session = s

                if (!connection.isConnected()) {
                    updateState(ImStatus.CONNECTING, "正在建立 IM 长连接")
                    if (!connection.login(s.uid, s.token)) {
                        updateState(ImStatus.DISCONNECTED, "IM 长连接未建立，已降级为漫游轮询")
                        delay(backoffMs(attempt++))
                        continue
                    }
                }

                attempt = 0
                idleWarned = false
                connection.noteConnected()
                updateState(ImStatus.CONNECTED, "IM 长连接已建立，实时推送已开启")

                var lastTokenAt = System.currentTimeMillis()
                while (running && connection.isConnected()) {
                    delay(CONNECT_CHECK_INTERVAL_MS)
                    idleWarned = checkHeartbeat(idleWarned)
                    if (System.currentTimeMillis() - lastTokenAt >= tokenRefreshIntervalMs) {
                        lastTokenAt = System.currentTimeMillis()
                        refreshToken()
                    }
                }
                if (running) {
                    updateState(ImStatus.DISCONNECTED, "IM 长连接已断开，正在重连")
                    delay(backoffMs(attempt++))
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                log("IM 连接循环异常：${e.javaClass.simpleName}")
                delay(backoffMs(attempt++))
            }
        }
    }

    /**
     * 心跳活性探测：连着但很久没消息只记一次日志，**不强制重连**（空闲不等于掉线）。
     * 一次都没收到过消息时，按「连上之后多久」算。
     * @return 这次是否已经告警过（同一段空闲只打一条日志，避免刷屏）
     */
    private fun checkHeartbeat(idleWarned: Boolean): Boolean {
        if (!connection.isConnected()) return idleWarned
        val sinceMessage = connection.idleMs()
        val idle = if (sinceMessage >= 0) sinceMessage else connection.connectedForMs()
        if (idle < IDLE_WARN_MS) return false
        if (!idleWarned) log("IM 长连接已连续 ${idle / 60_000} 分钟没有收到消息（连接仍在，空闲不等于掉线）")
        return true
    }

    /** 只刷新内存里的 token（不重复登录）；连接断了由外层循环用新 token 重登 */
    private suspend fun refreshToken() {
        val result = ImToken.fetchSession(cookie, uid, log)
        val s = result.sessionOrNull
        if (s == null) {
            log("token 刷新失败：${result.failureReasonOrNull ?: "未知原因"}")
            return
        }
        session = s
        log("token 已刷新")
    }

    // ===================== 漫游兜底循环 =====================

    /**
     * 漫游兜底循环：**每分钟常扫一次**（不管长连接连没连上）。
     *
     * 班级群里发的签到只有漫游能发现——v3.18.3 实测复现过：只靠长连接时群里 23:01 发的二维码签到
     * App 毫无反应。重复发现靠数据层去重（同一 aid 在去重窗口内只发一次）。
     */
    private suspend fun roamingLoop() {
        while (running) {
            delay(roamingIntervalMs)
            roamingCycle()
        }
    }

    /** 一轮漫游：枚举队列 → 逐队列按游标增量拉 → 回填课程信息 → 去重 → 按时间排序后发出 */
    private suspend fun roamingCycle() {
        val s = session ?: return
        val store = this.store ?: return
        try {
            val queues = ImRoaming.listQueues(cookie, s, ImRoaming.DEFAULT_MAX_QUEUES, log)
            val batch = mutableListOf<ImCheckinDetect.CheckinMessage>()
            for (q in queues) {
                store.rememberQueue(q)
                val result = ImRoaming.pollQueuePaged(s, q.queue, store.lastTimestamp(q.queue), log)
                store.markQueueTimestamp(q.queue, result.newestTimestamp)
                batch.addAll(result.messages)
            }
            for (m in ImStore.chronological(batch)) emit(m)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            log("漫游轮询异常：${e.javaClass.simpleName}")
        }
    }

    // ===================== 实时消息解析 =====================

    /** 收到一条实时消息：取 ext.attachment → 统一转成 CheckinMessage */
    private fun handleSdkMessage(msg: EMMessage) {
        try {
            val raw = readAttachmentRaw(msg) ?: return
            val att = try { JSONObject(raw) } catch (_: Exception) { return }
            val m = ImCheckinDetect.extract(att, 0L, SOURCE_PUSH) ?: return
            emit(m)
        } catch (e: Exception) {
            log("解析实时消息异常：${e.javaClass.simpleName}")
        }
    }

    /**
     * 取消息里的 attachment 原始 JSON。
     * ext 在 3.8.0 里既可能是无参方法也可能是字段，用反射取，编译期不绑定签名；
     * 反射也拿不到时再反射调用 getStringAttribute 兜底。
     */
    private fun readAttachmentRaw(msg: EMMessage): String? {
        val ext = readExtMap(msg)
        when (val v = ext?.get("attachment")) {
            is String -> if (v.isNotEmpty()) return v
            is Map<*, *> -> {
                val obj = JSONObject()
                for ((k, value) in v) {
                    if (k is String) obj.put(k, value ?: JSONObject.NULL)
                }
                return obj.toString()
            }
        }
        return try {
            val method = msg.javaClass.methods.firstOrNull {
                it.name == "getStringAttribute" && it.parameterCount == 2
            }
            (method?.invoke(msg, "attachment", null) as? String)?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    private fun readExtMap(msg: EMMessage): Map<*, *>? = try {
        val method = msg.javaClass.methods.firstOrNull { it.name == "ext" && it.parameterCount == 0 }
        (method?.invoke(msg) as? Map<*, *>) ?: run {
            val field = msg.javaClass.fields.firstOrNull { it.name == "ext" }
            field?.get(msg) as? Map<*, *>
        }
    } catch (_: Exception) {
        null
    }

    // ===================== 输出 =====================

    /** 回填课程信息 → 去重 → 落缓存 → 发给上层（同一 aid 在去重窗口内只发一次） */
    private fun emit(message: ImCheckinDetect.CheckinMessage) {
        val store = this.store
        if (store == null) {
            log("IM 缓存还没初始化，丢弃一条消息")
            return
        }
        val enriched = store.enrich(message)
        if (!store.accept(enriched)) return
        store.put(enriched)
        store.flush()
        log("发现签到：aid=${enriched.aid} atype=${enriched.atype} 课程=${enriched.courseName} 来源=${enriched.source}")
        _messages.tryEmit(enriched)
        val cb = onCheckin
        if (cb != null) {
            try {
                cb(enriched)
            } catch (e: Exception) {
                log("签到回调异常：${e.javaClass.simpleName}")
            }
        }
    }

    private fun updateState(status: ImStatus, reason: String) {
        _state.value = ImState(status, reason)
        log("IM 状态：$status（$reason）")
    }

    /** 指数退避：5s → 10s → 20s …，封顶 5 分钟 */
    private fun backoffMs(attempt: Int): Long {
        val shift = attempt.coerceIn(0, 5)
        return (BASE_BACKOFF_MS shl shift).coerceAtMost(MAX_BACKOFF_MS)
    }

    companion object {
        const val DEFAULT_TOKEN_REFRESH_MS = 20 * 60 * 1000L

        /** 漫游轮询间隔：每分钟扫一次班级群与课程单聊（与 Capacitor 版 v3.18.3 口径一致） */
        const val DEFAULT_ROAMING_INTERVAL_MS = 60 * 1000L

        /** 数据层缓存文件名（放在应用 filesDir 下） */
        const val CACHE_FILE_NAME = "im-cache.json"

        /** 实时推送消息的来源标记 */
        const val SOURCE_PUSH = "push"

        private const val CONNECT_CHECK_INTERVAL_MS = 5 * 1000L
        private const val BASE_BACKOFF_MS = 5 * 1000L
        private const val MAX_BACKOFF_MS = 5 * 60 * 1000L
        private const val IDLE_WARN_MS = 15 * 60 * 1000L
    }
}
