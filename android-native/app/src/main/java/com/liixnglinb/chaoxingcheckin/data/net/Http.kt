package com.liixnglinb.chaoxingcheckin.data.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/** 一次 HTTP 调用的结果：状态码 + 响应体文本。`code == 0` 表示网络层失败（断网 / 超时 / 被拦） */
data class HttpResult(val code: Int, val body: String) {
    val ok: Boolean get() = code in 200..299
}

/**
 * 只在内存里存 Cookie 的 CookieJar。
 *
 * 登录时用它收 `Set-Cookie`，之后按域拼出 `Cookie` 头（对应 TS 侧 tough-cookie 的
 * `jar.getCookieStringSync('https://mobilelearn.chaoxing.com')`）。
 * Cookie 只在内存里，**不落盘、不写日志**。
 */
class SimpleCookieJar : CookieJar {

    private val store = LinkedHashMap<String, Cookie>()

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        synchronized(store) {
            for (c in cookies) store[key(c)] = c
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> = synchronized(store) {
        val now = System.currentTimeMillis()
        store.values.filter {
            !expired(it, now) && domainMatches(url.host, it.domain) && pathMatches(url.encodedPath, it.path)
        }
    }

    /** 某个域可用的 Cookie 串（`k=v; k2=v2`） */
    fun cookieHeaderFor(host: String, path: String = "/"): String = synchronized(store) {
        val now = System.currentTimeMillis()
        store.values
            .filter { !expired(it, now) && domainMatches(host, it.domain) && pathMatches(path, it.path) }
            .joinToString("; ") { "${it.name}=${it.value}" }
    }

    /** 取某个 Cookie 的值（登录后取 UID / fid 用） */
    fun cookieValue(name: String): String? = synchronized(store) {
        store.values.firstOrNull { it.name == name }?.value
    }

    private fun key(c: Cookie): String = "${c.name}@${c.domain}${c.path}"

    private fun expired(c: Cookie, now: Long): Boolean = c.expiresAt != Long.MAX_VALUE && c.expiresAt <= now

    private fun domainMatches(host: String, cookieDomain: String): Boolean {
        val d = cookieDomain.removePrefix(".").lowercase()
        val h = host.lowercase()
        return h == d || h.endsWith(".$d")
    }

    private fun pathMatches(requestPath: String, cookiePath: String): Boolean {
        val p = if (cookiePath.isEmpty()) "/" else cookiePath
        if (requestPath == p) return true
        if (!requestPath.startsWith(p)) return false
        return p.endsWith("/") || requestPath.startsWith("$p/")
    }
}

/** 学习通 HTTP 调用：统一超时与 Cookie 头；不打印任何请求头里的凭据 */
object Http {

    private val base: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    /** 带独立 CookieJar 的客户端（登录用；其余接口直接带 Cookie 头，用共享客户端） */
    fun client(jar: CookieJar): OkHttpClient = base.newBuilder().cookieJar(jar).build()

    suspend fun get(
        url: String,
        headers: Map<String, String> = emptyMap(),
        client: OkHttpClient = base,
    ): HttpResult = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url(url)
        for ((k, v) in headers) builder.header(k, v)
        execute(client, builder.get().build())
    }

    /** 表单 POST；Content-Type 由请求体带上（学习通没有它会收到空参数并回「参数为空」） */
    suspend fun postForm(
        url: String,
        form: Map<String, String>,
        headers: Map<String, String> = emptyMap(),
        client: OkHttpClient = base,
    ): HttpResult = withContext(Dispatchers.IO) {
        val body = form.entries
            .joinToString("&") { (k, v) -> "${encode(k)}=${encode(v)}" }
            .toRequestBody(FORM_MEDIA_TYPE)
        val builder = Request.Builder().url(url)
        for ((k, v) in headers) builder.header(k, v)
        execute(client, builder.post(body).build())
    }

    /** 查询串参数编码 */
    fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun execute(client: OkHttpClient, request: Request): HttpResult = try {
        client.newCall(request).execute().use { resp ->
            HttpResult(resp.code, resp.body?.string().orEmpty())
        }
    } catch (_: Exception) {
        HttpResult(0, "")
    }

    private val FORM_MEDIA_TYPE = "application/x-www-form-urlencoded".toMediaType()
}
