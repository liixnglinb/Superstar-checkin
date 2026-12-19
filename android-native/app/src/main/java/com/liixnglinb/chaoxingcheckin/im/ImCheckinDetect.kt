package com.liixnglinb.chaoxingcheckin.im

import org.json.JSONObject

/**
 * 签到活动识别（纯函数：无网络、无 Android 依赖，可单元测试）。
 *
 * 判定规则与 TS 侧 `src/listeners/im-listener.ts` 的 `isImCheckinActivity` 完全一致：
 * - `atype === 2` / `atype === 74`：直接判为签到；
 * - `atype === 0`：启发式——`pcUrl` / `url` 含 `sign`，或 `logo` 含 `qd3.png`，或 `title` 含「签到」；
 * - 其余 atype（含字段缺失）一律不是签到。
 *
 * 提取规则与 TS 侧 `src/providers/im-groups.ts` 的 `parseGroupMessageBody` 一致：
 * `attachmentType` 必须是 15；优先取 `att_chat_course`，没有就按同形状兜底取 `att_chat_group`；
 * `aid` 为空或 `0` 丢弃。
 */
object ImCheckinDetect {

    /** 一条签到活动消息（IM 实时推送与漫游轮询统一成这一个结构） */
    data class CheckinMessage(
        val aid: String,
        val courseId: String,
        val classId: String,
        val courseName: String,
        val title: String,
        val atype: Int,
        val atypeName: String = "",
        /** 消息时间戳（毫秒）：漫游消息取 Meta.timestamp；实时推送取不到时为 0 */
        val timestamp: Long = 0L,
        /** 来源：push = 长连接实时推送；漫游为队列名（如 xxx@conference.easemob.com） */
        val source: String = "",
    )

    /** 读一个字符串字段：数字转成文本；字段缺失或 JSON null 一律当空串
     *  （org.json 的 optString 会把 JSON null 读成字符串 "null"，这里规避） */
    fun text(obj: JSONObject?, key: String): String {
        if (obj == null) return ""
        val v = obj.opt(key) ?: return ""
        if (v === JSONObject.NULL) return ""
        return v.toString().trim()
    }

    /** 按候选键名依次取第一个非空文本（接口字段名大小写 / 下划线写法不统一时兼容读取） */
    fun pickText(obj: JSONObject?, vararg keys: String): String {
        if (obj == null) return ""
        for (k in keys) {
            val v = text(obj, k)
            if (v.isNotEmpty()) return v
        }
        return ""
    }

    /**
     * 这条课程 / 群活动附件是不是签到（与 TS 的 isImCheckinActivity 同规则）。
     * @param att 课程活动对象（`att_chat_course` 或 `att_chat_group` 的内容）
     */
    fun isCheckinActivity(att: JSONObject): Boolean {
        val atype = att.optInt("atype", -1)
        if (atype == 2 || atype == 74) return true
        if (atype == 0) {
            val pc = text(att, "pcUrl").lowercase()
            val url = text(att, "url").lowercase()
            val logo = text(att, "logo").lowercase()
            val title = text(att, "title")
            return pc.contains("sign") || url.contains("sign") || logo.contains("qd3.png") || title.contains("签到")
        }
        return false
    }

    /**
     * 从一条消息的完整 attachment 里提取签到活动；不是签到返回 null。
     * @param attachment 完整附件对象（含 `attachmentType` 与 `att_chat_course` / `att_chat_group`）
     * @param timestamp 消息时间戳（毫秒）
     * @param source 消息来源（push / 漫游队列名）
     */
    fun extract(attachment: JSONObject, timestamp: Long = 0L, source: String = ""): CheckinMessage? {
        if (attachment.optInt("attachmentType", -1) != 15) return null
        val course = attachment.optJSONObject("att_chat_course")
            ?: attachment.optJSONObject("att_chat_group")
            ?: return null
        val aid = text(course, "aid")
        if (aid.isEmpty() || aid == "0") return null
        if (!isCheckinActivity(course)) return null
        val info = course.optJSONObject("courseInfo")
        return CheckinMessage(
            aid = aid,
            // 群描述里的键名是 `courseid `（带尾空格），消息附件里是 `courseid`，两种都兼容
            courseId = pickText(info, "courseid", "courseid ", "courseId"),
            classId = pickText(info, "classid", "classId"),
            courseName = pickText(info, "coursename", "courseName").ifEmpty { text(course, "courseName") },
            title = text(course, "title"),
            atype = course.optInt("atype", -1),
            atypeName = text(course, "atypeName"),
            timestamp = timestamp,
            source = source,
        )
    }
}
