package com.liixnglinb.chaoxingcheckin.data.net

/**
 * 学习通接口常量与默认值（与桌面端 `src/constants.ts` 一一对应，改动要两边一起改）。
 *
 * 环信相关常量（appKey / IM 与 REST 服务器 / token 接口）不在这里，在 `im/ImConnection.kt` 与 `im/ImToken.kt`。
 */
object NetConstants {

    const val PC_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"

    const val MOBILE_AGENT =
        "Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/UQ1A.240205.002) " +
            "com.chaoxing.mobile/ChaoXingStudy_3_6.2.8_android_phone_680_72 " +
            "(@Kalimdor)_a3b9f2c8e1d7456098b7c6d5e4f3a2b1"

    // —— 接口 ——
    const val LOGIN_URL = "https://passport2-api.chaoxing.com/v11/loginregister"
    const val USER_INFO_URL = "https://sso.chaoxing.com/apis/login/userLogin4Uname.do"

    const val PRE_SIGN_URL = "https://mobilelearn.chaoxing.com/newsign/preSign"
    const val ANALYSIS_URL = "https://mobilelearn.chaoxing.com/pptSign/analysis"
    const val ANALYSIS2_URL = "https://mobilelearn.chaoxing.com/pptSign/analysis2"
    const val SIGN_AJAX_URL = "https://mobilelearn.chaoxing.com/pptSign/stuSignajax"
    const val CHECKIN_DETAIL_URL = "https://mobilelearn.chaoxing.com/v2/apis/active/getPPTActiveInfo"

    const val COURSE_LIST_URL = "https://mooc1-api.chaoxing.com/mycourse/backclazzdata"
    const val ACTIVITY_LIST_URL = "https://mobilelearn.chaoxing.com/v2/apis/active/student/activelist"

    /** 登录后取 Cookie 串用的域（与 TS 侧 `jar.getCookieStringSync` 一致） */
    const val COOKIE_DOMAIN = "mobilelearn.chaoxing.com"

    // —— 默认值（与 DEFAULTS 对齐） ——
    const val POLL_INTERVAL_MS = 30_000L
    const val POLL_JITTER_S = 15
    const val CHECKIN_DELAY_MIN_S = 15
    const val CHECKIN_DELAY_MAX_S = 45
    const val RETRY_MAX = 3
    const val RETRY_DELAY_MS = 5_000L
    const val GPS_DRIFT_MIN_M = 5
    const val GPS_DRIFT_MAX_M = 30
    const val GEO_RADIUS_M = 10
    const val REPORT_HOUR = 22
    const val TRIANGULATE_RADIUS_M = 50
    const val VERIFY_ENABLED = true
    const val MAX_HISTORY = 500
    const val MAX_LEARNED_LOC = 50
}
