package com.liixnglinb.chaoxingcheckin.scan

/** 二维码里带的信息：活动编号（部分码不含）+ 签到密钥 enc */
data class QrPayload(val aid: String, val enc: String)

/**
 * 从二维码文本里解析 aid + enc（纯函数，移植自桌面端 `src/utils/qr-decoder.ts` 的 `extractPayload`）。
 *
 * 依次尝试：`SIGNIN:` 串 → 带 `aid` / `activeId` / `id` 的链接 → 旧版 `e?aid=…&enc=…` → 只有 `enc=`。
 */
object QrPayloadParser {

    private val SIGNIN_RE =
        Regex("SIGNIN:.*?aid=(\\d+).*?enc=([\\dA-Fa-f]+)", RegexOption.IGNORE_CASE)
    private val URL_RE =
        Regex("[?&](?:activeId|aid|id)=(\\d+).*?[?&]enc=([\\dA-Fa-f]+)", RegexOption.IGNORE_CASE)
    private val LEGACY_RE =
        Regex("(SIGNIN:|e\\?).*(aid=|id=)(\\d+)(&.*)?&enc=([\\dA-Fa-f]+)", RegexOption.IGNORE_CASE)
    private val ENC_ONLY_RE = Regex("enc=([\\dA-Fa-f]+)", RegexOption.IGNORE_CASE)

    /** 解析不出 enc 返回 null */
    fun extract(text: String): QrPayload? {
        val content = text.trim()
        if (content.isEmpty()) return null
        SIGNIN_RE.find(content)?.let { return QrPayload(it.groupValues[1], it.groupValues[2]) }
        URL_RE.find(content)?.let { return QrPayload(it.groupValues[1], it.groupValues[2]) }
        LEGACY_RE.find(content)?.let { return QrPayload(it.groupValues[3], it.groupValues[5]) }
        ENC_ONLY_RE.find(content)?.let { return QrPayload("", it.groupValues[1]) }
        return null
    }
}
