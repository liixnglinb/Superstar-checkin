package com.liixnglinb.chaoxingcheckin.data.net

import org.json.JSONObject

/**
 * org.json 的小工具。
 *
 * `optString` 会把 JSON null 读成字符串 `"null"`，接口字段又经常大小写 / 下划线写法不统一，
 * 所以统一走这里：读文本、按键名依次兜底、判真值、把异常响应压成一句可读的话。
 */
object Json {

    /** 读一个字符串字段：数字转文本；字段缺失或 JSON null 一律当空串 */
    fun text(obj: JSONObject?, key: String): String {
        if (obj == null) return ""
        val v = obj.opt(key) ?: return ""
        if (v === JSONObject.NULL) return ""
        return v.toString().trim()
    }

    /** 按候选键名依次取第一个非空文本 */
    fun pickText(obj: JSONObject?, vararg keys: String): String {
        if (obj == null) return ""
        for (k in keys) {
            val v = text(obj, k)
            if (v.isNotEmpty()) return v
        }
        return ""
    }

    /** 取第一个非空值 */
    fun firstNonEmpty(vararg values: String): String = values.firstOrNull { it.isNotEmpty() } ?: ""

    /** 按候选键名取第一个能解析成 Long 的值（接口时间字段可能是数字也可能是字符串） */
    fun pickLong(obj: JSONObject?, vararg keys: String): Long {
        if (obj == null) return 0L
        for (k in keys) {
            when (val v = obj.opt(k)) {
                is Number -> return v.toLong()
                is String -> v.trim().toLongOrNull()?.let { return it }
                else -> Unit
            }
        }
        return 0L
    }

    /** 判真值：布尔、1/0、字符串 "true"/"1" 都算真（接口同一个字段三种写法都出现过） */
    fun truthy(obj: JSONObject?, key: String): Boolean {
        if (obj == null) return false
        return when (val v = obj.opt(key)) {
            is Boolean -> v
            is Number -> v.toInt() != 0
            is String -> v.trim().equals("true", true) || v.trim() == "1"
            else -> false
        }
    }

    /** 解析成对象；不是 JSON 对象返回 null（不抛错） */
    fun parseObject(text: String): JSONObject? {
        val s = text.trim()
        if (!s.startsWith("{")) return null
        return try {
            JSONObject(s)
        } catch (_: Exception) {
            null
        }
    }

    /**
     * 把接口异常响应压成一句可读的话，避免整页 HTML 刷爆日志。
     * 命中登录页特征时直接说「未登录或 Cookie 失效」。
     */
    fun describeApiError(body: String): String {
        val s = body.trim()
        if (s.isEmpty()) return "空响应"
        if (s.contains("用户登录") || s.contains("<!DOCTYPE") || s.contains("<html")) {
            return "未登录或 Cookie 失效（接口返回登录页）"
        }
        return if (s.length > 200) s.substring(0, 200) else s
    }

    /** 只认 http(s) 绝对地址与协议相对地址（`//` 开头补 https:）；svg 与空串返回空 */
    fun normalizeUrl(value: String): String {
        val s = value.trim()
        if (s.isEmpty()) return ""
        val absolute = s.startsWith("http://", true) || s.startsWith("https://", true)
        if (!absolute && !s.startsWith("//")) return ""
        if (SVG_RE.containsMatchIn(s)) return ""
        return if (s.startsWith("//")) "https:$s" else s
    }

    private val SVG_RE = Regex("\\.svg(\\?|$)", RegexOption.IGNORE_CASE)
}
