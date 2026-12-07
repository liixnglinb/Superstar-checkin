/**
 * 引擎接线（移动端）：把桌面引擎跑在 Capacitor WebView 里。
 *
 * 启动顺序：initMobileFs（fs 镜像）→ registerMobileCrypto（MOB-AES 后端）
 * → loadConfig / initStorage / initSignState / initTimetable / initWindowStore /
 * initLocationStore → AccountManager + CheckinHandler → 按检测模式起监听器。
 *
 * 检测模式（Preferences `mob-mode`，UI 可切换，不锁死）：
 * - hybrid：IM 推送 + 轮询兜底（默认，与桌面一致）
 * - im：仅 IM 推送（环信直连，未经真实账号验证，UI 会标注）
 * - poll：仅轮询（唯一已验证通道）
 * - timetable：课表定时触发（到上课时段才扫描，30s 检查一次）
 *
 * processCheckin 与桌面 src/index.ts 保持同一语义：markProcessed 跨监听器去重、
 * 二维码活动只挂起 pending 等用户拍照（不自动签）、失败允许有限次重试。
 */
import YAML from 'yaml'
import { Buffer } from 'buffer'
import { Preferences } from '@capacitor/preferences'
import { LocalNotifications } from '@capacitor/local-notifications'
import { Geolocation } from '@capacitor/geolocation'

import { initMobileFs } from './mobile-fs'
import { registerMobileCrypto } from './secure-store'
import { writeFileSync } from './shims/fs'
import { APP_VERSION } from './version'

import { logger } from '../../src/utils/logger'
import { loadConfig, defaultConfig } from '../../src/providers/config'
import { initStorage } from '../../src/providers/storage'
import { AccountManager } from '../../src/providers/account-manager'
import { CheckinHandler } from '../../src/handlers/checkin-handler'
import { CheckinEngine } from '../../src/core/checkin-engine'
import { getCourseList, getCourseActivities, type CourseInfo } from '../../src/core/course'
import { login, getUserInfo } from '../../src/core/login'
import { PollListener } from '../../src/listeners/poll-listener'
import { ImListener } from '../../src/listeners/im-listener'
import {
  initSignState,
  markProcessed,
  unmarkProcessed,
  recordFail,
  shouldRetryFail,
  clearFail,
  setPendingQr,
  hasPendingQr,
} from '../../src/providers/sign-state'
import {
  initTimetable,
  getTimetable,
  saveTimetable,
  slotAt,
  coursesToScanNow,
  getTimetableStatus,
} from '../../src/providers/timetable'
import { initWindowStore, getWindowSummary } from '../../src/providers/signin-window'
import { initLocationStore } from '../../src/utils/location'
import {
  listCommonLocations,
  addCommonLocation,
  deleteCommonLocation,
  type CommonLocation,
} from '../../src/providers/common-locations'
import { PendingQrStore, maskEnc } from '../../src/server/mobile-qr'
import { decodeQrFromBuffer } from '../../src/utils/qr-decoder'
import {
  findCourseLocation,
  upsertCourseLocation,
  deleteCourseLocation,
  clampLocationRadius,
} from '../../src/providers/course-locations'
import type { AppConfig, CheckinResult, Account, ImMessage, GeoLocation } from '../../src/types'

export type DetectionMode = 'hybrid' | 'im' | 'poll' | 'timetable'

/** 检测模式说明：IM 是首选实时通道（环信直连），轮询是兜底。
 *  轮询绝不能删：IM 未经真实账号验证通过前，轮询是唯一已验证通道；
 *  等 Kai 在真实课堂上看到“IM 协议连接成功”+“IM 收到签到”后，下一步再删轮询。 */
export const MODE_LABEL: Record<DetectionMode, string> = {
  hybrid: '混合（IM 优先 + 轮询兜底）',
  im: '仅 IM 推送（未验证）',
  poll: '仅轮询（已验证）',
  timetable: '课表定时触发',
}

/** 各模式一句话说明（首页展示用） */
export const MODE_DESC: Record<DetectionMode, string> = {
  hybrid: 'IM 推送到了就立刻签，IM 没连上或没收到时轮询兜底。默认推荐。',
  im: '只等 IM 推送。IM 未经真实账号验证，收不到签到时不会有任何兜底。',
  poll: '只靠轮询扫描活动列表。唯一已验证通道，最稳，但发现签到比 IM 慢一点。',
  timetable: '只在课表里的上课时段扫描，其余时间不扫，省电省流量。',
}

export const DATA_DIR = '/app-data'
export const CONFIG_FILE = '/app-data/config.yaml'
export const MODE_KEY = 'mob-mode'

export interface EngineStatus {
  booted: boolean
  mode: DetectionMode
  imConnected: boolean
  imAvailable: boolean
  pollRunning: boolean
  accounts: number
  courses: number
  lastScanAt: number | null
  lastScanError: string | null
  hasPendingQr: boolean
  /** 最近一次签到是哪个通道发现的（首页“当前生效通道”展示用） */
  lastFoundVia: 'im' | 'poll' | 'timetable' | 'manual' | null
  lastFoundAt: number | null
}

/**
 * 启动步骤（首页骨架屏 + 进度展示用）。网络步骤失败不阻塞界面，只记 error。
 * beta.4：本地段拆成 4 个子步（快照 / 加密后端 / 读配置 / 建引擎），
 * 每步 active → done | error（带原因），超时标 error 并降级继续；
 * 只有“读配置抛错且无默认配置可用”和“建引擎抛错”才算启动失败。
 */
export interface BootStepState {
  id: string
  label: string
  state: 'pending' | 'active' | 'done' | 'error'
  detail?: string
}

const bootSteps: BootStepState[] = [
  { id: 'local-fs', label: '加载本地快照', state: 'pending' },
  { id: 'local-crypto', label: '初始化加密后端', state: 'pending' },
  { id: 'local-config', label: '读取配置', state: 'pending' },
  { id: 'local-engine', label: '创建签到引擎', state: 'pending' },
  { id: 'cookies', label: '检查登录状态', state: 'pending' },
  { id: 'courses', label: '拉取课程列表', state: 'pending' },
  { id: 'listeners', label: '启动签到监听', state: 'pending' },
]
let bootError: string | null = null
/** 启动期降级提示（超时/失败但继续启动时记在这里，首页顶部横幅展示） */
const bootWarnings: string[] = []

export function getBootProgress(): { steps: BootStepState[]; done: boolean; error: string | null; warnings: string[] } {
  return { steps: bootSteps.map((s) => ({ ...s })), done: booted, error: bootError, warnings: [...bootWarnings] }
}

export function getBootWarnings(): string[] {
  return [...bootWarnings]
}

function pushBootWarning(msg: string): void {
  bootWarnings.push(msg)
  pushLog(`启动提示：${msg}`)
  emit()
}

function setBootStep(id: string, state: BootStepState['state'], detail?: string): void {
  const s = bootSteps.find((x) => x.id === id)
  if (!s) return
  s.state = state
  if (detail !== undefined) s.detail = detail
  emit()
}

/** 带超时的等待：本地/网络步骤卡住时不让启动流程无限等下去（beta.4：也供 app.ts 安全模式清理用） */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: any
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`)), ms)
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export interface LogEntry {
  at: number
  text: string
}

const logs: LogEntry[] = []
type ChangeListener = () => void
const listeners = new Set<ChangeListener>()
export function onEngineChange(f: ChangeListener): () => void {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
function emit(): void {
  listeners.forEach((f) => f())
}
function pushLog(text: string): void {
  logs.push({ at: Date.now(), text })
  if (logs.length > 200) logs.splice(0, logs.length - 200)
  emit()
}
export function getLogs(): LogEntry[] {
  return [...logs].reverse()
}

// —— 启动诊断环形日志（beta.4，D5）——
/** 诊断记录存 localStorage 的键；上限 50 条，旧的先出队 */
export const DIAG_KEY = 'bootdiag-v1'
export const DIAG_MAX_ENTRIES = 50

export interface DiagEntry {
  at: number
  event: string
  detail?: string
}

/** 记一条启动诊断（启动步骤耗时、看门狗事件等）。任何存储异常都静默忽略，绝不影响启动。 */
export function recordDiag(event: string, detail?: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    let list: DiagEntry[] = []
    try {
      const raw = localStorage.getItem(DIAG_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) list = parsed.filter((e) => e && typeof e.at === 'number' && typeof e.event === 'string')
      }
    } catch {
      list = []
    }
    list.push({ at: Date.now(), event, detail })
    if (list.length > DIAG_MAX_ENTRIES) list = list.slice(list.length - DIAG_MAX_ENTRIES)
    localStorage.setItem(DIAG_KEY, JSON.stringify(list))
  } catch {
    /* 存储满了 / 被禁：诊断静默失效，不影响启动本身 */
  }
}

export function getDiagnostics(): DiagEntry[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(DIAG_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** 诊断导出文本（「我的」页“复制诊断信息”用）：版本 + 启动步骤状态 + 环形日志 */
export function getDiagnosticsText(): string {
  const prog = getBootProgress()
  const lines: string[] = [
    `版本：${APP_VERSION}`,
    `启动完成：${prog.done ? '是' : '否'}${prog.error ? `（${prog.error}）` : ''}`,
    '启动步骤：',
    ...prog.steps.map((s) => `  ${s.id} ${s.state}${s.detail ? `（${s.detail}）` : ''}`),
    ...(prog.warnings.length ? ['启动提示：', ...prog.warnings.map((w) => `  ${w}`)] : []),
    '诊断日志：',
    ...getDiagnostics().map((e) => `  ${new Date(e.at).toISOString()} ${e.event}${e.detail ? ` ${e.detail}` : ''}`),
  ]
  return lines.join('\n')
}

let config: AppConfig | null = null
let accountManager: AccountManager | null = null
let handler: CheckinHandler | null = null
let pollListeners: PollListener[] = []
let imListener: ImListener | null = null
let timetableTimer: any = null
let courses: CourseInfo[] = []
let imConnected = false
let imAvailable = true
let lastScanAt: number | null = null
let lastScanError: string | null = null
let mode: DetectionMode = 'hybrid'
let booted = false
let notifGranted = false
let lastFoundVia: EngineStatus['lastFoundVia'] = null
let lastFoundAt: number | null = null

/** 扫码上传流程的内存暂存（与桌面 /upload 页同款 PendingQrStore） */
const pendingQr = new PendingQrStore()

export function getStatus(): EngineStatus {
  return {
    booted,
    mode,
    imConnected,
    imAvailable,
    pollRunning: pollListeners.length > 0,
    accounts: config?.accounts?.length || 0,
    courses: courses.length,
    lastScanAt,
    lastScanError,
    hasPendingQr: hasPendingQr(),
    lastFoundVia,
    lastFoundAt,
  }
}

export function getConfig(): AppConfig | null {
  return config
}

export function getCourses(): CourseInfo[] {
  return courses
}

export function getHistory(): CheckinResult[] {
  return handler ? handler.getHistory() : []
}

export function getTimetableInfo(): ReturnType<typeof getTimetable> {
  return getTimetable()
}

export function getTimetableStatusInfo(): ReturnType<typeof getTimetableStatus> {
  return getTimetableStatus()
}

export function getWindowSummaryInfo(): ReturnType<typeof getWindowSummary> {
  return getWindowSummary()
}

export function getCommonLocations(): CommonLocation[] {
  return listCommonLocations(DATA_DIR)
}

/** 保存整份 config 回 config.yaml（fs 镜像 → Preferences） */
export function saveConfig(): void {
  if (!config) return
  writeFileSync(CONFIG_FILE, YAML.stringify(config))
}

/** 通知节流：同一条 10 分钟内不重复；「异常」类通知 10 分钟内最多 3 条（防止刷屏） */
const NOTIFY_DEDUPE_MS = 10 * 60 * 1000
const ABNORMAL_MAX_PER_WINDOW = 3
const notifiedBodies = new Map<string, number>()
const abnormalTimes: number[] = []
/** 已经提醒过的 aid：同一个活动失败多次（含重试）只提醒一次 */
const notifiedAids = new Set<string>()
/** 「本地没有登录态」这条提醒的最近时间：系统性问题只提醒一次 */
let noCookieNotifiedAt = 0

async function notify(title: string, body: string): Promise<void> {
  if (!notifGranted) return
  const now = Date.now()
  const key = `${title}|${body}`
  const last = notifiedBodies.get(key)
  if (last && now - last < NOTIFY_DEDUPE_MS) return
  if (title.includes('异常')) {
    while (abnormalTimes.length && now - abnormalTimes[0] > NOTIFY_DEDUPE_MS) abnormalTimes.shift()
    if (abnormalTimes.length >= ABNORMAL_MAX_PER_WINDOW) return
    abnormalTimes.push(now)
  }
  notifiedBodies.set(key, now)
  if (notifiedBodies.size > 200) {
    const oldest = notifiedBodies.keys().next().value
    if (oldest) notifiedBodies.delete(oldest)
  }
  try {
    await LocalNotifications.schedule({
      notifications: [{ title, body, id: Math.floor(Math.random() * 100000) }],
    })
  } catch {
    /* 通知失败不影响签到 */
  }
}

/** 失败允许重试（带次数上限），与桌面 allowRetryOnFailure 一致 */
function allowRetryOnFailure(aid: string): void {
  const n = recordFail(aid)
  if (shouldRetryFail(aid)) {
    unmarkProcessed(aid)
    pushLog(`aid ${aid} 签到失败（第 ${n} 次），下一轮允许重试`)
  } else {
    pushLog(`aid ${aid} 连续 ${n} 次失败，放弃重试`)
  }
}

function getConfiguredMetas(): Array<{ cookie: string }> {
  if (!accountManager) return []
  return accountManager
    .getAccounts()
    .map((a) => accountManager!.getMeta(a.username))
    .filter((m) => m.cookie)
}

/** 统一处理一次签到事件（IM 与轮询共用，与桌面 processCheckin 同语义） */
async function processActivity(
  aid: string,
  courseId: number,
  classId: number,
  courseName: string,
  via: Exclude<EngineStatus['lastFoundVia'], null> = 'poll',
): Promise<CheckinResult[]> {
  if (!handler || !accountManager) return []
  // 跨监听器去重：markProcessed 返回 true = 已处理过，跳过
  if (markProcessed(aid)) return []

  lastFoundVia = via
  lastFoundAt = Date.now()

  try {
    const metas = getConfiguredMetas()
    if (!metas.length) {
      // 本地没有可用登录态（storage 里没有 cookie）：这是系统性问题，不是某个活动的问题。
      // 只提醒一次、不重试（否则每条 IM 消息都会各弹一条「签到异常」），并后台尝试恢复登录态。
      if (Date.now() - noCookieNotifiedAt > NOTIFY_DEDUPE_MS) {
        noCookieNotifiedAt = Date.now()
        pushLog('本地没有可用登录态（cookie），已暂停处理签到并尝试重新登录')
        void notify('需要重新登录', '本地登录态未就绪，正在尝试重新登录；若仍失败请到「我的」重新添加账号')
        void refreshAllCookies().catch(() => {
          /* 恢复失败：下一条活动会再触发一次（受 10 分钟节流保护） */
        })
      }
      return []
    }
    let checkinInfo: Awaited<ReturnType<typeof CheckinEngine.getDetail>> | null = null
    let detailError: Error | null = null
    for (const meta of metas) {
      try {
        checkinInfo = await CheckinEngine.getDetail(meta.cookie, aid)
        break
      } catch (e: any) {
        detailError = e
      }
    }
    if (!checkinInfo) {
      const msg = String((detailError as any)?.message || '')
      // 拍照 / 手势签到：本应用不处理，也不推送提醒（用户自己在学习通里签）
      if (msg.includes('拍照签到') || msg.includes('手势签到')) {
        pushLog(`${courseName} 是拍照/手势签到，本应用不处理`)
        return []
      }
      throw detailError || new Error('无法读取签到详情')
    }
    pushLog(`发现签到：${courseName}（${checkinInfo.type === 'qr' ? '二维码' : checkinInfo.type === 'location' ? '位置' : '普通'}）`)

    // 普通签到：彻底不处理（不签、不提醒），用户自己在学习通里签
    if (checkinInfo.type === 'normal') {
      pushLog(`${courseName} 是普通签到，本应用不处理（请在学习通内自行签到）`)
      return []
    }

    // 二维码签到不自动签：挂起 pending，等用户到「扫码」页拍照（与桌面一致）
    if (checkinInfo.type === 'qr') {
      setPendingQr(aid, { courseName })
      clearFail(aid)
      pushLog(`${courseName} 是二维码签到，请到「扫码」页拍照`)
      await notify('二维码签到', `${courseName} 需要拍照，请打开 App 扫码页`)
      emit()
      return []
    }

    // 模拟人类延迟（配置开启时）
    if (config?.checkin.humanDelay?.enabled) {
      const min = Math.max(5, config.checkin.humanDelay.minSeconds || 30)
      const max = Math.max(min, config.checkin.humanDelay.maxSeconds || 300)
      const delay = Math.floor(Math.random() * (max - min + 1) + min)
      pushLog(`${courseName} 模拟人类延迟：${delay} 秒后签到`)
      await new Promise((r) => setTimeout(r, delay * 1000))
    }

    const results = await handler.handle(aid, courseId, classId, courseName, checkinInfo)
    for (const r of results) {
      pushLog(`${r.accountName}: ${r.success ? '签到成功' : '失败'} ${r.message}`)
    }
    const ok = results.some((r) => r.success)
    await notify(
      ok ? '签到成功' : '签到失败',
      `${courseName}：${results.map((r) => `${r.accountName}${r.success ? '✓' : '✗'}`).join(' ')}`,
    )
    if (results.some((r) => !r.success)) allowRetryOnFailure(aid)
    else clearFail(aid)
    emit()
    return results
  } catch (e: any) {
    pushLog(`处理签到失败: ${e.message}`)
    // 同一个活动失败多次（含重试）只提醒一次
    if (!notifiedAids.has(aid)) {
      notifiedAids.add(aid)
      if (notifiedAids.size > 500) notifiedAids.clear()
      await notify('签到异常', `${courseName} aid:${aid}\n${e.message}`)
    }
    allowRetryOnFailure(aid)
    emit()
    return []
  }
}

/** 扫描一轮：拉课程活动列表，发现新签到即处理；onlyCourseIds 为空 = 全部课程 */
export async function scanOnce(
  reason: string,
  onlyCourseIds?: string[],
  via: Exclude<EngineStatus['lastFoundVia'], null> = 'manual',
): Promise<number> {
  if (!accountManager || !config) return 0
  const accounts = accountManager.getAccounts()
  if (!accounts.length) {
    pushLog('扫描跳过：尚未添加账号')
    return 0
  }
  lastScanError = null
  lastScanAt = Date.now()
  let found = 0
  const targets = onlyCourseIds?.length
    ? courses.filter((c) => onlyCourseIds.includes(String(c.courseId)))
    : courses
  for (const course of targets) {
    if (config.watchCourses?.length && !config.watchCourses.includes(course.courseId)) continue
    // 每个账号各扫一遍自己的课表（桌面同款：每账号一个 PollListener）
    for (const account of accounts) {
      try {
        const acts = await getCourseActivities(
          accountManager.getMeta(account.username).cookie,
          course.courseId,
          course.classId,
        )
        for (const act of acts) {
          found++
          await processActivity(
            String(act.activeId),
            Number(course.courseId),
            Number(course.classId),
            course.courseName,
            via,
          )
        }
      } catch (e: any) {
        lastScanError = `${course.courseName}: ${e.message}`
        pushLog(`扫描 ${course.courseName}（${account.username}）失败: ${e.message}`)
      }
    }
  }
  if (found === 0) pushLog(`扫描完成（${reason}）：暂无新签到`)
  emit()
  return found
}

function stopListeners(): void {
  for (const pl of pollListeners) {
    try {
      pl.stop()
    } catch {
      /* ignore */
    }
  }
  pollListeners = []
  if (imListener) {
    try {
      imListener.dispose()
    } catch {
      /* ignore */
    }
    imListener = null
  }
  if (timetableTimer) {
    clearInterval(timetableTimer)
    timetableTimer = null
  }
}

/** 轮询：每账号一个 PollListener（与桌面一致） */
function startPoll(): void {
  if (!config || !accountManager) return
  const interval = config.listener?.pollInterval || 30000
  const jitter = (config.listener?.pollJitter || 0) * 1000
  for (const account of accountManager.getAccounts()) {
    const pl = new PollListener(interval, jitter)
    pl.onActivity((aid, courseId, classId, courseName) => {
      void processActivity(String(aid), courseId, classId, courseName, 'poll')
    })
    pl.onHealth((_courseId, ok) => {
      if (!ok) pushLog('轮询：某课程扫描异常')
    })
    pl.start(
      () => accountManager!.getMeta(account.username).cookie,
      courses,
      (c) => {
        if (!config!.watchCourses?.length) return true
        return config!.watchCourses.includes(c.courseId)
      },
    )
    pollListeners.push(pl)
  }
  if (pollListeners.length) pushLog(`轮询已启动（间隔 ${interval / 1000}s，${pollListeners.length} 个账号）`)
}

/** IM：环信直连，与桌面 src/index.ts 的接线一致 */
async function startIm(): Promise<void> {
  if (!config || !accountManager) return
  const accs = accountManager.getAccounts()
  if (!accs.length) {
    pushLog('IM 未启动：尚未添加账号')
    return
  }
  try {
    imListener = new ImListener()
  } catch (e: any) {
    imAvailable = false
    pushLog(`IM 监听器初始化失败: ${e.message}，已降级为轮询`)
    return
  }
  imListener.onStatusChange = (connected: boolean) => {
    imConnected = connected
    pushLog(connected ? 'IM 已连接' : 'IM 已断开（轮询兜底继续）')
    emit()
  }
  imListener.onMessage(async (message: ImMessage, _cookie: string) => {
    try {
      const att: any = (message as any)?.ext?.attachment
      if (!att || att.attachmentType !== 15) return
      const c = att.att_chat_course
      if (!c) return
      const aid = String(c.aid)
      const courseName = c.courseInfo?.coursename || 'IM 推送签到'
      const courseId = Number(c.courseInfo?.courseid || 0)
      const classId = Number(c.courseInfo?.classid || 0)
      const isCheckin =
        c.atype === 2 ||
        (c.atype === 0 &&
          (String(c.pcUrl || '').toLowerCase().includes('sign') ||
            String(c.url || '').toLowerCase().includes('sign') ||
            String(c.logo || '').toLowerCase().includes('qd3.png') ||
            String(c.title || '').includes('签到')))
      if (!isCheckin) return
      pushLog(`IM 收到签到: ${courseName} (aid: ${aid})`)
      await processActivity(aid, courseId, classId, courseName, 'im')
    } catch (e: any) {
      pushLog(`处理 IM 消息异常: ${e.message}`)
    }
  })
  // IM 口令：启动时从 userLogin4Uname.do 拉一次（内存保存，不落盘）；拿不到不致命
  let primaryImPassword: string | null = null
  try {
    const primaryInfo = await withTimeout(
      getUserInfo(accountManager.getMeta(accs[0].username).cookie),
      10000,
      '拉取 IM 加密口令',
    )
    primaryImPassword = primaryInfo.imEncryptedPassword || null
    if (!primaryImPassword) pushLog('未从学习通取到 IM 加密口令，IM 实时通道暂不可用，签到检测由轮询承担')
  } catch (e: any) {
    pushLog(`拉取 IM 加密口令失败（${e.message}），IM 实时通道暂不可用`)
  }
  try {
    await imListener.connect(
      accountManager.getMeta(accs[0].username).cookie,
      accountManager.getMeta(accs[0].username).uid,
      () => primaryImPassword,
    )
    pushLog('IM 监听已启动（环信直连，未经真实账号验证）')
  } catch (e: any) {
    imAvailable = false
    pushLog(`IM 连接失败（轮询仍可用）: ${e.message}`)
  }
}

/** 课表定时触发：每 30s 检查当前时段，只扫该时段的课 */
function startTimetable(): void {
  if (!config) return
  const tick = async () => {
    const { allowed, configured, courseIds, slot } = coursesToScanNow(new Date())
    if (!allowed) return
    if (configured && courseIds.length === 0) return
    pushLog(`课表触发：当前时段 ${slot}，扫描${configured ? ` ${courseIds.length} 门课` : '全部课程'}`)
    await scanOnce('课表触发', configured ? courseIds : undefined, 'timetable')
  }
  timetableTimer = setInterval(() => {
    void tick()
  }, 30 * 1000)
  void tick()
  pushLog('课表定时触发已启动（每 30s 检查时段）')
}

/**
 * 切换检测模式并重启监听器。
 * persist=false 时不写 Preferences：启动期先按默认模式起监听、后台读到
 * 已存模式再切换——那两次是内部调用，写盘会把默认模式覆盖掉用户已存的模式。
 * UI 手动切换用默认 persist=true。
 */
export async function setMode(next: DetectionMode, opts?: { persist?: boolean }): Promise<void> {
  mode = next
  if (opts?.persist !== false) {
    await Preferences.set({ key: MODE_KEY, value: next })
  }
  stopListeners()
  imConnected = false
  if (!accountManager) return
  if (next === 'hybrid' || next === 'poll') startPoll()
  if (next === 'hybrid' || next === 'im') await startIm()
  if (next === 'timetable') startTimetable()
  pushLog(`检测模式已切换：${MODE_LABEL[next]}`)
  emit()
}

/** 刷新课程列表（登录态有效时） */
export async function refreshCourses(): Promise<CourseInfo[]> {
  if (!accountManager) return []
  const accs = accountManager.getAccounts()
  if (!accs.length) return []
  const meta = accountManager.getMeta(accs[0].username)
  courses = await getCourseList(meta.cookie)
  pushLog(`课程列表已刷新：${courses.length} 门`)
  emit()
  return courses
}

/** 添加账号：登录 → 取用户信息 → 写入 config.accounts（密码自动 MOB-AES 加密落盘） */
export async function addAccount(username: string, password: string): Promise<string> {
  if (!config || !accountManager) throw new Error('引擎未启动')
  const { cookie, uid, fid } = await login(username, password)
  const info = await getUserInfo(cookie)
  const existing = config.accounts.findIndex((a) => a.username === username)
  const rec = {
    username,
    password,
    cookie,
    uid,
    fid,
    name: (info as any).name,
    schoolname: (info as any).schoolname,
  } as Account
  if (existing >= 0) config.accounts[existing] = rec
  else config.accounts.push(rec)
  saveConfig()
  // 重建 AccountManager（它持有启动时传入的数组快照）
  accountManager = new AccountManager(config.accounts)
  // 新账号的 cookie 必须同时写进本地存储：getMeta() 读 storage，不写的话
  // 签到会全部以「无法读取签到详情」失败（要等下次重启才恢复）。
  accountManager.registerSession(
    username,
    cookie,
    uid,
    fid,
    (info as any).name || username,
    (info as any).schoolname || '',
  )
  handler = new CheckinHandler(config, accountManager)
  pushLog(`账号已添加：${info.name}（${info.schoolname || '未知学校'}）`)
  await refreshCourses()
  await setMode(mode)
  emit()
  return info.name
}

/** 删除账号 */
export async function removeAccount(username: string): Promise<void> {
  if (!config) return
  config.accounts = config.accounts.filter((a) => a.username !== username)
  saveConfig()
  accountManager = new AccountManager(config.accounts)
  handler = new CheckinHandler(config, accountManager)
  pushLog(`账号已删除：${username}`)
  await setMode(mode)
  emit()
}

/** 检查全部账号 Cookie（登录态刷新） */
export async function refreshAllCookies(): Promise<void> {
  if (!accountManager) return
  await accountManager.checkAll()
  pushLog('全部账号 Cookie 检查完成')
  emit()
}

// —— 二维码扫码（先识别、后确认；与桌面 /upload 页同流程）——

export interface QrPreview {
  token: string
  aid?: string
  encMasked: string
}

export async function decodeQrImage(arrayBuffer: ArrayBuffer): Promise<QrPreview> {
  const payload = await decodeQrFromBuffer(Buffer.from(arrayBuffer))
  if (!payload) throw new Error('未识别到二维码（请对准学习通签到码，避开反光）')
  const token = pendingQr.create(payload.aid || '', payload.enc)
  return { token, aid: payload.aid, encMasked: maskEnc(payload.enc) }
}

export function getPendingQr(token: string): { aid: string; enc: string } | null {
  const p = pendingQr.peek(token)
  return p ? { aid: p.aid, enc: p.enc } : null
}

export async function confirmQrSign(token: string, usernames: string[]): Promise<CheckinResult[]> {
  if (!handler) throw new Error('引擎未启动')
  const p = pendingQr.peek(token)
  if (!p) throw new Error('二维码已过期（10 分钟），请重新拍照')
  const results = await handler.handleQrForAccounts(p.aid, p.enc, usernames, '二维码签到')
  const ok = results.length > 0 && results.every((r) => r.success)
  if (ok) pendingQr.remove(token)
  for (const r of results) pushLog(`二维码 ${r.accountName}: ${r.success ? '签到成功' : '失败'} ${r.message}`)
  emit()
  return results
}

/** 本机 GPS（位置签到展示 / 校验用；签到坐标仍按教师发布坐标 + 漂移，与桌面一致） */
export async function getDevicePosition(): Promise<{ lat: number; lon: number } | null> {
  try {
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 })
    return { lat: pos.coords.latitude, lon: pos.coords.longitude }
  } catch {
    return null
  }
}

// —— 课表 / 常用位置 ——

/**
 * 每门课一个预设位置（位置签到的坐标来源之一）。
 *
 * 直接复用桌面已有的 config.geo.locations 机制（checkin-engine 的
 * findConfigLocation 会按 courseId 匹配、支持 '*' 通配）：手机端在这里增改删，
 * 签到引擎不需要任何改动。优先级：教师发布坐标 > 地址地理编码 > 本预设 >
 * 通配 '*' > 降级普通签到。所以预设只在活动本身没带教师坐标时生效——
 * 教师发了坐标就用教师的，那才是最准的签到点。
 *
 * 注意：设置预设会替换该课原有的全部配置坐标（含按星期分的），
 * 通配 '*' 条目不受影响。
 */
export function getCourseLocation(courseId: number | string): GeoLocation | null {
  return findCourseLocation(config?.geo?.locations, courseId)
}

export function setCourseLocation(
  courseId: number | string,
  input: { lat: number; lon: number; address: string },
): { ok: boolean; message: string } {
  if (!config) return { ok: false, message: '引擎未启动' }
  if (!config.geo) (config as any).geo = { locations: [], providers: {} }
  if (!Array.isArray(config.geo.locations)) config.geo.locations = []
  const r = upsertCourseLocation(config.geo.locations, courseId, input)
  if (!r.ok) return { ok: false, message: r.message }
  config.geo.locations = r.locations
  saveConfig()
  emit()
  return { ok: true, message: r.message }
}

export function removeCourseLocation(courseId: number | string): boolean {
  if (!config?.geo?.locations) return false
  const r = deleteCourseLocation(config.geo.locations, courseId)
  if (!r.removed) return false
  config.geo.locations = r.locations
  saveConfig()
  emit()
  return true
}

/**
 * 位置签到漂移半径（米）：教师坐标周围随机取点的范围。
 * 移动端限制在 5~30 米——教师设置的签到范围通常只有几十米，半径过大
 * 会直接判“不在可签到范围内”，还会触发三角定位多点试探（服务端日志里
 * 很显眼）。默认 10 米。
 */
export function setLocationRadius(meters: number): number {
  if (!config) return 10
  const v = clampLocationRadius(meters)
  if (!config.geo) (config as any).geo = { locations: [], providers: {} }
  config.geo.locationRadius = v
  saveConfig()
  return v
}

export function saveTimetableInput(input: any): { ok: boolean; message: string } {
  const r = saveTimetable(input)
  emit()
  return { ok: r.ok, message: r.message }
}

export function addCommonLocationInput(input: { name: string; address: string; lat: number; lon: number }): void {
  addCommonLocation(DATA_DIR, input)
  emit()
}

export function removeCommonLocation(id: string): void {
  deleteCommonLocation(DATA_DIR, id)
  emit()
}

/**
 * 引擎启动（App 入口调用一次）。
 *
 * beta.4（黑屏修复 D1–D3）：
 *  1. 本地段（同步/快）：拆成 4 个子步——fs 快照 / 加密后端 / 读配置 /
 *     建引擎，每步包 5 秒超时；超时标 error 并降级继续，不整段抛错。
 *     只有“读配置抛错且无默认配置可用”和“建引擎抛错”才算启动失败。
 *     本地段做完就置 booted，首页立刻可渲染。
 *  2. 网络段（后台 fire-and-forget，不阻塞 bootEngine 返回）：检查登录、
 *     拉课程、起监听——哪步失败只在进度里标错并记日志，界面照常能用。
 *  3. 检测模式读 Preferences 不在关键路径上：先按默认 hybrid 起监听，
 *     后台读到已存模式不同再切换（setMode 会重启监听器）。
 * 通知权限不阻塞启动（不等弹窗结果）。
 */
export async function bootEngine(opts?: { autoStartListeners?: boolean }): Promise<void> {
  if (booted) return
  const t0 = Date.now()

  // —— 本地段子步 1：fs 快照（5 秒超时；超时 → 内存模式 + 横幅，继续）——
  setBootStep('local-fs', 'active')
  try {
    const r = await withTimeout(initMobileFs({ timeoutMs: 5000 }), 5000, '加载本地快照')
    recordDiag('local-fs', `${Date.now() - t0}ms loaded=${r.loaded} files=${r.files}${r.timedOut ? ' timedOut' : ''}`)
    if (!r.loaded) {
      setBootStep('local-fs', 'error', r.timedOut ? '读取超时，已用内存模式启动（旧数据未动）' : r.reason || '仅内存模式')
      pushBootWarning(r.timedOut ? '本地快照读取超时，已用内存模式启动；旧数据还在，下次启动会再读一次' : `本地数据仅内存模式：${r.reason || 'Preferences 不可用'}`)
    } else {
      setBootStep('local-fs', 'done', r.files ? `已载入 ${r.files} 个文件` : '首次启动')
    }
  } catch (e: any) {
    recordDiag('local-fs', `error ${Date.now() - t0}ms ${e.message}`)
    setBootStep('local-fs', 'error', `${e.message}（已用内存模式继续）`)
    pushBootWarning(`本地快照加载失败（${e.message}），已用内存模式启动`)
  }

  // —— 本地段子步 2：加密后端（5 秒超时；超时 → 密码暂不可用 + 横幅，继续）——
  const tCrypto = Date.now()
  setBootStep('local-crypto', 'active')
  let cryptoReady = false
  try {
    await withTimeout(registerMobileCrypto(), 5000, '初始化加密后端')
    cryptoReady = true
    recordDiag('local-crypto', `${Date.now() - tCrypto}ms ok`)
    setBootStep('local-crypto', 'done')
  } catch (e: any) {
    recordDiag('local-crypto', `error ${Date.now() - tCrypto}ms ${e.message}`)
    setBootStep('local-crypto', 'error', `${e.message}（密码暂不可用）`)
    pushBootWarning('加密后端未就绪：已保存账号的密码暂时解不开，登录会失败；点「重试启动」再试一次')
  }

  // —— 本地段子步 3：读配置（损坏 → 内存默认配置 + 横幅；无默认可用才致命）——
  const tCfg = Date.now()
  setBootStep('local-config', 'active')
  let configFromFallback = false
  try {
    config = loadConfig(CONFIG_FILE)
    recordDiag('local-config', `${Date.now() - tCfg}ms ok accounts=${config.accounts?.length || 0}`)
    setBootStep('local-config', 'done', `${config.accounts?.length || 0} 个账号`)
  } catch (e: any) {
    recordDiag('local-config', `error ${Date.now() - tCfg}ms ${e.message}`)
    pushLog(`读配置失败（${e.message}），尝试内存默认配置`)
    try {
      config = defaultConfig()
      configFromFallback = true
      setBootStep('local-config', 'error', `配置文件损坏，已用默认配置启动：${e.message}`)
      pushBootWarning('配置文件损坏，已用默认配置冷启动；旧配置文件未动，账号需要重新添加（密码以「我的」页为准）')
    } catch (e2: any) {
      const msg = `本地初始化失败：读配置失败且无默认配置可用（${e.message} / ${e2.message}）`
      setBootStep('local-config', 'error', msg)
      bootError = msg
      pushLog(msg)
      recordDiag('local-config', `fatal ${Date.now() - tCfg}ms`)
      throw new Error(msg)
    }
  }
  if (!cryptoReady && (config?.accounts?.length || 0) > 0) {
    pushBootWarning('加密后端未就绪，已保存的账号密码解不开：本次启动不自动登录，点「重试启动」可恢复')
  }
  if (configFromFallback) {
    // 损坏配置不回写：loadConfig 的默认配置只放内存，旧 config.yaml 原样保留
    pushLog('注意：本次用内存默认配置启动，未覆盖损坏的 config.yaml')
  }

  // —— 本地段子步 4：建引擎（内存存储 + AccountManager + CheckinHandler）——
  const tEng = Date.now()
  setBootStep('local-engine', 'active')
  try {
    logger.configure('info')
    initStorage(DATA_DIR)
    initSignState(DATA_DIR)
    initTimetable(DATA_DIR)
    initWindowStore(DATA_DIR)
    initLocationStore(DATA_DIR)

    accountManager = new AccountManager(config!.accounts)
    // config.yaml 里的 cookie 必须灌进本地存储：getMeta() 读的是 storage（superstar-data.json）
    // 而不是 config，不灌的话 getConfiguredMetas() 为空，每条签到都会以「无法读取签到详情」
    // 失败并各弹一条通知（2026-12-07 实测：手机通知栏被「签到异常」刷屏）。
    for (const a of config!.accounts) {
      if (a.cookie && !accountManager.getMeta(a.username).cookie) {
        accountManager.registerSession(
          a.username,
          a.cookie,
          a.uid || 0,
          a.fid || 0,
          (a as any).name || a.username,
          (a as any).schoolname || '',
        )
      }
    }
    handler = new CheckinHandler(config!, accountManager)
    recordDiag('local-engine', `${Date.now() - tEng}ms ok`)
    setBootStep('local-engine', 'done')
  } catch (e: any) {
    const msg = `本地初始化失败：创建签到引擎失败（${e.message}）`
    recordDiag('local-engine', `fatal ${Date.now() - tEng}ms ${e.message}`)
    setBootStep('local-engine', 'error', msg)
    bootError = msg
    pushLog(msg)
    throw new Error(msg)
  }

  // 本地段完成：首屏判定点。通知权限不等结果，不阻塞启动。
  LocalNotifications.requestPermissions()
    .then(() => {
      notifGranted = true
    })
    .catch(() => {
      notifGranted = false
    })

  booted = true
  recordDiag('booted', `${Date.now() - t0}ms mode=${mode}`)
  pushLog(`引擎已启动（${MODE_LABEL[mode]}）`)
  emit()

  // 网络段后台跑，不阻塞 bootEngine 返回（D3：首屏渲染与引擎初始化解耦）
  void runNetworkPhase(opts)
}

/**
 * 网络段（后台 fire-and-forget）：检查登录 → 拉课程 → 起监听 → 补读已存检测模式。
 * 每步 20 秒超时，失败只标 error + 记日志，界面照常能用。
 * 调用方不 await 它；内部所有 await 都有 try/catch，绝不抛未捕获异常。
 */
async function runNetworkPhase(opts?: { autoStartListeners?: boolean }): Promise<void> {
  try {
    if (config!.accounts.length) {
      setBootStep('cookies', 'active')
      try {
        await withTimeout(refreshAllCookies(), 20000, '检查登录状态')
        setBootStep('cookies', 'done')
      } catch (e: any) {
        setBootStep('cookies', 'error', e.message)
        pushLog(`启动刷新失败: ${e.message}（可手动刷新）`)
      }
      setBootStep('courses', 'active')
      try {
        await withTimeout(refreshCourses(), 20000, '拉取课程列表')
        setBootStep('courses', 'done')
      } catch (e: any) {
        setBootStep('courses', 'error', e.message)
        pushLog(`拉取课程失败: ${e.message}（可手动刷新）`)
      }
    } else {
      setBootStep('cookies', 'done', '未添加账号')
      setBootStep('courses', 'done', '未添加账号')
      pushLog('尚未添加账号，请到「我的」添加学习通账号')
    }

    if (opts?.autoStartListeners === false) {
      // 安全模式（BootGuard）：监听不自动启动，用户手动扫描一次确认正常
      setBootStep('listeners', 'done', '安全模式：未自动启动')
    } else {
      // 先按默认模式起监听（不读 Preferences，不等；也不写盘，免得覆盖已存模式）
      setBootStep('listeners', 'active')
      try {
        await setMode(mode, { persist: false })
        setBootStep('listeners', 'done')
      } catch (e: any) {
        setBootStep('listeners', 'error', e.message)
        pushLog(`启动监听失败: ${e.message}`)
      }
    }

    // 已存检测模式移出关键路径：后台读，读到不同再切换
    try {
      const { value } = await withTimeout(Preferences.get({ key: MODE_KEY }), 5000, '读取已存检测模式')
      if (value === 'im' || value === 'poll' || value === 'timetable' || value === 'hybrid') {
        if (value !== mode) {
          pushLog(`已存检测模式是 ${MODE_LABEL[value]}，从默认 ${MODE_LABEL[mode]} 切换过去`)
          mode = value
          if (opts?.autoStartListeners !== false) {
            try {
              // 已存值本来就在 Preferences 里，不用再写一遍
              await setMode(mode, { persist: false })
            } catch (e: any) {
              pushLog(`切换到已存检测模式失败: ${e.message}`)
            }
          }
          emit()
        }
      }
    } catch (e: any) {
      pushLog(`读取已存检测模式失败（${e.message}），继续用默认 ${MODE_LABEL[mode]}`)
    }
  } catch (e: any) {
    // 最后一道防线：网络段任何未预料的异常都不应炸掉启动流程
    pushLog(`网络段异常（不影响首页）: ${e.message}`)
  }
  emit()
}
