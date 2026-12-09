package com.liixnglinb.chaoxingcheckin.data.store

import com.liixnglinb.chaoxingcheckin.data.net.Json
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** 待处理的二维码签到（扫码确认时用它取回真实课名） */
data class PendingQr(val courseName: String, val createdAt: Long)

/**
 * 全局签到状态（移植自桌面端 `src/providers/sign-state.ts`）。
 *
 * 解决两件事：
 *  1. IM 与轮询两条通道共享同一份「已处理 aid」，同一场签到不会被两条通道各签一次；
 *  2. 失败计数有上限（[MAX_FAIL_RETRY] 次），撤销标记后不会无限重试。
 *
 * 落一个 JSON 文件，字段名与桌面端 `sign-state.json` 一致（迁移零转换）：
 * `{ processedAids: [...], failCounts: { aid: n }, pendingQr: { aid: { courseName, createdAt } } }`
 * 每次改动立即原子写盘（签到状态变更不频繁，不做防抖）。
 */
class SignState(private val file: File, private val log: (String) -> Unit = {}) {

    private val lock = Any()
    private val processedAids = LinkedHashSet<String>()
    private val failCounts = LinkedHashMap<String, Int>()
    private val pendingQr = LinkedHashMap<String, PendingQr>()

    init {
        load()
    }

    // —— 去重 ——

    /** 标记某场签到已处理；返回之前是否已被处理过（true = 重复） */
    fun markProcessed(aid: String): Boolean = synchronized(lock) {
        if (processedAids.contains(aid)) return true
        processedAids.add(aid)
        while (processedAids.size > MAX_PROCESSED_AIDS) {
            val oldest = processedAids.firstOrNull() ?: break
            processedAids.remove(oldest)
        }
        persist()
        false
    }

    fun isProcessed(aid: String): Boolean = synchronized(lock) { processedAids.contains(aid) }

    /** 撤销已处理标记（签到失败后调用，允许后续轮询 / IM 重试） */
    fun unmarkProcessed(aid: String) {
        synchronized(lock) {
            if (processedAids.remove(aid)) persist()
        }
    }

    // —— 失败重试计数 ——

    /** 记录一次失败，返回累计失败次数 */
    fun recordFail(aid: String): Int = synchronized(lock) {
        val n = (failCounts[aid] ?: 0) + 1
        failCounts.remove(aid)
        failCounts[aid] = n
        while (failCounts.size > MAX_FAIL_KEYS) {
            val oldest = failCounts.keys.firstOrNull() ?: break
            failCounts.remove(oldest)
        }
        persist()
        n
    }

    /** 是否仍允许重试（失败次数未超上限） */
    fun shouldRetryFail(aid: String): Boolean = synchronized(lock) { (failCounts[aid] ?: 0) < MAX_FAIL_RETRY }

    /** 签到成功或放弃后清除失败计数 */
    fun clearFail(aid: String) {
        synchronized(lock) {
            if (failCounts.remove(aid) != null) persist()
        }
    }

    // —— 二维码待处理队列 ——

    fun setPendingQr(aid: String, courseName: String) {
        synchronized(lock) {
            sweepPending(System.currentTimeMillis())
            pendingQr[aid] = PendingQr(courseName, System.currentTimeMillis())
            persist()
        }
    }

    fun hasPendingQr(): Boolean = synchronized(lock) {
        val before = pendingQr.size
        sweepPending(System.currentTimeMillis())
        if (pendingQr.size != before) persist()
        pendingQr.isNotEmpty()
    }

    /** 只读查看某个 aid 的待处理项（不移除） */
    fun peekPendingQr(aid: String): PendingQr? = synchronized(lock) {
        sweepPending(System.currentTimeMillis())
        pendingQr[aid]
    }

    /** 取出并移除最近登记的一个（插入顺序里最后一个即最近） */
    fun takeLatestPendingQr(): Pair<String, PendingQr>? = synchronized(lock) {
        sweepPending(System.currentTimeMillis())
        val aid = pendingQr.keys.lastOrNull() ?: return null
        val info = pendingQr.remove(aid) ?: return null
        persist()
        aid to info
    }

    /** 有活动编号时只移除匹配项；没有编号且仅有一个待办时才允许推断 */
    fun resolvePendingQr(aid: String?): Pair<String, PendingQr>? = synchronized(lock) {
        sweepPending(System.currentTimeMillis())
        val id = aid ?: if (pendingQr.size == 1) pendingQr.keys.firstOrNull() else null
        if (id == null) return null
        val info = pendingQr.remove(id) ?: return null
        persist()
        id to info
    }

    /** 手动落盘（进程退出前调用一次即可；平时每次改动都已写盘） */
    fun flush() {
        synchronized(lock) { persist() }
    }

    // —— 读写 ——

    private fun load() {
        synchronized(lock) {
            processedAids.clear()
            failCounts.clear()
            pendingQr.clear()
            if (!file.exists()) return
            val text = try {
                file.readText()
            } catch (e: Exception) {
                log("读签到状态失败：${e.javaClass.simpleName}")
                return
            }
            val root = Json.parseObject(text)
            if (root == null) {
                if (text.isNotBlank()) log("签到状态文件损坏，已从空状态开始（签到仍可用）")
                return
            }
            val aids = root.optJSONArray("processedAids")
            if (aids != null) {
                for (i in 0 until aids.length()) {
                    val aid = aids.optString(i, "")
                    if (aid.isNotEmpty()) processedAids.add(aid)
                }
            }
            val fails = root.optJSONObject("failCounts")
            if (fails != null) {
                val keys = fails.keys()
                while (keys.hasNext()) {
                    val aid = keys.next()
                    failCounts[aid] = fails.optInt(aid, 0)
                }
            }
            val pending = root.optJSONObject("pendingQr")
            if (pending != null) {
                val keys = pending.keys()
                while (keys.hasNext()) {
                    val aid = keys.next()
                    val o = pending.optJSONObject(aid) ?: continue
                    pendingQr[aid] = PendingQr(Json.text(o, "courseName"), o.optLong("createdAt", 0L))
                }
            }
        }
    }

    private fun persist() {
        try {
            val root = JSONObject()
            root.put("processedAids", JSONArray(processedAids.toList()))
            val fails = JSONObject()
            for ((aid, n) in failCounts) fails.put(aid, n)
            root.put("failCounts", fails)
            val pending = JSONObject()
            for ((aid, info) in pendingQr) {
                pending.put(
                    aid,
                    JSONObject()
                        .put("courseName", info.courseName)
                        .put("createdAt", info.createdAt),
                )
            }
            root.put("pendingQr", pending)

            val dir = file.parentFile
            if (dir != null && !dir.exists()) dir.mkdirs()
            val tmp = File(dir, file.name + ".tmp")
            tmp.writeText(root.toString())
            if (file.exists() && !file.delete()) {
                log("签到状态旧文件删不掉，本次不写")
                tmp.delete()
                return
            }
            if (!tmp.renameTo(file)) {
                log("签到状态写入失败")
                tmp.delete()
            }
        } catch (e: Exception) {
            log("签到状态写入异常：${e.javaClass.simpleName}")
        }
    }

    /** 清理过期的二维码待处理项（30 分钟），避免陈旧签到永久占用 */
    private fun sweepPending(now: Long) {
        val expired = pendingQr.entries.iterator()
        while (expired.hasNext()) {
            val entry = expired.next()
            if (now - entry.value.createdAt > PENDING_TTL_MS) expired.remove()
        }
    }

    companion object {
        const val MAX_PROCESSED_AIDS = 5000
        const val MAX_FAIL_RETRY = 3
        const val MAX_FAIL_KEYS = 500
        const val PENDING_TTL_MS = 30 * 60 * 1000L
    }
}
