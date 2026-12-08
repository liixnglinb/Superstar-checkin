package com.liixnglinb.chaoxingcheckin.spike

import android.content.Context
import com.hyphenate.EMCallBack
import com.hyphenate.EMMessageListener
import com.hyphenate.chat.EMClient
import com.hyphenate.chat.EMGroupReadAck
import com.hyphenate.chat.EMMessage
import com.hyphenate.chat.EMOptions
import org.json.JSONObject

/**
 * 阶段 0 验证：环信 Android SDK 长连接（实时推送）。
 *
 * 课程发的签到靠这条通道「第一时间」收到；班级群消息走 [ImSpike] 的漫游轮询兜底。
 * SDK 版本 3.8.0（官方仓库域名已不可用，走阿里云镜像）。
 *
 * 首次连接用 SDK 默认的服务器解析；若 8 秒内没连上，再按学习通 Web SDK 用的
 * vip6 地址（im-api-vip6-v2.easecdn.com / a1-vip6.easecdn.com）重试一次，
 * 一次运行就能确定「默认解析」和「指定地址」哪种可行。
 */
object EmSdkSpike {

    private const val APP_KEY = "cx-dev#cxstudy"
    private const val IM_SERVER = "im-api-vip6-v2.easecdn.com"
    private const val REST_SERVER = "a1-vip6.easecdn.com"

    private var inited = false
    private var log: (String) -> Unit = {}

    private val listener = object : EMMessageListener {
        override fun onMessageReceived(list: MutableList<EMMessage>?) {
            list?.forEach { dump(it) }
        }

        override fun onCmdMessageReceived(list: MutableList<EMMessage>?) = Unit
        override fun onMessageRead(list: MutableList<EMMessage>?) = Unit
        override fun onMessageDelivered(list: MutableList<EMMessage>?) = Unit
        override fun onMessageChanged(message: EMMessage?, change: Any?) = Unit
        override fun onGroupMessageRead(list: MutableList<EMGroupReadAck>?) = Unit
        override fun onMessageRecalled(list: MutableList<EMMessage>?) = Unit
        override fun onReadAckForGroupMessageUpdated(list: MutableList<EMGroupReadAck>?) = Unit
    }

    fun init(context: Context, logger: (String) -> Unit) {
        log = logger
        if (inited) return
        try {
            val options = EMOptions()
            options.setAppKey(APP_KEY)
            options.setAutoLogin(false)
            EMClient.getInstance().setDebugMode(false)
            EMClient.getInstance().init(context.applicationContext, options)
            EMClient.getInstance().chatManager().addMessageListener(listener)
            inited = true
            log("环信 SDK 初始化完成（appKey=$APP_KEY，默认服务器解析）")
        } catch (e: Exception) {
            log("环信 SDK 初始化失败：${e.javaClass.simpleName} ${e.message ?: ""}")
        }
    }

    /** 用 access_token 登录长连接；默认解析连不上时自动换 vip6 地址再试一次 */
    fun login(context: Context, uid: Long, token: String, logger: (String) -> Unit) {
        log = logger
        if (!inited) init(context, logger)
        doLogin(uid, token)
        Thread {
            try {
                Thread.sleep(8000)
                val connected = try { EMClient.getInstance().isConnected } catch (_: Exception) { false }
                log("8 秒后连接状态=${if (connected) "已连接" else "未连接"}")
                if (!connected) retryWithExplicitServers(context, uid, token)
            } catch (_: Exception) {
                /* 验证包，不因线程异常崩掉 */
            }
        }.start()
    }

    private fun doLogin(uid: Long, token: String) {
        try {
            EMClient.getInstance().loginWithToken(uid.toString(), token, object : EMCallBack {
                override fun onSuccess() {
                    log("环信长连接登录成功（实时推送已开启）")
                }

                override fun onError(code: Int, error: String?) {
                    log("环信登录失败：code=$code ${error ?: ""}")
                }

                override fun onProgress(progress: Int, status: String?) = Unit
            })
        } catch (e: Exception) {
            log("环信登录异常：${e.javaClass.simpleName} ${e.message ?: ""}")
        }
    }

    private fun retryWithExplicitServers(context: Context, uid: Long, token: String) {
        try {
            log("默认解析没连上，改用 vip6 地址重试")
            try { EMClient.getInstance().logout(true) } catch (_: Exception) { /* 没登录过就算了 */ }
            val options = EMOptions()
            options.setAppKey(APP_KEY)
            options.setAutoLogin(false)
            options.setIMServer(IM_SERVER)
            options.setRestServer(REST_SERVER)
            options.setUsingHttpsOnly(true)
            EMClient.getInstance().init(context.applicationContext, options)
            EMClient.getInstance().chatManager().removeMessageListener(listener)
            EMClient.getInstance().chatManager().addMessageListener(listener)
            doLogin(uid, token)
            Thread {
                try {
                    Thread.sleep(8000)
                    val connected = try { EMClient.getInstance().isConnected } catch (_: Exception) { false }
                    log("vip6 重试后连接状态=${if (connected) "已连接" else "未连接"}")
                } catch (_: Exception) {
                    /* 忽略 */
                }
            }.start()
        } catch (e: Exception) {
            log("vip6 重试异常：${e.javaClass.simpleName} ${e.message ?: ""}")
        }
    }

    /** 收到一条实时消息：只打安全字段（from/to/会话类型/ext 键名/签到活动），不打正文与凭据 */
    private fun dump(msg: EMMessage) {
        try {
            val ext: Map<*, *>? = try { msg.ext } catch (_: Exception) { null }
            val keys = ext?.keys?.joinToString(",") ?: "（取不到 ext）"
            log("收到消息 from=${msg.from} to=${msg.to} 会话类型=${msg.chatType} ext键=[$keys]")
            val raw: String? = when (val v = ext?.get("attachment")) {
                is String -> v
                is Map<*, *> -> JSONObject(v).toString()
                else -> try { msg.getStringAttribute("attachment", null) } catch (_: Exception) { null }
            }
            if (raw.isNullOrEmpty()) return
            val att = JSONObject(raw)
            if (att.optInt("attachmentType", -1) != 15) return
            val course = att.optJSONObject("att_chat_course") ?: att.optJSONObject("att_chat_group") ?: return
            val info = course.optJSONObject("courseInfo")
            log(
                "★ 实时签到消息：aid=${course.optString("aid", "")} atype=${course.optInt("atype", -1)} " +
                    "课程=${info?.optString("coursename", "") ?: ""} " +
                    "是否签到=${ImSpike.isCheckinActivity(course)}",
            )
        } catch (e: Exception) {
            log("解析实时消息异常：${e.javaClass.simpleName}")
        }
    }
}
