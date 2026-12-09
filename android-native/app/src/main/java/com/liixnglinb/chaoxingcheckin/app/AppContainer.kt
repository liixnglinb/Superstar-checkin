package com.liixnglinb.chaoxingcheckin.app

import android.content.Context
import com.liixnglinb.chaoxingcheckin.data.net.CourseApi
import com.liixnglinb.chaoxingcheckin.data.net.CourseInfo
import com.liixnglinb.chaoxingcheckin.data.session.AccountManager
import com.liixnglinb.chaoxingcheckin.data.session.AccountMeta
import com.liixnglinb.chaoxingcheckin.data.session.JsonFileSessionStore
import com.liixnglinb.chaoxingcheckin.data.session.LegacyAccounts
import com.liixnglinb.chaoxingcheckin.data.session.SessionStore
import com.liixnglinb.chaoxingcheckin.data.store.LocationStore
import com.liixnglinb.chaoxingcheckin.data.store.SignState
import com.liixnglinb.chaoxingcheckin.engine.CheckinCoordinator
import com.liixnglinb.chaoxingcheckin.engine.CheckinHandler
import com.liixnglinb.chaoxingcheckin.im.ImManager
import com.liixnglinb.chaoxingcheckin.notify.Notifier
import com.liixnglinb.chaoxingcheckin.scan.QrPayload
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

/**
 * 手写依赖装配（阶段 1 先不用 Hilt，等模块稳定后再换）。
 *
 * 数据目录统一在 `filesDir/app-data/`，与旧版路径一一对应，阶段 3 迁移时零转换。
 */
class AppContainer(private val context: Context, private val log: (String) -> Unit) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val dataDir = File(context.filesDir, "app-data")

    val notifier = Notifier(context, log)

    val sessionStore: SessionStore = JsonFileSessionStore(File(dataDir, "session.json"), log)

    val locationStore = LocationStore(dataDir, log)

    val signState = SignState(File(dataDir, "sign-state.json"), log)

    val accountManager = AccountManager(
        accounts = LegacyAccounts.load(context, log),
        store = sessionStore,
        resolvePassword = { account -> LegacyAccounts.resolvePassword(context, account) },
        log = log,
    )

    val handler = CheckinHandler(
        accountManager = accountManager,
        locationStore = locationStore,
        signState = signState,
        log = log,
        notify = notifier::notify,
    )

    val imManager = ImManager(log)

    val coordinator = CheckinCoordinator(imManager, handler, log)

    /**
     * 启动签到监听：校验 / 刷新所有账号 Cookie → 用第一个有登录态的账号建立 IM 监听 → 开定时刷新。
     * 全程在后台跑，不阻塞首屏。
     */
    fun start() {
        notifier.ensureChannels()
        imManager.init(context)
        scope.launch {
            val failed = accountManager.checkAll()
            if (failed > 0) log("有 $failed 个账号的登录态刷新失败")

            val main = accountManager.getAccounts()
                .map { it.username to accountManager.getMeta(it.username) }
                .firstOrNull { it.second.cookie.isNotEmpty() && it.second.uid > 0L }
            if (main == null) {
                log("没有可用账号的登录态，签到监听未启动（请先登录账号）")
                return@launch
            }
            log("以账号 ${main.first} 建立 IM 监听（发现签到后由所有账号一起签）")
            coordinator.start(main.second.cookie, main.second.uid)
            accountManager.startAutoRefresh()
        }
    }

    fun stop() {
        accountManager.stopAutoRefresh()
        coordinator.stop()
    }

    /** 保存课程预设位置；成功后把「等选位置」的挂起签到重放一遍 */
    fun savePresetLocation(courseId: String, lat: Double, lon: Double, address: String): String {
        val result = locationStore.upsertCourseLocation(courseId, lat, lon, address)
        if (result.ok) {
            scope.launch { handler.retryPendingLocationSignins() }
        }
        return result.message
    }

    /** 拉课程列表（用第一个有登录态的账号）；没有可用登录态返回空列表 */
    suspend fun loadCourses(): List<CourseInfo> {
        val meta = mainMeta() ?: return emptyList()
        return CourseApi.getCourseList(meta.cookie, log)
    }

    /**
     * 扫码后提交签到：二维码里带活动编号就用它，没带就用最近登记的待处理二维码签到。
     * @return 每个账号一行结果（成功 ✓ / 失败 ✗）
     */
    suspend fun signWithQr(payload: QrPayload): String {
        val aid = payload.aid.ifEmpty { signState.takeLatestPendingQr()?.first.orEmpty() }
        if (aid.isEmpty()) {
            return "二维码里没有活动编号，也没有待处理的二维码签到"
        }
        val results = handler.handleQr(aid, payload.enc)
        if (results.isEmpty()) return "没有可签到的账号"
        return results.joinToString("；") {
            "${it.accountName}${if (it.success) "✓" else "✗"} ${it.message}"
        }
    }

    private fun mainMeta(): AccountMeta? = accountManager.getAccounts()
        .map { accountManager.getMeta(it.username) }
        .firstOrNull { it.cookie.isNotEmpty() }
}
