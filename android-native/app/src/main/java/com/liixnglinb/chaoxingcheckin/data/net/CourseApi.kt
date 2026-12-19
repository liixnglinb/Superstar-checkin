package com.liixnglinb.chaoxingcheckin.data.net

import org.json.JSONObject

/** 一门课（与桌面端 `CourseInfo` 对齐） */
data class CourseInfo(
    val courseId: String,
    val classId: String,
    val courseName: String,
    val teacherName: String,
    val imageUrl: String,
    /** 已结课（学习通 isretire=1）：结课后自动停用监听 */
    val isRetired: Boolean,
    /** 班级自带的群 ID（拼环信班级群用；字段名与「是否等于环信群 ID」均未实测，取不到就空） */
    val chatId: String,
    val bbsId: String,
)

/** 一条活动（轮询用；接口返回的是 camelCase 字段） */
data class ActivityItem(
    val activeId: String,
    val activeType: Int,
    val name: String,
    val startTime: Long,
    val endTime: Long,
    val status: Int,
)

/**
 * 课程与活动列表（移植自桌面端 `src/core/course.ts`）。
 *
 * 解析与闸门都是纯函数（`parseCoursePage` / `parseActivityList` / `shouldPollActivity`），可单元测试。
 * 安全：日志只写课程名、课程 / 班级 ID、条数，不写 Cookie。
 */
object CourseApi {

    /** 课程列表最多翻几页（单页 100 门，5 页足够） */
    const val MAX_PAGES = 5

    /**
     * 取当前学期的课程列表。
     *
     * - 显式带 `view=json&rss=1&pageSize=100`，避免接口默认分页变化导致课程缺失；
     * - 瞬时错误（5xx / 网络中断）退避重试 3 次，4xx 这类确定性错误直接失败；
     * - `hasMore` 为真时翻页合并（最多 [MAX_PAGES] 页）；
     * - 按 `courseId|classId` 去重（同一门课多个班级只保留不同的班）。
     */
    suspend fun getCourseList(cookie: String, log: (String) -> Unit = {}): List<CourseInfo> {
        log("正在获取课程列表…")
        val headers = mapOf("Cookie" to cookie, "User-Agent" to NetConstants.PC_AGENT)
        val seen = LinkedHashSet<String>()
        val out = mutableListOf<CourseInfo>()
        var page = 1
        var data = fetchPage(headers, page, log)
        while (true) {
            if (Json.text(data, "result") != "1") {
                throw IllegalStateException("获取课程列表失败：${Json.describeApiError(data.toString())}")
            }
            for (c in parseCoursePage(data)) {
                if (seen.add("${c.courseId}|${c.classId}")) out.add(c)
            }
            if (Json.truthy(data, "hasMore") && page < MAX_PAGES) {
                page++
                data = fetchPage(headers, page, log)
            } else {
                break
            }
        }
        log("获取到 ${out.size} 门课程")
        // 封面字段名未实测：统计取到多少张，方便判断是「没字段」还是「字段名不对」
        log("课程封面：${out.count { it.imageUrl.isNotEmpty() }}/${out.size} 门取到图片")
        return out
    }

    /**
     * 解析一页课程列表（纯函数）。
     *
     * ⚠️ `classId` 必须取 `channel.content.id`（老结构里等同于 `channel.key`）。
     * 2026-09-19 修复：此前取的是 `data.id`，那是**课程 ID**（如 210951295），真正的 classId
     * 是 `channel.content.id`（如 131533226）。用课程 ID 当 classId 请求活动列表会被判
     * 「非本班学生」，25/25 门课全部返回 result=0，轮询永远发现不了签到。
     */
    fun parseCoursePage(data: JSONObject): List<CourseInfo> {
        val channels = data.optJSONArray("channelList") ?: return emptyList()
        val out = mutableListOf<CourseInfo>()
        for (i in 0 until channels.length()) {
            val channel = channels.optJSONObject(i) ?: continue
            val content = channel.optJSONObject("content") ?: continue
            if (content.optJSONObject("course") == null) continue
            val courseData = content.optJSONObject("course")
                ?.optJSONArray("data")?.optJSONObject(0) ?: continue

            val courseId = Json.pickText(courseData, "courseId", "id")
                .ifEmpty { Json.text(channel, "key") }
            val classId = Json.pickText(content, "id")
                .ifEmpty { Json.text(channel, "key") }
                .ifEmpty { Json.text(courseData, "classId") }

            out.add(
                CourseInfo(
                    courseId = courseId,
                    classId = classId,
                    courseName = Json.pickText(courseData, "name", "courseName").ifEmpty { "未知课程" },
                    teacherName = Json.pickText(courseData, "teacherfactor", "teacherName"),
                    imageUrl = Json.firstNonEmpty(
                        pickImageUrl(courseData),
                        pickImageUrl(content),
                        Json.pickText(courseData, "imageurl", "imageUrl", "imageURL", "image_url"),
                    ),
                    isRetired = content.optInt("isretire", 0) == 1,
                    chatId = Json.firstNonEmpty(
                        Json.pickText(content, "chatid", "chatId", "chat_id"),
                        Json.pickText(content.optJSONObject("clazz"), "chatid", "chatId"),
                        Json.pickText(courseData.optJSONObject("clazz"), "chatid", "chatId"),
                        Json.pickText(courseData, "chatid", "chatId", "chat_id"),
                    ),
                    bbsId = Json.firstNonEmpty(
                        Json.pickText(content, "bbsid", "bbsId", "bbs_id"),
                        Json.pickText(courseData, "bbsid", "bbsId", "bbs_id"),
                    ),
                ),
            )
        }
        return out
    }

    /** 取一门课的活动列表（轮询用） */
    suspend fun getCourseActivities(cookie: String, courseId: String, classId: String): List<ActivityItem> {
        val url = "${NetConstants.ACTIVITY_LIST_URL}" +
            "?courseId=${Http.encode(courseId)}&classId=${Http.encode(classId)}&showNotStarted=0&fid=0"
        val resp = Http.get(url, mapOf("Cookie" to cookie, "User-Agent" to NetConstants.PC_AGENT))
        if (resp.code == 0) throw IllegalStateException("活动列表接口连不上（网络异常）")
        val data = Json.parseObject(resp.body)
            ?: throw IllegalStateException("活动列表接口返回的不是 JSON（HTTP ${resp.code}）")
        if (Json.text(data, "result") != "1") {
            throw IllegalStateException("获取活动列表失败：${Json.describeApiError(resp.body)}")
        }
        return parseActivityList(data)
    }

    /**
     * 解析活动列表（纯函数）。
     *
     * ⚠️ 接口返回的是 **camelCase** 字段（`startTime` / `endTime` / `nameOne`，2026-09-19 实测）；
     * 只读小写 `starttime` / `endtime` 会让时间恒为 0、「签到是否已结束」无从判断。两种写法都兼容。
     */
    fun parseActivityList(data: JSONObject): List<ActivityItem> {
        val list = data.optJSONObject("data")?.optJSONArray("activeList") ?: return emptyList()
        val out = mutableListOf<ActivityItem>()
        for (i in 0 until list.length()) {
            val a = list.optJSONObject(i) ?: continue
            out.add(
                ActivityItem(
                    activeId = Json.text(a, "id"),
                    activeType = a.optInt("activeType", 0),
                    name = Json.pickText(a, "nameOne", "name"),
                    startTime = Json.pickLong(a, "startTime", "starttime"),
                    endTime = Json.pickLong(a, "endTime", "endtime"),
                    status = a.optInt("status", 0),
                ),
            )
        }
        return out
    }

    /**
     * 这条活动是否值得交给签到流程处理（纯函数）。
     *
     * 过滤「已经结束」的签到：活动列表会把历史签到一并返回（实测一门课就有 36 条、
     * 其中签到类全部是已结束的 status=2）。修好 classId 后这些历史活动会第一次被真正读到，
     * 不过滤就会被当成几十个「新签到」逐个触发，失败重试还会各打 3 次。
     *
     * @param now 当前时间戳（可注入，便于测试）
     */
    fun shouldPollActivity(act: ActivityItem, now: Long = System.currentTimeMillis()): Boolean {
        // 已结束：接口给了 endTime 时以它为准（恰好等于当前时刻也算已结束）
        if (act.endTime > 0 && act.endTime <= now) return false
        // 兜底：endTime 缺失时用 status 判断（实测已完成的历史签到 status=2）
        if (act.endTime == 0L && act.status == 2) return false
        return true
    }

    private suspend fun fetchPage(
        headers: Map<String, String>,
        pageIndex: Int,
        log: (String) -> Unit,
    ): JSONObject {
        val url = "${NetConstants.COURSE_LIST_URL}?view=json&rss=1&pageIndex=$pageIndex&pageSize=100"
        val resp = retry(maxAttempts = 3, delayMs = 800L, label = "课程列表第 $pageIndex 页", log = log) {
            val r = Http.get(url, headers)
            // 只重试瞬时错误；4xx 这类确定性错误直接失败
            if (r.code == 0 || r.code == 500 || r.code == 502 || r.code == 503 || r.code == 504) {
                throw IllegalStateException("HTTP ${r.code}")
            }
            r
        }
        return Json.parseObject(resp.body)
            ?: throw IllegalStateException("课程列表接口返回的不是 JSON（HTTP ${resp.code}）")
    }

    /** 封面字段名未实测：扫一层所有像「图片」的键，只认 http(s) 与协议相对地址 */
    private fun pickImageUrl(node: JSONObject?): String {
        if (node == null) return ""
        val keys = node.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = node.opt(k)
            if (v is String && IMAGE_KEY_RE.containsMatchIn(k)) {
                val url = Json.normalizeUrl(v)
                if (url.isNotEmpty()) return url
            }
        }
        return ""
    }

    private val IMAGE_KEY_RE = Regex("image|img|pic|photo|cover|logo|thumb", RegexOption.IGNORE_CASE)
}
