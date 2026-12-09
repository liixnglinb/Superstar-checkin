package com.liixnglinb.chaoxingcheckin.data.store

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** data/store 签到状态单测：去重、失败重试上限、二维码待处理队列、落盘与损坏容错 */
class SignStateTest {

    private fun tempFile(name: String = "sign-state.json"): File =
        File(Files.createTempDirectory("sign-state").toFile(), name)

    @Test
    fun markProcessedReportsDuplicates() {
        val state = SignState(tempFile())
        assertFalse("第一次标记不算重复", state.markProcessed("a1"))
        assertTrue("第二次标记算重复", state.markProcessed("a1"))
        assertTrue(state.isProcessed("a1"))

        state.unmarkProcessed("a1")
        assertFalse(state.isProcessed("a1"))
        assertFalse("撤销后可以重新标记", state.markProcessed("a1"))
    }

    @Test
    fun failCountStopsRetryAfterLimit() {
        val state = SignState(tempFile())
        assertTrue(state.shouldRetryFail("a1"))
        assertEquals(1, state.recordFail("a1"))
        assertEquals(2, state.recordFail("a1"))
        assertTrue(state.shouldRetryFail("a1"))
        assertEquals(3, state.recordFail("a1"))
        assertFalse("失败 3 次后不再重试", state.shouldRetryFail("a1"))

        state.clearFail("a1")
        assertTrue(state.shouldRetryFail("a1"))
    }

    @Test
    fun pendingQrQueueTakesLatestAndResolvesById() {
        val state = SignState(tempFile())
        assertFalse(state.hasPendingQr())

        state.setPendingQr("a1", "高等数学")
        state.setPendingQr("a2", "线性代数")
        assertTrue(state.hasPendingQr())
        assertEquals("高等数学", state.peekPendingQr("a1")?.courseName)
        assertNull(state.peekPendingQr("不存在"))

        // 有编号时只移除匹配项
        val resolved = state.resolvePendingQr("a1")
        assertEquals("a1", resolved?.first)
        assertNull(state.peekPendingQr("a1"))
        assertTrue(state.hasPendingQr())

        // 取出最近登记的一个
        val latest = state.takeLatestPendingQr()
        assertEquals("a2", latest?.first)
        assertEquals("线性代数", latest?.second?.courseName)
        assertFalse(state.hasPendingQr())

        // 没有编号且有两个待办时不允许推断
        state.setPendingQr("b1", "课一")
        state.setPendingQr("b2", "课二")
        assertNull(state.resolvePendingQr(null))
        // 只有一个待办时允许推断
        val single = SignState(tempFile())
        single.setPendingQr("c1", "课三")
        assertEquals("c1", single.resolvePendingQr(null)?.first)
    }

    @Test
    fun pendingQrExpiresAfterTtl() {
        val file = tempFile()
        val old = System.currentTimeMillis() - SignState.PENDING_TTL_MS - 1000L
        file.writeText(
            """{"processedAids":[],"failCounts":{},"pendingQr":{"a1":{"courseName":"旧签到","createdAt":$old}}}""",
        )

        val state = SignState(file)
        assertFalse("超过 30 分钟的待办要清掉", state.hasPendingQr())
        assertNull(state.peekPendingQr("a1"))
    }

    @Test
    fun stateSurvivesNewInstance() {
        val file = tempFile()
        val state = SignState(file)
        state.markProcessed("a1")
        state.recordFail("a2")
        state.setPendingQr("a3", "课程")

        val again = SignState(file)
        assertTrue(again.isProcessed("a1"))
        // 失败计数也落了盘：再记一次应该是第 2 次
        assertEquals(2, again.recordFail("a2"))
        assertEquals("课程", again.peekPendingQr("a3")?.courseName)
    }

    @Test
    fun corruptFileStartsEmpty() {
        val file = tempFile()
        file.writeText("{ 这不是 JSON")

        val state = SignState(file)
        assertFalse(state.isProcessed("a1"))
        assertTrue(state.shouldRetryFail("a1"))
        assertFalse(state.hasPendingQr())
        // 损坏后仍可正常写入
        assertFalse(state.markProcessed("a1"))
        assertTrue(SignState(file).isProcessed("a1"))
    }
}
