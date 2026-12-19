package com.liixnglinb.chaoxingcheckin.engine

import com.liixnglinb.chaoxingcheckin.data.net.retry
import com.liixnglinb.chaoxingcheckin.data.session.AccountManager
import com.liixnglinb.chaoxingcheckin.data.session.AccountMeta
import com.liixnglinb.chaoxingcheckin.data.store.GeoLocation
import com.liixnglinb.chaoxingcheckin.data.store.GeoRules
import com.liixnglinb.chaoxingcheckin.data.store.LocationStore
import com.liixnglinb.chaoxingcheckin.data.store.SignState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Calendar
import kotlin.random.Random

/**
 * 签到处理器：多账号编排、去重、随机延迟、重试、签后核对、挂起与重放。
 *
 * 处理规则（与你的三个目标对齐）：
 *  - **位置签到**：只用预设位置（课程预设或通配 `*`）；没有预设就提醒「请选择签到位置」并挂起，
 *    保存位置后自动重放；签到时刻落在收到后的第 10~30 秒之间。
 *  - **二维码签到**：发现时只提醒去扫码；拿到 enc 后所有账号**并发**提交（同一门课的多个账号一起签上）。
 *  - **普通 / 手势 / 拍照签到**：不签也不提醒，用户自己在学习通里完成。
 *
 * 安全：日志只写课程名、账号名、activeId 与平台判定文本，绝不输出 Cookie、enc、坐标以外的凭据。
 */
class CheckinHandler(
    private val accountManager: AccountManager,
    private val locationStore: LocationStore,
    private val signState: SignState,
    private val log: (String) -> Unit = {},
    private val notify: (title: String, body: String) -> Unit = { _, _ -> },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {

    /** 等用户选位置的挂起签到（内存里，重启后丢失；保存位置后调用 [retryPendingLocationSignins] 重放） */
    private val pendingLocation = LinkedHashMap<String, PendingLocationItem>()
    private val needLocationNotified = LinkedHashSet<String>()

    /**
     * 处理一次签到事件（IM 实时推送与漫游轮询都走这里）。
     *
     * @return 立即返回的结果；位置签到是后台排队（延迟后提交），这里返回空列表
     */
    suspend fun handleActivity(
        aid: String,
        courseId: String,
        classId: String,
        courseName: String,
    ): List<CheckinResult> {
        // 跨通道去重：IM 与漫游会重复发现同一场签到
        if (signState.markProcessed(aid)) return emptyList()

        val withCookie = accountManager.getAccounts()
            .map { it.username to accountManager.getMeta(it.username) }
            .filter { it.second.cookie.isNotEmpty() }
        if (withCookie.isEmpty()) {
            log("本地没有可用登录态（Cookie），已暂停处理签到并尝试重新登录")
            notify("需要重新登录", "本地登录态未就绪，正在尝试重新登录；若仍失败请到「我的」重新添加账号")
            return emptyList()
        }

        // 逐账号读详情：只有这门课里真有这个账号才签（没选这门课的账号读不到详情，直接跳过）
        val enrolled = mutableListOf<Pair<String, ActivityDetail>>()
        var detailError: Throwable? = null
        for ((username, meta) in withCookie) {
            try {
                enrolled.add(username to CheckinApi.getDetail(meta.cookie, aid))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                detailError = e
            }
        }
        if (enrolled.isEmpty()) {
            log("$courseName：读不到签到详情（${detailError?.javaClass?.simpleName ?: "未知原因"}），本场稍后重试")
            // 详情读不到多半是网络抖动：记一次失败并允许后续重新发现（失败 3 次后不再重试）
            allowRetryOnFailure(aid)
            return emptyList()
        }
        val detail = enrolled.first().second

        // 手势 / 拍照：本应用不处理，也不提醒
        if (detail.unsupportedReason.isNotEmpty()) {
            log("$courseName：${detail.unsupportedReason}")
            return emptyList()
        }
        // 普通签到：不签不提醒
        if (detail.type == CheckinType.NORMAL) {
            log("$courseName 是普通签到，本应用不处理（请在学习通内自行签到）")
            return emptyList()
        }
        // 二维码签到：不自动签，登记待办并提醒去扫码
        if (detail.type == CheckinType.QR) {
            signState.setPendingQr(aid, courseName)
            signState.clearFail(aid)
            log("$courseName 是二维码签到，请打开扫码页识别")
            notify("二维码签到", "$courseName 需要扫码，请打开 App 扫码")
            return emptyList()
        }

        // 位置签到：只用预设位置（精确或通配），没有就提醒选位置并挂起（不提交、不报失败）
        val preset = locationStore.findPreset(courseId, todayWeekday())
        if (preset == null) {
            queueNeedLocation(aid, courseId, classId, courseName)
            return emptyList()
        }

        log("发现签到：$courseName（位置）· ${enrolled.size} 个账号")
        val usernames = enrolled.map { it.first }
        val delayMs = Random.nextLong(
            CheckinTiming.LOCATION_DELAY_MIN_S * 1000L,
            (CheckinTiming.LOCATION_DELAY_MAX_S + 1) * 1000L,
        )
        log("$courseName 位置签到已排队：${delayMs / 1000} 秒后自动签到")
        scope.launch {
            try {
                delay(delayMs)
                signLocation(aid, courseId, classId, courseName, usernames, preset)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log("处理签到失败：${e.javaClass.simpleName}")
                allowRetryOnFailure(aid)
            }
        }
        return emptyList()
    }

    /**
     * 二维码签到：所有目标账号**并发**提交（同一门课的多个账号一起签上）。
     *
     * @param usernames 只给这些账号签；空 = 全部账号
     */
    suspend fun handleQr(
        aid: String,
        enc: String,
        courseName: String = "",
        usernames: List<String> = emptyList(),
    ): List<CheckinResult> {
        val all = accountManager.getAccounts()
        val targets = if (usernames.isEmpty()) all.map { it.username } else usernames.distinct()
        val pending = signState.resolvePendingQr(aid)
        val name = courseName.ifEmpty { pending?.second?.courseName ?: "二维码签到" }

        val results = coroutineScope {
            targets.map { username ->
                async {
                    if (all.none { it.username == username }) {
                        CheckinResult(
                            account = username,
                            accountName = username,
                            success = false,
                            message = "账号不存在（可能已被删除，请刷新账号列表后重试）",
                            type = CheckinType.QR,
                            courseName = name,
                            aid = aid,
                        )
                    } else {
                        signQrForAccount(username, aid, enc, name)
                    }
                }
            }.awaitAll()
        }
        report(aid, name, results)
        return results
    }

    /** 用户刚保存了预设位置：把「等选位置」的签到重放一遍 */
    suspend fun retryPendingLocationSignins() {
        if (pendingLocation.isEmpty()) return
        val items = pendingLocation.values.toList()
        pendingLocation.clear()
        for (item in items) {
            signState.unmarkProcessed(item.aid)
            try {
                handleActivity(item.aid, item.courseId, item.classId, item.courseName)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log("重放挂起的位置签到失败：${e.javaClass.simpleName}")
            }
        }
    }

    // ===================== 内部 =====================

    private suspend fun signLocation(
        aid: String,
        courseId: String,
        classId: String,
        courseName: String,
        usernames: List<String>,
        preset: GeoLocation,
    ): List<CheckinResult> {
        val started = System.currentTimeMillis()
        val radius = GeoRules.clampLocationRadius(CheckinTiming.LOCATION_RADIUS_M.toDouble())
        val results = mutableListOf<CheckinResult>()
        for (username in usernames) {
            val meta = accountManager.getMeta(username)
            try {
                val raw = retry(
                    maxAttempts = CheckinTiming.RETRY_MAX,
                    delayMs = CheckinTiming.RETRY_DELAY_MS,
                    label = "签到 ${meta.name}",
                    log = log,
                ) {
                    CheckinEngine.geoCheckin(meta, aid, courseId, classId, preset, radius)
                }
                val finalMsg = if (CheckinApi.isSuccessfulMessage(raw)) {
                    verifyAfterCheckin(meta, aid, raw) {
                        CheckinEngine.geoCheckin(meta, aid, courseId, classId, preset, radius)
                    }
                } else {
                    raw
                }
                results.add(
                    CheckinResult(
                        account = username,
                        accountName = meta.name,
                        success = CheckinApi.isSuccessfulMessage(finalMsg),
                        message = finalMsg,
                        type = CheckinType.LOCATION,
                        courseName = courseName,
                        aid = aid,
                        durationMs = System.currentTimeMillis() - started,
                    ),
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                results.add(
                    CheckinResult(
                        account = username,
                        accountName = meta.name,
                        success = false,
                        message = "异常：${e.javaClass.simpleName}",
                        type = CheckinType.LOCATION,
                        courseName = courseName,
                        aid = aid,
                        durationMs = System.currentTimeMillis() - started,
                    ),
                )
            }
        }
        report(aid, courseName, results)
        return results
    }

    private suspend fun signQrForAccount(
        username: String,
        aid: String,
        enc: String,
        courseName: String,
    ): CheckinResult {
        val meta = accountManager.getMeta(username)
        return try {
            val raw = retry(
                maxAttempts = CheckinTiming.RETRY_MAX,
                delayMs = CheckinTiming.QR_RETRY_DELAY_MS,
                label = "二维码签到 ${meta.name}",
                log = log,
            ) {
                CheckinEngine.qrCheckin(meta, aid, enc)
            }
            val finalMsg = if (CheckinApi.isSuccessfulMessage(raw)) {
                verifyAfterCheckin(meta, aid, raw) { CheckinEngine.qrCheckin(meta, aid, enc) }
            } else {
                raw
            }
            CheckinResult(
                account = username,
                accountName = meta.name,
                success = CheckinApi.isSuccessfulMessage(finalMsg),
                message = finalMsg,
                type = CheckinType.QR,
                courseName = courseName,
                aid = aid,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            CheckinResult(
                account = username,
                accountName = meta.name,
                success = false,
                message = "异常：${e.javaClass.simpleName}",
                type = CheckinType.QR,
                courseName = courseName,
                aid = aid,
            )
        }
    }

    /**
     * 签到后二次核对：提交成功后回查平台确认已签到；核对未通过时补交一次再核对。
     * 核对不了（接口没给状态字段 / 请求失败）时如实标注，不冒充成功。
     */
    private suspend fun verifyAfterCheckin(
        meta: AccountMeta,
        aid: String,
        result: String,
        resubmit: suspend () -> String,
    ): String {
        if (!CheckinTiming.VERIFY_ENABLED) return result
        val first = CheckinApi.verifyCheckin(meta.cookie, aid)
        if (!first.checked) return "$result [已提交，核对暂不可用]"
        if (first.signed) return "$result [已核对✓]"

        log("${meta.name}：提交成功但核对未通过，自动补交一次")
        delay(Random.nextLong(2_000L, 5_001L))
        val retried = resubmit()
        if (CheckinApi.isSuccessfulMessage(retried)) {
            val second = CheckinApi.verifyCheckin(meta.cookie, aid)
            if (second.checked && second.signed) return "$result [补交后已核对✓]"
        }
        return "$result [⚠ 提交成功但平台未确认已签到，请手动检查]"
    }

    /** 记录结果、推送通知、维护失败计数与去重标记 */
    private fun report(aid: String, courseName: String, results: List<CheckinResult>) {
        if (results.isEmpty()) return
        for (r in results) {
            log("$courseName ${r.accountName}：${if (r.success) "签到成功" else "失败"} ${r.message}")
        }
        val ok = results.any { it.success }
        notify(
            if (ok) "签到成功" else "签到失败",
            "$courseName：" + results.joinToString(" ") { "${it.accountName}${if (it.success) "✓" else "✗"}" },
        )
        if (results.any { !it.success }) allowRetryOnFailure(aid) else signState.clearFail(aid)
    }

    /** 失败后允许后续重新发现（失败次数未超上限才撤销已处理标记） */
    private fun allowRetryOnFailure(aid: String) {
        val n = signState.recordFail(aid)
        if (n < SignState.MAX_FAIL_RETRY) signState.unmarkProcessed(aid)
    }

    private fun queueNeedLocation(aid: String, courseId: String, classId: String, courseName: String) {
        pendingLocation[aid] = PendingLocationItem(aid, courseId, classId, courseName)
        log("$courseName 需要位置签到但没有预设位置：请先给这门课设置位置")
        if (!needLocationNotified.add(aid)) return
        if (needLocationNotified.size > 300) needLocationNotified.clear()
        notify(
            "请选择签到位置",
            "$courseName 需要位置签到：请给这门课设置预设位置，保存后会自动签到",
        )
    }

    /** 今天的星期（0 = 周日 … 6 = 周六，与预设位置里 `onlyOnWeekdays` 的口径一致） */
    private fun todayWeekday(): Int = Calendar.getInstance().get(Calendar.DAY_OF_WEEK) - 1
}
