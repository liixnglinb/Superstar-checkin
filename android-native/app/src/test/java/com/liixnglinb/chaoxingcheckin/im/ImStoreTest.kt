package com.liixnglinb.chaoxingcheckin.im

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** 数据层纯逻辑单测：缓存编解码、aid 去重、时间排序、队列 → 课程回填、游标推进 */
class ImStoreTest {

    private fun tempDir(): File = Files.createTempDirectory("im-store").toFile()

    private fun message(
        aid: String,
        timestamp: Long = 0L,
        source: String = "q1@conference.easemob.com",
        courseName: String = "",
        courseId: String = "",
        classId: String = "",
    ) = ImCheckinDetect.CheckinMessage(
        aid = aid,
        courseId = courseId,
        classId = classId,
        courseName = courseName,
        title = "课堂签到",
        atype = 74,
        atypeName = "",
        timestamp = timestamp,
        source = source,
    )

    @Test
    fun flushThenLoadKeepsMessagesNewestFirst() {
        val dir = tempDir()
        val store = ImStore(File(dir, "im-cache.json"))
        store.load()
        store.put(message("1", 1000L))
        store.put(message("2", 2000L))
        store.flush()

        val again = ImStore(File(dir, "im-cache.json"))
        again.load()
        assertEquals(2, again.size())
        assertEquals(listOf("2", "1"), again.recent(10).map { it.message.aid })
    }

    @Test
    fun corruptCacheStartsEmpty() {
        val dir = tempDir()
        val file = File(dir, "im-cache.json")
        file.writeText("{ 这不是 JSON")

        val store = ImStore(file)
        store.load()
        assertEquals(0, store.size())
        assertNull(store.queueInfo("q1@conference.easemob.com"))
    }

    @Test
    fun acceptDeduplicatesWithinWindow() {
        val store = ImStore(File(tempDir(), "im-cache.json"))
        store.load()
        val now = 1_000_000L
        assertTrue(store.accept(message("1"), now))
        assertFalse(store.accept(message("1"), now + 1000L))
        assertTrue(store.accept(message("1"), now + ImStore.DEDUPE_WINDOW_MS + 1L))
        // 没有 aid 的消息一律不放行
        assertFalse(store.accept(message(""), now))
    }

    @Test
    fun dedupeSurvivesRestart() {
        val dir = tempDir()
        val now = System.currentTimeMillis()
        val store = ImStore(File(dir, "im-cache.json"))
        store.load()
        assertTrue(store.accept(message("1"), now))
        store.flush()

        val again = ImStore(File(dir, "im-cache.json"))
        again.load()
        assertFalse(again.accept(message("1"), now + 1000L))
    }

    @Test
    fun chronologicalPutsUnknownTimestampsLast() {
        val list = listOf(message("b", 200L), message("a", 100L), message("c", 0L))
        assertEquals(listOf("a", "b", "c"), ImStore.chronological(list).map { it.aid })
    }

    @Test
    fun enrichFillsMissingCourseFieldsFromQueue() {
        val store = ImStore(File(tempDir(), "im-cache.json"))
        store.load()
        store.rememberQueue(
            ImRoaming.ImQueue("q1@conference.easemob.com", ImRoaming.KIND_GROUP, "高等数学", "c1", "k1"),
        )

        val filled = store.enrich(message("1"))
        assertEquals("高等数学", filled.courseName)
        assertEquals("c1", filled.courseId)
        assertEquals("k1", filled.classId)

        // 消息自带的字段不被覆盖
        val keep = store.enrich(message("2", courseName = "自带课程"))
        assertEquals("自带课程", keep.courseName)

        // 没有映射的来源（实时推送）原样返回
        val raw = store.enrich(message("3", source = "push"))
        assertEquals("", raw.courseName)
    }

    @Test
    fun queueCursorOnlyMovesForward() {
        val store = ImStore(File(tempDir(), "im-cache.json"))
        store.load()
        store.rememberQueue(ImRoaming.ImQueue("q2@easemob.com", ImRoaming.KIND_CHAT, "课程", "c", "k"))

        assertEquals(0L, store.lastTimestamp("q2@easemob.com"))
        store.markQueueTimestamp("q2@easemob.com", 500L)
        assertEquals(500L, store.lastTimestamp("q2@easemob.com"))
        store.markQueueTimestamp("q2@easemob.com", 300L)
        assertEquals(500L, store.lastTimestamp("q2@easemob.com"))
        // 没记住过的队列不建游标
        store.markQueueTimestamp("unknown", 900L)
        assertEquals(0L, store.lastTimestamp("unknown"))
    }
}
