package com.liixnglinb.chaoxingcheckin.im

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

/**
 * 环信 IM token：学习通用户信息 → IM 口令 → 环信 access_token。
 *
 * 流程（与 TS 侧 `src/providers/im-token.ts` 一致）：
 * ① 带 Cookie 调 `userLogin4Uname.do`，取 `msg.accountInfo.imAccount.password`；
 * ② 口令形状不固定：可能是 DES/ECB/PKCS5Padding（密钥 `SL2(M/eD`）加密的十六进制密文，
 *    也可能是服务端直接下发的原文口令（2026-12-08 真实账号实测），因此不能无条件解密——
 *    由 [resolveImPassword] 决定「解密」还是「原文透传」；
 * ③ POST 环信 token 接口 `{grant_type, username: uid, password}` → `access_token`。
 *
 * 安全：明文口令与 token 只在内存里短暂存在，绝不写日志、不写磁盘；
 * 日志只记口令形状类别、长度与来源。
 */
object ImToken {

    const val USER_INFO_URL = "https://sso.chaoxing.com/apis/login/userLogin4Uname.do"

    /** token 必须走 easemob.com 域名：同路径在 a1-vip6.easecdn.com 上返回 400 */
    const val TOKEN_URL = "https://a1-vip6.easemob.com/cx-dev/cxstudy/token"

    const val UA_PC =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"

    /** 官方 SDK 的 UA（环信 REST 侧按它识别客户端） */
    const val UA_EASEMOB = "Easemob-SDK(Android) 4.9.0.1"

    /** DES 密钥常量（与 TS 侧 IM_DES_KEY 一致，学习通 App 同款） */
    const val IM_DES_KEY = "SL2(M/eD"

    /** 懒加载：单元测试只碰纯函数时不会初始化网络客户端 */
    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    /** IM 会话：uid + 环信 access_token + 口令来源（des / raw） */
    data class ImSession(val uid: Long, val token: String, val imPasswordSource: String)

    /** 口令来源：des = DES 解密得到；raw = 服务端下发的原文 */
    data class ResolvedPassword(val password: String, val source: String)

    /** 口令形状类别：空 / 十六进制（可能是 DES 密文）/ 非十六进制（只能是原文口令） */
    enum class PasswordCategory { EMPTY, HEX, NON_HEX }

    /** 口令形状描述（只含类别与长度，绝不含口令原文） */
    data class PasswordFormat(val category: PasswordCategory, val length: Int, val bytes: Int)

    /** 换 token 的结果：成功带会话，失败带一句面向用户的原因（不含任何凭据） */
    sealed class TokenResult {
        data class Success(val session: ImSession) : TokenResult()
        data class Failure(val reason: String) : TokenResult()

        val sessionOrNull: ImSession? get() = (this as? Success)?.session
        val failureReasonOrNull: String? get() = (this as? Failure)?.reason
    }

    private class HttpResult(val code: Int, val json: JSONObject?)

    /** 判断服务端下发的 IM 口令是什么形状（纯函数）：只看形状，不解密、不返回原文 */
    fun describePasswordFormat(imPassword: String): PasswordFormat {
        val raw = imPassword.trim()
        if (raw.isEmpty()) return PasswordFormat(PasswordCategory.EMPTY, 0, 0)
        val isHex = raw.length % 2 == 0 && raw.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
        return if (isHex) {
            PasswordFormat(PasswordCategory.HEX, raw.length, raw.length / 2)
        } else {
            PasswordFormat(PasswordCategory.NON_HEX, raw.length, 0)
        }
    }

    /**
     * 得到可用于换环信 token 的口令（纯函数）。
     *
     * 规则与 TS 的 resolveImPassword 同：符合十六进制形状先试 DES 解密，解密失败或根本不是
     * 十六进制形状时回落为服务端下发的原文口令；空口令返回 null（TS 侧是抛错）。
     */
    fun resolveImPassword(imPassword: String): ResolvedPassword? {
        val format = describePasswordFormat(imPassword)
        if (format.category == PasswordCategory.EMPTY) return null
        val raw = imPassword.trim()
        if (format.category == PasswordCategory.HEX) {
            val plain = desDecrypt(raw)
            if (!plain.isNullOrEmpty()) return ResolvedPassword(plain, "des")
        }
        return ResolvedPassword(raw, "raw")
    }

    private fun desDecrypt(hex: String): String? = try {
        val key = SecretKeySpec(IM_DES_KEY.toByteArray(Charsets.US_ASCII), "DES")
        val cipher = Cipher.getInstance("DES/ECB/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, key)
        val bytes = ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        String(cipher.doFinal(bytes), Charsets.UTF_8).takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }

    /**
     * 带 Cookie 取用户信息里的 IM 口令，再向环信换 access_token。
     * @param accountCookie 学习通登录 Cookie
     * @param uid 已知的学习通 UID（接口没返回 uid 时用它兜底）
     * @param log 诊断日志回调（只记形状类别、长度与口令来源，不记口令与 token）
     */
    suspend fun fetchSession(accountCookie: String, uid: Long, log: (String) -> Unit = {}): TokenResult =
        withContext(Dispatchers.IO) {
            val info = httpGet(USER_INFO_URL) { b ->
                b.header("Cookie", accountCookie).header("User-Agent", UA_PC)
            }
            val infoJson = info.json
            if (infoJson == null) {
                return@withContext TokenResult.Failure(
                    if (info.code == 0) "学习通用户信息接口连不上（网络异常）"
                    else "学习通用户信息接口返回 HTTP ${info.code}",
                )
            }
            if (infoJson.optInt("result", 0) != 1) {
                return@withContext TokenResult.Failure("Cookie 已失效，需要重新登录账号")
            }
            val msg = infoJson.optJSONObject("msg")
            if (msg == null) {
                return@withContext TokenResult.Failure("用户信息里没有 msg 字段")
            }
            val realUid = msg.optLong("uid", uid)
            val imPassword = ImCheckinDetect.text(
                msg.optJSONObject("accountInfo")?.optJSONObject("imAccount"),
                "password",
            )
            if (imPassword.isEmpty()) {
                return@withContext TokenResult.Failure("学习通没有下发 IM 口令，重新登录一次账号即可恢复")
            }
            val resolved = resolveImPassword(imPassword)
            if (resolved == null) {
                return@withContext TokenResult.Failure("学习通没有下发 IM 口令，重新登录一次账号即可恢复")
            }
            val format = describePasswordFormat(imPassword)
            log("IM 口令形状=${format.category}，长度 ${format.length} 字符，口令来源=${resolved.source}")

            val body = JSONObject()
                .put("grant_type", "password")
                .put("username", realUid.toString())
                .put("password", resolved.password)
                .toString()
            val tokenResp = httpPost(TOKEN_URL, body, "application/json") { b ->
                b.header("User-Agent", UA_EASEMOB)
            }
            val tokenJson = tokenResp.json
            if (tokenJson == null) {
                return@withContext TokenResult.Failure(
                    when {
                        tokenResp.code == 0 -> "环信 token 接口连不上（网络异常）"
                        tokenResp.code == 400 || tokenResp.code == 401 ->
                            "环信拒绝了这个账号的 token（HTTP ${tokenResp.code}）：IM 口令可能已失效，请重新登录一次"
                        else -> "环信 token 接口返回 HTTP ${tokenResp.code}"
                    },
                )
            }
            val token = ImCheckinDetect.text(tokenJson, "access_token")
            if (token.isEmpty()) {
                return@withContext TokenResult.Failure("环信 token 接口没有返回 access_token（IM 口令可能已失效）")
            }
            log("环信 token 换取成功")
            TokenResult.Success(ImSession(realUid, token, resolved.source))
        }

    private fun httpGet(url: String, headers: (Request.Builder) -> Request.Builder): HttpResult = try {
        val req = headers(Request.Builder().url(url)).get().build()
        client.newCall(req).execute().use { resp ->
            HttpResult(resp.code, parseJson(resp.body?.string().orEmpty()))
        }
    } catch (_: Exception) {
        HttpResult(0, null)
    }

    private fun httpPost(
        url: String,
        body: String,
        contentType: String,
        headers: (Request.Builder) -> Request.Builder,
    ): HttpResult = try {
        val req = headers(Request.Builder().url(url))
            .post(body.toRequestBody(contentType.toMediaType()))
            .build()
        client.newCall(req).execute().use { resp ->
            HttpResult(resp.code, parseJson(resp.body?.string().orEmpty()))
        }
    } catch (_: Exception) {
        HttpResult(0, null)
    }

    private fun parseJson(text: String): JSONObject? =
        if (text.isEmpty()) null else try { JSONObject(text) } catch (_: Exception) { null }
}
