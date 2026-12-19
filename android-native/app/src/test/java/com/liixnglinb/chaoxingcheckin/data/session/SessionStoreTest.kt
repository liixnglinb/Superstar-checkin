package com.liixnglinb.chaoxingcheckin.data.session

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** data/session 的会话存储单测：读写、跨实例持久化、损坏文件容错 */
class SessionStoreTest {

    private fun tempFile(name: String = "session.json"): File =
        File(Files.createTempDirectory("session-store").toFile(), name)

    @Test
    fun putGetRemove() {
        val store = JsonFileSessionStore(tempFile())
        assertNull(store.get("cookie_13800000000"))
        store.put("cookie_13800000000", "UID=1; fid=2")
        store.put("uid_13800000000", "1")
        assertEquals("UID=1; fid=2", store.get("cookie_13800000000"))
        assertEquals("1", store.get("uid_13800000000"))
        store.remove("uid_13800000000")
        assertNull(store.get("uid_13800000000"))
    }

    @Test
    fun valuesSurviveNewInstance() {
        val file = tempFile()
        JsonFileSessionStore(file).put("cookie_a", "v1")

        val again = JsonFileSessionStore(file)
        assertEquals("v1", again.get("cookie_a"))
    }

    @Test
    fun corruptFileStartsEmpty() {
        val file = tempFile()
        file.writeText("{ 这不是 JSON")

        val store = JsonFileSessionStore(file)
        assertNull(store.get("cookie_a"))
        // 损坏后仍可正常写入
        store.put("cookie_a", "v2")
        assertEquals("v2", JsonFileSessionStore(file).get("cookie_a"))
    }

    @Test
    fun nonStringValuesAreIgnored() {
        val file = tempFile()
        file.writeText("""{"cookie_a":"v1","uid_a":123}""")

        val store = JsonFileSessionStore(file)
        assertEquals("v1", store.get("cookie_a"))
        // 数字不读进来：调用方一律按字符串取，避免类型歧义
        assertNull(store.get("uid_a"))
    }
}
