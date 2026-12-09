package com.liixnglinb.chaoxingcheckin.data.session

import com.liixnglinb.chaoxingcheckin.data.net.Json
import org.json.JSONObject
import java.io.File

/**
 * 账号会话的键值存储。
 *
 * 键名与桌面端 `superstar-data.json` 里的会话键一致（`cookie_<账号>` 等），旧数据迁移时零转换。
 * 值一律存字符串（数字自己转），避免 JSON 里数字 / 字符串两种写法带来的类型歧义。
 */
interface SessionStore {
    fun get(key: String): String?
    fun put(key: String, value: String)
    fun remove(key: String)
}

/**
 * 落一个 JSON 文件的键值存储（临时文件 + rename 原子写）。
 *
 * 文件损坏时从空开始并记一条日志（会话数据丢了可以重新登录，不做隔离副本）。
 * 安全：这里会存 Cookie，所以文件只放在应用私有目录，日志里绝不打印值。
 */
class JsonFileSessionStore(
    private val file: File,
    private val log: (String) -> Unit = {},
) : SessionStore {

    private val lock = Any()
    private val map = LinkedHashMap<String, String>()

    init {
        load()
    }

    override fun get(key: String): String? = synchronized(lock) { map[key] }

    override fun put(key: String, value: String) {
        synchronized(lock) { map[key] = value }
        flush()
    }

    override fun remove(key: String) {
        synchronized(lock) { map.remove(key) }
        flush()
    }

    private fun load() {
        synchronized(lock) {
            map.clear()
            if (!file.exists()) return
            val text = try {
                file.readText()
            } catch (e: Exception) {
                log("读会话存储失败：${e.javaClass.simpleName}")
                return
            }
            val root = Json.parseObject(text)
            if (root == null) {
                if (text.isNotBlank()) log("会话存储文件损坏，已从空数据开始")
                return
            }
            val keys = root.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = root.opt(k)
                if (v is String) map[k] = v
            }
        }
    }

    private fun flush() {
        synchronized(lock) {
            try {
                val dir = file.parentFile
                if (dir != null && !dir.exists()) dir.mkdirs()
                val root = JSONObject()
                for ((k, v) in map) root.put(k, v)
                val tmp = File(dir, file.name + ".tmp")
                tmp.writeText(root.toString())
                if (file.exists() && !file.delete()) {
                    log("会话存储旧文件删不掉，本次不写")
                    tmp.delete()
                    return
                }
                if (!tmp.renameTo(file)) {
                    log("会话存储写入失败")
                    tmp.delete()
                }
            } catch (e: Exception) {
                log("会话存储写入异常：${e.javaClass.simpleName}")
            }
        }
    }
}
