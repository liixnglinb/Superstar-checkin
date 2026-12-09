package com.liixnglinb.chaoxingcheckin.im

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * 环信漫游消息（REST 兜底链路）：枚举已加入的群 → 按队列拉漫游 → 解析出签到活动。
 *
 * 2026-12-08 抓包实测结论（与 TS 侧 `src/providers/im-groups.ts` 一致）：
 *  - 鉴权 `Authorization: Bearer <token>` + UA `Easemob-SDK(Android) 4.9.0.1`；
 *  - 漫游消息是 **POST + JSON 体** `{end, queue, start}`，Content-Type 用 `text/plain`，
 *    消息数组在 `data.msgs[]`；`joined_chatgroups` 的数组键是 `data`；
 *  - 签到附件只有 `att_chat_course`（带 `att_chat_group` 的消息按同形状兜底解析）。
 *
 * 网络层行为：
 *  - 失败重试：网络异常 / 429 / 5xx 退避重试，400 / 401 这类鉴权失败不重试（重试也没用）；
 *  - 分页与增量：给了游标（`sinceTimestamp`）就只拉游标之后的消息，并按 `end` 往更早翻页直到翻到游标；
 *    `start` / `end` 的服务端语义未实测，增量拿不到结果时退回一次全量（-1 / -1），不因语义不符而漏消息。
 *
 * 安全：日志只写队列名、条数与附件里的 aid / atype，绝不写消息正文、token、Cookie。
 */
object ImRoaming {

    const val UA_PC = ImToken.UA_PC
    const val UA_EASEMOB = ImToken.UA_EASEMOB

    /** 单轮最多拉几个队列（防止一个账号进了几十个群时把一轮轮询拖得太长） */
    const val DEFAULT_MAX_QUEUES = 20

    /** 增量翻页上限（页）；到上限就停，下一轮从新游标继续 */
    const val MAX_PAGES = 5

    /** 队列类型：group = 班级群，chat = 课程单聊 */
    const val KIND_GROUP = "group"
    const val KIND_CHAT = "chat"

    private const val COURSE_LIST_URL =
        "https://mooc1-api.chaoxing.com/mycourse/backclazzdata?view=json&rss=1&pageIndex=1&pageSize=100"

    private const val DEFAULT_RETRIES = 2
    private const val BASE_RETRY_MS = 800L
    private const val MAX_RETRY_MS = 4000L

    /** 已加入的群（只留群 ID、群名与群描述里的课程 / 班级 ID；群名缺失时用群描述里的课程名兜底） */
    data class ImGroup(
        val groupId: String,
        val name: String,
        val courseId: String = "",
        val classId: String = "",
    )

    /** 一个漫游队列 + 它对应的课程信息（数据层用它建「队列 → 课程」映射） */
    data class ImQueue(
        val queue: String,
        val kind: String,
        val name: String,
        val courseId: String = "",
        val classId: String = "",
    )

    /** 一个队列一轮漫游的结果：签到消息 + 这一轮见过的最新消息时间戳（给数据层推进游标用） */
    data class QueuePollResult(
        val messages: List<ImCheckinDetect.CheckinMessage>,
        val newestTimestamp: Long,
    )

    private class HttpResult(val code: Int, val json: JSONObject?)

    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    /** 班级群队列：群 ID + conference 域 */
    fun groupQueue(groupId: String): String = "$groupId@conference.easemob.com"

    /** 课程单聊队列：课程聊天 chatid + easemob 域 */
    fun chatQueue(chatId: String): String = "$chatId@easemob.com"

    /** 枚举当前账号已加入的群 */
    suspend fun listJoinedGroups(
        session: ImToken.ImSession,
        log: (String) -> Unit = {},
    ): List<ImGroup> = withContext(Dispatchers.IO) {
        val url = "https://a1-vip6.easemob.com/cx-dev/cxstudy/users/${session.uid}" +
            "/joined_chatgroups?detail=true&version=v3&pagenum=1&pagesize=200"
        val resp = httpGet(url) { b ->
            b.header("Authorization", "Bearer ${session.token}").header("User-Agent", UA_EASEMOB)
        }
        val json = resp.json
        if (json == null) {
            log(if (resp.code == 0) "群枚举接口连不上（网络异常）" else "群枚举接口返回 HTTP ${resp.code}")
            return@withContext emptyList<ImGroup>()
        }
        val arr = pickArray(json)
        val out = mutableListOf<ImGroup>()
        for (i in 0 until arr.length()) {
            val g = arr.optJSONObject(i) ?: continue
            val groupId = ImCheckinDetect.pickText(g, "id", "groupId", "groupid")
            if (groupId.isEmpty()) continue
            val info = groupCourseInfo(g)
            val name = ImCheckinDetect.pickText(g, "name")
                .ifEmpty { info.courseName }
                .ifEmpty { groupId }
            out.add(ImGroup(groupId, name, info.courseId, info.classId))
        }
        log("已加入的群数量=${out.size}")
        out
    }

    /** 拉一个队列的漫游消息并解析出签到活动（不带游标：拉服务端默认的最新一批） */
    suspend fun pollQueue(
        session: ImToken.ImSession,
        queue: String,
        log: (String) -> Unit = {},
    ): List<ImCheckinDetect.CheckinMessage> = pollQueuePaged(session, queue, 0L, log).messages

    /**
     * 拉一个队列的漫游消息并解析出签到活动（带游标与翻页）。
     *
     * @param sinceTimestamp 只拉这个时间点之后的消息（0 = 没有游标，拉服务端默认的最新一批）。
     *                       给了游标时会按 `end` 继续往更早翻页，直到翻到游标、翻不动或到 [MAX_PAGES]。
     *
     * `start` / `end` 的服务端语义未实测：增量请求拿不到结果（失败或空批）时退回一次全量（-1 / -1），
     * 保证不会因为语义不符而漏消息。
     */
    suspend fun pollQueuePaged(
        session: ImToken.ImSession,
        queue: String,
        sinceTimestamp: Long = 0L,
        log: (String) -> Unit = {},
    ): QueuePollResult = withContext(Dispatchers.IO) {
        val url = "https://a1-vip6.easecdn.com/cx-dev/cxstudy/users/${session.uid}/messageroaming"
        val out = mutableListOf<ImCheckinDetect.CheckinMessage>()
        var incremental = sinceTimestamp > 0
        var start = if (incremental) sinceTimestamp.toString() else "-1"
        var end = "-1"
        var newest = 0L
        var oldestSeen = 0L
        var pages = 0
        var total = 0
        var decoded = 0
        var fullFallbackUsed = false

        while (true) {
            val body = JSONObject().put("end", end).put("queue", queue).put("start", start).toString()
            val resp = httpPost(url, body, "text/plain;charset=UTF-8") { b ->
                b.header("Authorization", "Bearer ${session.token}").header("User-Agent", UA_EASEMOB)
            }
            val json = resp.json
            if (json == null) {
                if (incremental && !fullFallbackUsed) {
                    fullFallbackUsed = true
                    incremental = false
                    start = "-1"
                    end = "-1"
                    log("队列 $queue：增量漫游没拿到结果（HTTP ${resp.code}），退回全量拉一次")
                    continue
                }
                log(if (resp.code == 0) "漫游接口连不上（队列 $queue）" else "漫游接口返回 HTTP ${resp.code}（队列 $queue）")
                break
            }
            val msgs = collectRoamingItems(json)
            if (msgs.length() == 0) {
                if (pages == 0 && incremental && !fullFallbackUsed) {
                    fullFallbackUsed = true
                    incremental = false
                    start = "-1"
                    end = "-1"
                    log("队列 $queue：增量漫游返回空批，退回全量拉一次")
                    continue
                }
                break
            }

            total += msgs.length()
            var pageOldest = 0L
            for (i in 0 until msgs.length()) {
                val item = msgs.optJSONObject(i) ?: continue
                val b64 = pickRoamingMsg(item)
                if (b64.isEmpty()) continue
                val pair = ImProto.decodeRoamingMessage(b64) ?: continue
                decoded++
                val ts = pair.first.timestamp
                if (ts > 0) {
                    if (ts > newest) newest = ts
                    if (pageOldest == 0L || ts < pageOldest) pageOldest = ts
                }
                val attachmentJson = ImProto.extString(pair.second, "attachment") ?: continue
                val att = try { JSONObject(attachmentJson) } catch (_: Exception) { continue }
                val msg = ImCheckinDetect.extract(att, ts, queue) ?: continue
                out.add(msg)
            }

            val prevOldest = oldestSeen
            if (pageOldest > 0) oldestSeen = pageOldest
            pages++
            if (!incremental) break // 没有游标：只要服务端给的最新一批
            if (pages >= MAX_PAGES) break // 页数上限，别把一轮轮询拖太久
            if (pageOldest == 0L) break // 这批解不出时间戳，没法继续翻
            if (pageOldest <= sinceTimestamp) break // 已经翻到游标
            if (prevOldest != 0L && pageOldest >= prevOldest) break // 服务端没给更早的消息
            end = (pageOldest - 1).toString()
        }

        log("队列 $queue：漫游消息 $total 条（$pages 页），解出 $decoded 条，其中签到 ${out.size} 条")
        QueuePollResult(out, newest)
    }

    /** 班级群队列列表：群 ID → 队列名 + 群名 + 群描述里的课程 / 班级 ID */
    suspend fun listGroupQueues(
        session: ImToken.ImSession,
        maxQueues: Int = DEFAULT_MAX_QUEUES,
        log: (String) -> Unit = {},
    ): List<ImQueue> = withContext(Dispatchers.IO) {
        listJoinedGroups(session, log).take(maxQueues).map { g ->
            ImQueue(groupQueue(g.groupId), KIND_GROUP, g.name, g.courseId, g.classId)
        }
    }

    /** 课程单聊队列列表：课程列表里每门课的 chatid 当队列（课程签到消息走这里） */
    suspend fun listCourseChatQueues(
        accountCookie: String,
        session: ImToken.ImSession,
        maxQueues: Int = DEFAULT_MAX_QUEUES,
        log: (String) -> Unit = {},
    ): List<ImQueue> = withContext(Dispatchers.IO) {
        val resp = httpGet(COURSE_LIST_URL) { b ->
            b.header("Cookie", accountCookie).header("User-Agent", UA_PC)
        }
        val json = resp.json
        if (json == null) {
            log(if (resp.code == 0) "课程列表接口连不上（网络异常）" else "课程列表接口返回 HTTP ${resp.code}")
            return@withContext emptyList<ImQueue>()
        }
        if (json.optInt("result", 0) != 1) {
            log("课程列表失败（result=${json.optInt("result", 0)}）")
            return@withContext emptyList<ImQueue>()
        }
        val channels = json.optJSONArray("channelList") ?: JSONArray()
        val out = mutableListOf<ImQueue>()
        for (i in 0 until channels.length()) {
            if (out.size >= maxQueues) break
            val channel = channels.optJSONObject(i) ?: continue
            val content = channel.optJSONObject("content") ?: continue
            val data = content.optJSONObject("course")?.optJSONArray("data")?.optJSONObject(0) ?: continue
            val name = ImCheckinDetect.pickText(data, "name", "courseName").ifEmpty { "未知课程" }
            val chatId = ImCheckinDetect.pickText(content, "chatid", "chatId", "chat_id")
                .ifEmpty { ImCheckinDetect.pickText(content.optJSONObject("clazz"), "chatid", "chatId") }
                .ifEmpty { ImCheckinDetect.pickText(data.optJSONObject("clazz"), "chatid", "chatId") }
                .ifEmpty { ImCheckinDetect.pickText(data, "chatid", "chatId", "chat_id") }
            if (chatId.isEmpty()) {
                log("课程「$name」没有 chatid，跳过")
                continue
            }
            // 口径与 TS 侧 getCourseList 一致：classId 必须取 channel.content.id（= channel.key），
            // 取成课程 ID 会被活动接口判成「非本班学生」
            val courseId = ImCheckinDetect.pickText(data, "courseId", "id")
                .ifEmpty { ImCheckinDetect.text(channel, "key") }
            val classId = ImCheckinDetect.pickText(content, "id")
                .ifEmpty { ImCheckinDetect.text(channel, "key") }
                .ifEmpty { ImCheckinDetect.text(data, "classId") }
            out.add(ImQueue(chatQueue(chatId), KIND_CHAT, name, courseId, classId))
        }
        if (out.isEmpty()) log("没有找到带 chatid 的课程")
        out
    }

    /** 一轮兜底轮询要扫的全部队列：班级群 + 课程单聊 */
    suspend fun listQueues(
        accountCookie: String,
        session: ImToken.ImSession,
        maxQueues: Int = DEFAULT_MAX_QUEUES,
        log: (String) -> Unit = {},
    ): List<ImQueue> = withContext(Dispatchers.IO) {
        val out = mutableListOf<ImQueue>()
        out.addAll(listGroupQueues(session, maxQueues, log))
        out.addAll(listCourseChatQueues(accountCookie, session, maxQueues, log))
        out
    }

    /** 班级群链路：枚举群并逐个队列拉漫游 */
    suspend fun pollGroups(
        session: ImToken.ImSession,
        maxQueues: Int = DEFAULT_MAX_QUEUES,
        log: (String) -> Unit = {},
    ): List<ImCheckinDetect.CheckinMessage> = withContext(Dispatchers.IO) {
        val out = mutableListOf<ImCheckinDetect.CheckinMessage>()
        for (q in listGroupQueues(session, maxQueues, log)) {
            out.addAll(pollQueue(session, q.queue, log))
        }
        out
    }

    /** 课程单聊链路：逐门课的 chatid 队列拉漫游 */
    suspend fun pollCourseChats(
        accountCookie: String,
        session: ImToken.ImSession,
        maxQueues: Int = DEFAULT_MAX_QUEUES,
        log: (String) -> Unit = {},
    ): List<ImCheckinDetect.CheckinMessage> = withContext(Dispatchers.IO) {
        val out = mutableListOf<ImCheckinDetect.CheckinMessage>()
        for (q in listCourseChatQueues(accountCookie, session, maxQueues, log)) {
            out.addAll(pollQueue(session, q.queue, log))
        }
        out
    }

    /** 一轮完整兜底轮询：班级群队列 + 课程单聊队列 */
    suspend fun pollAll(
        accountCookie: String,
        session: ImToken.ImSession,
        log: (String) -> Unit = {},
    ): List<ImCheckinDetect.CheckinMessage> = withContext(Dispatchers.IO) {
        val out = mutableListOf<ImCheckinDetect.CheckinMessage>()
        out.addAll(pollGroups(session, DEFAULT_MAX_QUEUES, log))
        out.addAll(pollCourseChats(accountCookie, session, DEFAULT_MAX_QUEUES, log))
        out
    }

    /** 群描述（JSON 串）里的课程信息：群名缺失时兜底课程名，同时带出课程 / 班级 ID */
    private data class GroupCourseInfo(val courseName: String, val courseId: String, val classId: String)

    private fun groupCourseInfo(raw: JSONObject): GroupCourseInfo {
        val desc = ImCheckinDetect.text(raw, "description")
        if (desc.isEmpty()) return GroupCourseInfo("", "", "")
        return try {
            val info = JSONObject(desc).optJSONObject("courseInfo")
            GroupCourseInfo(
                courseName = ImCheckinDetect.pickText(info, "coursename", "courseName"),
                // 群描述里的课程 ID 键名是 `courseid `（带尾空格），与消息附件里的 `courseid` 不一致
                courseId = ImCheckinDetect.pickText(info, "courseid ", "courseid", "courseId"),
                classId = ImCheckinDetect.pickText(info, "classid", "classId"),
            )
        } catch (_: Exception) {
            GroupCourseInfo("", "", "")
        }
    }

    /** 群列表响应里找数组：抓包确认数组键名是 `data`；其余键名保留作兜底 */
    private fun pickArray(data: JSONObject): JSONArray {
        for (k in listOf("data", "entities", "groups", "chatgroups", "list", "result")) {
            val arr = data.optJSONArray(k)
            if (arr != null) return arr
        }
        return JSONArray()
    }

    /** 漫游响应里取消息数组：抓包确认是 `data.msgs[]`；其余形状作兜底 */
    private fun collectRoamingItems(data: JSONObject): JSONArray {
        val inner = data.optJSONObject("data")
        if (inner != null) {
            val msgs = inner.optJSONArray("msgs")
            if (msgs != null) return msgs
        }
        val topMsgs = data.optJSONArray("msgs")
        if (topMsgs != null) return topMsgs
        return pickArray(data)
    }

    /** 单条漫游记录里取 Base64 消息体（字段名未实测，按多候选键名兼容读取） */
    private fun pickRoamingMsg(item: JSONObject): String {
        for (k in listOf("msg", "message", "body", "payload", "content")) {
            val v = ImCheckinDetect.text(item, k)
            if (v.isNotEmpty()) return v
        }
        return ""
    }

    private suspend fun httpGet(
        url: String,
        retries: Int = DEFAULT_RETRIES,
        headers: (Request.Builder) -> Request.Builder,
    ): HttpResult {
        var attempt = 0
        while (true) {
            val result = try {
                val req = headers(Request.Builder().url(url)).get().build()
                client.newCall(req).execute().use { resp ->
                    HttpResult(resp.code, parseJson(resp.body?.string().orEmpty()))
                }
            } catch (_: Exception) {
                HttpResult(0, null)
            }
            if (result.json != null || !shouldRetry(result.code) || attempt >= retries) return result
            attempt++
            delay(retryDelayMs(attempt))
        }
    }

    private suspend fun httpPost(
        url: String,
        body: String,
        contentType: String,
        retries: Int = DEFAULT_RETRIES,
        headers: (Request.Builder) -> Request.Builder,
    ): HttpResult {
        var attempt = 0
        while (true) {
            val result = try {
                val req = headers(Request.Builder().url(url))
                    .post(body.toRequestBody(contentType.toMediaType()))
                    .build()
                client.newCall(req).execute().use { resp ->
                    HttpResult(resp.code, parseJson(resp.body?.string().orEmpty()))
                }
            } catch (_: Exception) {
                HttpResult(0, null)
            }
            if (result.json != null || !shouldRetry(result.code) || attempt >= retries) return result
            attempt++
            delay(retryDelayMs(attempt))
        }
    }

    /** 只重试「网络异常 / 限流 / 服务端错误」；400 / 401 这类鉴权失败重试也没用，直接返回 */
    private fun shouldRetry(code: Int): Boolean = code == 0 || code == 429 || code >= 500

    /** 退避：800ms → 1.6s → 3.2s，封顶 4s */
    private fun retryDelayMs(attempt: Int): Long =
        (BASE_RETRY_MS shl (attempt - 1).coerceIn(0, 3)).coerceAtMost(MAX_RETRY_MS)

    private fun parseJson(text: String): JSONObject? =
        if (text.isEmpty()) null else try { JSONObject(text) } catch (_: Exception) { null }
}
