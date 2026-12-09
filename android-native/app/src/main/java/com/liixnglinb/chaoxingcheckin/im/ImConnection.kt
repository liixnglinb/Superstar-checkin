package com.liixnglinb.chaoxingcheckin.im

import android.content.Context
import com.hyphenate.EMCallBack
import com.hyphenate.chat.EMClient
import com.hyphenate.chat.EMMessage
import com.hyphenate.chat.EMOptions
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/**
 * 网络层：环信 Android SDK 的对接（初始化 / 登录 / 登出 / 连接状态 / 消息监听）+ 心跳与重连辅助。
 *
 * 只用仓库里已经验证能编过的 SDK 表面（与 `spike/EmSdkSpike.kt` 同一批调用）：
 * `EMOptions` 的 setAppKey / setAutoLogin / setIMServer / setRestServer / setUsingHttpsOnly、
 * `EMClient` 的 init / loginWithToken / logout / isConnected、`chatManager` 的消息监听。
 *
 * 心跳：TCP 心跳由 SDK 自己发；这里只做**活性探测**——记录最近一次收到消息与最近一次确认连上的时间，
 * 供上层判断是否需要重连。**空闲不等于掉线**，所以长时间没消息只记日志，不强制重连
 * （强制重连会在没课的时候反复重登，反而更容易被风控盯上）。
 *
 * 安全：日志只写状态、错误码与时间差，绝不输出 token、口令、Cookie。
 */
class ImConnection(private val log: (String) -> Unit = {}) {

    /** 收到实时消息（SDK 回调线程里调用；解析交给上层） */
    @Volatile
    var onMessages: ((List<EMMessage>) -> Unit)? = null

    @Volatile
    private var listenerRegistered = false

    @Volatile
    private var lastMessageAt = 0L

    @Volatile
    private var lastConnectedAt = 0L

    private val messageListener = object : EmMessageListenerAdapter() {
        override fun onMessageReceived(list: MutableList<EMMessage>?) {
            val msgs = list ?: return
            if (msgs.isEmpty()) return
            lastMessageAt = System.currentTimeMillis()
            val cb = onMessages ?: return
            try {
                cb(msgs)
            } catch (e: Exception) {
                log("实时消息回调异常：${e.javaClass.simpleName}")
            }
        }
    }

    /** 初始化环信 SDK（进程内只做一次）；失败返回 false */
    fun init(context: Context): Boolean {
        if (sdkInited) return true
        return try {
            val options = EMOptions()
            options.setAppKey(APP_KEY)
            options.setAutoLogin(false)
            options.setIMServer(IM_SERVER)
            options.setRestServer(REST_SERVER)
            options.setUsingHttpsOnly(true)
            disableGmsPush(options)
            EMClient.getInstance().setDebugMode(false)
            EMClient.getInstance().init(context.applicationContext, options)
            sdkInited = true
            log("环信 SDK 初始化完成（appKey=$APP_KEY）")
            true
        } catch (e: Exception) {
            log("环信 SDK 初始化失败：${e.javaClass.simpleName}")
            false
        }
    }

    fun isInited(): Boolean = sdkInited

    fun isConnected(): Boolean = try {
        EMClient.getInstance().isConnected()
    } catch (_: Exception) {
        false
    }

    /**
     * 用 access_token 登录长连接；超时或报错都返回 false（不抛错，由调用方决定降级为漫游轮询）。
     * 登录前先登出残留会话：SDK 在「已登录但连接已断」时直接再登录可能复用旧状态。
     */
    suspend fun login(uid: Long, token: String): Boolean {
        if (!isConnected()) {
            try {
                EMClient.getInstance().logout(true)
            } catch (_: Exception) {
                /* 没登录过就算了 */
            }
        }
        val deferred = CompletableDeferred<Boolean>()
        try {
            EMClient.getInstance().loginWithToken(uid.toString(), token, object : EMCallBack {
                override fun onSuccess() {
                    deferred.complete(true)
                }

                override fun onError(code: Int, error: String?) {
                    // 只记错误码：SDK 的错误文案不保证不含敏感内容
                    log("环信登录失败：code=$code")
                    deferred.complete(false)
                }

                override fun onProgress(progress: Int, status: String?) = Unit
            })
        } catch (e: Exception) {
            log("环信登录异常：${e.javaClass.simpleName}")
            return false
        }
        val ok = withTimeoutOrNull(LOGIN_TIMEOUT_MS) { deferred.await() } ?: false
        if (ok) {
            lastConnectedAt = System.currentTimeMillis()
            log("环信长连接登录成功（实时推送已开启）")
        } else {
            log("环信长连接登录超时或失败")
        }
        return ok
    }

    fun logout() {
        try {
            EMClient.getInstance().logout(true)
        } catch (_: Exception) {
            /* 没登录过就算了 */
        }
    }

    fun registerListener() {
        if (listenerRegistered) return
        try {
            EMClient.getInstance().chatManager().addMessageListener(messageListener)
            listenerRegistered = true
        } catch (e: Exception) {
            log("注册消息监听失败：${e.javaClass.simpleName}")
        }
    }

    fun unregisterListener() {
        if (!listenerRegistered) return
        try {
            EMClient.getInstance().chatManager().removeMessageListener(messageListener)
        } catch (_: Exception) {
            /* SDK 内部状态异常时摘监听可能抛错，忽略 */
        }
        listenerRegistered = false
    }

    /** 上层确认「现在确实连着」时调用，刷新最近连上时间 */
    fun noteConnected() {
        lastConnectedAt = System.currentTimeMillis()
    }

    /** 距上次收到消息多久（毫秒）；一次都没收到过返回 -1 */
    fun idleMs(now: Long = System.currentTimeMillis()): Long =
        if (lastMessageAt == 0L) -1L else now - lastMessageAt

    /** 距上次确认连上多久（毫秒）；一次都没连上过返回 -1 */
    fun connectedForMs(now: Long = System.currentTimeMillis()): Long =
        if (lastConnectedAt == 0L) -1L else now - lastConnectedAt

    /**
     * 关闭 GMS（Google/FCM）推送：3.8.0 的 EMOptions 上对应 setter 的确切名字本地无法核对，
     * 这里按候选名用反射逐个尝试，都不存在就跳过（只影响推送通道，不影响长连接本身）。
     */
    private fun disableGmsPush(options: EMOptions) {
        val candidates = listOf(
            "setUseGooglePush",
            "setUseFCM",
            "setUseGMSPush",
            "setUseGmsPush",
            "setEnableGMSPush",
        )
        for (name in candidates) {
            try {
                val method = options.javaClass.methods.firstOrNull {
                    it.name == name && it.parameterCount == 1 &&
                        it.parameterTypes[0] == java.lang.Boolean.TYPE
                }
                if (method != null) {
                    method.invoke(options, false)
                    log("已关闭 GMS 推送（$name）")
                    return
                }
            } catch (_: Exception) {
                /* 试下一个候选名 */
            }
        }
        log("环信 SDK 上没找到关闭 GMS 推送的开关，跳过")
    }

    companion object {
        const val APP_KEY = "cx-dev#cxstudy"
        const val IM_SERVER = "im-api-vip6-v2.easecdn.com"
        const val REST_SERVER = "a1-vip6.easecdn.com"

        const val LOGIN_TIMEOUT_MS = 15 * 1000L

        @Volatile
        private var sdkInited = false
    }
}
