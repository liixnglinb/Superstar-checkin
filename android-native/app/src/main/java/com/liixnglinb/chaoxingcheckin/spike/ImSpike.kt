package com.liixnglinb.chaoxingcheckin.spike

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

/**
 * 阶段 0 验证：IM 链路（REST 部分）。
 *
 *   ① 带 Cookie 调 userLogin4Uname.do → 拿 uid 与 IM 口令（DES 密文或原文）
 *   ② POST 环信 token 接口换 access_token
 *   ③ GET joined_chatgroups 枚举班级群
 *   ④ POST messageroaming 拉漫游消息（Base64 protobuf），解出 attachment 里的签到活动
 *      · 班级群队列：groupId@conference.easemob.com
 *      · 课程单聊队列：chatid@easemob.com（chatid 取自课程列表）
 *
 * 长连接实时推送见 [EmSdkSpike]（环信 Android SDK）。日志里绝不出现口令、token、Cookie、密钥。
 */
object ImSpike {

    private const val UA_PC =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    private const val UA_EASEMOB = "Easemob-SDK(Android) 4.9.0.1"
    private const val USER_INFO = "https://sso.chaoxing.com/apis/login/userLogin4Uname.do"
    private const val TOKEN_URL = "https://a1-vip6.easemob.com/cx-dev/cxstudy/token"
    private const val COURSE_LIST = "https://mooc1-api.chaoxing.com/mycourse/backclazzdata"
    private const val IM_DES_KEY = "SL2(M/eD"
    private const val MAX_QUEUES = 3

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    data class ImSession(val uid: Long, val token: String)

    /** 口令来源：des = 解密得到；raw = 服务端下发的原文 */
    data class ResolvedPassword(val password: String, val source: String)

    /** 与 TS 的 resolveImPassword 同规则：十六进制形状先试 DES，失败或非 hex 就用原文 */
    fun resolveImPassword(raw: String): ResolvedPassword {
        val s = raw.trim()
        val isHex = s.isNotEmpty() && s.length % 2 == 0 && s.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }
        if (isHex) {
            val plain = desDecrypt(s)
            if (!plain.isNullOrEmpty()) return ResolvedPassword(plain, "des")
        }
        return ResolvedPassword(s, "raw")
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

    /** 与 TS 的 isImCheckinActivity 同规则 */
    fun isCheckinActivity(att: JSONObject): Boolean {
        val atype = att.optInt("atype", -1)
        if (atype == 2 || atype == 74) return true
        if (atype == 0) {
            val pc = att.optString("pcUrl", "").lowercase()
            val url = att.optString("url", "").lowercase()
            val logo = att.optString("logo", "").lowercase()
            val title = att.optString("title", "")
            return pc.contains("sign") || url.contains("sign") || logo.contains("qd3.png") || title.contains("签到")
        }
        return false
    }

    /** ① + ②：拿 uid 与环信 access_token；失败返回 null（原因写进日志） */
    suspend fun fetchSession(account: LegacyData.Account, log: (String) -> Unit): ImSession? =
        withContext(Dispatchers.IO) {
            try {
                log("① 取用户信息（带旧版 Cookie）")
                val info = getJson(USER_INFO) { b -> b.header("Cookie", account.cookie).header("User-Agent", UA_PC) }
                    ?: run { log("用户信息接口没返回"); return@withContext null }
                if (info.optInt("result", 0) != 1) {
                    log("Cookie 已失效（result=${info.optInt("result", 0)}），需要重新登录")
                    return@withContext null
                }
                val msg = info.optJSONObject("msg") ?: run { log("用户信息里没有 msg"); return@withContext null }
                val uid = msg.optLong("uid", account.uid)
                val imPassword = msg.optJSONObject("accountInfo")
                    ?.optJSONObject("imAccount")?.optString("password", "").orEmpty()
                log("uid=$uid，IM 口令长度=${imPassword.length}")
                if (imPassword.isEmpty()) {
                    log("没有下发 IM 口令，链路到此为止")
                    return@withContext null
                }

                log("② 换环信 access_token")
                val resolved = resolveImPassword(imPassword)
                log("口令来源=${resolved.source}")
                val tokenBody = JSONObject()
                    .put("grant_type", "password")
                    .put("username", uid.toString())
                    .put("password", resolved.password)
                    .toString()
                val tokenResp = postJson(TOKEN_URL, tokenBody, "application/json") { b ->
                    b.header("User-Agent", UA_EASEMOB)
                } ?: run { log("token 接口没返回"); return@withContext null }
                val token = tokenResp.optString("access_token", "")
                if (token.isEmpty()) {
                    log("token 接口没给 access_token")
                    return@withContext null
                }
                log("token 换取成功")
                ImSession(uid, token)
            } catch (e: Exception) {
                log("取 token 异常：${e.javaClass.simpleName} ${e.message ?: ""}")
                null
            }
        }

    /** ③ + ④：枚举班级群并拉漫游消息 */
    suspend fun pollGroups(session: ImSession, log: (String) -> Unit) = withContext(Dispatchers.IO) {
        try {
            log("③ 枚举已加入的群")
            val url =
                "https://a1-vip6.easemob.com/cx-dev/cxstudy/users/${session.uid}/joined_chatgroups?detail=true&version=v3&pagenum=1&pagesize=200"
            val resp = getJson(url) { b ->
                b.header("Authorization", "Bearer ${session.token}").header("User-Agent", UA_EASEMOB)
            } ?: run { log("群枚举接口没返回"); return@withContext }
            val groups = pickArray(resp)
            log("群数量=${groups.length()}")
            if (groups.length() == 0) {
                log("这个账号没有加入任何群")
                return@withContext
            }
            var checked = 0
            for (i in 0 until groups.length()) {
                if (checked >= MAX_QUEUES) break
                val g = groups.optJSONObject(i) ?: continue
                val groupId = g.optString("id", g.optString("groupId", ""))
                if (groupId.isEmpty()) continue
                checked++
                log("④ 拉群「${g.optString("name", groupId)}」的漫游消息")
                pollQueue(session, "$groupId@conference.easemob.com", log)
            }
        } catch (e: Exception) {
            log("群漫游异常：${e.javaClass.simpleName} ${e.message ?: ""}")
        }
    }

    /** 课程单聊：课程列表里每门课的 chatid 当队列拉漫游（课程签到消息走这里） */
    suspend fun pollCourseChats(account: LegacyData.Account, session: ImSession, log: (String) -> Unit) =
        withContext(Dispatchers.IO) {
            try {
                log("⑤ 取课程列表，找课程聊天 chatid")
                val resp = getJson("$COURSE_LIST?view=json&rss=1&pageIndex=1&pageSize=100") { b ->
                    b.header("Cookie", account.cookie).header("User-Agent", UA_PC)
                } ?: run { log("课程列表接口没返回"); return@withContext }
                if (resp.optInt("result", 0) != 1) {
                    log("课程列表失败（result=${resp.optInt("result", 0)}）")
                    return@withContext
                }
                val channels = resp.optJSONArray("channelList") ?: JSONArray()
                var checked = 0
                for (i in 0 until channels.length()) {
                    if (checked >= MAX_QUEUES) break
                    val content = channels.optJSONObject(i)?.optJSONObject("content") ?: continue
                    val data = content.optJSONObject("course")?.optJSONArray("data")?.optJSONObject(0) ?: continue
                    val name = data.optString("name", data.optString("courseName", "未知课程"))
                    val chatId = firstNonEmpty(
                        content.optString("chatid", ""),
                        content.optString("chatId", ""),
                        content.optString("chat_id", ""),
                        content.optJSONObject("clazz")?.optString("chatid", "").orEmpty(),
                        data.optJSONObject("clazz")?.optString("chatid", "").orEmpty(),
                        data.optString("chatid", ""),
                        data.optString("chatId", ""),
                    )
                    if (chatId.isEmpty()) {
                        log("课程「$name」没有 chatid，跳过")
                        continue
                    }
                    checked++
                    log("⑥ 拉课程「$name」的漫游消息（队列 $chatId@easemob.com）")
                    pollQueue(session, "$chatId@easemob.com", log)
                }
                if (checked == 0) log("没有找到带 chatid 的课程")
            } catch (e: Exception) {
                log("课程漫游异常：${e.javaClass.simpleName} ${e.message ?: ""}")
            }
        }

    private fun pollQueue(session: ImSession, queue: String, log: (String) -> Unit) {
        val body = JSONObject().put("end", "-1").put("queue", queue).put("start", "-1").toString()
        val resp = postJson(
            "https://a1-vip6.easecdn.com/cx-dev/cxstudy/users/${session.uid}/messageroaming",
            body,
            "text/plain;charset=UTF-8",
        ) { b ->
            b.header("Authorization", "Bearer ${session.token}").header("User-Agent", UA_EASEMOB)
        }
        if (resp == null) {
            log("漫游接口没返回")
            return
        }
        val msgs = resp.optJSONObject("data")?.optJSONArray("msgs") ?: pickArray(resp)
        log("漫游消息条数=${msgs.length()}")
        var decoded = 0
        var activities = 0
        for (j in 0 until msgs.length()) {
            val item = msgs.optJSONObject(j) ?: continue
            val b64 = pickRoamingMsg(item)
            if (b64.isEmpty()) continue
            val pair = Proto.decodeRoamingMessage(b64) ?: continue
            decoded++
            val attachmentJson = Proto.extString(pair.second, "attachment") ?: continue
            val att = try { JSONObject(attachmentJson) } catch (_: Exception) { continue }
            if (att.optInt("attachmentType", -1) != 15) continue
            val course = att.optJSONObject("att_chat_course") ?: att.optJSONObject("att_chat_group")
            if (course == null) {
                log("附件键=${att.keys().asSequence().toList().joinToString(",")}（没有课程/群附件）")
                continue
            }
            val aid = course.optString("aid", "")
            if (aid.isEmpty() || aid == "0") continue
            if (!isCheckinActivity(course)) continue
            activities++
            val info = course.optJSONObject("courseInfo")
            log(
                "发现签到：aid=$aid atype=${course.optInt("atype", -1)} " +
                    "课程=${info?.optString("coursename", "") ?: ""} 标题=${course.optString("title", "")}",
            )
        }
        log("解出消息=$decoded，其中签到活动=$activities")
    }

    private fun firstNonEmpty(vararg values: String): String = values.firstOrNull { it.isNotEmpty() }.orEmpty()

    private fun pickArray(data: JSONObject): JSONArray {
        if (data.optJSONArray("data") != null) return data.getJSONArray("data")
        for (k in listOf("entities", "groups", "chatgroups", "list", "result")) {
            data.optJSONArray(k)?.let { return it }
        }
        return JSONArray()
    }

    private fun pickRoamingMsg(item: JSONObject): String {
        for (k in listOf("msg", "message", "body", "payload", "content")) {
            val v = item.optString(k, "")
            if (v.isNotEmpty()) return v
        }
        return ""
    }

    private fun getJson(url: String, extra: (Request.Builder) -> Request.Builder): JSONObject? = try {
        val req = extra(Request.Builder().url(url)).get().build()
        client.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful || text.isEmpty()) null else JSONObject(text)
        }
    } catch (_: Exception) {
        null
    }

    private fun postJson(
        url: String,
        body: String,
        contentType: String,
        extra: (Request.Builder) -> Request.Builder,
    ): JSONObject? = try {
        val req = extra(Request.Builder().url(url))
            .post(body.toRequestBody(contentType.toMediaType()))
            .build()
        client.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful || text.isEmpty()) null else JSONObject(text)
        }
    } catch (_: Exception) {
        null
    }
}
