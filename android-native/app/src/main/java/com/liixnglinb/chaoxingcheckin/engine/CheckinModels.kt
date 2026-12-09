package com.liixnglinb.chaoxingcheckin.engine

/** 签到类型 */
enum class CheckinType { NORMAL, QR, LOCATION }

/**
 * 活动详情。
 *
 * @param unsupportedReason 手势 / 拍照签到时给一句原因（这两种本应用不处理，由用户在学习通里手动完成）
 * @param teacherLat / [teacherLon] 教师发布坐标：**只用于诊断与展示**；位置签到提交只用预设位置
 */
data class ActivityDetail(
    val type: CheckinType,
    val unsupportedReason: String = "",
    val teacherAddress: String = "",
    val teacherLat: Double? = null,
    val teacherLon: Double? = null,
    val teacherRange: String = "",
)

/** 签到后二次核对的结果：`checked = false` 表示接口没给出可判定字段或请求失败（不冒充确认成功） */
data class VerifyResult(val signed: Boolean, val checked: Boolean, val field: String = "")

/** 一个账号的一次签到结果 */
data class CheckinResult(
    val account: String,
    val accountName: String,
    val success: Boolean,
    val message: String,
    val type: CheckinType,
    val courseName: String,
    val aid: String,
    val timestamp: Long = System.currentTimeMillis(),
    val durationMs: Long = 0L,
)

/** 等用户选位置的挂起签到（保存预设位置后重放） */
data class PendingLocationItem(
    val aid: String,
    val courseId: String,
    val classId: String,
    val courseName: String,
)

/** 引擎用到的时序与阈值 */
object CheckinTiming {

    /** 位置签到：收到后第 10 秒 ~ 第 30 秒之间随机时刻签 */
    const val LOCATION_DELAY_MIN_S = 10
    const val LOCATION_DELAY_MAX_S = 30

    /** 位置签到漂移半径（米）：在预设坐标周围取点，默认 10 米 */
    const val LOCATION_RADIUS_M = 10

    const val RETRY_MAX = 3
    const val RETRY_DELAY_MS = 5_000L

    /** 二维码签到的重试间隔（比普通签到短，扫码后要尽快签上） */
    const val QR_RETRY_DELAY_MS = 3_000L

    /** 签到后二次核对：提交成功后回查平台，确认真的签上了 */
    const val VERIFY_ENABLED = true
}
