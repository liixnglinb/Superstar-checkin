package com.liixnglinb.chaoxingcheckin.im

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * IM 原生数据层：消息实体落地、队列（会话）→ 课程映射、aid 去重、排序与本地缓存读写。
 *
 * 一个 JSON 文件落盘（临时文件 + rename 原子写），结构：
 * ```
 * {
 *   "schema": 1,
 *   "queues":   { "<队列名>": { kind, name, courseId, classId, lastTimestamp } },
 *   "seen":     { "<aid>": 上次发出时间戳 },
 *   "messages": [ { aid, courseId, classId, courseName, title, atype, atypeName,
 *                   timestamp, source, receivedAt } ]
 * }
 * ```
 *
 * 只依赖 Kotlin + org.json + java.io，不碰 Android 运行时，单元测试可直接跑。
 * 安全：只存 aid / 课程名 / 队列名 / 时间戳这类业务字段，绝不存 token、口令、Cookie。
 */
class ImStore(private val file: File, private val log: (String) -> Unit = {}) {

    /** 一个队列（会话）对应的课程信息：漫游消息缺课程字段时用它回填 */
    data class QueueInfo(
        val queue: String,
        val kind: String,
        val name: String,
        val courseId: String,
        val classId: String,
        /** 这个队列已经拉到哪一刻（毫秒）；下次从这个游标往后增量拉 */
        val lastTimestamp: Long,
    )

    /** 缓存里的一条消息：消息本体 + 本机收到的时间（消息自身没带时间戳时用它排序） */
    data class CachedMessage(val message: ImCheckinDetect.CheckinMessage, val receivedAt: Long) {
        /** 排序键：优先消息自身时间戳，缺失时用收到时间 */
        val sortKey: Long get() = if (message.timestamp > 0) message.timestamp else receivedAt
    }

    private val lock = Any()
    private val queues = LinkedHashMap<String, QueueInfo>()
    private val seen = LinkedHashMap<String, Long>()
    private val messages = ArrayList<CachedMessage>()

    /** 读本地缓存；文件不存在或损坏时从空缓存开始（只记日志，不抛错） */
    fun load() {
        synchronized(lock) {
            queues.clear()
            seen.clear()
            messages.clear()
            if (!file.exists()) {
                log("本地没有 IM 缓存，从空缓存开始")
                return
            }
            val text = try {
                file.readText()
            } catch (e: Exception) {
                log("读 IM 缓存失败：${e.javaClass.simpleName}")
                return
            }
            if (text.isBlank()) return
            val root = try {
                JSONObject(text)
            } catch (_: Exception) {
                log("IM 缓存文件损坏，已从空缓存开始")
                return
            }

            val queueObj = root.optJSONObject("queues")
            if (queueObj != null) {
                val keys = queueObj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val o = queueObj.optJSONObject(key) ?: continue
                    queues[key] = QueueInfo(
                        queue = key,
                        kind = ImCheckinDetect.text(o, "kind"),
                        name = ImCheckinDetect.text(o, "name"),
                        courseId = ImCheckinDetect.text(o, "courseId"),
                        classId = ImCheckinDetect.text(o, "classId"),
                        lastTimestamp = o.optLong("lastTimestamp", 0L),
                    )
                }
            }

            val seenObj = root.optJSONObject("seen")
            if (seenObj != null) {
                val keys = seenObj.keys()
                while (keys.hasNext()) {
                    val aid = keys.next()
                    seen[aid] = seenObj.optLong(aid, 0L)
                }
            }

            val arr = root.optJSONArray("messages")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val cached = cachedFromJson(o) ?: continue
                    messages.add(cached)
                }
            }

            trimSeen(System.currentTimeMillis())
            log("IM 缓存载入：队列 ${queues.size} 个，去重标记 ${seen.size} 条，消息 ${messages.size} 条")
        }
    }

    /** 原子写回磁盘（先写临时文件再 rename，避免写一半损坏）；全程持锁，避免两个线程同时写同一个临时文件 */
    fun flush() {
        synchronized(lock) {
            val text = toJson().toString()
            try {
                val dir = file.parentFile
                if (dir != null && !dir.exists()) dir.mkdirs()
                val tmp = File(dir, file.name + ".tmp")
                tmp.writeText(text)
                if (file.exists() && !file.delete()) {
                    log("IM 缓存旧文件删不掉，本次不写")
                    tmp.delete()
                    return
                }
                if (!tmp.renameTo(file)) {
                    log("IM 缓存写入失败")
                    tmp.delete()
                }
            } catch (e: Exception) {
                log("IM 缓存写入异常：${e.javaClass.simpleName}")
            }
        }
    }

    /** 记住一个队列对应的课程信息（字段为空时保留上一次记住的值） */
    fun rememberQueue(q: ImRoaming.ImQueue) {
        synchronized(lock) {
            val old = queues[q.queue]
            queues[q.queue] = QueueInfo(
                queue = q.queue,
                kind = q.kind.ifEmpty { old?.kind ?: "" },
                name = q.name.ifEmpty { old?.name ?: "" },
                courseId = q.courseId.ifEmpty { old?.courseId ?: "" },
                classId = q.classId.ifEmpty { old?.classId ?: "" },
                lastTimestamp = old?.lastTimestamp ?: 0L,
            )
            while (queues.size > MAX_QUEUES) {
                val first = queues.keys.firstOrNull() ?: break
                queues.remove(first)
            }
        }
    }

    fun queueInfo(queue: String): QueueInfo? = synchronized(lock) { queues[queue] }

    /** 这个队列的漫游游标（0 = 还没拉过） */
    fun lastTimestamp(queue: String): Long = synchronized(lock) { queues[queue]?.lastTimestamp ?: 0L }

    /** 推进游标（只向前，不回退） */
    fun markQueueTimestamp(queue: String, timestamp: Long) {
        if (timestamp <= 0) return
        synchronized(lock) {
            val old = queues[queue] ?: return
            if (timestamp > old.lastTimestamp) queues[queue] = old.copy(lastTimestamp = timestamp)
        }
    }

    /** 用队列映射回填消息缺的课程字段（消息自己的字段优先，不覆盖） */
    fun enrich(message: ImCheckinDetect.CheckinMessage): ImCheckinDetect.CheckinMessage {
        val info = queueInfo(message.source) ?: return message
        return message.copy(
            courseId = message.courseId.ifEmpty { info.courseId },
            classId = message.classId.ifEmpty { info.classId },
            courseName = message.courseName.ifEmpty { info.name },
        )
    }

    /**
     * 去重闸门：同一 aid 在去重窗口内只放行一次。
     * 漫游每轮都会重新拉到同一批历史活动，长连接推送也可能与漫游重复，不去重会刷屏。
     */
    fun accept(message: ImCheckinDetect.CheckinMessage, now: Long = System.currentTimeMillis()): Boolean {
        val aid = message.aid
        if (aid.isEmpty()) return false
        synchronized(lock) {
            val last = seen[aid]
            if (last != null && now - last < DEDUPE_WINDOW_MS) return false
            seen[aid] = now
            trimSeen(now)
        }
        return true
    }

    /** 写入缓存（同一 aid 覆盖旧值）；超出上限按最早写入的顺序淘汰 */
    fun put(message: ImCheckinDetect.CheckinMessage, now: Long = System.currentTimeMillis()): CachedMessage {
        val cached = CachedMessage(message, now)
        synchronized(lock) {
            val idx = messages.indexOfFirst { it.message.aid == message.aid }
            if (idx >= 0) messages[idx] = cached else messages.add(cached)
            while (messages.size > MAX_MESSAGES) messages.removeAt(0)
        }
        return cached
    }

    /** 最近的签到消息（按时间倒序） */
    fun recent(limit: Int = DEFAULT_RECENT): List<CachedMessage> {
        synchronized(lock) {
            val copy = ArrayList(messages)
            copy.sortByDescending { it.sortKey }
            return copy.take(limit.coerceAtLeast(0))
        }
    }

    fun size(): Int = synchronized(lock) { messages.size }

    private fun trimSeen(now: Long) {
        val expired = seen.entries.iterator()
        while (expired.hasNext()) {
            val entry = expired.next()
            if (now - entry.value >= DEDUPE_WINDOW_MS) expired.remove()
        }
        val oldest = seen.entries.iterator()
        while (seen.size > MAX_SEEN_AIDS && oldest.hasNext()) {
            oldest.next()
            oldest.remove()
        }
    }

    private fun toJson(): JSONObject {
        val queueObj = JSONObject()
        for ((key, info) in queues) {
            queueObj.put(
                key,
                JSONObject()
                    .put("kind", info.kind)
                    .put("name", info.name)
                    .put("courseId", info.courseId)
                    .put("classId", info.classId)
                    .put("lastTimestamp", info.lastTimestamp),
            )
        }
        val seenObj = JSONObject()
        for ((aid, at) in seen) seenObj.put(aid, at)
        val arr = JSONArray()
        for (cached in messages) arr.put(cachedToJson(cached))
        return JSONObject()
            .put("schema", SCHEMA)
            .put("queues", queueObj)
            .put("seen", seenObj)
            .put("messages", arr)
    }

    private fun cachedToJson(cached: CachedMessage): JSONObject {
        val m = cached.message
        return JSONObject()
            .put("aid", m.aid)
            .put("courseId", m.courseId)
            .put("classId", m.classId)
            .put("courseName", m.courseName)
            .put("title", m.title)
            .put("atype", m.atype)
            .put("atypeName", m.atypeName)
            .put("timestamp", m.timestamp)
            .put("source", m.source)
            .put("receivedAt", cached.receivedAt)
    }

    private fun cachedFromJson(o: JSONObject): CachedMessage? {
        val aid = ImCheckinDetect.text(o, "aid")
        if (aid.isEmpty()) return null
        return CachedMessage(
            ImCheckinDetect.CheckinMessage(
                aid = aid,
                courseId = ImCheckinDetect.text(o, "courseId"),
                classId = ImCheckinDetect.text(o, "classId"),
                courseName = ImCheckinDetect.text(o, "courseName"),
                title = ImCheckinDetect.text(o, "title"),
                atype = o.optInt("atype", -1),
                atypeName = ImCheckinDetect.text(o, "atypeName"),
                timestamp = o.optLong("timestamp", 0L),
                source = ImCheckinDetect.text(o, "source"),
            ),
            o.optLong("receivedAt", 0L),
        )
    }

    companion object {
        const val SCHEMA = 1
        const val DEDUPE_WINDOW_MS = 30 * 60 * 1000L
        const val MAX_SEEN_AIDS = 500
        const val MAX_MESSAGES = 200
        const val MAX_QUEUES = 200
        const val DEFAULT_RECENT = 50

        /** 按时间升序排（时间戳未知的消息排在最后，彼此保持原有相对顺序） */
        fun chronological(
            list: List<ImCheckinDetect.CheckinMessage>,
        ): List<ImCheckinDetect.CheckinMessage> = list.sortedWith(
            compareBy<ImCheckinDetect.CheckinMessage> { if (it.timestamp > 0) 0 else 1 }.thenBy { it.timestamp },
        )
    }
}
