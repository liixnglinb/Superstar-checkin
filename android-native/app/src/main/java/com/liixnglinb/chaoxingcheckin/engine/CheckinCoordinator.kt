package com.liixnglinb.chaoxingcheckin.engine

import com.liixnglinb.chaoxingcheckin.im.ImCheckinDetect
import com.liixnglinb.chaoxingcheckin.im.ImManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 接线：IM 层发现的签到 → 交给签到引擎处理。
 *
 * IM 层（实时推送 + 漫游兜底）只负责「发现」，这里把每条签到消息转成
 * [CheckinHandler.handleActivity]，由引擎决定签不签、什么时候签、要不要提醒。
 */
class CheckinCoordinator(
    private val imManager: ImManager,
    private val handler: CheckinHandler,
    private val log: (String) -> Unit = {},
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {

    private var collectJob: Job? = null

    /** 启动 IM 监听并开始消费签到消息流 */
    fun start(cookie: String, uid: Long) {
        imManager.start(cookie, uid)
        collectJob?.cancel()
        collectJob = scope.launch {
            imManager.messages.collect { onMessage(it) }
        }
    }

    fun stop() {
        collectJob?.cancel()
        collectJob = null
        imManager.stop()
    }

    private suspend fun onMessage(message: ImCheckinDetect.CheckinMessage) {
        try {
            handler.handleActivity(
                aid = message.aid,
                courseId = message.courseId,
                classId = message.classId,
                courseName = message.courseName,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log("处理 IM 签到消息失败：${e.javaClass.simpleName}")
        }
    }
}
