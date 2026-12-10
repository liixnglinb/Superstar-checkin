import { logger } from './utils/logger'
import { loadConfig } from './providers/config'
import { initStorage } from './providers/storage'
import { AccountManager } from './providers/account-manager'
// IM/钉钉监听器只在对应模式下才用到（jsdom+Easemob 模块加载实测 ~390ms），
// 轮询模式的启动不为它们买单：类型走 type-only import，实现按需动态加载
import type { ImListener } from './listeners/im-listener'
import type { DingTalkStreamListener } from './listeners/dingtalk-listener'
import { PollListener } from './listeners/poll-listener'
import { CheckinHandler } from './handlers/checkin-handler'
import { NotificationManager } from './notifiers'
import { CheckinEngine } from './core/checkin-engine'
import { isSuccessfulRecord } from './utils/checkin-result'
import { getCourseList, getCourseActivities, shouldPollActivity, type CourseInfo } from './core/course'
import { initLocationStore } from './utils/location'
import {
  initWindowStore,
  getWindowSummary,
  getObservations,
} from './providers/signin-window'
import {
  initTimetable,
  getTimetable,
  saveTimetable,
  getTimetableStatus,
  coursesToScanNow,
  suggestFromObservations,
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
} from './providers/timetable'
import { effectivePollPlan, worstDetectionDelaySec, shouldScanCourse, coursesToday, type PollPlan } from './providers/poll-schedule'
import { initDisclaimer, getConsent, acceptDisclaimer } from './providers/disclaimer'
import { DingTalkServer, toProxiedImageUrl } from './server/dingtalk-server'
import { decodeQrFromBuffer } from './utils/qr-decoder'
import { login, getUserInfo } from './core/login'
import { setProxy } from './providers/runtime-config'
import { findCourseLocation } from './providers/course-locations'
import { listCommonLocations } from './providers/common-locations'
import { migrateLocationsToGcj02 } from './core/coord-migrate'
import { fetchEasemobToken } from './providers/im-token'
import {
  listJoinedGroups,
  fetchGroupHistory,
  mergeGroupsWithCourses,
  pickLatestActivity,
  type ClassGroup,
  type ImGroup,
} from './providers/im-groups'
import {
  markProcessed,
  unmarkProcessed,
  recordFail,
  clearFail,
  shouldRetryFail,
  setPendingQr,
  initSignState,
  resolvePendingQr,
  hasPendingQr,
  isProcessed,
} from './providers/sign-state'
import type { ImMessage, CheckinInfo, AppConfig } from './types'
import { DEFAULTS } from './constants'
import YAML from 'yaml'
import axios from 'axios'
import { encryptPassword, isEncrypted } from './utils/crypto'

import * as readline from 'readline'
import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { writeFileAtomic } from './utils/fs'

// 全局错误兜底
process.on('unhandledRejection', (reason) => logger.error('未处理的 Promise 拒绝:', reason))
// uncaughtException 后进程状态不确定，记录后退出 1（Node 官方推荐）
process.on('uncaughtException', (err) => {
  logger.error('未捕获的异常，进程将退出:', err)
  process.exit(1)
})

/** 全部账号签到失败时：撤销标记允许重试（带次数上限），避免一次性漏签 */
function allowRetryOnFailure(aid: string) {
  const n = recordFail(aid)
  if (shouldRetryFail(aid)) {
    logger.warn(`aid ${aid} 签到失败（第 ${n} 次），将允许下一轮重试`)
    unmarkProcessed(aid)
  } else {
    logger.error(`aid ${aid} 连续 ${n} 次失败，放弃重试`)
  }
}

/**
 * 取本机局域网 IPv4 地址（用于在界面里给出「手机可直接打开」的控制台/上传页地址）。
 * 取不到时返回空串，界面会退化为「电脑IP」占位文案。
 */
function getLanIp(): string {
  try {
    const nets = require('os').networkInterfaces() as Record<string, any[]>
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net && net.family === 'IPv4' && !net.internal) return String(net.address)
      }
    }
  } catch { /* 环境异常时忽略 */ }
  return ''
}

/**
 * 推送里给出的「手机可打开」基址（上传页 / 取消签到链接用）。
 *
 * 优先级：dingtalk.publicUrl（用户显式配置，跨网段/域名场景）> 局域网 IP（同 Wi-Fi 默认可用）
 *        > 127.0.0.1（兜底，仅本机浏览器可开）。
 *
 * 修复背景：此前没有 publicUrl 时固定回退 127.0.0.1，推送到手机的二维码上传链接
 * 指向手机自己的 localhost，必然打不开；而控制台里同样用途的地址早已用 lanIp 自动拼装
 * （见 console-ui.ts mobileUploadUrl），两处行为现已对齐。
 */
function getMobileBaseUrl(config: AppConfig): string {
  const port = config.web?.port || 3456
  const configured = (config.dingtalk?.publicUrl || '').trim()
  if (configured) return configured.replace(/\/+$/, '')
  // 仅监听本机时局域网 IP 也无意义（手机连不上），直接给本机地址，避免误导成「手机能开」
  const hostOnly = /^(127\.0\.0\.1|localhost|::1)$/.test((config.web?.host || '127.0.0.1').trim())
  if (!hostOnly) {
    const lanIp = getLanIp()
    if (lanIp) return `http://${lanIp}:${port}`
  }
  return `http://127.0.0.1:${port}`
}

function openBrowser(url: string) {
  const cp = require('child_process')
  // 数组传参而不是拼 shell 字符串：url 里的 `"` 不会再逃逸进 cmd
  const cmds: Record<string, [string, string[]]> = {
    win32: ['cmd', ['/c', 'start', '', url]],
    darwin: ['open', [url]],
    linux: ['xdg-open', [url]],
  }
  const c = cmds[process.platform]
  if (!c) return
  try {
    const child = cp.spawn(c[0], c[1], { detached: true, stdio: 'ignore' })
    child.on('error', (err: Error) => logger.warn(`自动打开浏览器失败: ${err.message}`))
    child.unref()
  } catch (err: any) {
    logger.warn(`自动打开浏览器失败: ${err?.message || err}`)
  }
}

async function main() {
  // 1. 加载配置
  //    版本号从 package.json 动态读取（此前硬编码 v3.1，已滞后多个版本）
  let bootVersion = ''
  try {
    bootVersion = String(require('../package.json').version || '')
  } catch {
    bootVersion = ''
  }
  logger.info(`=== ChaoXing Auto Sign ${bootVersion ? 'v' + bootVersion : '(unknown version)'} ===`)
  const config = loadConfig()

  // 2. 初始化
  logger.configure(config.log.level, config.log.file)
  /** 保存配置到 config.yaml（密码自动 DPAPI 加密） */
  function saveConfig(cfg: any) {
    try {
      const toSave = JSON.parse(JSON.stringify(cfg))
      for (const acc of toSave.accounts || []) {
        if (acc.password && !isEncrypted(acc.password)) {
          // DPAPI 失败（非 Windows / PowerShell 不可用）时 encryptPassword 返回 null：
          // 旧写法直接赋值会把密码写成 null，等于悄悄删掉账号密码（Linux 实测复现）。
          // 现改为保留明文并告警（与 /api/config 的兜底一致），绝不静默丢密码。
          const enc = encryptPassword(acc.password)
          if (enc) acc.password = enc
          else logger.warn(`账号 ${acc.username} 的密码无法 DPAPI 加密，将明文写入 config.yaml，请妥善保管该文件`)
        }
      }
      writeFileAtomic(process.env.CONFIG_FILE || 'config.yaml', YAML.stringify(toSave))
      logger.info('配置已保存到 config.yaml')
    } catch (e: any) {
      logger.error('保存配置失败: ' + e.message)
    }
  }

  if (!config.web?.token) {
    config.web = {
      ...config.web,
      port: config.web?.port || 3456,
      token: crypto.randomBytes(24).toString('base64url'),
    }
    saveConfig(config)
    logger.info('已生成本地控制台访问 token，外部访问需携带该 token')
  }

  initStorage(config.storage.dataDir)
  initSignState(config.storage.dataDir)
  initLocationStore(config.storage.dataDir)
  initWindowStore(config.storage.dataDir)
  initTimetable(config.storage.dataDir)
  initDisclaimer(config.storage.dataDir)

  // 坐标口径：首次启动把旧的 WGS-84 位置整体转成高德 GCJ-02（只做一次，之后靠 coordSystem 标记跳过）
  const coordMig = migrateLocationsToGcj02(config, config.storage.dataDir)
  if (coordMig.changed) {
    saveConfig(config)
    logger.info(`位置坐标已转为高德口径：课程预设 ${coordMig.configCount} 条，常用位置 ${coordMig.commonCount} 条`)
  }
  setProxy(config.proxy) // 代理全局生效（登录/签到请求均可走）

  // 控制台状态数据提供者（每次请求实时计算；闭包引用后续初始化的模块）
  // 注意：上传页服务先于业务模块启动，早期请求可能命中 TDZ，故全部包 try/catch
  // 版本号来源见 main() 开头的 bootVersion：从 package.json 动态读取，启动横幅与控制台共用，
  // 不再各自硬编码（历史上的 '3.1' 曾导致控制台侧边栏长期显示旧版本）。
  // 编译产物位于 build/，require('../package.json') 指向项目根，打包进 asar 后同样成立。
  const appVersion = bootVersion

  // 当前轮询排期（上课时段加密 / 白天 / 夜间），供状态接口与界面展示「最长延迟约 X 秒」；
  // applySmartPoll 每 5 分钟重算一次（节次切换时及时加密），此处先算一份初始值。
  let currentPollPlan: PollPlan = effectivePollPlan(new Date(), config.listener.pollInterval, (config.listener.pollJitter || 0) * 1000, config.smartPoll)
  let lastPollMode: string | null = null
  /** 最近一次班级群扫描结果（控制台展示用；扫描在 IM 连接建立后后台跑） */
  let classGroups: ClassGroup[] = []

  const getConsoleStatus = () => {
    const base: any = {
      version: appVersion,
      mode: config.listener.mode,
      pollInterval: config.listener.pollInterval,
      port: config.web?.port || 3456,
      uptime: process.uptime(),
      /** 局域网地址 + 监听范围：手机端访问地址由前端据此拼装（见 console-ui 的二维码弹窗） */
      lanIp: getLanIp(),
      webHost: config.web?.host || '127.0.0.1',
    }
    try {
      const history = checkinHandler.getHistory()
      const successCount = history.filter(isSuccessfulRecord).length
      // 课程签到统计（每门课成功/失败次数，供课程页展示）
      const statsMap = new Map<string, { success: number; fail: number }>()
      for (const r of history as any[]) {
        const k = r.courseName || '未知课程'
        const e = statsMap.get(k) || { success: 0, fail: 0 }
        if (isSuccessfulRecord(r)) e.success++
        else e.fail++
        statsMap.set(k, e)
      }
      const courseStats = Array.from(statsMap.entries()).map(([course, s]) => ({
        course,
        success: s.success,
        fail: s.fail,
      }))
      // 多账号独立统计（每个账号的成功/失败/最近签到时间）
      const acctStatsMap = new Map<string, { username: string; name: string; success: number; fail: number; lastTime: number }>()
      for (const r of history as any[]) {
        const uname = r.account || r.accountName || '未知账号'
        const e = acctStatsMap.get(uname) || { username: uname, name: uname, success: 0, fail: 0, lastTime: 0 }
        if (isSuccessfulRecord(r)) e.success++
        else e.fail++
        if ((r.timestamp || 0) > e.lastTime) e.lastTime = r.timestamp || 0
        acctStatsMap.set(uname, e)
      }
      const accountStats = Array.from(acctStatsMap.values())
      // 签到趋势（近 14 天逐日成功/失败，供总览页图表）
      const trend: Array<{ date: string; success: number; fail: number }> = []
      const dayMap = new Map<string, { success: number; fail: number }>()
      for (const r of history as any[]) {
        const ts = r.timestamp || 0
        if (!ts) continue
        const d = new Date(ts)
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        const e = dayMap.get(key) || { success: 0, fail: 0 }
        if (isSuccessfulRecord(r)) e.success++
        else e.fail++
        dayMap.set(key, e)
      }
      for (let i = 13; i >= 0; i--) {
        const d = new Date()
        d.setDate(d.getDate() - i)
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        const e = dayMap.get(key) || { success: 0, fail: 0 }
        trend.push({ date: key.slice(5), success: e.success, fail: e.fail })
      }
      // 补全前端需要展示的字段（result/timestamp/accountName）
      const recent = history.slice(0, 10).map((r: any) => ({
        time: r.time || '',
        courseName: r.courseName || '',
        type: r.type || '',
        result: r.message || r.result || '',
        accountName: r.accountName || r.account || '',
        timestamp: r.timestamp || Date.now(),
      }))
      // 今日签到统计（托盘菜单/日报用）：按当天 0 点起算
      const dayStart = new Date()
      dayStart.setHours(0, 0, 0, 0)
      const dayStartTs = dayStart.getTime()
      const todayRecords = history.filter((r: any) => (r.timestamp || 0) >= dayStartTs)
      const todaySuccess = todayRecords.filter(isSuccessfulRecord).length
      const todayStats = { total: todayRecords.length, success: todaySuccess, fail: todayRecords.length - todaySuccess }
      return {
        ...base,
        accounts: config.accounts.map((a: any) => {
          const meta = accountManager.getMeta(a.username)
          return { username: a.username, name: meta?.name || '', schoolname: meta?.schoolname || '' }
        }),
        // 封面改写成本机同源代理：超星封面无登录态打开返回 403，且控制台 CSP 只允许同源图片
        courses: courses.map((c) => ({ ...c, imageUrl: toProxiedImageUrl(c.imageUrl, config.web?.token) })),
        /** 班级群（枚举群 + 按群拉历史得到的列表，控制台展示用） */
        classGroups,
        watchCourses: config.watchCourses || [],
        /** 监听总开关状态（控制台按钮据此显示） */
        listening,
        /** 被手动关掉监听的 courseId（控制台逐个开关用） */
        disabledCourses: Array.from(disabledCourses),
        /** 当前实际在监听的课程数（已排除已结课与手动关闭的） */
        listeningCount: watchedCoursesNow().length,
        /** 每门课学到的签到活跃时段（courseId -> { known, text, samples }），供控制台展示 */
        signinWindows: getWindowSummary(),
        courseHealth: Object.fromEntries(courseHealth),
        courseStats,
        accountStats,
        trend,
        preCheck: config.preCheck,
        smartPoll: config.smartPoll,
        humanDelay: config.checkin?.humanDelay,
        confirmBefore: config.checkin?.confirmBefore,
        recent,
        recordCount: history.length,
        successCount,
        failCount: history.length - successCount,
        todayStats,
        cookieValid: getPrimaryCookieValid(),
        imConnected: watchdog.imConnected,
        /** IM 平台侧是否已确认未开放（/webim/me 返回「系统维护中」）：界面据此展示兜底提示 */
        imPlatformDown: imListener ? imListener.isPlatformDown() : false,
        imDownSince: imListener ? imListener.getPlatformDownSince() : null,
        /** 当前实际轮询间隔/抖动/最长延迟（上课时段会加密，见 providers/poll-schedule.ts） */
        pollEffectiveIntervalMs: currentPollPlan.intervalMs,
        pollEffectiveJitterMs: currentPollPlan.jitterMs,
        pollWorstDelaySec: currentPollPlan.worstDelaySec,
        pollMode: currentPollPlan.mode,
        /** 钉钉图片通道（Stream 模式）状态：是否已启用 / 已配置凭据 / 已连接 */
        dingtalkStreamEnabled: !!config.dingtalk?.stream?.enabled,
        dingtalkStreamConfigured: !!(config.dingtalk?.appKey && config.dingtalk?.appSecret),
        dingtalkStreamConnected: dingtalkStream ? dingtalkStream.isConnected() : false,
        dingtalkLastMessageAt: dingtalkStream ? dingtalkStream.getLastMessageAt() : 0,
        qrPending: hasPendingQr(),
        notifyDesktop: config.notify.desktop !== false,
        quiet: config.notify.quiet,
        pollJitter: config.listener.pollJitter || 0,
        locationRadius: config.geo.locationRadius || 10,
        retryMaxAttempts: config.checkin.retry.maxAttempts,
        retryDelayMs: config.checkin.retry.delayMs,
        verifyEnabled: config.checkin.verify?.enabled !== false,
        report: config.report,
      }
    } catch (e) {
      // 业务模块尚未初始化完成（服务刚启动被立即访问），返回基础信息
      return base
    }
  }

  // 重新拉取课程列表：小课程/新课程未出现时手动刷新，并重建轮询监听
  async function refreshCourses(): Promise<{ ok: boolean; count: number; message: string }> {
    if (!config.accounts.length || !getPrimaryMeta().cookie) {
      return { ok: false, count: 0, message: '未配置账号，无法刷新课程列表' }
    }
    try {
      const activeAccounts = config.accounts.filter(a => accountManager.getMeta(a.username).cookie)
      const freshResults = await Promise.allSettled(activeAccounts.map(a => getCourseList(accountManager.getMeta(a.username).cookie)))
      const failures = freshResults.filter(r => r.status === 'rejected')
      if (failures.length) return { ok: false, count: courses.length, message: '部分账号课程刷新失败，已保留原课程列表，请稍后重试' }
      const refreshMap = new Map<string, CourseInfo>()
      for (const result of freshResults) {
        if (result.status !== 'fulfilled') {
          logger.warn(`刷新账号课程失败: ${result.reason?.message || result.reason}`)
          continue
        }
        for (const course of result.value) refreshMap.set(`${course.courseId}:${course.classId}`, course)
      }
      const fresh = Array.from(refreshMap.values())
      const nextAccountCourses = new Map<string, Set<string>>()
      freshResults.forEach((result, i) => {
        if (result.status === 'fulfilled') nextAccountCourses.set(activeAccounts[i].username, new Set(result.value.map(c => `${c.courseId}:${c.classId}`)))
      })
      accountCourses = nextAccountCourses
      /**
       * 已结课课程不进 courses：随后重建轮询监听器时它们自然被排除，
       * 不必再走「写回 config.watchCourses」那条老路（那要求必须是白名单模式才生效）。
       */
      courses = fresh.filter(c => !c.isRetired)
      const retiredFresh = fresh.filter(c => c.isRetired)
      if (retiredFresh.length > 0) {
        logger.info(`结课自动停用：${retiredFresh.length} 门已结课课程不再监听`)
        if (config.watchCourses && config.watchCourses.length > 0) {
          const retiredIds = retiredFresh.map(c => String(c.courseId))
          const before = config.watchCourses.length
          config.watchCourses = config.watchCourses.filter(id => !retiredIds.includes(String(id)))
          if (config.watchCourses.length < before) saveConfig(config)
        }
      }
      // 清掉已不存在课程的关闭状态，避免 disabledCourses 无限增长
      {
        const alive = new Set(courses.map(c => String(c.courseId)))
        for (const id of Array.from(disabledCourses)) if (!alive.has(id)) disabledCourses.delete(id)
      }
      applyWatchFilter()
      for (const listener of pollListeners) listener.stop()
      pollListeners.length = 0
      if (config.listener.mode === 'poll' || config.listener.mode === 'hybrid') {
        for (const account of config.accounts) {
          const pl = new PollListener(config.listener.pollInterval, (config.listener.pollJitter || 0) * 1000)
          pl.onActivity((aid, courseId, classId, courseName) => {
            watchdog.lastActivityAt = Date.now()
            processCheckin(aid, courseId, classId, courseName)
          })
          attachHealth(pl)
          pl.start(() => accountManager.getMeta(account.username).cookie, courses.filter(c => accountCourses.get(account.username)?.has(`${c.courseId}:${c.classId}`)), shouldListenCourse)
          pollListeners.push(pl)
        }
      }
      logger.success(`课程列表已刷新: ${fresh.length} 门（已结课 ${retiredFresh.length} 门不再监听），在监听 ${watchedCoursesNow().length} 门`)
      return { ok: true, count: courses.length, message: `已刷新：可监听 ${courses.length} 门（已排除已结课 ${retiredFresh.length} 门），当前在监听 ${watchedCoursesNow().length} 门` }    } catch (e: any) {
      logger.error(`刷新课程列表失败: ${e.message}`)
      return { ok: false, count: 0, message: `刷新失败: ${e.message}` }
    }
  }

  // 上传页服务：独立于登录，先启动，保证 3456 随时可用（不受代理/登录成败影响）
  let dtServer: DingTalkServer | null = null
  process.env.WEB_HOST = config.web?.host || '127.0.0.1'
  const dtPort = config.web?.port || 3456
  dtServer = new DingTalkServer(dtPort, config.dingtalk?.appSecret || '', {
    appKey: config.dingtalk?.appKey || '',
    token: config.web?.token,
    allowedOrigin: config.web?.allowedOrigin,
    statusProvider: getConsoleStatus,
    historyProvider: () => checkinHandler.getHistory(),
    clearHistory: () => checkinHandler.clearHistory(),
    sendTestNotify: () =>
      notifier.notify('✅ 测试通知', '通知通道工作正常\n（免打扰时段内桌面通知不会弹出）').catch(() => {}),
    refreshCourses,
    /**
     * 监听总开关 / 逐课开关。原 IM 通道被学习通关掉后，用这个替代：
     * 用户可以随手停掉轮询（比如放假、不想被查），而不必关掉整个软件。
     * 立即生效（shouldListenCourse 每轮求值），不写配置文件（重启回到默认的「全监听」）。
     */
    setListening: (on: boolean) => {
      listening = on
      logger.success(on ? `已开启监听，当前在监听 ${watchedCoursesNow().length} 门课程` : '已停止监听（不再发送任何轮询请求）')
      return { ok: true, listening, listeningCount: watchedCoursesNow().length }
    },
    toggleCourse: (courseId: string, on: boolean) => {
      const id = String(courseId || '').trim()
      /**
       * 必须先确认课程存在：否则任意 ID 都会被记进 disabledCourses 并回 ok:true，
       * 界面显示"已开启该课程监听"而实际什么都没发生（实测 courseId=999999 即复现）。
       */
      if (!id || !courses.some(c => String(c.courseId) === id)) {
        return { ok: false, listening, listeningCount: watchedCoursesNow().length, message: '未找到该课程，请刷新课程列表后重试' }
      }
      if (on) disabledCourses.delete(id)
      else disabledCourses.add(id)
      return { ok: true, listening, listeningCount: watchedCoursesNow().length }
    },
    resetCourses: () => {
      disabledCourses.clear()
      logger.info(`已恢复全部课程监听（${watchedCoursesNow().length} 门）`)
      return { ok: true, listeningCount: watchedCoursesNow().length }
    },
    /**
     * 批量设置监听课程（控制台「保存监听设置」）。
     * 白名单语义：列表为空 = 全部监听；非空 = 只监听列表内的课程。
     * 立即生效，无需重启。
     */
    applyWatchCourses: (ids: string[]) => {
      disabledCourses.clear()
      const keep = new Set(ids.map(String))
      if (keep.size > 0) {
        for (const c of courses) {
          if (!keep.has(String(c.courseId))) disabledCourses.add(String(c.courseId))
        }
      }
      config.watchCourses = ids
      return { ok: true, listeningCount: watchedCoursesNow().length }
    },
    /** 课表：读取（含节次定义与可填课程，供界面渲染 5×8 网格） */
    getTimetablePayload: () => {
      return {
        table: getTimetable(),
        slots: SLOTS,
        weekdays: WEEKDAYS.map(d => ({ value: d, name: WEEKDAY_NAMES[d] })),
        courses: courses
          .filter(c => !c.isRetired)
          .map(c => ({ courseId: String(c.courseId), courseName: c.courseName, teacherName: c.teacherName || '' })),
        status: getTimetableStatus(),
      }
    },
    /** 课表：依据每门课最近一次签到时间，推断它排在哪一节 */
    suggestTimetable: (draft?: any) => {
      const nameOf = (id: string) => courses.find(c => String(c.courseId) === id)?.courseName || id
      const s = suggestFromObservations(getObservations(), nameOf, draft)
      return { table: s.table, filled: s.filled, details: s.details, status: getTimetableStatus() }
    },
    /** 课表：保存（未填满会拒绝，避免"填一半以为在工作"导致的静默漏签） */
    saveTimetable: (table: any) => {
      const known = new Set(courses.map(c => String(c.courseId)))
      const unknown = Object.values(table || {}).flatMap((v: any) => Array.isArray(v) ? v : []).filter(v => v != null && String(v).trim() && !known.has(String(v).trim()))
      if (unknown.length) return { ok: false, message: '课表含已不存在的课程，请重新选择后保存' }
      return saveTimetable(table)
    },
    /** 免责声明：读取接受状态 / 记录接受（服务端持久化，桌面与手机共用一份） */
    getConsent: () => getConsent(),
    acceptDisclaimer: () => acceptDisclaimer(),
    // 通知里的「点击取消」链接走这里：写进 processCheckin 读的同一个集合
    cancelCheckin: (aid: string) => { cancelledAids.add(aid) },
    /**
     * 立即扫描一次全部课程（供手机端/控制台手动触发）。
     *
     * 课表驱动扫描上线后，非上课时段不会自动扫描，用户在外面拿到二维码时
     * 没有任何办法让软件立刻查一次 —— 加了这个入口兜底。
     * 与定时轮询的区别：忽略课表时段、忽略单课开关、忽略总开关，
     * 但**保留已结课排除**（那些课查了也只会返回空，纯浪费）。
     */
    scanNow: async () => {
      const metas = getConfiguredMetas().filter(m => m.cookie)
      if (!metas.length) return { ok: false, scanned: 0, found: 0, message: '没有可用账号（请先在设置页登录）' }
      const targets = courses.filter(c => !c.isRetired)
      if (!targets.length) return { ok: false, scanned: 0, found: 0, message: '没有可扫描的课程（请先拉取课程列表）' }

      let scanned = 0
      let found = 0
      let failed = 0
      logger.info(`手动触发立即扫描：${targets.length} 门课程（忽略课表时段与监听开关）`)
      for (const meta of metas) {
        for (const c of targets) {
          try {
            const acts = await getCourseActivities(meta.cookie, c.courseId, c.classId)
            scanned++
            for (const act of acts) {
              const isCheckin = act.activeType === 2 || (act.activeType === 0 && act.name?.includes('签到'))
              if (!isCheckin) continue
              if (!shouldPollActivity(act)) continue      // 已结束的签到不处理
              if (isProcessed(act.activeId)) continue      // 已处理过的不重复
              found++
              logger.info(`立即扫描发现签到: ${c.courseName} - ${act.name} (aid: ${act.activeId})`)
              watchdog.lastActivityAt = Date.now()
              // 不阻塞返回：让用户尽快看到"发现 N 个"，签到在后台继续
              processCheckin(act.activeId, Number(c.courseId), Number(c.classId), c.courseName)
            }
          } catch (e: any) {
            failed++
            logger.warn(`立即扫描失败: ${c.courseName} - ${e.message}`)
          }
        }
      }
      const msg = found > 0
        ? `发现 ${found} 个待处理签到，正在自动完成${failed ? `（${failed} 门课扫描失败）` : ''}`
        : `已扫描 ${scanned} 门次，暂未发现新的签到活动${failed ? `（${failed} 门课扫描失败）` : ''}`
      logger.success(`立即扫描完成：${msg}`)
      return { ok: true, scanned, found, message: msg }
    },
    getLogFile: () => config.log.file || '',
    getPrimaryCookie: () => getPrimaryMeta().cookie || '',
    /** 位置数据变了（新增常用位置 / 保存设置）：把「等用户设置位置」的挂起签到重放一遍 */
    locationsChanged: () => { void retryPendingLocationSignins() },
    /**
     * 手机端二维码「先识别、后确认」+ 多账号（feat/mobile-qr-multi-account）。
     * 注意闭包引用了后面才初始化的 accountManager / checkinHandler：这些回调只在收到
     * HTTP 请求时执行，届时初始化早已完成（与 statusProvider 的既有写法一致）。
     */
    listAccounts: () => config.accounts.map((a: any, i: number) => {
      const meta = accountManager.getMeta(a.username)
      return {
        username: a.username,
        name: meta?.name || '',
        schoolname: meta?.schoolname || '',
        primary: i === 0,
        cookieState: accountManager.getCookieState(a.username),
      }
    }),
    decodeQr: (buffer: Buffer) => decodeQrFromBuffer(buffer, config.ocr),
    signQrForAccounts: (aid: string, enc: string, usernames: string[]) =>
      checkinHandler.handleQrForAccounts(aid, enc, usernames),
    /**
     * 手机端新增账号（帮别人登录）：先 login() 验明身份，成功才写内存 + 落盘 + 热生效。
     * 登录失败不留任何痕迹；密码在内存里是明文（与 loadConfig 解密后的既有形态一致），
     * 落盘时 saveConfig 负责 DPAPI 加密（加密失败则明文 + 告警，见 saveConfig 注释）。
     */
    addAccount: async (username: string, password: string) => {
      if (config.accounts.some((a: any) => String(a.username) === username)) {
        return { ok: false, message: '该账号已存在，如需更新密码请在设置页操作后重启' }
      }
      let loginResult
      try {
        loginResult = await login(username, password)
      } catch (e: any) {
        // 只记用户名与失败原因：密码绝不进日志
        logger.warn(`手机端添加账号登录失败（${username}）: ${e.message}`)
        return { ok: false, message: `登录失败：${e.message}` }
      }
      let displayName = username
      let schoolname = ''
      try {
        const info = await getUserInfo(loginResult.cookie)
        displayName = info.name
        schoolname = info.schoolname
      } catch {
        // 用户信息拿不到不影响添加，用手机号当显示名
      }
      const account: any = { username, password, uid: loginResult.uid, fid: loginResult.fid }
      config.accounts.push(account)
      accountManager.addAccount(account)
      accountManager.registerSession(username, loginResult.cookie, loginResult.uid, loginResult.fid, displayName, schoolname)
      saveConfig(config)
      logger.success(`手机端已添加账号 ${username}（热生效，无需重启）`)
      // 新账号的课程列表：复用已有的刷新入口；失败只告警，不影响本次添加已成功
      refreshCourses().catch((e: any) => logger.warn(`新账号课程刷新失败: ${e.message}`))
      return {
        ok: true,
        message: `账号 ${displayName} 已添加并登录成功，无需重启`,
        account: { username, name: displayName, schoolname, primary: false, cookieState: 'valid' },
      }
    },
  })
  dtServer.start()
  logger.info(`上传页服务已启动: http://${config.web?.host || '127.0.0.1'}:${dtPort}`)

  /**
   * 启动期图片缓冲。
   *
   * 服务在第 374 行就开始监听了，但真正的图片处理器要等到业务模块（通知/账号/签到处理器）
   * 初始化完成后才能注册 —— 中间要跑登录校验与课程拉取，可能几秒钟。
   * 此前这段窗口里上传的图片会**静默丢弃**（接口回"正在处理"，实际 imageHandler 还是 null）。
   * 现在先装一个缓冲处理器把图排队，真正的处理器注册时再补处理。
   */
  const earlyImages: Buffer[] = []
  if (dtServer) {
    dtServer.onImage(async (buf: Buffer) => {
      if (earlyImages.length >= 20) {
        // 说「已暂存」却什么都没存 = 用户以为传成功了，比直接报错更糟
        logger.warn('启动期图片队列已满（20），本次上传被丢弃')
        return '⚠️ 软件仍在启动，暂存队列已满，请稍后重新上传这张图'
      }
      earlyImages.push(buf)
      logger.warn(`服务尚未初始化完成，二维码图片已暂存（待初始化后自动处理，队列 ${earlyImages.length}）`)
      return '⏳ 软件正在启动，图片已暂存，稍后自动处理'
    })
  }

  // 3. 通知管理器（先初始化，供账号刷新失败等回调引用，避免 TDZ）
  const notifier = new NotificationManager(config.notify.channels, {
    desktop: config.notify.desktop,
    quiet: config.notify.quiet,
  })

  // 4. 账号管理（无账号时以"未配置"状态启动，软件内引导填写；登录失败不致命：上传页/二维码通道仍应可用）
  const accountManager = new AccountManager(config.accounts)
  if (config.accounts.length === 0) {
    logger.warn('未配置账号：请在软件"设置"页填写学习通账号后重启（支持多用户各自登录）')
  } else {
    try {
      await accountManager.checkAll()
    } catch (e: any) {
      logger.error(`账号登录校验失败（上传页仍可用，待代理/网络恢复后重试）: ${e.message}`)
    }
  }

  // Cookie 定时自动刷新（运行中途过期也不怕）
  accountManager.onRefreshFail = (username, err) => {
    notifier.notify('⚠️ Cookie 刷新失败', `账号 ${username} 刷新失败: ${err.message}`)
      .catch(() => {})
  }
  accountManager.startAutoRefresh()

  // 5. 签到处理器
  const checkinHandler = new CheckinHandler(config, accountManager)

  // 6. 获取课程列表（courses/watchedCourses 可被「重新拉取课程列表」运行时刷新）
  const getConfiguredMetas = () => config.accounts.map(a => accountManager.getMeta(a.username))
  const getPrimaryMeta = () => getConfiguredMetas().find(meta => meta.cookie) ||
    { cookie: '', name: '', schoolname: '', uid: 0, fid: 0 }
  const getPrimaryCookieValid = () => {
    const account = config.accounts.find(a => accountManager.getMeta(a.username).cookie)
    if (!account) return config.accounts.length ? false : undefined
    const state = accountManager.getCookieState(account.username)
    return state === 'valid' ? true : state === 'invalid' ? false : undefined
  }
  const startupCookies = getConfiguredMetas().map(m => m.cookie)
  const activeAccountsAtStartup = config.accounts.filter(a => accountManager.getMeta(a.username).cookie)
  const courseResults = await Promise.allSettled(activeAccountsAtStartup.map(a => getCourseList(accountManager.getMeta(a.username).cookie)))
  let accountCourses = new Map<string, Set<string>>()
  const courseMap = new Map<string, CourseInfo>()
  for (const [accountIndex, result] of courseResults.entries()) {
    if (result.status !== 'fulfilled') {
      logger.error(`获取课程列表失败（不影响上传页）: ${result.reason?.message || result.reason}`)
      continue
    }
    accountCourses.set(activeAccountsAtStartup[accountIndex].username, new Set(result.value.map(c => `${c.courseId}:${c.classId}`)))
    for (const course of result.value) {
      // 已结课（isretire=1）的课程直接不进监听列表：它们不可能再发布签到，
      // 留着只会每轮白问一次（实测 26 门里 15 门已结课，占 58% 的无效请求）。
      if (course.isRetired) continue
      courseMap.set(`${course.courseId}:${course.classId}`, course)
    }
  }
  let courses = Array.from(courseMap.values())
  const retiredCount = courseResults.reduce(
    (n, r) => n + (r.status === 'fulfilled' ? r.value.filter((c: CourseInfo) => c.isRetired).length : 0), 0)
  if (retiredCount > 0) {
    logger.info(`已结课课程已排除: ${retiredCount} 门（不再轮询）`)
  }

  // 按「监听课程」配置过滤：watchCourses 为空 = 监听全部；否则只监听勾选的课程
  /**
   * 监听总开关（控制台「开启监听 / 停止监听」按钮）。
   * 这是原 IM 通道的替代物：IM 被学习通关掉后，用户需要一个能一眼看懂、
   * 随时能停下来的开关，而不是只能靠关软件来停止轮询。
   */
  let listening = true
  /**
   * 被手动关掉监听的课程（courseId）。
   *
   * 采用「默认监听」模型：只有明确被关掉的才不查，其余一律查。
   * 这样刷新课程列表、新学期新增课程都会自动纳入，不会像白名单那样漏掉新加的课
   * （watchCourses 白名单仍兼容：非空时作为初始基线）。
   */
  const disabledCourses = new Set<string>(
    (config.watchCourses && config.watchCourses.length > 0)
      ? courses.filter(c => !config.watchCourses!.map(String).includes(String(c.courseId))).map(c => String(c.courseId))
      : [],
  )

  /** 当前在监听的课程（控制台展示与状态接口用） */
  function watchedCoursesNow(): CourseInfo[] {
    return courses.filter(c => !disabledCourses.has(String(c.courseId)))
  }

  /** 某门课这次轮询要不要发请求（所有过滤条件集中在 providers/poll-schedule.ts，便于审查与测试） */
  function shouldListenCourse(course: CourseInfo): boolean {
    const now = new Date()
    return shouldScanCourse({
      listening,
      disabledCourseIds: disabledCourses,
      course,
      knownCourseIds: courses.map(c => String(c.courseId)),
      scan: coursesToScanNow(now),
      todayCourseIds: coursesToday(now),
    })
  }

  /** 兼容旧行为：保留 watchCourses 过滤日志，但改为运行时求值 */
  function applyWatchFilter() {
    const off = disabledCourses.size
    if (off > 0) {
      logger.info(`按监听配置过滤课程: ${courses.length} 门 → 监听 ${watchedCoursesNow().length} 门（关闭 ${off} 门）`)
    }
  }
  applyWatchFilter()

  // 看门狗状态
  const watchdog = {
    lastActivityAt: Date.now(),
    imConnected: false,
    alerted: false,
  }

  // 7. 处理签到事件的统一函数（IM 与轮询共用，内部已做全局去重）
  /** 等用户设置位置的签到：用户保存位置后由 retryPendingLocationSignins 重放（与安卓端一致） */
  const pendingLocation = new Map<string, { courseId: number; classId: number; courseName: string }>()
  const needLocationNotified = new Set<string>()

  function queueNeedLocation(aid: string, courseId: number, classId: number, courseName: string): void {
    pendingLocation.set(aid, { courseId, classId, courseName })
    logger.warn(`${courseName} 需要位置签到但没有可用位置：请先设置签到位置`)
    if (needLocationNotified.has(aid)) return
    needLocationNotified.add(aid)
    if (needLocationNotified.size > 300) needLocationNotified.clear()
    notifier.notify(
      '📍 请选择签到位置',
      `${courseName} 需要位置签到：请在控制台「设置 → 常用位置」添加位置，或在 config.yaml 的 geo.locations 里给这门课设置坐标，保存后会自动签到`,
    ).catch(() => {})
  }

  /** 用户刚保存了位置：把「等选位置」的签到重放一遍 */
  async function retryPendingLocationSignins(): Promise<void> {
    if (!pendingLocation.size) return
    const items = [...pendingLocation.entries()]
    pendingLocation.clear()
    for (const [aid, it] of items) {
      unmarkProcessed(aid)
      await processCheckin(aid, it.courseId, it.classId, it.courseName).catch(() => {
        /* 失败已记日志 */
      })
    }
  }

  const processCheckin = async (
    aid: string,
    courseId: number,
    classId: number,
    courseName: string,
    manual = false,
  ) => {
    // 跨监听器去重：IM 与轮询可能同时捕获同一次签到
    if (markProcessed(aid)) {
      logger.info(`aid ${aid} 已处理，跳过重复签到`)
      return
    }

    try {
      const detailMetas = getConfiguredMetas().filter(meta => meta.cookie)
      let checkinInfo: CheckinInfo | null = null
      let detailError: Error | null = null
      for (const meta of detailMetas) {
        try {
          checkinInfo = await CheckinEngine.getDetail(meta.cookie, aid)
          break
        } catch (e: any) {
          detailError = e
        }
      }
      if (!checkinInfo) throw detailError || new Error('无法读取签到详情')
      logger.info(`签到类型: ${checkinInfo.type}`)

      if (checkinInfo.type === 'qr') {
        setPendingQr(aid, { courseName })
        clearFail(aid)
        logger.warn(`${courseName} 是二维码签到，等待上传图片`)

        const baseUrl = getMobileBaseUrl(config)
        const uploadUrl = `${baseUrl}/upload?type=qr${config.web?.token ? `&token=${encodeURIComponent(config.web.token)}` : ''}`

        await notifier.notify(
          `⚠️ ${courseName} - 二维码签到`,
          `请拍教室里的签到二维码上传\naid: ${aid}\n\n手机上传: ${uploadUrl}`,
        )
        return
      }

      // 位置签到：没有可用位置就先提醒用户去设置，选完再签（与安卓端一致：不提交、不报失败）。
      // 「可用位置」= 这门课的预设 / 通配 '*' 预设（config.example.yaml 里文档化的用法，不能漏）/ 常用位置。
      if (checkinInfo.type === 'location') {
        const hasLocation = !!findCourseLocation(config.geo.locations, courseId)
          || (config.geo.locations || []).some((l: any) => String(l.courseId) === '*')
          || listCommonLocations(config.storage.dataDir).length > 0
        if (!hasLocation) {
          queueNeedLocation(aid, courseId, classId, courseName)
          return
        }
      }

      // 签到前确认：先弹通知倒计时，用户可取消，超时自动签
      if (config.checkin.confirmBefore?.enabled) {
        const waitSec = Math.max(3, config.checkin.confirmBefore.waitSeconds || 10)
        const cancelUrl = getMobileBaseUrl(config) + '/api/confirm/cancel?aid=' + encodeURIComponent(aid) +
          (config.web?.token ? `&token=${encodeURIComponent(config.web.token)}` : '')
        cancelledAids.delete(aid)
        await notifier.notify(
          `⏳ ${courseName} - 即将自动签到`,
          `检测到签到活动，${waitSec} 秒后自动签到\n不想签？点击取消：${cancelUrl}`,
        ).catch(() => {})
        logger.info(`${courseName} 签到确认中：等待 ${waitSec} 秒，用户可取消`)
        await new Promise(r => setTimeout(r, waitSec * 1000))
        if (cancelledAids.has(aid)) {
          cancelledAids.delete(aid)
          logger.warn(`${courseName} 用户取消了签到`)
          await notifier.notify(`已取消签到`, `${courseName} 的签到已取消（aid: ${aid}）`).catch(() => {})
          return
        }
      }

      // 模拟人类延迟：随机等待一段时间再提交，避免秒签被怀疑
      if (config.checkin.humanDelay?.enabled) {
        const min = Math.max(5, config.checkin.humanDelay.minSeconds || 30)
        const max = Math.max(min, config.checkin.humanDelay.maxSeconds || 300)
        const delay = Math.floor(Math.random() * (max - min + 1) + min)
        logger.info(`${courseName} 模拟人类延迟：等待 ${delay} 秒后签到`)
        await new Promise(r => setTimeout(r, delay * 1000))
      }

      if (!manual && (!listening || disabledCourses.has(String(courseId)))) { unmarkProcessed(aid); return }

      // 位置签到不立刻签：第 10 秒 ~ 第 1 分钟之间随机时刻再签（与安卓端一致）。
      // 已开「模拟人类延迟」时不再叠加，避免两次等待叠成几分钟。
      if (checkinInfo.type === 'location' && !config.checkin.humanDelay?.enabled) {
        const delayMs = 10_000 + Math.floor(Math.random() * 50_000)
        logger.info(`${courseName} 位置签到已排队：${Math.round(delayMs / 1000)} 秒后自动签到`)
        await new Promise(r => setTimeout(r, delayMs))
      }

      // 常用位置作为兜底坐标（与安卓端一致）：引擎只认 config.geo.locations（按 courseId 匹配），
      // 这里把第一条常用位置以 courseId='*' 临时挂进去（findConfigLocation 会兜底命中）。
      // 用户自己在 config.yaml 里配了 '*' 条目时不覆盖。
      if (checkinInfo.type === 'location' && Array.isArray(config.geo.locations)
        && !config.geo.locations.some((l: any) => String(l.courseId) === '*')) {
        const common = listCommonLocations(config.storage.dataDir)
        if (common.length) {
          config.geo.locations.push({
            courseId: '*',
            lat: common[0].lat,
            lon: common[0].lon,
            address: common[0].address || '',
          } as any)
        }
      }

      const results = await checkinHandler.handle(aid, courseId, classId, courseName, checkinInfo)
      const summary = results.map(r => `${r.accountName}: ${r.success ? '✅' : '❌'} ${r.message}`).join('\n')
      await notifier.notify(`✅ ${courseName} 签到结果`, summary)

      // 仍然解析不出坐标（比如只加了常用位置、这门课没有预设）：回到「等用户选位置」，不报失败
      if (checkinInfo.type === 'location' && results.length
        && results.every(r => !r.success && String(r.message || '').includes('没有教师坐标'))) {
        queueNeedLocation(aid, courseId, classId, courseName)
        return
      }

      // 失败重试：任一账号失败都允许下一轮重试；已成功账号重复提交通常会返回“已签到”
      const anyFailed = results.some(r => !r.success)
      if (anyFailed) allowRetryOnFailure(aid)
      else clearFail(aid)
    } catch (e: any) {
      logger.error(`处理签到失败: ${e.message}`)
      await notifier.notify('❌ 签到异常', `${courseName} aid:${aid}\n${e.message}`).catch(() => {})
      // 异常（getDetail 失败/Cookie 失效等）同样允许重试，带次数上限
      allowRetryOnFailure(aid)
    }
  }

  // 8. 启动监听器
  const cancelledAids = new Set<string>()
  let imListener: ImListener | null = null

  /** 群历史里的签到只处理「最近 6 小时」内的：漫游历史会把已结束的老活动一并拉回来（与安卓端一致） */
  const GROUP_ACTIVITY_MAX_AGE_MS = 6 * 60 * 60 * 1000

  /** 消息时间戳归一化到毫秒（Meta.timestamp 的单位未实测：小于 1e12 视为秒） */
  function normalizeTimestamp(ts: number): number {
    if (!ts || !Number.isFinite(ts)) return 0
    return ts < 1e12 ? ts * 1000 : ts
  }

  /**
   * 扫描班级群：枚举已加入的群 → 按群拉漫游历史 → 解析出的签到活动走现有 processCheckin。
   *
   * 实时推送不一定收得到群消息（推送时刻不在线 / 群消息投递方式与单聊不同），
   * 这条链路是兜底（与安卓端 scanClassGroups 同一套实现）。
   * 环信 Protobuf 取自 IM 监听器的连接（`conn.context.root`）；取不到时只枚举群、不拉历史。
   */
  async function scanClassGroups(): Promise<ClassGroup[]> {
    const merged: ClassGroup[] = []
    const pbRoot = imListener?.getProtobufRoot() || null
    for (const acc of config.accounts) {
      const meta = accountManager.getMeta(acc.username)
      if (!meta.cookie || !meta.uid) continue

      let imPassword = ''
      // 环信用户名：优先 imAccount 的 uid/username，取不到回落登录存的 meta.uid。
      // 2026-12-10 实测：两者不同的账号用 meta.uid 换 token 会被环信拒（400 invalid_grant / invalid password）。
      let imUser: string | number = meta.uid
      try {
        const info = await getUserInfo(meta.cookie)
        imPassword = info.imEncryptedPassword || ''
        const name = String(info.imAccountName || '').trim()
        if (name) imUser = name
      } catch (e: any) {
        logger.warn(`[${meta.name}] 班级群扫描：拉取 IM 口令失败（${e.message}）`)
        continue
      }
      if (!imPassword) {
        logger.warn(`[${meta.name}] 班级群扫描：学习通没有下发 IM 口令，跳过`)
        continue
      }

      let accessToken = ''
      try {
        accessToken = (await fetchEasemobToken(imUser, imPassword)).accessToken
      } catch (e: any) {
        logger.warn(`[${meta.name}] 班级群扫描：换环信 token 失败（${e.message}）`)
        continue
      }

      let groups: ImGroup[] = []
      try {
        groups = await listJoinedGroups(imUser, accessToken)
      } catch (e: any) {
        logger.warn(`[${meta.name}] 班级群扫描：枚举群失败（${e.message}）`)
        continue
      }
      logger.info(`[${meta.name}] 班级群：${groups.length} 个`)

      const list = mergeGroupsWithCourses(groups, courses)
      for (let i = 0; i < list.length; i++) {
        const g = list[i]
        let activities: Awaited<ReturnType<typeof fetchGroupHistory>>['activities'] = []
        try {
          const hist = await fetchGroupHistory(imUser, accessToken, groups[i], { pbRoot })
          activities = hist.activities
        } catch (e: any) {
          logger.warn(`[${meta.name}] 群 ${g.name} 拉历史失败（${e.message}）`)
        }
        const latest = pickLatestActivity(activities)
        if (latest) g.latestActivity = latest

        const now = Date.now()
        for (const a of activities) {
          const ts = normalizeTimestamp(a.timestamp)
          // 时间戳拿不到、或早于 6 小时前的历史活动：只展示，不自动签（避免对已结束的活动提交出一堆失败记录）
          if (!ts || now - ts > GROUP_ACTIVITY_MAX_AGE_MS) continue
          // 群附件里可能拿不到课程 / 班级 ID：这种只展示，不去提交（提交必然失败）
          if (!a.courseId || !a.classId) {
            logger.info(`[${meta.name}] 群 ${g.name} 的活动 ${a.aid} 缺课程/班级 ID，只展示不自动签`)
            continue
          }
          logger.info(`班级群发现签到: ${a.courseName || g.name} (aid: ${a.aid})`)
          watchdog.lastActivityAt = Date.now()
          await processCheckin(a.aid, a.courseId, a.classId, a.courseName || g.name)
        }
      }
      merged.push(...list)
    }
    classGroups = merged
    return classGroups
  }

  if (config.listener.mode === 'im' || config.listener.mode === 'hybrid') {
    const { ImListener: ImListenerImpl, isImCheckinActivity } = await import('./listeners/im-listener')
    const { detectAttChatGroup, describeGroupAttachment } = await import('./providers/im-groups')
    imListener = new ImListenerImpl()
    imListener.onStatusChange = (connected) => {
      watchdog.imConnected = connected
      if (connected) watchdog.lastActivityAt = Date.now()
    }
    imListener.onMessage(async (message: ImMessage, cookie: string) => {
      try {
        if (!message.ext?.attachment) return
        if (message.ext.attachment.attachmentType !== 15) return

        // 带 att_chat_group 的消息不静默丢弃：结构未知，记一条只含附件键名与 atype 的诊断日志
        const groupAtt = detectAttChatGroup(message.ext.attachment)
        if (groupAtt) logger.warn(`IM 收到带 att_chat_group 的消息：${describeGroupAttachment(groupAtt)}（结构未知，待实测）`)

        const att = message.ext.attachment.att_chat_course
        const aid = String(att.aid)
        const courseName = att.courseInfo.coursename
        const courseId = Number(att.courseInfo.courseid)
        const classId = Number(att.courseInfo.classid)

        // 判断是否为签到：复用 im-listener 的 isImCheckinActivity（atype 2 / 74 为签到，
        // atype 0 走启发式），与移动端 mobile/src/engine.ts 的判定保持一致。
        // 旧的内联判断只认 atype 2，会漏掉 atype 74 的签到（2026-12-08 修复）。
        const isCheckin = isImCheckinActivity(att)

        if (isCheckin) {
          logger.info(`IM 收到签到: ${courseName} (aid: ${aid})`)
          watchdog.lastActivityAt = Date.now()
          if (config.notify.ringOnNewSignin) notifier.notify('🔔 发现新签到', `${courseName} 有新的签到任务`).catch(() => {})
          await processCheckin(aid, courseId, classId, courseName)
        } else if (att.atypeName) {
          logger.info(`IM 收到活动: ${courseName} - ${att.atypeName} (aid: ${aid})`)
        }
      } catch (e: any) {
        logger.error('处理 IM 消息异常:', e)
      }
    })

    if (config.accounts.length > 0) {
      // IM 口令：启动时从 userLogin4Uname.do 拉一次（内存保存，不落盘）。
      // 拿不到不致命——IM 监听会以「暂不可用」降级，签到检测由轮询承担。
      let primaryImPassword: string | null = null
      // 环信用户名：优先 imAccount 的 uid/username（与安卓端同一口径），取不到回落 meta.uid
      let primaryImUser: string | number = getPrimaryMeta().uid
      try {
        const primaryInfo = await getUserInfo(getPrimaryMeta().cookie)
        primaryImPassword = primaryInfo.imEncryptedPassword || null
        const name = String(primaryInfo.imAccountName || '').trim()
        if (name) primaryImUser = name
        if (!primaryImPassword) logger.warn('未从学习通取到 IM 加密口令，IM 实时通道暂不可用，签到检测由轮询承担')
      } catch (e: any) {
        logger.warn(`拉取 IM 加密口令失败（${e.message}），IM 实时通道暂不可用，签到检测由轮询承担`)
      }
      try {
        await imListener.connect(getPrimaryMeta().cookie, primaryImUser, () => primaryImPassword)
      } catch (e: any) {
        logger.error(`IM 连接失败（轮询/上传页仍可用）: ${e.message}`)
      }
    }

    // IM 未通时明确告知用户（不要悄悄失败）：签到检测由轮询兜底，
    // 并给出各时段的最长延迟；IM 恢复后自动接回，轮询期间的签到靠去重不会重复处理。
    if (imListener.isPlatformDown()) {
      const base = config.listener.pollInterval
      const jitter = (config.listener.pollJitter || 0) * 1000
      const mult = config.smartPoll?.nightMultiplier ?? 3
      const classWorst = worstDetectionDelaySec(Math.max(5000, Math.floor(base / 3)), Math.max(0, Math.floor(jitter / 3)))
      const dayWorst = worstDetectionDelaySec(base, jitter)
      const nightWorst = worstDetectionDelaySec(base * mult, jitter)
      logger.warn(`IM 通道未通（未拿到 IM 口令或环信 token 被拒），每 6 小时探测一次恢复情况；签到检测由轮询兜底，最长延迟约上课时段 ${classWorst} 秒、白天 ${dayWorst} 秒、夜间 ${nightWorst} 秒；IM 恢复后自动接回`)
    }

    // 班级群链路：枚举群 → 按群拉历史（后台跑，失败只记日志，不影响 IM 监听与轮询）
    if (config.accounts.length > 0) {
      void scanClassGroups().catch((e: any) => {
        logger.warn(`班级群扫描异常: ${e?.message || e}`)
      })
    }
  }

    // 课程扫描健康状态：courseId -> 连续失败次数（成功清零），供 UI 状态列显示"扫描异常"
  const courseHealth = new Map<string, number>()
  function attachHealth(pl: PollListener) {
    pl.onHealth((courseId, ok) => {
      if (ok) courseHealth.delete(courseId)
      else courseHealth.set(courseId, (courseHealth.get(courseId) || 0) + 1)
    })
  }

  const pollListeners: PollListener[] = []
  if (config.listener.mode === 'poll' || config.listener.mode === 'hybrid') {
    if (courses.length === 0) {
      logger.error('课程列表为空，轮询监听器将以空列表启动（无法发现任何签到），请检查登录/Cookie 是否正常')
      // 只有「已配账号却拉不到课程」这种真会漏签的情况才弹桌面通知；
      // 首次运行没配账号时软件内已有填写引导，不要开机就甩系统小窗。
      if (config.accounts.length > 0) {
        await notifier.notify('⚠️ 轮询监听异常', '课程列表为空，轮询无法发现签到活动，请检查登录状态')
          .catch(() => {})
      }
    }
    for (const account of config.accounts) {
      const pl = new PollListener(config.listener.pollInterval, (config.listener.pollJitter || 0) * 1000)
      pl.onActivity((aid, courseId, classId, courseName) => {
        watchdog.lastActivityAt = Date.now()
        if (config.notify.ringOnNewSignin) notifier.notify('🔔 发现新签到', `${courseName} 有新的签到任务`).catch(() => {})
        processCheckin(aid, courseId, classId, courseName)
      })
      attachHealth(pl)
      try {
        pl.start(() => accountManager.getMeta(account.username).cookie, courses.filter(c => accountCourses.get(account.username)?.has(`${c.courseId}:${c.classId}`)), shouldListenCourse)
        pollListeners.push(pl)
      } catch (e: any) {
        logger.error(`轮询监听器启动失败（不影响上传页）: ${e.message}`)
      }
    }
    if (pollListeners.length === 0) {
      logger.error('没有可用账号启动轮询监听，请检查登录状态')
      // 同上：没配账号属首次运行状态，不弹系统小窗；配了账号却起不来监听器才提醒
      if (config.accounts.length > 0) {
        await notifier.notify('⚠️ 轮询监听异常', '没有可用账号启动轮询监听，请检查登录状态').catch(() => {})
      }
    }
  }
  // 登录恢复后重新加载课程；轮询每次读取最新 Cookie，避免一直使用启动时的快照。
  let refreshAfterLogin = false, refreshQueued = false
  accountManager.onRefreshSuccess = () => {
    if (refreshAfterLogin) { refreshQueued = true; return }
    refreshAfterLogin = true
    ;(async () => {
      do {
        refreshQueued = false
        const result = await refreshCourses()
        if (!result.ok) logger.warn(`登录恢复后刷新课程失败: ${result.message}`)
      } while (refreshQueued)
    })().catch(e => logger.error(`登录恢复后刷新课程失败: ${e.message}`)).finally(() => { refreshAfterLogin = false })
  }
  if (getConfiguredMetas().some((m, i) => m.cookie !== startupCookies[i])) accountManager.onRefreshSuccess('')

  /**
   * 二维码图片的统一处理入口。
   *
   * 所有「图片到达软件」的通道都汇入这里：钉钉 Stream 群消息、钉钉 HTTP 回调、
   * 手机上传页 POST /upload/image、qrcode/ 目录监听。集中一处避免多份逻辑各自漂移
   * （此前上传页与目录监听就是两份高度重复的代码）。
   *
   * @returns 面向用户的简短结果文案（上传页会直接显示给手机端）
   */
  const handleQrImage = async (imageBuffer: Buffer, source: string): Promise<string> => {
    const payload = await decodeQrFromBuffer(imageBuffer, config.ocr)
    if (!payload) {
      logger.error(`未能从图片中解析出二维码 enc 参数（来源: ${source}）`)
      await notifier.notify('❌ 二维码解析失败', `请确认发来的是学习通签到二维码图片（来源: ${source}）`)
      return '❌ 未能识别二维码，请发送原图（不要截图压缩或转发压缩后的图）'
    }

    // 优先使用软件已检测到的待处理签到；否则直接用二维码自带的 aid
    const pending = resolvePendingQr(payload.aid)
    const aid = payload.aid || pending?.aid
    if (!aid) {
      logger.warn('未检测到待处理签到，且二维码未包含活动编号，无法确定签到活动')
      await notifier.notify(
        '⚠️ 无法确定签到活动',
        '当前没有检测到待处理的签到，且该二维码未包含活动编号，请等签到发布后再发二维码',
      )
      return '⚠️ 二维码不含活动编号，且待处理签到不是唯一一个，无法确定签到活动'
    }

    logger.info(`二维码已识别（来源: ${source}，aid=${aid}），开始签到...`)
    const results = await checkinHandler.handleQr(aid, payload.enc, pending?.info.courseName)
    const summary = results.map(r => `${r.accountName}: ${r.success ? '✅' : '❌'} ${r.message}`).join('\n')
    await notifier.notify('✅ 二维码签到结果', summary)
    const allFailed = results.length > 0 && results.every(r => !r.success)
    if (pending && (results.length === 0 || results.some(r => !r.success))) setPendingQr(aid, { courseName: pending.info.courseName })
    if (allFailed) allowRetryOnFailure(aid)
    else clearFail(aid)

    return results.length
      ? `${results.every(r => r.success) ? '✅ 签到成功' : '❌ 部分或全部账号签到失败'}: ${summary}`
      : '⚠️ 没有可用账号，未能提交签到'
  }

  // 钉钉 HTTP 回调 / 上传页 / qrcode 文件夹的统一处理器（Stream 模式不再需要回调，但保留兼容）
  if (dtServer) {
    dtServer.onImage(async (imageBuffer: Buffer) => {
      // 必须 return：上传页依赖这个返回值显示真实结果，
      // 漏掉 return 会让接口永远回退到"图片已接收，正在处理..."（实际踩过）
      return await handleQrImage(imageBuffer, '上传页/回调')
    })
  }

  // 补处理启动期暂存的图片（见上方 earlyImages 注释）
  if (earlyImages.length) {
    logger.info(`开始补处理启动期暂存的 ${earlyImages.length} 张图片`)
    for (const buf of earlyImages.splice(0)) {
      try {
        await handleQrImage(buf, '启动期暂存')
      } catch (e: any) {
        logger.error(`补处理暂存图片失败: ${e.message}`)
      }
    }
  }

  // 9.5 钉钉 Stream 模式：群内发二维码图片即自动签到
  // 这是「人不在现场、同学把码发群里」场景下最省事的一条路：无需公网地址，你在群里发图即可。
  let dingtalkStream: DingTalkStreamListener | null = null
  const dtCfg = config.dingtalk
  if (dtCfg?.stream?.enabled && dtCfg.appKey && dtCfg.appSecret) {
    const { DingTalkStreamListener: DingTalkStreamListenerImpl } = await import('./listeners/dingtalk-listener')
    dingtalkStream = new DingTalkStreamListenerImpl({
      clientId: dtCfg.appKey,
      clientSecret: dtCfg.appSecret,
      debug: !!dtCfg.stream.debug,
      downloadImage: async (code, robotCode) => {
        if (!dtServer) return null
        try {
          return await dtServer.downloadImageByCode(code, robotCode)
        } catch (e: any) {
          logger.error(`钉钉图片下载失败: ${e.message}`)
          return null
        }
      },
      onImage: async (buffer, info) => {
        await handleQrImage(buffer, `钉钉群消息(${info.from})`)
      },
    })
    await dingtalkStream.start()
  } else if (dtCfg?.stream?.enabled) {
    logger.warn('钉钉 Stream 已启用但缺少 appKey/appSecret，图片通道不会启动')
  }

  // 9.5 看门狗：检测「漏签风险」并告警
  // - IM 模式但连接已断开（且没有开 poll 兜底）
  // - 长时间未收到任何活动（可能进程假死 / 网络中断）
  const WATCHDOG_INTERVAL = 5 * 60 * 1000
  const ACTIVITY_TIMEOUT = 30 * 60 * 1000
  setInterval(() => {
    const now = Date.now()
    const imDown = config.listener.mode === 'im' && !watchdog.imConnected
    const stale = now - watchdog.lastActivityAt > ACTIVITY_TIMEOUT

    if ((imDown || stale) && !watchdog.alerted) {
      const reasons: string[] = []
      if (imDown) reasons.push('IM 连接已断开且未开启轮询兜底')
      if (stale) reasons.push(`已超过 ${ACTIVITY_TIMEOUT / 60000} 分钟无活动`)
      const reason = reasons.join('；')
      logger.error(`看门狗告警: ${reason}`)
      notifier.notify('🚨 签到看门狗告警', `${reason}\n请检查服务是否正常运行，避免漏签。`)
        .catch(() => {})
      watchdog.alerted = true
    } else if (!imDown && !stale) {
      watchdog.alerted = false // 恢复正常后允许下次再告警
    }
  }, WATCHDOG_INTERVAL)

  // 9.55 每日签到日报：每天固定时间推送当日签到总结（桌面通知 + 已配置的外部通道）
  async function sendDailyReport() {
    try {
      const history = checkinHandler.getHistory()
      const dayStart = new Date()
      dayStart.setHours(0, 0, 0, 0)
      const today = history.filter((r: any) => (r.timestamp || 0) >= dayStart.getTime())
      const okCount = today.filter(isSuccessfulRecord).length
      const failList = today.filter((r: any) => !isSuccessfulRecord(r)).slice(0, 10)
      if (today.length === 0) {
        logger.info('日报：今天还没有签到记录')
        await notifier.notify('📊 今日签到日报', `今天（${dayStart.getMonth() + 1}月${dayStart.getDate()}日）还没有签到记录\n一切正常时表示今天无签到活动`)
        return
      }
      let content = `今日共处理 ${today.length} 次签到，成功 ${okCount} 次`
      if (failList.length > 0) {
        content += `，失败 ${failList.length} 次\n\n未成功签到：\n`
        content += failList.map((r: any) => `· ${r.courseName || '未知课程'} (${r.type || '普通'})`).join('\n')
      } else {
        content += '，全部成功 🎉'
      }
      // 漏签预警：监听中的课程最近 3 天零签到
      try {
        const threeDaysAgo = new Date()
        threeDaysAgo.setDate(threeDaysAgo.getDate() - 3)
        threeDaysAgo.setHours(0, 0, 0, 0)
        const recentNames = new Set(
          history.filter((r: any) => (r.timestamp || 0) >= threeDaysAgo.getTime()).map((r: any) => r.courseName)
        )
        const watchedNames = new Set(watchedCoursesNow().map(c => c.courseName))
        const missed = Array.from(watchedNames).filter(n => !recentNames.has(n))
        if (missed.length > 0) {
          content += '\n\n⚠️ 漏签预警（近3天监听但零签到）：\n' + missed.slice(0, 8).map(n => '· ' + n).join('\n')
          if (missed.length > 8) content += '\n· 等共 ' + missed.length + ' 门'
        }
      } catch (e: any) { logger.warn('漏签预警计算失败: ' + e.message) }
      await notifier.notify('📊 今日签到日报', content)
      logger.success('今日签到日报已推送')
    } catch (e: any) {
      logger.error(`日报发送失败: ${e.message}`)
    }
  }

  // 9.55b 每周签到周报：每周日推送本周签到统计（成功率 + 漏签课程名单）
  async function sendWeeklyReport() {
    try {
      const history = checkinHandler.getHistory()
      const now = new Date()
      // 本周一 0 点
      const weekStart = new Date(now)
      const dow = (now.getDay() + 6) % 7 // 周一=0
      weekStart.setDate(now.getDate() - dow)
      weekStart.setHours(0, 0, 0, 0)
      const week = history.filter((r: any) => (r.timestamp || 0) >= weekStart.getTime())
      if (week.length === 0) {
        logger.info('周报：本周还没有签到记录')
        await notifier.notify('📈 本周签到周报', `本周（${weekStart.getMonth() + 1}月${weekStart.getDate()}日起）还没有签到记录\n一切正常时表示本周暂无签到活动`)
        return
      }
      const okCount = week.filter(isSuccessfulRecord).length
      // 本周有签到记录的课程里，按课程统计
      const perCourse = new Map<string, { ok: number; fail: number }>()
      for (const r of week as any[]) {
        const k = r.courseName || '未知课程'
        const e = perCourse.get(k) || { ok: 0, fail: 0 }
        if (isSuccessfulRecord(r)) e.ok++
        else e.fail++
        perCourse.set(k, e)
      }
      const rate = Math.round((okCount / week.length) * 100)
      let content = `本周共处理 ${week.length} 次签到，成功 ${okCount} 次（${rate}%）`
      const missCourses = Array.from(perCourse.entries())
        .filter(([, e]) => e.fail > 0)
        .map(([name, e]) => `· ${name}（失败 ${e.fail} 次）`)
      if (missCourses.length > 0) {
        content += `\n\n需要留意：\n${missCourses.slice(0, 8).join('\n')}`
      } else {
        content += '\n全部成功 🎉'
      }
      await notifier.notify('📈 本周签到周报', content)
      logger.success('本周签到周报已推送')
    } catch (e: any) {
      logger.error(`周报发送失败: ${e.message}`)
    }
  }

  function scheduleWeeklyReport() {
    const now = new Date()
    const hour = Math.max(0, Math.min(23, config.report?.hour ?? DEFAULTS.REPORT_HOUR))
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0)
    // 下一个周日（getDay()===0）的 hour 点
    const daysToSunday = (7 - now.getDay()) % 7
    next.setDate(next.getDate() + daysToSunday)
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 7)
    const delay = next.getTime() - now.getTime()
    setTimeout(() => {
      if (config.report?.weekly !== false) {
        sendWeeklyReport().catch(() => {})
      }
      scheduleWeeklyReport()
    }, delay)
    logger.info(`每周签到周报已启用（每周日 ${hour}:00 推送，当前${config.report?.weekly === false ? '关闭' : '开启'}）`)
  }
  if (config.report?.weekly !== false) scheduleWeeklyReport()

  function scheduleDailyReport() {
    const now = new Date()
    const hour = Math.max(0, Math.min(23, config.report?.hour ?? DEFAULTS.REPORT_HOUR))
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0)
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
    const delay = next.getTime() - now.getTime()
    setTimeout(() => {
      if (config.report?.enabled !== false) {
        sendDailyReport().catch(() => {})
      }
      scheduleDailyReport()
    }, delay)
    logger.info(`每日签到日报已启用（每天 ${hour}:00 推送，当前${config.report?.enabled === false ? '关闭' : '开启'}）`)
  }
  if (config.report?.enabled !== false) scheduleDailyReport()

  // 9.5.1 每日课前预检查：检查 Cookie 有效性和网络连通性
  async function runPreCheck() {
    try {
      const problems: string[] = []
      try { await accountManager.checkAll() } catch (e: any) { problems.push('账号登录校验失败: ' + e.message) }
      try {
        const r = await axios.get('https://passport2-api.chaoxing.com/', { timeout: 8000, validateStatus: () => true })
        if (r.status >= 500) problems.push('学习通服务异常 (HTTP ' + r.status + ')')
      } catch (e: any) { problems.push('无法连接学习通: ' + e.message) }
      if (problems.length > 0) {
        notifier.notify('⚠️ 课前预检查发现问题', problems.join('\n') + '\n\n请在上课前检查账号和网络，避免漏签。').catch(() => {})
        logger.warn('课前预检查发现问题: ' + problems.join('; '))
      } else {
        logger.info('课前预检查通过：所有账号正常，网络连通')
      }
    } catch (e: any) { logger.error('课前预检查异常: ' + e.message) }
  }
  function schedulePreCheck() {
    const now = new Date()
    const hour = Math.max(0, Math.min(23, config.preCheck?.hour ?? 7))
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0)
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
    setTimeout(() => { runPreCheck().catch(() => {}); schedulePreCheck() }, next.getTime() - now.getTime())
    logger.info('每日课前预检查已启用（每天 ' + hour + ':00 检查账号和网络）')
  }
  if (config.preCheck?.enabled !== false) schedulePreCheck()

  // 9.5.2 智能轮询：上课时段加密（基础间隔/3，下限 5s），白天基础间隔，夜间长间隔；
  // 每 5 分钟重算一次，节次切换时及时加密/放宽（此前每小时才算一次，一节课都快上完了才加密）
  function applySmartPoll() {
    if (config.smartPoll?.enabled === false || pollListeners.length === 0) return
    const baseInterval = config.listener.pollInterval
    const baseJitter = (config.listener.pollJitter || 0) * 1000
    currentPollPlan = effectivePollPlan(new Date(), baseInterval, baseJitter, config.smartPoll)
    for (const listener of pollListeners) {
      listener.setInterval(currentPollPlan.intervalMs)
      listener.setJitter(currentPollPlan.jitterMs)
    }
    if (lastPollMode !== currentPollPlan.mode) {
      lastPollMode = currentPollPlan.mode
      const modeText = currentPollPlan.mode === 'class' ? '上课时段' : currentPollPlan.mode === 'day' ? '白天' : '夜间'
      logger.info(`智能轮询：${modeText}，间隔 ${currentPollPlan.intervalMs / 1000}s + 抖动 ${currentPollPlan.jitterMs / 1000}s，最长检测延迟约 ${currentPollPlan.worstDelaySec} 秒`)
    }
  }
  function scheduleSmartPoll() {
    applySmartPoll()
    setInterval(applySmartPoll, 5 * 60 * 1000)
    logger.info('智能轮询已启用（上课时段加密，白天 ' + (config.smartPoll?.dayStart ?? 8) + ':00-' + (config.smartPoll?.dayEnd ?? 22) + ':00 基础间隔，夜间 ' + (config.smartPoll?.nightMultiplier ?? 3) + ' 倍间隔）')
  }
  if (config.smartPoll?.enabled !== false) scheduleSmartPoll()

  // 9.6 自动打开控制台（GUI 打包环境通过 NO_OPEN_BROWSER 禁用）
  if (config.web?.openBrowser !== false && !process.env.NO_OPEN_BROWSER) {
    const servicePort = config.web?.port || 3456
    const tokenQuery = config.web?.token ? `?token=${encodeURIComponent(config.web.token)}` : ''
    openBrowser(`http://127.0.0.1:${servicePort}/${tokenQuery}`)
  }

  logger.success('系统初始化完毕')
  logger.info('')
  logger.info('手动签到: 输入 签到 <aid> [enc|courseId]')
  logger.info('查看历史: 输入 历史')
  logger.info('查看课程: 输入 课程')
  logger.info('')

  // 10. 终端交互
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.on('line', async (line) => {
    const parts = line.trim().split(/\s+/)
    const cmd = parts[0]

    switch (cmd) {
      case '签到':
      case 'sign':
      case 'checkin': {
        const aid = parts[1]
        if (!aid) { logger.info('用法: 签到 <aid> [enc|courseId]'); return }
        const checkinInfo = await CheckinEngine.getDetail(getPrimaryMeta().cookie, aid)
        if (checkinInfo.type === 'qr' && parts[2]) {
          const results = await checkinHandler.handleQr(aid, parts[2])
          results.forEach(r => logger.info(`${r.accountName}: ${r.message}`))
        } else {
          const courseId = parts[2] ? Number(parts[2]) : 0
          await processCheckin(aid, courseId, 0, '手动签到', true)
        }
        break
      }

      case '历史':
      case 'history': {
        const history = checkinHandler.getHistory()
        if (history.length === 0) { logger.info('暂无签到记录'); break }
        for (const r of history.slice(0, 10)) {
          logger.info(`${r.courseName || '未知'} | ${r.type} | ${r.success ? '✅' : '❌'} ${r.accountName}`)
        }
        break
      }

      case '课程':
      case 'courses': {
        for (const c of courses) {
          logger.info(`${c.courseName} | ID: ${c.courseId} | Class: ${c.classId}`)
        }
        break
      }

      default:
        if (cmd) logger.info('可用命令: 签到, 历史, 课程')
    }
  })

  // 11. 二维码文件夹监听（把签到二维码图片放进 qrcode 目录即可自动识别签到）
  const qrDir = path.join(process.cwd(), 'qrcode')
  if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true })

  const watched = new Set<string>()
  fs.watch(qrDir, async (_event, filename) => {
    if (!filename) return
    // 安全校验：只取文件名部分，防止路径穿越（如 ../evil.png 跳出 qrcode 目录）
    const safeName = path.basename(filename)
    if (!/\.(png|jpg|jpeg|bmp)$/i.test(safeName)) return
    const filePath = path.join(qrDir, safeName)
    if (watched.has(filePath)) return
    watched.add(filePath)
    if (watched.size > 100) watched.clear()

    await new Promise(r => setTimeout(r, 500))
    if (!fs.existsSync(filePath)) return

    try {
      logger.info(`检测到图片: ${filename}`)
      const buffer = fs.readFileSync(filePath)
      // 统一走 handleQrImage：与钉钉群消息、手机上传页共用同一套解码 + 签到逻辑
      await handleQrImage(buffer, `qrcode 文件夹(${safeName})`)
    } catch (e: any) {
      logger.error(`图片处理失败: ${e.message}`)
    }
  })
}

main().catch(e => {
  logger.error('启动失败:', e)
  process.exit(1)
})
