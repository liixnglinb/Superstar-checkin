package com.liixnglinb.chaoxingcheckin.spike

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

/** 阶段 0 的纯函数单测：protobuf 解析、IM 口令形状判定、签到消息识别 */
class SpikePureTest {

    // —— 极简 protobuf 编码（只为造测试数据）——

    private fun varint(v: Long): ByteArray {
        val out = mutableListOf<Byte>()
        var x = v
        while (true) {
            val b = (x and 0x7F).toByte()
            x = x ushr 7
            if (x == 0L) {
                out.add(b)
                break
            }
            out.add((b.toInt() or 0x80).toByte())
        }
        return out.toByteArray()
    }

    private fun tag(field: Int, wire: Int): ByteArray = varint(((field shl 3) or wire).toLong())

    private fun lenField(field: Int, payload: ByteArray): ByteArray =
        tag(field, 2) + varint(payload.size.toLong()) + payload

    private fun keyValue(key: String, type: Int, stringValue: String): ByteArray =
        lenField(1, key.toByteArray()) + tag(2, 0) + varint(type.toLong()) +
            lenField(6, stringValue.toByteArray())

    private fun messageBody(ext: ByteArray): ByteArray = lenField(5, ext)

    private fun meta(timestamp: Long, payload: ByteArray): ByteArray =
        tag(4, 0) + varint(timestamp) + lenField(6, payload)

    private fun base64(bytes: ByteArray): String =
        java.util.Base64.getEncoder().encodeToString(bytes)

    @Test
    fun base64DecodeMatchesStandard() {
        assertEquals("hello", String(Proto.base64ToBytes("aGVsbG8=")))
        assertEquals(0, Proto.base64ToBytes("").size)
        // 非法字符直接跳过，不抛错
        assertEquals("hello", String(Proto.base64ToBytes("aGVs bG8=")))
    }

    @Test
    fun roamingMessageDecodesAttachment() {
        val json = """{"attachmentType":15,"att_chat_course":{"aid":123,"atype":74,"title":"课堂签到"}}"""
        val b64 = base64(meta(1700000000000L, messageBody(keyValue("attachment", 8, json))))
        val decoded = Proto.decodeRoamingMessage(b64)
        assertNotNull("应能解出 Meta + MessageBody", decoded)
        assertEquals(1700000000000L, decoded!!.first.timestamp)
        assertEquals(json, Proto.extString(decoded.second, "attachment"))
    }

    @Test
    fun brokenDataReturnsNull() {
        assertEquals(null, Proto.decodeRoamingMessage("!!!"))
        assertEquals(null, Proto.decodeRoamingMessage(base64(byteArrayOf(1, 2, 3))))
    }

    @Test
    fun imPasswordNonHexUsesRaw() {
        val r = ImSpike.resolveImPassword("ab12cd")
        assertEquals("raw", r.source)
        assertEquals("ab12cd", r.password)
    }

    @Test
    fun imPasswordHexDesIsDecrypted() {
        val key = SecretKeySpec("SL2(M/eD".toByteArray(Charsets.US_ASCII), "DES")
        val cipher = Cipher.getInstance("DES/ECB/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val encrypted = cipher.doFinal("secret".toByteArray())
        val hex = encrypted.joinToString("") { "%02x".format(it) }
        val r = ImSpike.resolveImPassword(hex)
        assertEquals("des", r.source)
        assertEquals("secret", r.password)
    }

    @Test
    fun checkinActivityRulesMatchTs() {
        assertTrue(ImSpike.isCheckinActivity(JSONObject("""{"atype":2}""")))
        assertTrue(ImSpike.isCheckinActivity(JSONObject("""{"atype":74}""")))
        assertTrue(ImSpike.isCheckinActivity(JSONObject("""{"atype":0,"title":"课堂签到"}""")))
        assertTrue(ImSpike.isCheckinActivity(JSONObject("""{"atype":0,"pcUrl":"https://x/sign?a=1"}""")))
        assertFalse(ImSpike.isCheckinActivity(JSONObject("""{"atype":1}""")))
        assertFalse(ImSpike.isCheckinActivity(JSONObject("""{"atype":0,"title":"作业"}""")))
    }
}
