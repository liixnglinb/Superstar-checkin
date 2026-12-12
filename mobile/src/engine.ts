/**
 * 起监听器（移动端只走 IM 推送）。
 *
 * 启动顺序：initMobileFs（fs 镜像）→ registerMobileCrypto（MOB-AES 后端）
 * → loadConfig / initStorage / initSignState / initTimetable / initWindowStore /
 * initLocationStore → AccountManager + CheckinHandler → 起 IM 监听。
 *
 * 签到来源只有 IM 推送（环信直连）：收到签到消息后处理——
 * 位置签到自动签、二维码只挂起 pending 等用户扫码（不自动签）、
 * 普通签到与拍照 / 手势签到一律不处理（用户自己在学习通里签）。
 * 不做轮询、不做课表定时触发。
 */
import YAML from 'yaml'
import { Buffer } from 'buffer'
import { Preferences } from '@capacitor/preferences'
import { LocalNotifications } from '@capacitor/local-notifications'
import { Geolocation } from '@capacitor/geolocation'

import { initMobileFs } from './mobile-fs'
import { registerMobileCrypto } from './secure-store'
import { writeFileSync, readFileSync, existsSync, unlinkSync } from './shims/fs'
import { APP_VERSION } from './version'

import { logger } from '../../src/utils/logger'
import { isImFailureDiagnostic } from '../../src/utils/im-status'
import { loadConfig, defaultConfig } from '../../src/providers/config'
import { initStorage } from '../../src/providers/storage'
import { AccountManager } from '../../src/providers/account-manager'
import { CheckinHandler } from '../../src/handlers/checkin-handler'
import { CheckinEngine } from '../../src/core/checkin-engine'
import { getCourseList, type CourseInfo } from '../../src/core/course'
import { login, getUserInfo } from '../../src/core/login'
import { isImCheckinActivity } from '../../src/listeners/im-activity'
// ImListener 顶层会 require 环信 SDK（约 256 KB）：只按需加载，首屏不必解析它
import type { ImListener } from '../../src/listeners/im-listener'
import {
  initSignState,
  markProcessed,
  unmarkProcessed,
  recordFail,
  shouldRetryFail,
  clearFail,
  setPendingQr,
  hasPendingQr,
  peekPendingQr,
  listPendingQr,
  resolvePendingQr,
  setPendingLocation,
  listPendingLocation,
  removePendingLocation,
} from '../../src/providers/sign-state'
import {
  initTimetable,
  getTimetable,
  saveTimetable,
  slotAt,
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
import { fetchEasemobToken } from '../../src/providers/im-token'
import {
  listJoinedGroups,
  fetchGroupHistory,
  mergeGroupsWithCourses,
  pickLatestActivity,
  detectAttChatGroup,
  describeGroupAttachment,
  type ClassGroup,
  type ImGroup,
} from '../../src/providers/im-groups'
import { extractPayload } from '../../src/utils/qr-payload'
// decodeQrFromBuffer 会拉进 jsQR / jpeg-js（约 300 KB）：只在真的扫码时再加载
type DecodeQrFromBuffer = typeof import('../../src/utils/qr-decoder')['decodeQrFromBuffer']
import {
  findCourseLocation,
  upsertCourseLocation,
  deleteCourseLocation,
  clampLocationRadius,
} from '../../src/providers/course-locations'
import { migrateLocationsToGcj02 } from '../../src/core/coord-migrate'
import type { AppConfig, CheckinResult, Account, ImMessage, GeoLocation } from '../../src/types'

/** 历史遗留的模式名（UI 已不提供切换，仅保留类型以兼容旧调用方与历史记录文案）。 */
export type DetectionMode = 'hybrid' | 'im' | 'poll' | 'timetable'

export const DATA_DIR = '/app-data'
export const CONFIG_FILE = '/app-data/config.yaml'
export const MODE_KEY = 'mob-mode'

export interface EngineStatus {
  booted: boolean
  mode: DetectionMode
  /** 至少一个账号的 IM 长连接已建立 */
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
  /** 每个账号的 IM 连接明细（多账号同时监听；界面按账号展示） */
  imAccounts: ImAccountState[]
  /** 汇总后的 IM 故障原因（没有账号 / 全部失败时给一句话），无故障为 null */
  imError: string | null
}

export interface ImAccountState {
  username: string
  name: string
  /** 'connecting' 握手中 | 'connected' 已连接 | 'failed' 失败 */
  state: 'connecting' | 'connected' | 'failed'
  /** 失败原因（不含任何凭据）；已连接时为 null */
  reason: string | null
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

/**
 * 日志专用通道（2026-12-10）：写日志不再 emit() 触发整页重绘。
 *
 * 以前每写一行日志就整页 innerHTML 重建 + 重新绑一遍事件；课表定时器每 30 秒一条、
 * IM 断开/发现签到时一次多条，用户正滑动页面时 DOM 被整个换掉，手感就是断的。
 * 现在只有真正关心日志的区域（设置页诊断面板）订阅这个通道做局部刷新。
 */
const logListeners = new Set<ChangeListener>()
export function onLogChange(f: ChangeListener): () => void {
  logListeners.add(f)
  return () => {
    logListeners.delete(f)
  }
}
function pushLog(text: string): void {
  logs.push({ at: Date.now(), text })
  if (logs.length > 200) logs.splice(0, logs.length - 200)
  logListeners.forEach((f) => f())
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
/** 每个账号一个 IM 监听器：学习通同一台设备只能登一个号，但本应用要同时给多个账号收推送 */
const imListeners = new Map<string, ImListener>()
/** 每个账号的 IM 状态（界面按账号展示） */
const imStates = new Map<string, ImAccountState>()
/** 每个账号最近一次拿到的 IM 口令（只在内存里，供班级群链路换环信 token 用；不落盘、不进日志） */
const imPasswords = new Map<string, string>()
/**
 * 每个账号的**环信用户名**（userLogin4Uname.do 下发的 imAccount.uid / imAccount.username）。
 *
 * 2026-12-10 用真实账号实测：换 token 与班级群接口必须用这个值，
 * 不能用登录时存下来的 meta.uid —— 两者不同的账号会直接被环信拒：
 * HTTP 400 invalid_grant / invalid password，而口令本身是对的。
 * 以前只有「meta.uid 恰好等于 imAccount.uid」的账号能连上，别的账号一律连不上。
 * 取不到时回落 meta.uid（老行为不变）。
 */
const imUsernames = new Map<string, string>()
/**
 * 监听器代次：stopListeners / startIm 每次都会 +1。
 *
 * startIm 是异步的（要拉 IM 口令、等握手），期间再起一次（比如刚添加完账号）就会和上一轮重叠：
 * 上一轮醒来后继续往 imListeners 里塞监听器，同一个账号出现两条长连接——环信互相挤下线，
 * 诊断日志里表现为「token-ok 之后再也没 opened」和反复的 token 被拒（2026-12-10 实测）。
 * 代次对不上的那一轮直接作废。
 */
let imGeneration = 0
/** 最近一次班级群扫描结果（界面展示用） */
let classGroups: ClassGroup[] = []
let courses: CourseInfo[] = []
let imConnected = false
let imAvailable = true
let lastScanAt: number | null = null
let lastScanError: string | null = null
let mode: DetectionMode = 'im'
let booted = false
let notifGranted = false
let lastFoundVia: EngineStatus['lastFoundVia'] = null
let lastFoundAt: number | null = null

/** 扫码上传流程的内存暂存（与桌面 /upload 页同款 PendingQrStore） */
const pendingQr = new PendingQrStore()

function imErrorSummary(): string | null {
  if (!imStates.size) return '尚未添加账号'
  const failed = [...imStates.values()].filter((s) => s.state === 'failed')
  if (!failed.length) return null
  if (failed.length === imStates.size) return failed[0].reason || 'IM 连接失败'
  return `${failed.length} 个账号的 IM 未连接：${failed[0].reason || '连接失败'}`
}

export function getStatus(): EngineStatus {
  return {
    booted,
    mode,
    imConnected,
    imAvailable,
    pollRunning: false,
    accounts: config?.accounts?.length || 0,
    courses: courses.length,
    lastScanAt,
    lastScanError,
    hasPendingQr: hasPendingQr(),
    lastFoundVia,
    lastFoundAt,
    imAccounts: [...imStates.values()].map((s) => ({ ...s })),
    imError: imErrorSummary(),
  }
}

export function getConfig(): AppConfig | null {
  return config
}

export function getCourses(): CourseInfo[] {
  return courses
}

// —— 冷启动先出本地缓存（2026-12-10）——
// 课程列表与班级群以前只存在内存里：冷启动要等网络段拉完（最长 20 秒）才有内容，
// 期间课程页是空状态。现在每次拉成功都顺手落一份 JSON 快照，启动本地段读完就用它先渲染，
// 网络段回来再覆盖。只新增两个缓存文件，不动 config.yaml / 签到记录等既有存储格式。
const COURSES_CACHE_FILE = '/app-data/courses-cache.json'
const GROUPS_CACHE_FILE = '/app-data/class-groups-cache.json'

function readCache(file: string): any[] | null {
  try {
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf-8') as string)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    // 缓存损坏 / 读不到：当没有缓存，等网络刷新
    return null
  }
}

function writeCache(file: string, list: unknown[]): void {
  try {
    writeFileSync(file, JSON.stringify(list))
  } catch {
    // 写不进去只影响下次冷启动的出图速度
  }
}

/** 启动本地段读缓存：只在有账号时用（账号删光后不该再显示旧课程） */
function loadLocalCaches(): void {
  if (!config?.accounts?.length) return
  const c = readCache(COURSES_CACHE_FILE)
  if (c) courses = c as CourseInfo[]
  const g = readCache(GROUPS_CACHE_FILE)
  if (g) classGroups = g as ClassGroup[]
}

/** 账号删光时清掉缓存，免得下次启动显示已经不存在的账号的课程 */
function clearLocalCaches(): void {
  for (const f of [COURSES_CACHE_FILE, GROUPS_CACHE_FILE]) {
    try {
      if (existsSync(f)) unlinkSync(f)
    } catch {
      /* 删不掉不影响使用 */
    }
  }
  courses = []
  classGroups = []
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
  // 通用设置里关掉了「签到通知」：一条都不发
  if (config?.notify?.desktop === false) return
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
    const n: any = { title, body, id: Math.floor(Math.random() * 100000) }
    await LocalNotifications.schedule({
      notifications: [n],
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

/** 等用户选位置的签到：落盘在 sign-state（重启不丢），用户保存位置后由 retryPendingLocationSignins 重放 */
const needLocationNotified = new Set<string>()

async function queueNeedLocation(aid: string, courseId: number, classId: number, courseName: string): Promise<void> {
  setPendingLocation(aid, { courseId, classId, courseName })
  pushLog(`${courseName} 需要位置签到但没有可用位置：请在地图上选择签到位置`)
  if (needLocationNotified.has(aid)) return
  needLocationNotified.add(aid)
  if (needLocationNotified.size > 300) needLocationNotified.clear()
  await notify(
    '请选择签到位置',
    `${courseName} 需要位置签到：请在课程页给这门课点「设置位置」，或在「签到 → 位置签到」里用地图选好位置并保存，保存后会自动签到`,
  )
  emit()
}

/** 用户刚保存了位置：把「等选位置」的签到重放一遍 */
export async function retryPendingLocationSignins(): Promise<void> {
  const items = listPendingLocation()
  if (!items.length) return
  for (const { aid } of items) removePendingLocation(aid)
  for (const { aid, info } of items) {
    unmarkProcessed(aid)
    await processActivity(aid, info.courseId, info.classId, info.courseName, 'poll').catch(() => {
      /* 失败已记日志 */
    })
  }
}

/** 待处理签到（界面展示用）：二维码签到 + 等用户选位置的位置签到 */
export interface PendingActivity {
  aid: string
  kind: 'qr' | 'location'
  courseName: string
  courseId?: number
  classId?: number
  createdAt?: number
}

export function getPendingActivities(): PendingActivity[] {
  const out: PendingActivity[] = []
  for (const { aid, info } of listPendingQr()) {
    out.push({ aid, kind: 'qr', courseName: info.courseName || '二维码签到', createdAt: info.createdAt })
  }
  for (const { aid, info } of listPendingLocation()) {
    out.push({
      aid,
      kind: 'location',
      courseName: info.courseName,
      courseId: info.courseId,
      classId: info.classId,
      createdAt: info.createdAt,
    })
  }
  return out
}

/**
 * 用户在软件里给「等选位置」的签到选好了位置：存成这门课的预设位置并立刻签到
 * （不等 10~60 秒的随机延迟 —— 用户已经手动操作了，再让人干等没有意义）。
 */
export async function signPendingLocation(
  aid: string,
  loc: { lat: number; lon: number; address?: string },
): Promise<CheckinResult[]> {
  const info = removePendingLocation(aid)
  if (!info) throw new Error('这个签到已经处理过或已过期')
  const saved = setCourseLocation(info.courseId, {
    lat: loc.lat,
    lon: loc.lon,
    address: loc.address || '',
  })
  if (!saved.ok) throw new Error(saved.message)
  unmarkProcessed(aid)
  return processActivity(aid, info.courseId, info.classId, info.courseName, 'manual', { immediate: true })
}

/** 统一处理一次签到事件（与桌面 processCheckin 同语义） */
async function processActivity(
  aid: string,
  courseId: number,
  classId: number,
  courseName: string,
  via: Exclude<EngineStatus['lastFoundVia'], null> = 'poll',
  opts?: { immediate?: boolean },
): Promise<CheckinResult[]> {
  if (!handler || !accountManager) return []
  // 跨监听器去重：markProcessed 返回 true = 已处理过，跳过
  if (markProcessed(aid)) return []

  lastFoundVia = via
  lastFoundAt = Date.now()

  try {
    const accounts = accountManager.getAccounts()
    const withCookie = accounts
      .map((a) => ({ username: a.username, meta: accountManager!.getMeta(a.username) }))
      .filter((x) => !!x.meta?.cookie)
    if (!withCookie.length) {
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

    // 逐账号读活动详情：只有「这门课里真的有这个账号」才签。
    // 多账号同时在线时，一条推送会同时覆盖所有选了这门课的账号；没选这门课的账号
    // 读不到详情，直接跳过（以前会把所有账号都提交一遍，失败一堆还刷通知）。
    const enrolled: Array<{ username: string; info: Awaited<ReturnType<typeof CheckinEngine.getDetail>> }> = []
    let detailError: Error | null = null
    for (const { username, meta } of withCookie) {
      try {
        enrolled.push({ username, info: await CheckinEngine.getDetail(meta.cookie, aid) })
      } catch (e: any) {
        detailError = e
      }
    }
    if (!enrolled.length) {
      const msg = String((detailError as any)?.message || '')
      // 拍照 / 手势签到：本应用不处理，也不推送提醒（用户自己在学习通里签）
      if (msg.includes('拍照签到') || msg.includes('手势签到')) {
        pushLog(`${courseName} 是拍照/手势签到，本应用不处理`)
        return []
      }
      throw detailError || new Error('无法读取签到详情')
    }
    const checkinInfo = enrolled[0].info
    pushLog(`发现签到：${courseName}（${checkinInfo.type === 'qr' ? '二维码' : checkinInfo.type === 'location' ? '位置' : '普通'}）· ${enrolled.length} 个账号`)

    // 普通签到：彻底不处理（不签、不提醒），用户自己在学习通里签
    if (checkinInfo.type === 'normal') {
      pushLog(`${courseName} 是普通签到，本应用不处理（请在学习通内自行签到）`)
      return []
    }

    // 二维码签到不自动签：挂起 pending，等用户扫码（与桌面一致）
    if (checkinInfo.type === 'qr') {
      setPendingQr(aid, { courseName })
      clearFail(aid)
      pushLog(`${courseName} 是二维码签到，请打开扫码页识别`)
      await notify('二维码签到', `${courseName} 需要扫码，请打开 App 扫码`)
      emit()
      return []
    }

    // 位置签到：没有可用位置就先提醒用户去地图上选，选完再签（不提交、不报失败）
    const hasLocation = !!getCourseLocation(courseId) || getCommonLocations().length > 0
    if (!hasLocation) {
      await queueNeedLocation(aid, courseId, classId, courseName)
      return []
    }

    const runSign = async (): Promise<CheckinResult[]> => {
      // 常用位置作为兜底坐标：引擎只认 config.geo.locations（按 courseId 匹配），
      // 这里把第一条常用位置以 courseId='*' 临时挂进去（findConfigLocation 会兜底命中）
      if (config?.geo?.locations) {
        config.geo.locations = config.geo.locations.filter((l: any) => l.courseId !== '*')
        const common = getCommonLocations()
        if (common.length) {
          config.geo.locations.push({
            courseId: '*',
            lat: common[0].lat,
            lon: common[0].lon,
            address: common[0].address || '',
          } as any)
        }
      }
      const results = await handler!.handle(
        aid,
        courseId,
        classId,
        courseName,
        checkinInfo,
        enrolled.map((e) => e.username),
      )
      for (const r of results) {
        pushLog(`${courseName} ${r.accountName}: ${r.success ? '签到成功' : '失败'} ${r.message}`)
      }
      // 仍然解析不出坐标（比如只加了常用位置、这门课没有预设）：回到「等用户选位置」，不报失败
      if (results.length && results.every((r) => !r.success && String(r.message || '').includes('没有教师坐标'))) {
        await queueNeedLocation(aid, courseId, classId, courseName)
        return results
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
    }

    // 收到签到不要立刻签：第 10 秒 ~ 第 1 分钟之间随机时刻再签。
    // immediate = 用户在软件里手动选了位置，别再让人干等。
    if (opts?.immediate) {
      return runSign()
    }
    const delayMs = 10_000 + Math.floor(Math.random() * 50_000)
    pushLog(`${courseName} 位置签到已排队：${Math.round(delayMs / 1000)} 秒后自动签到`)
    emit()
    void new Promise<void>((resolve) => setTimeout(resolve, delayMs))
      .then(() => runSign())
      .catch((e: any) => {
        pushLog(`处理签到失败: ${e?.message || e}`)
        allowRetryOnFailure(aid)
        emit()
      })
    return []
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

function stopListeners(): void {
  // 代次 +1：还在跑的 startIm 立刻作废，不会再往 imListeners 里补监听器
  imGeneration++
  stopGroupScanLoop()
  for (const l of imListeners.values()) {
    try {
      l.dispose()
    } catch {
      /* ignore */
    }
  }
  imListeners.clear()
  imStates.clear()
  imPasswords.clear()
  imConnected = false
}

/** 把监听器回调同步进状态表与汇总位 */
function refreshImState(): void {
  let any = false
  for (const [username, listener] of imListeners) {
    const st = imStates.get(username)
    if (!st) continue
    if (listener.isConnected()) {
      st.state = 'connected'
      st.reason = null
      any = true
    } else if (st.state === 'connected') {
      st.state = 'failed'
      st.reason = listener.getLastFailureDiagnostic()?.message || '连接中断，正在重连'
    }
  }
  imConnected = any
  emit()
}

/**
 * 补写头像：老账号的 config 里可能没有 avatar 字段（以前拉用户信息只为了拿 IM 口令），
 * 界面就永远停在首字色块。这里在每次拉用户信息时顺手补一次，只在缺的时候写盘。
 */
function backfillAvatar(username: string, avatar?: string): void {
  if (!avatar) return
  let changed = false
  const acc = config?.accounts.find((a) => String(a.username) === String(username))
  if (acc && !(acc as any).avatar) {
    ;(acc as any).avatar = avatar
    changed = true
  }
  if (accountManager && !accountManager.getMeta(username).avatar) {
    accountManager.setAvatar(username, avatar)
    changed = true
  }
  if (changed) {
    saveConfig()
    emit()
  }
}

/**
 * 记一条 imAccount 结构诊断（只含键名与长度，不含任何值）。
 *
 * 换 token 用的是登录 Cookie 里的 UID。不同账号下发的 imAccount 字段可能不一样，
 * 万一某个账号的环信用户名不是 UID，光看「被拒」定位不了；键名 + 「账号字段是否与 uid 相同」
 * 足够判断要不要改用 imAccount 里的账号字段。
 */
function recordImAccountDiag(st: ImAccountState, uid: number, info: any): void {
  const keys: string[] = Array.isArray(info?.imAccountKeys) ? info.imAccountKeys : []
  const name = typeof info?.imAccountName === 'string' ? info.imAccountName : ''
  const account = name
    ? `账号字段长度 ${name.length}（${name === String(uid) ? '与 uid 相同' : '与 uid 不同'}）`
    : '没有账号字段'
  recordDiag('im:account-info', `${st.name} imAccount 键名：${keys.join(',') || '（无）'}；${account}`)
}

/**
 * IM：环信直连，每个账号一条独立长连接（与桌面 src/index.ts 的接线一致）。
 *
 * 学习通 App 同一台设备只能登一个账号，但本应用要「一次登录多个账号都能签到」，
 * 所以这里给每个账号各起一个 ImListener（各自持有独立的 conn 实例）。
 */
async function startIm(): Promise<void> {
  if (!config || !accountManager) return
  const accs = accountManager.getAccounts()
  if (!accs.length) {
    pushLog('IM 未启动：尚未添加账号')
    return
  }
  const gen = ++imGeneration
  /** 本轮是否已被新一轮 stopListeners / startIm 顶掉 */
  const stale = () => gen !== imGeneration
  for (const acc of accs) {
    const username = acc.username
    const meta = accountManager.getMeta(username)
    const name = (meta as any)?.name || username
    imStates.set(username, { username, name, state: 'connecting', reason: null })
  }
  emit()

  await Promise.all(
    accs.map(async (acc) => {
      const username = acc.username
      const meta = accountManager!.getMeta(username)
      const st = imStates.get(username)
      if (stale() || !st) return
      if (!meta.cookie) {
        st.state = 'failed'
        st.reason = '本地没有这个账号的登录态，请重新登录一次'
        pushLog(`[${st.name}] IM 未启动：本地没有登录态`)
        return
      }
      if (!meta.uid) {
        // 没有 UID 就去换 token，环信会当成新用户自动建号：连得上但收不到任何消息，
        // 还可能把本应用挤下线。直接判失败并说明原因。
        st.state = 'failed'
        st.reason = '本地没有这个账号的 UID，请重新登录一次账号'
        pushLog(`[${st.name}] IM 未启动：本地没有 UID`)
        return
      }
      let listener: ImListener
      try {
        // 环信 SDK（约 256 KB）在这里才按需加载：首屏渲染不背这个解析成本
        const { ImListener: ImListenerImpl } = await import('../../src/listeners/im-listener')
        listener = new ImListenerImpl()
      } catch (e: any) {
        imAvailable = false
        st.state = 'failed'
        st.reason = `IM 监听器初始化失败：${e.message}`
        pushLog(`[${st.name}] IM 监听器初始化失败: ${e.message}`)
        return
      }
      listener.onStatusChange = () => {
        if (stale()) return
        refreshImState()
        pushLog(listener.isConnected() ? `[${st.name}] IM 已连接` : `[${st.name}] IM 已断开，签到推送暂停（重连中）`)
      }
      listener.onDiagnostic = (d) => {
        if (stale()) return
        recordDiag(`im:${d.code}`, `${st.name} ${d.message}`)
        // 过程信息（口令格式 / 已换到 token / 已连接）不算失败：以前一律翻成 failed，
        // 握手超时后失败原因会显示成一句「IM 口令格式：hex，长度 32 字符……」
        if (!isImFailureDiagnostic(d.code)) return
        st.reason = d.message
        if (st.state !== 'connected') st.state = 'failed'
        emit()
        // 学习通登录态已死：自动用已存密码重登再重连（不靠用户点「重新连接」）
        if (d.code === 'session-invalid') void recoverSession(username, st.name)
      }
      listener.onMessage(async (message: ImMessage) => {
        if (stale()) return
        try {
          const att: any = (message as any)?.ext?.attachment
          if (!att || att.attachmentType !== 15) return
          // 带 att_chat_group 的消息不静默丢弃：结构未知，记一条只含附件键名与 atype 的诊断日志
          const groupAtt = detectAttChatGroup(att)
          if (groupAtt) {
            pushLog(`IM 收到带 att_chat_group 的消息：${describeGroupAttachment(groupAtt)}（结构未知，待实测）`)
            recordDiag('im:att-chat-group', describeGroupAttachment(groupAtt))
          }
          const c = att.att_chat_course
          if (!c) return
          const aid = String(c.aid)
          const courseName = c.courseInfo?.coursename || 'IM 推送签到'
          const courseId = Number(c.courseInfo?.courseid || 0)
          const classId = Number(c.courseInfo?.classid || 0)
          if (!isImCheckinActivity(c)) return
          pushLog(`IM 收到签到: ${courseName} (aid: ${aid})`)
          await processActivity(aid, courseId, classId, courseName, 'im')
        } catch (e: any) {
          pushLog(`处理 IM 消息异常: ${e.message}`)
        }
      })
      imListeners.set(username, listener)

      /** 重新拉一次 IM 口令（学习通每次下发可能不同；token 被拒时监听器用它自愈） */
      const refreshPassword = async (): Promise<string | null> => {
        const info = await withTimeout(getUserInfo(meta.cookie), 10000, '重新拉取 IM 口令')
        const pw = info.imEncryptedPassword || null
        if (pw) imPasswords.set(username, pw)
        // 环信用户名跟着 imAccount 走（见 imUsernames 的说明）：换 token 与群接口都要用它
        const imUser = String((info as any).imAccountName || '').trim()
        if (imUser) imUsernames.set(username, imUser)
        backfillAvatar(username, (info as any).avatar)
        recordImAccountDiag(st, meta.uid, info)
        return pw
      }

      // IM 口令：登录态下从 userLogin4Uname.do 拉一次（内存保存，不落盘）；拿不到不致命
      let imPassword: string | null = null
      try {
        imPassword = await refreshPassword()
        if (stale()) {
          listener.dispose()
          return
        }
        if (!imPassword) {
          st.state = 'failed'
          st.reason = '学习通没有下发 IM 口令，重新登录一次账号即可恢复'
          pushLog(`[${st.name}] 未从学习通取到 IM 加密口令，IM 实时通道暂不可用`)
        }
      } catch (e: any) {
        st.state = 'failed'
        st.reason = `拉取 IM 口令失败：${e.message}`
        pushLog(`[${st.name}] 拉取 IM 加密口令失败（${e.message}）`)
      }

      try {
        // 口令用可变引用：监听器被拒后自己重新拉一次（refreshPassword）再试
        // 第二个参数是环信用户名：优先 imAccount 的 uid/username，取不到才回落登录存的 meta.uid
        await listener.connect(
          meta.cookie,
          imUsernames.get(username) || meta.uid,
          () => imPasswords.get(username) || imPassword,
          refreshPassword,
        )
        if (stale()) {
          listener.dispose()
          return
        }
        // connect() 只等到「已调用 conn.open」，真正连上要等 onOpened：
        // 这里再等一次握手，超时就把原因落到状态里（界面直接显示，不再只显示「IM 未连接」）
        const opened = await listener.waitUntilOpen(15000)
        if (stale()) {
          listener.dispose()
          return
        }
        if (opened) {
          st.state = 'connected'
          st.reason = null
          pushLog(`[${st.name}] IM 监听已启动（环信直连）`)
        } else {
          st.state = 'failed'
          st.reason = listener.getLastFailureDiagnostic()?.message || '握手超时：环信网关没有响应'
          pushLog(`[${st.name}] IM 握手失败：${st.reason}`)
        }
      } catch (e: any) {
        imAvailable = false
        st.state = 'failed'
        st.reason = `IM 连接失败：${e.message}`
        pushLog(`[${st.name}] IM 连接失败: ${e.message}`)
      }
      emit()
    }),
  )
  if (stale()) return
  refreshImState()
  // 班级群链路：枚举群 → 按群拉历史（后台跑，失败只记日志，不影响 IM 监听）
  void scanClassGroups().catch((e: any) => {
    pushLog(`班级群扫描异常: ${e?.message || e}`)
  })
  // 之后每分钟扫一次：群里发的签到没有实时推送保障，不轮询就会漏
  startGroupScanLoop()
}

/**
 * 班级群（环信群聊）列表：界面展示用。
 *
 * ⚠️ 链路**未实测**：附件键是 `att_chat_course` 还是 `att_chat_group`、实时推送是否到达、
 * 按群拉历史能否拉到，都没有真实账号与原始样本验证过（详见 src/providers/im-groups.ts）。
 */
export function getClassGroups(): ClassGroup[] {
  return classGroups.map((g) => ({ ...g }))
}

/** 群历史里的签到只处理「最近 6 小时」内的：漫游历史会把已结束的老活动一并拉回来 */
const GROUP_ACTIVITY_MAX_AGE_MS = 6 * 60 * 60 * 1000

/** 消息时间戳归一化到毫秒（Meta.timestamp 的单位未实测：小于 1e12 视为秒） */
function normalizeTimestamp(ts: number): number {
  if (!ts || !Number.isFinite(ts)) return 0
  return ts < 1e12 ? ts * 1000 : ts
}

/**
 * 班级群定时扫描：群里发的签到没有实时推送保障（实测收不到），
 * 只能靠轮询漫游历史发现 —— 以前只在启动时扫一次，之后群里再发签到就永远收不到。
 */
const GROUP_SCAN_INTERVAL_MS = 60_000
let groupScanTimer: ReturnType<typeof setInterval> | null = null

function startGroupScanLoop(): void {
  stopGroupScanLoop()
  groupScanTimer = setInterval(() => {
    void scanClassGroups().catch((e: any) => {
      pushLog(`班级群定时扫描异常: ${e?.message || e}`)
    })
  }, GROUP_SCAN_INTERVAL_MS)
}

function stopGroupScanLoop(): void {
  if (groupScanTimer) {
    clearInterval(groupScanTimer)
    groupScanTimer = null
  }
}

/**
 * 回到前台：补扫班级群 + IM 断了就自动重连。
 *
 * iOS 切到后台后系统会挂起进程，WebSocket 必然断；安卓有前台服务所以一般不断。
 * 以前回前台只补扫班级群，IM 要用户手动点「重新连接」——iOS 上等于签到推送一直停着。
 * 这里用「重新握手」（restartListeners）而不是 reconnectIm()：后者会先刷新登录态（等于密码重登），
 * 学习通对密码登录有风控；会话真死了的话，监听器自己的 session-invalid 诊断会自动恢复。
 */
let lastResumeAt = 0
const RESUME_RECONNECT_COOLDOWN_MS = 30 * 1000
async function onAppForeground(): Promise<void> {
  if (!accountManager || !imListeners.size) return
  void scanClassGroups().catch((e: any) => {
    pushLog(`班级群前台补扫异常: ${e?.message || e}`)
  })
  if (Date.now() - lastResumeAt < RESUME_RECONNECT_COOLDOWN_MS) return
  let disconnected = false
  for (const listener of imListeners.values()) {
    if (!listener.isConnected()) disconnected = true
  }
  if (!disconnected) return
  lastResumeAt = Date.now()
  pushLog('回到前台：IM 连接已断开，正在自动重连')
  try {
    await restartListeners()
  } catch (e: any) {
    pushLog(`回到前台自动重连失败: ${e?.message || e}`)
  }
}

// 切回前台时立刻补扫一次（后台期间定时器会被系统掐掉）；iOS 还要把断掉的 IM 重连上
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    void onAppForeground()
  })
}
// Capacitor 的 resume 事件在 iOS 上比 visibilitychange 更可靠（锁屏再解锁也会发）
const capApp = typeof window !== 'undefined' ? (window as any).Capacitor?.Plugins?.App : null
if (capApp && typeof capApp.addListener === 'function') {
  try {
    void capApp.addListener('resume', () => {
      void onAppForeground()
    })
  } catch {
    /* 插件不可用（浏览器预览 / 旧包）：只靠 visibilitychange */
  }
}

/**
 * 扫描班级群：枚举已加入的群 → 按群拉漫游历史 → 解析出的签到活动走现有 processActivity。
 *
 * 漫游消息用内置最小 Protobuf 解码器解析（im-groups.ts 的 decodeRoamingMessageLite），
 * 不再依赖 IM 长连接的 `conn.context.root` —— 长连接没连上时也能发现群里的签到。
 */
export function scanClassGroups(): Promise<ClassGroup[]> {
  // 并发控制：定时扫描（每分钟）+ 切回前台补扫 + 启动各一次，串行时一轮跑不完就叠在一起，
  // 同一个群的历史被重复拉、签到活动被重复处理。正在跑就直接复用这一次的结果。
  if (groupScanRunning) return groupScanRunning
  const p = runScanClassGroups()
  groupScanRunning = p
  const done = (): void => {
    if (groupScanRunning === p) groupScanRunning = null
  }
  void p.then(done, done)
  return p
}

let groupScanRunning: Promise<ClassGroup[]> | null = null

/** 拉各群漫游历史的并发上限：够快，又不至于把学习通 / 环信接口打成风控 */
const GROUP_FETCH_CONCURRENCY = 4

/** 限并发地跑一批异步任务，结果顺序与输入一致 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}

async function runScanClassGroups(): Promise<ClassGroup[]> {
  if (!accountManager) return []
  const accs = accountManager.getAccounts()
  if (!accs.length) return []

  const merged: ClassGroup[] = []
  for (const acc of accs) {
    const username = acc.username
    const meta = accountManager.getMeta(username)
    const imPassword = imPasswords.get(username)
    const listener = imListeners.get(username)
    if (!meta.cookie || !meta.uid) continue
    // 环信用户名：优先 imAccount 的 uid/username（与换 token 同一个口径），取不到回落 meta.uid
    const imUser = imUsernames.get(username) || String(meta.uid)

    // 优先复用长连接已经换到的 token：每分钟再换一次会让环信把旧会话挤下线
    // （2026-12-10 实测：连上 30 秒后被 close，随后重连一直握手不上）
    let accessToken = listener?.getAccessToken() || ''
    if (!accessToken) {
      if (!imPassword) continue
      try {
        accessToken = (await fetchEasemobToken(imUser, imPassword)).accessToken
      } catch (e: any) {
        pushLog(`[${meta.name}] 班级群扫描：换环信 token 失败（${e.message}）`)
        continue
      }
    }

    const pbRoot = listener?.getProtobufRoot() || null
    let groups: ImGroup[] = []
    try {
      groups = await listJoinedGroups(imUser, accessToken)
    } catch (e: any) {
      pushLog(`[${meta.name}] 班级群扫描：枚举群失败（${e.message}）`)
      continue
    }
    pushLog(`[${meta.name}] 班级群：${groups.length} 个`)

    const list = mergeGroupsWithCourses(groups, courses)
    // 各群的漫游历史并行拉（原来一个群等完才拉下一个：10 个群就是 10 次往返，
    // 一分钟一轮经常跑不完）。签到提交仍在下面按群顺序串行，不并发提交。
    const histories = await mapWithConcurrency(list, GROUP_FETCH_CONCURRENCY, async (g, i) => {
      try {
        return (await fetchGroupHistory(imUser, accessToken, groups[i], { pbRoot })).activities
      } catch (e: any) {
        pushLog(`[${meta.name}] 群 ${g.name} 拉历史失败（${e.message}）`)
        return [] as Awaited<ReturnType<typeof fetchGroupHistory>>['activities']
      }
    })

    const now = Date.now()
    for (let i = 0; i < list.length; i++) {
      const g = list[i]
      const activities = histories[i] || []
      const latest = pickLatestActivity(activities)
      if (latest) g.latestActivity = latest

      for (const a of activities) {
        const ts = normalizeTimestamp(a.timestamp)
        // 时间戳拿不到、或早于 6 小时前的历史活动：只展示，不自动签（避免对已结束的活动
        // 提交出一堆失败记录与通知）。
        if (!ts || now - ts > GROUP_ACTIVITY_MAX_AGE_MS) continue
        // 群附件里可能拿不到课程 / 班级 ID：这种只展示，不去提交（提交必然失败）
        if (!a.courseId || !a.classId) {
          pushLog(`[${meta.name}] 群 ${g.name} 的活动 ${a.aid} 缺课程/班级 ID，只展示不自动签`)
          continue
        }
        await processActivity(a.aid, a.courseId, a.classId, a.courseName || g.name, 'im')
      }
    }
    merged.push(...list)
  }

  classGroups = merged
  writeCache(GROUPS_CACHE_FILE, merged)
  emit()
  return classGroups
}

/** 停掉旧监听、重新起一遍（不刷新登录态） */
async function restartListeners(): Promise<void> {
  stopListeners()
  await startIm()
}

/**
 * 手动重连 IM（「我的」页的「重新连接」用）：先刷新登录态，再全部账号重新握手。
 *
 * 以前只是拿同一个会话再握手一次 —— 会话已经死了的话，怎么点「重新连接」都连不上。
 */
export async function reconnectIm(): Promise<void> {
  try {
    await refreshAllCookies()
  } catch (e: any) {
    pushLog(`刷新登录态失败（${e?.message || e}），仍按现有会话重连`)
  }
  await restartListeners()
}

/**
 * 会话失效自动恢复：学习通说登录态已死时，用已保存的密码重新登录再重连 IM。
 *
 * 每个账号 10 分钟内只尝试一次 —— 学习通对密码登录有风控，高频重登反而可能把可用会话挤掉。
 */
const SESSION_RECOVERY_COOLDOWN_MS = 10 * 60 * 1000
const sessionRecoveryAt = new Map<string, number>()

async function recoverSession(username: string, name: string): Promise<void> {
  const last = sessionRecoveryAt.get(username) || 0
  if (Date.now() - last < SESSION_RECOVERY_COOLDOWN_MS) return
  sessionRecoveryAt.set(username, Date.now())
  pushLog(`[${name}] 学习通登录态已失效，正在用已保存的密码重新登录…`)
  try {
    await refreshAllCookies()
  } catch (e: any) {
    pushLog(`[${name}] 会话恢复失败（${e?.message || e}），请手动重新登录该账号`)
  }
  try {
    await restartListeners()
    pushLog(`[${name}] 已重新连接 IM`)
  } catch (e: any) {
    pushLog(`[${name}] 重新连接 IM 失败（${e?.message || e}）`)
  }
}

/**
 * 起监听器。移动端只走 IM 推送：不做轮询、不做课表定时触发
 * （用户明确要求「不是我们去检测，是 IM 推送过来告诉我们然后签到」）。
 * 参数 next 只为兼容旧调用方（启动期 / 保存设置时会调），实际一律按 IM 处理。
 */
export async function setMode(_next: DetectionMode, opts?: { persist?: boolean }): Promise<void> {
  mode = 'im'
  if (opts?.persist !== false) {
    await Preferences.set({ key: MODE_KEY, value: 'im' })
  }
  stopListeners()
  imConnected = false
  if (!accountManager) return
  await startIm()
  pushLog('检测方式：IM 推送（移动端不轮询、不课表触发）')
  emit()
}

/** 刷新课程列表（登录态有效时） */
export async function refreshCourses(): Promise<CourseInfo[]> {
  if (!accountManager) return []
  const accs = accountManager.getAccounts()
  if (!accs.length) return []
  const meta = accountManager.getMeta(accs[0].username)
  courses = await getCourseList(meta.cookie)
  writeCache(COURSES_CACHE_FILE, courses)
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
    // 头像字段名未实测（getUserInfo 按多候选键名兼容读取），取不到就不写
    avatar: (info as any).avatar,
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
  if ((info as any).avatar) accountManager.setAvatar(username, (info as any).avatar)
  handler = new CheckinHandler(config, accountManager)
  pushLog(`账号已添加：${info.name}（${info.schoolname || '未知学校'}）`)
  emit()
  // 课程同步与 IM 连接放到后台：登录（账号密码 + 用户信息）到这里已经完成，
  // 以前把课程分页拉取和 IM 握手（最长 15 秒）也算进「登录中…」，弹窗要转很久。
  void (async () => {
    try {
      await refreshCourses()
    } catch (e: any) {
      pushLog(`课程列表刷新失败：${e?.message || e}`)
    }
    try {
      await setMode(mode)
    } catch (e: any) {
      pushLog(`启动监听失败：${e?.message || e}`)
    }
  })()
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
  // 内存里的 IM 口令与环信用户名跟着账号一起清掉（它们只在内存里，不落盘）
  imPasswords.delete(username)
  imUsernames.delete(username)
  if (!config.accounts.length) clearLocalCaches()
  await setMode(mode)
  emit()
}

/**
 * 设置账号别名（仅用于展示，不参与登录与签到）。
 * 与桌面端 `POST /api/accounts/alias` 同规则：别名 ≤ 32 字；留空 = 清除别名。
 */
export async function setAccountAlias(username: string, alias: string): Promise<void> {
  if (!config) throw new Error('引擎未启动')
  const acc = config.accounts.find((a) => String(a.username) === String(username))
  if (!acc) throw new Error('账号不存在')
  const v = String(alias ?? '').trim()
  if (v.length > 32) throw new Error('别名最多 32 个字')
  if (v) acc.alias = v
  else delete acc.alias
  saveConfig()
  emit()
}

/** 检查全部账号 Cookie（登录态刷新） */
export async function refreshAllCookies(): Promise<void> {
  if (!accountManager) return
  await accountManager.checkAll()
  pushLog('全部账号 Cookie 检查完成')
  emit()
}

// —— 图片（封面 / 群图）带登录态加载 ——

/** 已取到的图片 data URL 缓存（同一张图只拉一次） */
const imageDataUrlCache = new Map<string, string>()

/** 猜图片 MIME（上游没给 content-type 时用） */
function guessImageMime(url: string): string {
  const m = /\.(png|jpe?g|gif|webp|bmp)(\?|$)/i.exec(url)
  const ext = (m?.[1] || '').toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  return 'image/jpeg'
}

/**
 * 把超星图片（课程封面 / 班级群图 / 账号头像）取成 data URL。
 *
 * 2026-12-08 抓包实测：封面与群图（`imageUrl`）无登录态打开返回 403，不能直接当外链用，
 * 所以走原生 CapacitorHttp（WebView 里 fetch 既跨域又带不上 Cookie）。
 * 取不到就返回 null，界面落回首字色块（不露破图）。
 *
 * 2026-12-10 实测：超星头像（`msg.pic`）与部分封面是 **http://** 地址，而安卓默认拦明文流量
 * （Cleartext HTTP traffic not permitted），直接请求会抛错。
 * 这里先把协议升到 https 再试；服务器不支持 https 时再退回原地址（配合 network_security_config 放行）。
 *
 * 2026-12-11 定位到「头像和课程图标一直不显示」的真正原因：**CDN 只放行带浏览器 UA 的请求**。
 * 登录后实测（封面 + 头像各试一遍）：
 *   无 UA / 空 UA / okhttp / curl / Java / PowerShell 的 UA → 403
 *   Dalvik、桌面 Chrome、安卓 WebView 的 UA → 200，且**不需要 Cookie**
 * 原生 CapacitorHttp 在调用方没给 UA 时会塞一个 null 进去（等于不发 UA），所以这里必须显式给。
 */
export async function fetchImageDataUrl(url: string): Promise<string | null> {
  const key = String(url || '').trim()
  if (!/^https?:\/\//i.test(key)) return null
  const cached = imageDataUrlCache.get(key)
  if (cached) return cached
  const httpsUrl = key.replace(/^http:\/\//i, 'https://')
  const candidates = httpsUrl !== key ? [httpsUrl, key] : [key]
  // 先用 WebView 自己的 UA；超星 CDN 只放行带浏览器 UA 的请求（iOS 的 UA 没实测过），
  // 失败再退到已验证可用的 Chrome Mobile UA。
  const own = imageUserAgent()
  const uas = own === FALLBACK_IMAGE_UA ? [own] : [own, FALLBACK_IMAGE_UA]
  for (const candidate of candidates) {
    for (const ua of uas) {
      const dataUrl = await requestImageAsDataUrl(candidate, ua)
      if (!dataUrl) continue
      if (imageDataUrlCache.size > 100) imageDataUrlCache.clear()
      imageDataUrlCache.set(key, dataUrl)
      return dataUrl
    }
  }
  return null
}

/** 已验证可用的兜底 UA（超星 CDN 只放行带浏览器 UA 的请求；iOS 的 WebView UA 没实测过） */
const FALLBACK_IMAGE_UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36'

/** 图片请求的 UA：直接用 WebView 自己的（与官方 App 里网页取图完全一致），拿不到再退回固定值 */
function imageUserAgent(): string {
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : ''
  return ua.length > 20 ? ua : FALLBACK_IMAGE_UA
}

/** 图片取失败时记一条诊断（只记前 3 条，别把 50 条的启动诊断环形日志挤掉） */
let imageDiagCount = 0
function noteImageFailure(target: string, why: string): void {
  if (imageDiagCount >= 3) return
  imageDiagCount++
  let host = ''
  try {
    host = new URL(target).host
  } catch {
    host = ''
  }
  recordDiag('image', `${host || '?'} ${why}`)
}

/** 单次请求：原生 HTTP 拉图，状态 2xx 且 content-type 是 image/* 才算成功 */
async function requestImageAsDataUrl(target: string, ua: string = imageUserAgent()): Promise<string | null> {
  const uaTag = ua === FALLBACK_IMAGE_UA ? 'fallback' : 'webview'
  const cap = (window as any).Capacitor?.Plugins?.CapacitorHttp
  if (!cap || typeof cap.request !== 'function') {
    noteImageFailure(target, `no-native-http ua=${uaTag}`)
    return null
  }
  const meta = accountManager
    ?.getAccounts()
    .map((a) => accountManager!.getMeta(a.username))
    .find((m) => !!m?.cookie)
  // Cookie 有就带上（封面 / 群图个别情况下要登录态），没有也照发——实测带 UA 就够
  const headers: Record<string, string> = { 'User-Agent': ua }
  const cookie = meta?.cookie || ''
  if (cookie) headers.Cookie = cookie
  try {
    const res = await cap.request({
      url: target,
      method: 'GET',
      headers,
      responseType: 'arraybuffer',
      connectTimeout: 15000,
      readTimeout: 15000,
    })
    const status = Number((res as any)?.status || 0)
    // 安卓侧 Base64.DEFAULT 每 76 个字符插一个换行；data URL 里带换行会让
    // style="background-image:url('…')" 整条声明被 CSS 解析器丢掉——图就永远贴不上（2026-12-11 定位）
    const b64 = (typeof (res as any)?.data === 'string' ? (res as any).data : '').replace(/\s+/g, '')
    if (status < 200 || status >= 300 || !b64) {
      noteImageFailure(target, `status=${status} ua=${uaTag}`)
      return null
    }
    const headers2 = (res as any)?.headers || {}
    const type = String(headers2['content-type'] || headers2['Content-Type'] || '')
      .split(';')[0]
      .trim() || guessImageMime(target)
    if (!type.startsWith('image/')) {
      noteImageFailure(target, `content-type=${type} ua=${uaTag}`)
      return null
    }
    return `data:${type};base64,${b64}`
  } catch (e: any) {
    noteImageFailure(target, `error=${String(e?.message || e).slice(0, 80)} ua=${uaTag}`)
    return null
  }
}

// —— 二维码扫码（先识别、后确认；与桌面 /upload 页同流程）——

export interface QrPreview {
  token: string
  aid?: string
  encMasked: string
}

export async function decodeQrImage(arrayBuffer: ArrayBuffer): Promise<QrPreview> {
  // 图片解码那一坨（jsQR / jpeg-js）按需加载：首屏用不到，扫码时才拉
  const { decodeQrFromBuffer } = (await import('../../src/utils/qr-decoder')) as {
    decodeQrFromBuffer: DecodeQrFromBuffer
  }
  const payload = await decodeQrFromBuffer(Buffer.from(arrayBuffer))
  if (!payload) throw new Error('未识别到二维码（请对准学习通签到码，避开反光）')
  const token = pendingQr.create(payload.aid || '', payload.enc)
  return { token, aid: payload.aid, encMasked: maskEnc(payload.enc) }
}

/**
 * 实时扫码用：直接把取景框里解出来的文本换成签到会话。
 * 不是学习通签到码时抛错——调用方据此继续扫描并提示用户。
 */
export function decodeQrText(text: string): QrPreview {
  const payload = extractPayload(text)
  if (!payload) throw new Error('这不是学习通的签到码')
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
  // 真实课名：processActivity 发现二维码签到时已 setPendingQr(aid, { courseName }) 暂存，
  // 这里取回来传给签到记录（以前只传默认值「二维码签到」）。
  const courseName = peekPendingQr(p.aid)?.courseName || '二维码签到'
  const results = await handler.handleQrForAccounts(p.aid, p.enc, usernames, courseName)
  const ok = results.length > 0 && results.every((r) => r.success)
  if (ok) {
    pendingQr.remove(token)
    // 签成功就把「待处理二维码」的登记一起清掉：以前只清扫码会话，登记还在，
    // 界面会一直显示「有签到」（要等 30 分钟过期才消失）。
    resolvePendingQr(p.aid)
  }
  for (const r of results) pushLog(`${courseName} 二维码 ${r.accountName}: ${r.success ? '签到成功' : '失败'} ${r.message}`)
  if (ok) {
    await notify(
      '签到成功',
      `${courseName}：${results.map((r) => `${r.accountName}✓`).join(' ')}`,
    )
  }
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

export function addCommonLocationInput(input: { name: string; address: string; lat: number; lon: number }): { ok: boolean; message?: string } {
  const r = addCommonLocation(DATA_DIR, input)
  // 校验/落盘失败时把原因交回 UI —— 早先这里直接 emit() 丢弃返回值，用户看不到任何提示
  if (!r.ok) return { ok: false, message: r.message }
  emit()
  return { ok: true }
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
 *  3. 检测方式固定为 IM 推送，启动期不再读 Preferences 切换模式。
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
  } else {
    // 坐标口径：首次启动把旧的 WGS-84 位置整体转成高德 GCJ-02（只做一次，之后靠 coordSystem 标记跳过）
    const mig = migrateLocationsToGcj02(config!, DATA_DIR)
    if (mig.changed) {
      saveConfig()
      pushLog(`位置坐标已转为高德口径：课程预设 ${mig.configCount} 条，常用位置 ${mig.commonCount} 条`)
    }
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
    // 而不是 config，不灌的话每个账号都读不到活动详情，每条签到都会以「无法读取签到详情」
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
  // 课程 / 班级群先用上次落盘的缓存渲染（冷启动不再等网络段），网络段回来再覆盖。
  loadLocalCaches()
  LocalNotifications.requestPermissions()
    .then(() => {
      notifGranted = true
    })
    .catch(() => {
      notifGranted = false
    })

  booted = true
  recordDiag('booted', `${Date.now() - t0}ms mode=${mode}`)
  pushLog('引擎已启动（IM 推送）')
  emit()

  // 网络段后台跑，不阻塞 bootEngine 返回（D3：首屏渲染与引擎初始化解耦）
  void runNetworkPhase(opts)
}

/**
 * 网络段（后台 fire-and-forget）：检查登录 → 拉课程 → 起 IM 监听。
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

    // 移动端只走 IM 推送：不再读取 / 切换已存检测模式（Preferences 里的旧值原样留着）
  } catch (e: any) {
    // 最后一道防线：网络段任何未预料的异常都不应炸掉启动流程
    pushLog(`网络段异常（不影响首页）: ${e.message}`)
  }
  emit()
}
