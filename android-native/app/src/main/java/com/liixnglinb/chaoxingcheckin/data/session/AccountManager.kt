package com.liixnglinb.chaoxingcheckin.data.session

import com.liixnglinb.chaoxingcheckin.data.net.CookieCheck
import com.liixnglinb.chaoxingcheckin.data.net.LoginApi
import com.liixnglinb.chaoxingcheckin.data.net.UserInfo
import com.liixnglinb.chaoxingcheckin.data.net.retry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.random.Random

/**
 * 账号与 Cookie 有效性、自动重登（移植自桌面端 `src/providers/account-manager.ts`）。
 *
 * 行为要点（与 TS 侧逐条对齐）：
 *  - Cookie 校验是**三态**的：请求没成功（断网 / 超时 / 风控）时不能判失效，否则会误触发密码登录，
 *    而学习通对密码登录的风控更严，反而可能把可用会话挤掉；
 *  - 配置里手填的 Cookie 优先（本来就是用来绕开登录风控的），校验失败也保留；
 *  - 重新登录最多 3 次、间隔 5 秒（指数退避 + 抖动）；
 *  - 账号列表是内存里的活列表，热添加立即生效，不用重启。
 *
 * 安全：日志只写账号名、显示名、UID 与错误类别，绝不输出密码、Cookie、IM 口令。
 */
class AccountManager(
    accounts: List<Account>,
    private val store: SessionStore,
    /** 把账号里的密码（可能是 `MOB-AES:` 密文）解成明文；解不开返回 null */
    private val resolvePassword: (Account) -> String?,
    private val log: (String) -> Unit = {},
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {

    private val accounts = mutableListOf<Account>()
    private val cookieStates = LinkedHashMap<String, CookieCheck>()
    private var refreshJob: Job? = null

    /** 刷新失败回调（看门狗 / 通知用） */
    var onRefreshFail: ((String, Throwable) -> Unit)? = null

    /** 刷新成功回调（登录恢复后刷新课程用） */
    var onRefreshSuccess: ((String) -> Unit)? = null

    init {
        this.accounts.addAll(accounts)
    }

    fun getAccounts(): List<Account> = synchronized(accounts) { accounts.toList() }

    fun hasAccount(username: String): Boolean =
        synchronized(accounts) { accounts.any { it.username == username } }

    /** 运行时热添加账号（手机端新增他人账号用）；已存在同名账号返回 false */
    fun addAccount(account: Account): Boolean = synchronized(accounts) {
        if (accounts.any { it.username == account.username }) return false
        accounts.add(account)
        true
    }

    fun getMeta(username: String): AccountMeta = AccountMeta(
        cookie = store.get(KEY_COOKIE + username).orEmpty(),
        uid = store.get(KEY_UID + username)?.toLongOrNull() ?: 0L,
        fid = store.get(KEY_FID + username)?.toLongOrNull() ?: 0L,
        name = store.get(KEY_NAME + username) ?: username,
        schoolname = store.get(KEY_SCHOOL + username).orEmpty(),
        avatar = store.get(KEY_AVATAR + username).orEmpty(),
    )

    /** 写入账号头像（取不到头像时调用方不会调本方法） */
    fun setAvatar(username: String, avatar: String) {
        store.put(KEY_AVATAR + username, avatar)
    }

    fun getCookieState(username: String): CookieCheck =
        synchronized(cookieStates) { cookieStates[username] ?: CookieCheck.UNKNOWN }

    /** 外部已完成登录后直接登记会话（省一次校验请求） */
    fun registerSession(
        username: String,
        cookie: String,
        uid: Long,
        fid: Long,
        name: String,
        schoolname: String,
    ) {
        store.put(KEY_COOKIE + username, cookie)
        store.put(KEY_UID + username, uid.toString())
        store.put(KEY_FID + username, fid.toString())
        store.put(KEY_NAME + username, name)
        store.put(KEY_SCHOOL + username, schoolname)
        synchronized(cookieStates) { cookieStates[username] = CookieCheck.VALID }
        onRefreshSuccess?.invoke(username)
    }

    /** 检查并刷新所有账号；返回失败个数（一个账号失败不阻断其它账号） */
    suspend fun checkAll(): Int {
        val list = getAccounts()
        log("开始检查 ${list.size} 个账号的 Cookie…")
        var failed = 0
        for (account in list) {
            try {
                refreshIfNeeded(account)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed++
                log("账号 ${account.username} 刷新失败：${e.javaClass.simpleName}")
                onRefreshFail?.invoke(account.username, e)
            }
        }
        return failed
    }

    /** 立即校验并刷新所有账号（定时任务或外部调用） */
    suspend fun refreshAll() {
        for (account in getAccounts()) {
            try {
                refreshIfNeeded(account)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log("账号 ${account.username} 刷新失败：${e.javaClass.simpleName}")
                onRefreshFail?.invoke(account.username, e)
            }
        }
    }

    /**
     * 启动 Cookie 定时自动刷新。
     *
     * 运行中途 Cookie 过期会导致静默签到失败，所以周期性校验并刷新（默认 6 小时一次）。
     * 首次触发延迟 0~60 秒随机，避免多个账号同时打登录接口。
     */
    fun startAutoRefresh(intervalMs: Long = DEFAULT_REFRESH_INTERVAL_MS) {
        if (refreshJob?.isActive == true) return
        refreshJob = scope.launch {
            delay(Random.nextLong(0, 60_000L))
            while (isActive) {
                try {
                    refreshAll()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log("Cookie 定时刷新出错：${e.javaClass.simpleName}")
                }
                delay(intervalMs)
            }
        }
        log("已启动 Cookie 自动刷新（间隔 ${intervalMs / 60_000} 分钟）")
    }

    fun stopAutoRefresh() {
        refreshJob?.cancel()
        refreshJob = null
    }

    /** 刷新单个账号（Cookie 失效才重新登录） */
    private suspend fun refreshIfNeeded(account: Account, force: Boolean = false) {
        val username = account.username
        val meta = getMeta(username)
        val label = meta.name.ifEmpty { username }

        if (!force && meta.cookie.isNotEmpty()) {
            val state = LoginApi.checkCookie(meta.cookie)
            synchronized(cookieStates) { cookieStates[username] = state }
            when (state) {
                CookieCheck.VALID -> {
                    log("$label 的 Cookie 仍然有效")
                    return
                }
                CookieCheck.UNKNOWN -> {
                    log("$label 的 Cookie 校验请求未成功（网络或风控），本轮不重新登录，保留现有 Cookie")
                    return
                }
                CookieCheck.INVALID -> log("$username 的 Cookie 已失效")
            }
        }

        // 优先使用配置中的 Cookie（绕过云端登录风控）
        if (!force && account.cookie.isNotEmpty()) {
            log("使用配置文件中的 Cookie（$username）")
            store.put(KEY_COOKIE + username, account.cookie)
            store.put(KEY_UID + username, account.uid.toString())
            store.put(KEY_FID + username, account.fid.toString())

            val state = LoginApi.checkCookie(account.cookie)
            synchronized(cookieStates) { cookieStates[username] = state }
            if (state == CookieCheck.UNKNOWN) {
                log("配置 Cookie 校验请求未成功（网络或风控），暂按有效继续使用")
                if (meta.cookie.isEmpty()) onRefreshSuccess?.invoke(username)
                return
            }
            if (state == CookieCheck.VALID) {
                try {
                    val info = LoginApi.getUserInfo(account.cookie, log)
                    saveUserInfo(username, info)
                    log("${info.name} 的配置 Cookie 已生效")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log("获取用户信息失败：${e.javaClass.simpleName}，使用用户名代替")
                    store.put(KEY_NAME + username, username)
                }
                if (meta.cookie.isEmpty()) onRefreshSuccess?.invoke(username)
                return
            }
            log("配置中的 Cookie 已失效，尝试重新登录…")
        }

        val password = resolvePassword(account)
            ?: throw IllegalStateException("账号 $username 的密码解不开，需要重新输入")
        val result = retry(maxAttempts = 3, delayMs = 5_000L, label = "登录 $username", log = log) {
            LoginApi.login(username, password, log)
        }
        store.put(KEY_COOKIE + username, result.cookie)
        store.put(KEY_UID + username, result.uid.toString())
        store.put(KEY_FID + username, result.fid.toString())
        synchronized(cookieStates) { cookieStates[username] = CookieCheck.VALID }

        try {
            val info = LoginApi.getUserInfo(result.cookie, log)
            saveUserInfo(username, info)
            log("${info.name} 的凭据已刷新")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            store.put(KEY_NAME + username, username)
            log("登录成功但用户信息获取失败：${e.javaClass.simpleName}")
        }
        onRefreshSuccess?.invoke(username)
    }

    private fun saveUserInfo(username: String, info: UserInfo) {
        store.put(KEY_NAME + username, info.name)
        store.put(KEY_SCHOOL + username, info.schoolname)
        if (info.avatar.isNotEmpty()) store.put(KEY_AVATAR + username, info.avatar)
    }

    companion object {
        const val KEY_COOKIE = "cookie_"
        const val KEY_UID = "uid_"
        const val KEY_FID = "fid_"
        const val KEY_NAME = "name_"
        const val KEY_SCHOOL = "schoolname_"
        const val KEY_AVATAR = "avatar_"

        const val DEFAULT_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000L
    }
}
