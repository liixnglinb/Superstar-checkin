package com.liixnglinb.chaoxingcheckin.data.net

import org.json.JSONArray
import org.json.JSONObject

/** Cookie 三态校验结果 */
enum class CookieCheck {
    /** 确认有效 */
    VALID,

    /** 确认失效（可以重新登录） */
    INVALID,

    /** 校验请求本身没成功（断网 / 超时 / 被风控挡下）：不能判失效，否则会误触发密码登录 */
    UNKNOWN,
}

/** 登录结果：mobilelearn 域的 Cookie 串 + uid + fid */
data class LoginResult(val cookie: String, val uid: Long, val fid: Long)

/** 用户信息 */
data class UserInfo(
    val uid: Long,
    val name: String,
    val schoolname: String,
    val phone: String,
    /** 学习通下发的 IM 加密口令：只在内存里用，绝不写日志 / 磁盘 */
    val imEncryptedPassword: String,
    val avatar: String,
)

/**
 * 登录、用户信息与 Cookie 校验（移植自桌面端 `src/core/login.ts`）。
 *
 * 解析部分都是纯函数（`parseUserInfo` / `extractImEncryptedPassword` / `extractAvatarUrl`），可单元测试。
 * 安全：日志只写账号名、UID、字段名与错误类别，绝不输出密码、Cookie、IM 口令。
 */
object LoginApi {

    /** 登录学习通，返回 Cookie 串 + uid + fid；失败抛异常（消息可读、不含凭据） */
    suspend fun login(username: String, password: String, log: (String) -> Unit = {}): LoginResult {
        val jar = SimpleCookieJar()
        log("正在登录 $username…")
        val resp = Http.postForm(
            NetConstants.LOGIN_URL,
            mapOf("uname" to username, "code" to password),
            mapOf("User-Agent" to NetConstants.PC_AGENT),
            Http.client(jar),
        )
        if (resp.code == 0) throw IllegalStateException("登录请求连不上（网络异常）")
        val data = Json.parseObject(resp.body)
            ?: throw IllegalStateException("登录接口返回的不是 JSON（HTTP ${resp.code}）")
        if (!Json.truthy(data, "status")) {
            val mes = Json.text(data, "mes").ifEmpty { "未知原因" }
            throw IllegalStateException("登录失败：$mes")
        }
        val uid = jar.cookieValue("UID")?.toLongOrNull()
            ?: throw IllegalStateException("登录成功但没拿到 UID Cookie")
        val fid = jar.cookieValue("fid")?.toLongOrNull() ?: 0L
        val cookie = jar.cookieHeaderFor(NetConstants.COOKIE_DOMAIN)
        if (cookie.isEmpty()) {
            throw IllegalStateException("登录成功但没拿到 ${NetConstants.COOKIE_DOMAIN} 的 Cookie")
        }
        log("登录成功，UID=$uid")
        return LoginResult(cookie, uid, fid)
    }

    /** 取用户信息；`result` 不为 1 抛异常 */
    suspend fun getUserInfo(cookie: String, log: (String) -> Unit = {}): UserInfo {
        val resp = Http.get(
            NetConstants.USER_INFO_URL,
            mapOf("Cookie" to cookie, "User-Agent" to NetConstants.PC_AGENT),
        )
        if (resp.code == 0) throw IllegalStateException("用户信息接口连不上（网络异常）")
        val data = Json.parseObject(resp.body)
            ?: throw IllegalStateException("用户信息接口返回的不是 JSON（HTTP ${resp.code}）")
        if (Json.text(data, "result") != "1") {
            throw IllegalStateException("获取用户信息失败：result=${Json.text(data, "result")}")
        }
        val msg = data.optJSONObject("msg")
            ?: throw IllegalStateException("用户信息里没有 msg 字段")
        // 只记字段名（不含任何值），方便下次定位真实字段
        log("用户信息字段：${msg.keys().asSequence().toList().joinToString(",")}")
        return parseUserInfo(msg)
    }

    /** 三态 Cookie 校验：请求没成功一律 UNKNOWN，不能判失效（误判会触发密码登录，风控更严） */
    suspend fun checkCookie(cookie: String): CookieCheck {
        val resp = Http.get(
            NetConstants.USER_INFO_URL,
            mapOf("Cookie" to cookie, "User-Agent" to NetConstants.PC_AGENT),
        )
        if (resp.code == 0) return CookieCheck.UNKNOWN
        val data = Json.parseObject(resp.body) ?: return CookieCheck.UNKNOWN
        if (!data.has("result")) return CookieCheck.UNKNOWN
        return if (Json.text(data, "result") == "1") CookieCheck.VALID else CookieCheck.INVALID
    }

    /** 从 `userLogin4Uname.do` 的 msg 里解析用户信息（纯函数） */
    fun parseUserInfo(msg: JSONObject): UserInfo = UserInfo(
        uid = Json.pickLong(msg, "uid"),
        name = Json.text(msg, "name"),
        schoolname = Json.text(msg, "schoolname"),
        phone = Json.text(msg, "phone"),
        imEncryptedPassword = extractImEncryptedPassword(msg),
        avatar = extractAvatarUrl(msg),
    )

    /** 学习通下发的 IM 加密口令：`msg.accountInfo.imAccount.password`；缺失返回空串 */
    fun extractImEncryptedPassword(msg: JSONObject?): String {
        val imAccount = msg?.optJSONObject("accountInfo")?.optJSONObject("imAccount") ?: return ""
        return Json.text(imAccount, "password")
    }

    /**
     * 头像地址（纯函数）。
     *
     * 2026-12-08 抓包实测：头像字段就是 `msg.pic`（公开直链、无需 Cookie），先按实测字段取；
     * 取不到再「深扫」最多 4 层——先认头像类键名（avatar/head/face/portrait/userpic/photo），
     * 再退化到图片类键名（pic/img/image/logo/icon/thumb）。只认 http(s) 与协议相对地址。
     */
    fun extractAvatarUrl(msg: JSONObject?): String {
        if (msg == null) return ""
        val direct = Json.normalizeUrl(Json.text(msg, "pic"))
        if (direct.isNotEmpty()) return direct
        val strong = scanForUrl(msg, 0, mutableSetOf(), true)
        if (strong.isNotEmpty()) return strong
        return scanForUrl(msg, 0, mutableSetOf(), false)
    }

    private fun scanForUrl(node: Any?, depth: Int, seen: MutableSet<Any>, strong: Boolean): String {
        if (depth > 4 || node == null) return ""
        val re = if (strong) AVATAR_STRONG_RE else AVATAR_WEAK_RE
        when (node) {
            is JSONObject -> {
                if (!seen.add(node)) return ""
                val keys = node.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = node.opt(k)
                    if (v is String && re.containsMatchIn(k)) {
                        val url = Json.normalizeUrl(v)
                        if (url.isNotEmpty()) return url
                    }
                }
                val again = node.keys()
                while (again.hasNext()) {
                    val hit = scanForUrl(node.opt(again.next()), depth + 1, seen, strong)
                    if (hit.isNotEmpty()) return hit
                }
            }
            is JSONArray -> {
                if (!seen.add(node)) return ""
                for (i in 0 until node.length()) {
                    val hit = scanForUrl(node.opt(i), depth + 1, seen, strong)
                    if (hit.isNotEmpty()) return hit
                }
            }
        }
        return ""
    }

    private val AVATAR_STRONG_RE = Regex("avatar|head|face|portrait|userpic|photo", RegexOption.IGNORE_CASE)
    private val AVATAR_WEAK_RE = Regex("pic|img|image|logo|icon|thumb", RegexOption.IGNORE_CASE)
}
