package com.liixnglinb.chaoxingcheckin.im

/**
 * 环信漫游消息的最小 protobuf 解析（不引 protobuf 运行时，自己按线格式读）。
 *
 * 字段号取自 Easemob Web SDK 里的 easemob.pb 定义（与 TS 侧 im-groups.ts 一致）：
 *   Meta        1 id(uint64) 2 from(JID) 3 to(JID) 4 timestamp(uint64) 5 ns(enum) 6 payload(bytes) 7 routetype(enum)
 *   MessageBody 1 type(enum) 2 from 3 to 4 contents(repeated) 5 ext(repeated KeyValue) 6 ackMessageId 7 msgConfig 8 ackContent
 *   KeyValue    1 key(string) 2 type(enum) 3 varintValue(int64) 4 floatValue(float) 5 doubleValue(double) 6 stringValue(string)
 *
 * 只解本项目用得到的字段，其余字段按线格式跳过；解析失败一律返回 null，不抛异常。
 * 为什么要自己解：IM 长连接没连上（握手失败 / 被系统掐断）时也要能解出班级群漫游消息里的签到。
 */
object ImProto {

    private const val WIRE_VARINT = 0
    private const val WIRE_FIXED64 = 1
    private const val WIRE_LEN = 2
    private const val WIRE_FIXED32 = 5

    class Reader(private val buf: ByteArray, private var pos: Int = 0, private val limit: Int = buf.size) {

        fun done(): Boolean = pos >= limit

        /** 读一个 tag：field = tag ushr 3，wire = tag and 7 */
        fun tag(): Int = readVarint().toInt()

        fun readVarint(): Long {
            var result = 0L
            var shift = 0
            while (pos < limit) {
                val b = buf[pos++].toLong() and 0xFF
                result = result or ((b and 0x7F) shl shift)
                if (b and 0x80L == 0L) return result
                shift += 7
                if (shift > 63) throw IllegalArgumentException("varint 过长")
            }
            throw IllegalArgumentException("varint 截断")
        }

        fun readBytes(): ByteArray {
            val len = readVarint().toInt()
            if (len < 0 || pos + len > limit) throw IllegalArgumentException("长度越界")
            val out = buf.copyOfRange(pos, pos + len)
            pos += len
            return out
        }

        fun readString(): String = String(readBytes(), Charsets.UTF_8)

        fun readFixed32(): Int {
            if (pos + 4 > limit) throw IllegalArgumentException("fixed32 截断")
            var v = 0
            for (i in 3 downTo 0) v = (v shl 8) or (buf[pos + i].toInt() and 0xFF)
            pos += 4
            return v
        }

        fun readFixed64(): Long {
            if (pos + 8 > limit) throw IllegalArgumentException("fixed64 截断")
            var v = 0L
            for (i in 7 downTo 0) v = (v shl 8) or (buf[pos + i].toLong() and 0xFF)
            pos += 8
            return v
        }

        fun skip(wire: Int) {
            when (wire) {
                WIRE_VARINT -> readVarint()
                WIRE_FIXED64 -> readFixed64()
                WIRE_LEN -> readBytes()
                WIRE_FIXED32 -> readFixed32()
                else -> throw IllegalArgumentException("未知线格式 $wire")
            }
        }
    }

    data class KeyValue(
        val key: String,
        val type: Int,
        val varintValue: Long?,
        val floatValue: Float?,
        val doubleValue: Double?,
        val stringValue: String?,
    )

    data class MessageBody(val ext: List<KeyValue>)

    data class Meta(
        val id: Long,
        val from: String,
        val to: String,
        val timestamp: Long,
        val ns: Int,
        val routetype: Int,
        val payload: ByteArray?,
    )

    fun parseMeta(bytes: ByteArray): Meta? = try {
        var id = 0L
        var from = ""
        var to = ""
        var timestamp = 0L
        var ns = 0
        var routetype = 0
        var payload: ByteArray? = null
        val r = Reader(bytes)
        while (!r.done()) {
            val t = r.tag()
            val field = t ushr 3
            val wire = t and 7
            when {
                field == 1 && wire == WIRE_VARINT -> id = r.readVarint()
                field == 2 && wire == WIRE_LEN -> from = r.readString()
                field == 3 && wire == WIRE_LEN -> to = r.readString()
                field == 4 && wire == WIRE_VARINT -> timestamp = r.readVarint()
                field == 5 && wire == WIRE_VARINT -> ns = r.readVarint().toInt()
                field == 6 && wire == WIRE_LEN -> payload = r.readBytes()
                field == 7 && wire == WIRE_VARINT -> routetype = r.readVarint().toInt()
                else -> r.skip(wire)
            }
        }
        Meta(id, from, to, timestamp, ns, routetype, payload)
    } catch (_: Exception) {
        null
    }

    fun parseMessageBody(bytes: ByteArray): MessageBody? = try {
        val ext = mutableListOf<KeyValue>()
        val r = Reader(bytes)
        while (!r.done()) {
            val t = r.tag()
            val field = t ushr 3
            val wire = t and 7
            if (field == 5 && wire == WIRE_LEN) {
                parseKeyValue(r.readBytes())?.let { ext.add(it) }
            } else {
                r.skip(wire)
            }
        }
        MessageBody(ext)
    } catch (_: Exception) {
        null
    }

    fun parseKeyValue(bytes: ByteArray): KeyValue? = try {
        var key = ""
        var type = 0
        var varintValue: Long? = null
        var floatValue: Float? = null
        var doubleValue: Double? = null
        var stringValue: String? = null
        val r = Reader(bytes)
        while (!r.done()) {
            val t = r.tag()
            val field = t ushr 3
            val wire = t and 7
            when {
                field == 1 && wire == WIRE_LEN -> key = r.readString()
                field == 2 && wire == WIRE_VARINT -> type = r.readVarint().toInt()
                field == 3 && wire == WIRE_VARINT -> varintValue = r.readVarint()
                field == 4 && wire == WIRE_FIXED32 -> floatValue = Float.fromBits(r.readFixed32())
                field == 5 && wire == WIRE_FIXED64 -> doubleValue = Double.fromBits(r.readFixed64())
                field == 6 && wire == WIRE_LEN -> stringValue = r.readString()
                else -> r.skip(wire)
            }
        }
        KeyValue(key, type, varintValue, floatValue, doubleValue, stringValue)
    } catch (_: Exception) {
        null
    }

    /** Base64 → 字节（纯 Kotlin 实现：Android 24 上没有 java.util.Base64，单元测试里也没有 android.util.Base64） */
    fun base64ToBytes(b64: String): ByteArray {
        val s = b64.filter { !it.isWhitespace() }.trimEnd('=')
        if (s.isEmpty()) return ByteArray(0)
        val out = ByteArray(s.length * 3 / 4)
        var buffer = 0
        var bits = 0
        var idx = 0
        for (c in s) {
            val v = when (c) {
                in 'A'..'Z' -> c - 'A'
                in 'a'..'z' -> c - 'a' + 26
                in '0'..'9' -> c - '0' + 52
                '+' -> 62
                '/' -> 63
                else -> continue
            }
            buffer = (buffer shl 6) or v
            bits += 6
            if (bits >= 8) {
                bits -= 8
                if (idx < out.size) out[idx++] = ((buffer shr bits) and 0xFF).toByte()
            }
        }
        return if (idx == out.size) out else out.copyOf(idx)
    }

    /** 一条漫游消息：Base64 → Meta → payload → MessageBody；解不出来返回 null */
    fun decodeRoamingMessage(b64: String): Pair<Meta, MessageBody>? {
        if (b64.isEmpty()) return null
        val meta = parseMeta(base64ToBytes(b64)) ?: return null
        val payload = meta.payload ?: return null
        val body = parseMessageBody(payload) ?: return null
        return meta to body
    }

    /** MessageBody.ext 里找指定 key 的字符串值（attachment 是 JSON_STRING） */
    fun extString(body: MessageBody, key: String): String? =
        body.ext.firstOrNull { it.key == key }?.stringValue
}
