package com.liixnglinb.chaoxingcheckin.data.net

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlin.random.Random

/**
 * 通用重试（与桌面端 `src/utils/retry.ts` 同语义：指数退避 + 随机抖动）。
 *
 * 日志只写异常类名，不写异常消息——接口返回体里可能夹带 Cookie / 令牌之类不该进日志的内容。
 */
suspend fun <T> retry(
    maxAttempts: Int = 3,
    delayMs: Long = 3_000L,
    exponential: Boolean = true,
    label: String = "operation",
    log: (String) -> Unit = {},
    block: suspend () -> T,
): T {
    var lastError: Throwable? = null
    for (attempt in 1..maxAttempts) {
        try {
            return block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            lastError = e
            if (attempt == maxAttempts) {
                log("$label 在 $maxAttempts 次尝试后仍然失败")
                throw e
            }
            val base = if (exponential) delayMs shl (attempt - 1) else delayMs
            val wait = base + Random.nextLong(0, 1_000L)
            log("$label 第 $attempt/$maxAttempts 次失败：${e.javaClass.simpleName}，${wait}ms 后重试")
            delay(wait)
        }
    }
    throw lastError ?: IllegalStateException("重试逻辑不可达")
}
