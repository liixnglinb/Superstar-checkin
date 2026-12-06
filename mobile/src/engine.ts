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

import { logger } from '../../src/utils/logger'
import { loadConfig } from '../../src/providers/config'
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
import type { AppConfig, CheckinResult, Account, ImMessage } from '../../src/types'

export type DetectionMode = 'hybrid' | 'im' | 'poll' | 'timetable'

export const MODE_LABEL: Record<DetectionMode, string> = {
  hybrid: '混合（IM + 轮询兜底）',
  im: '仅 IM 推送（未验证）',
  poll: '仅轮询（已验证）',
  timetable: '课表定时触发',
}

export const DATA_DIR = '/app-data'
export const CONFIG_FILE = '/app-data/config.yaml'
const MODE_KEY = 'mob-mode'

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

async function notify(title: string, body: string): Promise<void> {
  if (!notifGranted) return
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
): Promise<CheckinResult[]> {
  if (!handler || !accountManager) return []
  // 跨监听器去重：markProcessed 返回 true = 已处理过，跳过
  if (markProcessed(aid)) return []

  try {
    const metas = getConfiguredMetas()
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
    if (!checkinInfo) throw detailError || new Error('无法读取签到详情')
    pushLog(`发现签到：${courseName}（${checkinInfo.type === 'qr' ? '二维码' : checkinInfo.type === 'location' ? '位置' : '普通'}）`)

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
    await notify('签到异常', `${courseName} aid:${aid}\n${e.message}`)
    allowRetryOnFailure(aid)
    emit()
    return []
  }
}

/** 扫描一轮：拉课程活动列表，发现新签到即处理；onlyCourseIds 为空 = 全部课程 */
export async function scanOnce(reason: string, onlyCourseIds?: string[]): Promise<number> {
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
      void processActivity(String(aid), courseId, classId, courseName)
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
      await processActivity(aid, courseId, classId, courseName)
    } catch (e: any) {
      pushLog(`处理 IM 消息异常: ${e.message}`)
    }
  })
  // IM 口令：启动时从 userLogin4Uname.do 拉一次（内存保存，不落盘）；拿不到不致命
  let primaryImPassword: string | null = null
  try {
    const primaryInfo = await getUserInfo(accountManager.getMeta(accs[0].username).cookie)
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
    await scanOnce('课表触发', configured ? courseIds : undefined)
  }
  timetableTimer = setInterval(() => {
    void tick()
  }, 30 * 1000)
  void tick()
  pushLog('课表定时触发已启动（每 30s 检查时段）')
}

export async function setMode(next: DetectionMode): Promise<void> {
  mode = next
  await Preferences.set({ key: MODE_KEY, value: next })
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

/** 引擎启动（App 入口调用一次） */
export async function bootEngine(): Promise<void> {
  if (booted) return
  await initMobileFs()
  await registerMobileCrypto()
  logger.configure('info')

  config = loadConfig(CONFIG_FILE)
  initStorage(DATA_DIR)
  initSignState(DATA_DIR)
  initTimetable(DATA_DIR)
  initWindowStore(DATA_DIR)
  initLocationStore(DATA_DIR)

  accountManager = new AccountManager(config.accounts)
  handler = new CheckinHandler(config, accountManager)

  try {
    await LocalNotifications.requestPermissions()
    notifGranted = true
  } catch {
    notifGranted = false
  }

  const { value } = await Preferences.get({ key: MODE_KEY })
  if (value === 'im' || value === 'poll' || value === 'timetable' || value === 'hybrid') {
    mode = value
  }

  booted = true
  pushLog(`引擎已启动（${MODE_LABEL[mode]}）`)
  if (config.accounts.length) {
    try {
      await refreshAllCookies()
      await refreshCourses()
    } catch (e: any) {
      pushLog(`启动刷新失败: ${e.message}（可手动刷新）`)
    }
  } else {
    pushLog('尚未添加账号，请到「我的」添加学习通账号')
  }
  await setMode(mode)
  emit()
}
