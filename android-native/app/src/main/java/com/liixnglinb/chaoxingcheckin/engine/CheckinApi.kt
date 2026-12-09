package com.liixnglinb.chaoxingcheckin.engine

import com.liixnglinb.chaoxingcheckin.data.net.Http
import com.liixnglinb.chaoxingcheckin.data.net.Json
import com.liixnglinb.chaoxingcheckin.data.net.NetConstants
import org.json.JSONObject

/** 提交签到用的参数（对应 `stuSignajax` 的查询串） */
data class SignParams(
    val name: String,
    val activeId: String,
    val uid: Long,
    val address: String = "",
    val latitude: Double = -1.0,
    val longitude: Double = -1.0,
    val fid: Long = 0L,
    val enc: String = "",
    val objectId: String = "",
    /** 位置签到固定带 `ifTiJiao=1`；其余类型按地址是否为空决定 */
    val ifTiJiao: Boolean = false,
)

/**
 * 签到相关的学习通接口（移植自桌面端 `src/core/checkin-engine.ts`）。
 *
 * 解析与判定都是纯函数（`parseDetail` / `pickCoordinate` / `isSuccessfulMessage` /
 * `normalizeSubmitResponse` / `extractAnalysisCode`），可单元测试。
 * 安全：日志只写 activeId、账号名与平台返回的判定文本，绝不输出 Cookie、enc。
 */
object CheckinApi {

    private const val UNSUPPORTED_GESTURE = "手势签到无法自动完成，请在手机学习通 APP 内手动签到"
    private const val UNSUPPORTED_PHOTO = "拍照签到需要本人到场拍摄，已停止支持，请在手机学习通 APP 内手动签到"

    private fun headers(cookie: String): Map<String, String> =
        mapOf("Cookie" to cookie, "User-Agent" to NetConstants.MOBILE_AGENT)

    /** 查签到活动详情；`result` 不为 1 抛异常 */
    suspend fun getDetail(cookie: String, activeId: String): ActivityDetail {
        val resp = Http.get(
            "${NetConstants.CHECKIN_DETAIL_URL}?activeId=${Http.encode(activeId)}",
            headers(cookie),
        )
        if (resp.code == 0) throw IllegalStateException("活动详情接口连不上（网络异常）")
        val root = Json.parseObject(resp.body)
            ?: throw IllegalStateException("活动详情接口返回的不是 JSON（HTTP ${resp.code}）")
        if (Json.text(root, "result") != "1") {
            throw IllegalStateException("查询签到详情失败，activeId=$activeId")
        }
        return parseDetail(root.optJSONObject("data") ?: JSONObject())
    }

    /**
     * 解析活动详情（纯函数）。
     *
     * 类型映射与桌面端一致：`otherId` 2 = 二维码、3 = 手势（不处理）、4 = 位置；
     * 其余看 `ifphoto`（拍照不处理），都不是就是普通签到。
     */
    fun parseDetail(d: JSONObject): ActivityDetail {
        val type: CheckinType
        var unsupported = ""
        when (Json.pickLong(d, "otherId").toInt()) {
            2 -> type = CheckinType.QR
            3 -> {
                type = CheckinType.NORMAL
                unsupported = UNSUPPORTED_GESTURE
            }
            4 -> type = CheckinType.LOCATION
            else -> {
                type = CheckinType.NORMAL
                if (Json.truthy(d, "ifphoto")) unsupported = UNSUPPORTED_PHOTO
            }
        }
        // 位置签到：教师坐标三组字段依次兜底（实测第一组可能是空串、locationRange 可能是 null）
        val lat = pickCoordinate(
            Json.text(d, "locationLatitude"),
            Json.text(d, "latitude"),
            Json.text(d, "locationLatitude_gd"),
        )
        val lon = pickCoordinate(
            Json.text(d, "locationLongitude"),
            Json.text(d, "longitude"),
            Json.text(d, "locationLongitude_gd"),
        )
        return ActivityDetail(
            type = type,
            unsupportedReason = unsupported,
            teacherAddress = Json.text(d, "locationText"),
            teacherLat = lat,
            teacherLon = lon,
            teacherRange = Json.text(d, "locationRange"),
        )
    }

    /**
     * 取第一个「看起来是真坐标」的值（纯函数）。
     * 空串 / 非数字 / 0 都算无效（学习通实测会把没坐标的字段下发成空串）；全部无效返回 null。
     */
    fun pickCoordinate(vararg values: String): Double? {
        for (v in values) {
            val s = v.trim()
            if (s.isEmpty()) continue
            val n = s.toDoubleOrNull() ?: continue
            if (!n.isFinite() || n == 0.0) continue
            return n
        }
        return null
    }

    /** preSign + analysis（analysis 可选，失败不影响签到） */
    suspend fun preSign(cookie: String, activeId: String, uid: Long, courseId: String, classId: String) {
        val url = "${NetConstants.PRE_SIGN_URL}" +
            "?courseId=${Http.encode(courseId)}&classId=${Http.encode(classId)}" +
            "&activePrimaryId=${Http.encode(activeId)}" +
            "&general=1&sys=1&ls=1&appType=15&tid=&uid=$uid&ut=s"
        Http.get(url, headers(cookie))

        try {
            val analysis = Http.get(
                "${NetConstants.ANALYSIS_URL}?vs=1&DB_STRATEGY=RANDOM&aid=${Http.encode(activeId)}",
                headers(cookie),
            )
            val code = extractAnalysisCode(analysis.body)
            if (code.isNotEmpty()) {
                Http.get(
                    "${NetConstants.ANALYSIS2_URL}?DB_STRATEGY=RANDOM&code=${Http.encode(code)}",
                    headers(cookie),
                )
            }
        } catch (_: Exception) {
            /* analysis 可选 */
        }
    }

    /** 从 analysis 返回的脚本里抠出动态 code（纯函数）；抠不到返回空串 */
    fun extractAnalysisCode(text: String): String {
        val marker = "code='+\\'"
        val idx = text.indexOf(marker)
        if (idx <= 0) return ""
        var code = text.substring(idx + marker.length)
        val end = code.indexOf("\\'")
        if (end > 0) code = code.substring(0, end)
        return code
    }

    /** 提交签到，返回平台给的判定文本 */
    suspend fun submitSign(cookie: String, params: SignParams): String {
        val url = StringBuilder("${NetConstants.SIGN_AJAX_URL}")
            .append("?name=${Http.encode(params.name)}")
            .append("&address=${Http.encode(params.address)}")
            .append("&activeId=${Http.encode(params.activeId)}")
            .append("&uid=${params.uid}")
            .append("&clientip=")
            .append("&latitude=${params.latitude}")
            .append("&longitude=${params.longitude}")
            .append("&fid=${params.fid}")
            .append("&appType=15")
        if (params.enc.isNotEmpty()) url.append("&enc=${Http.encode(params.enc)}")
        if (params.objectId.isNotEmpty()) url.append("&objectId=${Http.encode(params.objectId)}")
        if (params.ifTiJiao) url.append("&ifTiJiao=1")

        val resp = Http.get(url.toString(), headers(cookie))
        if (resp.code == 0) throw IllegalStateException("签到提交连不上（网络异常）")
        return normalizeSubmitResponse(resp.body)
    }

    /** 把提交响应统一成一句文本（纯函数）：对象按 status / success 判成功，否则拼出失败原因 */
    fun normalizeSubmitResponse(body: String): String {
        val obj = Json.parseObject(body) ?: return body
        if (Json.truthy(obj, "status") || Json.truthy(obj, "success")) return "success"
        val mes = Json.firstNonEmpty(
            Json.text(obj, "mes"),
            Json.text(obj, "msg"),
            Json.text(obj, "message"),
        )
        return if (mes.isNotEmpty()) "failed: $mes" else "failed: $obj"
    }

    /** 签到后二次核对：回查活动详情里的状态字段，确认真的签上了 */
    suspend fun verifyCheckin(cookie: String, activeId: String): VerifyResult {
        val resp = Http.get(
            "${NetConstants.CHECKIN_DETAIL_URL}?activeId=${Http.encode(activeId)}",
            headers(cookie),
        )
        val root = Json.parseObject(resp.body) ?: return VerifyResult(false, false)
        if (Json.text(root, "result") != "1") return VerifyResult(false, false)
        val d = root.optJSONObject("data") ?: return VerifyResult(false, false)
        for (k in VERIFY_FIELDS) {
            if (!d.has(k)) continue
            val v = d.opt(k)
            if (v == null || v === JSONObject.NULL) continue
            val text = Json.text(d, k)
            val signed = (v is Number && v.toInt() == 1) ||
                v == true ||
                text == "1" ||
                text.equals("true", true)
            return VerifyResult(signed, true, k)
        }
        // 接口没给任何可判定的字段：如实标注「核对不了」，不冒充确认成功
        return VerifyResult(false, false)
    }

    /**
     * 统一成功判定（纯函数，移植自 `src/utils/checkin-result.ts`）。
     * 失败描述与「未确认」不能被「成功」子串误判。
     */
    fun isSuccessfulMessage(value: String): Boolean {
        val text = value.trim()
        if (FAIL_RE.containsMatchIn(text)) return false
        return SUCCESS_PREFIX_RE.containsMatchIn(text) || SUCCESS_RE.containsMatchIn(text)
    }

    private val VERIFY_FIELDS = listOf("signState", "stuSignState", "ifSign", "isSign", "isSignIn")
    private val FAIL_RE = Regex("失败|未确认|未签到|unsuccessful|^failed\\b", RegexOption.IGNORE_CASE)
    private val SUCCESS_PREFIX_RE = Regex("^success(?:\\s|\\[|$)", RegexOption.IGNORE_CASE)
    private val SUCCESS_RE = Regex("签到成功|您已签到|✅")
}
