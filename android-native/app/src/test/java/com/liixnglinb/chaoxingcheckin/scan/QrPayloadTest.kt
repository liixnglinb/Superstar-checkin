package com.liixnglinb.chaoxingcheckin.scan

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 扫码 payload 解析单测（与桌面端 tests 里的二维码正则用例对齐） */
class QrPayloadTest {

    @Test
    fun signinString() {
        val p = QrPayloadParser.extract("SIGNIN:aid=12345678&enc=ABCDEF1234567890")
        assertEquals("12345678", p?.aid)
        assertEquals("ABCDEF1234567890", p?.enc)
    }

    @Test
    fun urlWithActiveIdOrAid() {
        val active = QrPayloadParser.extract(
            "https://mobilelearn.chaoxing.com/newsign/preSign?activeId=123&enc=abc123",
        )
        assertEquals("123", active?.aid)
        assertEquals("abc123", active?.enc)

        val aid = QrPayloadParser.extract("https://x.com/?aid=9&foo=1&enc=FF")
        assertEquals("9", aid?.aid)
        assertEquals("FF", aid?.enc)

        val id = QrPayloadParser.extract("https://x.com/?id=77&enc=0a1B")
        assertEquals("77", id?.aid)
        assertEquals("0a1B", id?.enc)
    }

    @Test
    fun legacyAndEncOnly() {
        val legacy = QrPayloadParser.extract("e?aid=5&enc=AB12")
        assertEquals("5", legacy?.aid)
        assertEquals("AB12", legacy?.enc)

        val encOnly = QrPayloadParser.extract("随便一段文字 enc=DEADBEEF 结束")
        assertEquals("", encOnly?.aid)
        assertEquals("DEADBEEF", encOnly?.enc)
    }

    @Test
    fun withoutEncIsNull() {
        assertNull(QrPayloadParser.extract("https://x.com/?aid=1"))
        assertNull(QrPayloadParser.extract(""))
        assertNull(QrPayloadParser.extract("   "))
    }
}
