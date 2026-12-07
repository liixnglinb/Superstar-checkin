/**
 * 移动端 UI 入口（3 个 Tab：签到 / 课程课表 / 我的）。
 *
 * 信息优先级：签到绝对优先（实时监听状态 + 拍照 / 位置 / 普通·扫码·签到码三大入口），
 * 课程课表退居二线（分段控制器切换「今日课表 / 全部课程」），我的管账号、推送与主题。
 *
 * 壳层（页头 / 三个 Tab 面板 / 底部导航）来自 index.html，导航与主题切换由
 * ui-navigation.ts 的 bindMobileShellNavigation() 负责；本文件只往壳里的
 * 容器写内容（#checkinNotice / #scanStage / #checkinActivityList /
 * #coursesContainer / #settingsContainer / #bootLayer），不重建壳。
 *
 * 签到引擎逻辑（engine.ts / boot-guard.ts / mobile-fs.ts / secure-store.ts）一行未动：
 * 读数据走 data（演示模式可替换），写操作永远走 engine。
 */
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
let engine: typeof import('./engine')
import { Preferences } from '@capacitor/preferences'
import {
  beginBoot,
  markRunning,
  remainingHold,
  recordStuckDeath,
  heartbeat,
  BOOT_KEY,
} from './boot-guard'
import { backupFsSnapshot } from './mobile-fs'
import { APP_VERSION } from './version'
import { Capacitor } from '@capacitor/core'
import { bindMobileShellNavigation, type MainTab } from './ui-navigation'
import {
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
  suggestFromObservations,
} from '../../src/providers/timetable'
import { getObservations } from '../../src/providers/signin-window'

type Tab = MainTab
type CourseSub = 'schedule' | 'allcourses'

/** 版本号唯一来源见 mobile/src/version.ts（build-meta.json / Android versionName 也读它） */

const VIA_LABEL: Record<string, string> = {
  im: 'IM 推送',
  poll: '轮询',
  timetable: '课表触发',
  manual: '手动扫描',
}

let tab: Tab = 'checkin'
/** 课程课表页当前分段：今日课表 / 全部课程 */
let courseSub: CourseSub = 'schedule'
/** 扫码台是否展开（签到页内嵌，不占独立 Tab） */
let scanOpen = false
let qrToken: string | null = null
/** 扫码进行中（点「开始扫描」后、识别完成前）：扫码台据此区分「相机未开启」与「正在扫描」 */
let qrScanning = false
let qrAid = ''
let qrEncMasked = ''
let qrImageUrl = ''
let qrSelected = new Set<string>()
let busy = false
/** 「立即检测待签任务」进行中 */
let scanNowBusy = false
/** 启动期致命错误（JS 加载异常 / 本地初始化失败 / 启动超时）：有值时只显示错误卡 */
let fatalError: string | null = null
/** 安全模式（BootGuard）：连续 2 次死在 starting 后触发，已清可疑缓存 */
let safeMode = false
/** 安全模式清理时旧快照的备份键名（null = 本次没有可备份的快照） */
let fsBackupKey: string | null = null
/** 8 秒看门狗：本地初始化还没完成，只打横幅、不打断启动 */
let slowBoot = false
/** 打包时注入的构建信息（build-meta.json）：版本 + 构建时间 + app.js 哈希 */
let buildMeta: { version?: string; builtAt?: string; appJsHash?: string; bundleBytes?: number } | null = null

/** 空状态图标：64px 线性 SVG（不许用 ✓/○ 字符凑合） */
const ICON_EMPTY_HISTORY =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22h40l-3.5 24a4 4 0 0 1-4 3.5h-25a4 4 0 0 1-4-3.5z"/><path d="M12 22l5.5-8h29l5.5 8"/><path d="M26 32h12"/></svg>'
const ICON_EMPTY_COURSES =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M32 14c-5-4-13-5-19-3v38c6-2 14-1 19 3 5-4 13-5 19-3V11c-6-2-14-1-19 3z"/><path d="M32 14v38"/></svg>'
const ICON_EMPTY_CALENDAR =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="10" y="12" width="44" height="42" rx="4"/><path d="M10 24h44M20 8v8M44 8v8"/><path d="M24 34l6 6 10-12"/></svg>'
const ICON_EMPTY_OFFLINE =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 24a28 28 0 0 1 40 0"/><path d="M20 32a16 16 0 0 1 24 0"/><circle cx="32" cy="42" r="3"/><path d="M8 8l48 48"/></svg>'
const ICON_BOOK_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5C10.5 5 8 4.5 5.5 5v13c2.5-.5 5 0 6.5 1.5 1.5-1.5 4-2 6.5-1.5V5c-2.5-.5-5 0-6.5 1.5z"/><path d="M12 6.5v13"/></svg>'
const ICON_SCAN =
  '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 14V8a2 2 0 0 1 2-2h6M34 6h6a2 2 0 0 1 2 2v6M42 34v6a2 2 0 0 1-2 2h-6M14 42H8a2 2 0 0 1-2-2v-6"/><rect x="18" y="18" width="12" height="12" rx="2"/></svg>'
const ICON_CLOSE_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
const ICON_CHEV_16 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>'
const ICON_USER_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>'
const ICON_PIN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;vertical-align:-2px"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>'
/** 正在设置预设位置的课程（课程详情弹层内表单用） */
let presetEdit: { courseId: string; courseName: string } | null = null
/** 课表编辑当前选中的星期（1=周一…5=周五，默认今天，weekend 退到周一） */
let courseDay: number = (() => {
  const d = new Date().getDay()
  return d >= 1 && d <= 5 ? d : 1
})()

// —— 主题（与 theme-init.js / ui-navigation.ts 共用 localStorage 键 voyra-theme） ——
type ThemeMode = 'dark' | 'light' | 'system'
function readThemeMode(): ThemeMode {
  try {
    const v = localStorage.getItem('voyra-theme')
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
  } catch {
    return 'system'
  }
}
function resolveTheme(m: ThemeMode): 'dark' | 'light' {
  if (m === 'light') return 'light'
  if (m === 'dark') return 'dark'
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}
function applyTheme(mode: ThemeMode): void {
  const d = resolveTheme(mode)
  try {
    document.documentElement.setAttribute('data-theme', d)
  } catch {
    /* 浏览器沙箱/旧 WebView：documentElement 不可用时跳过 */
  }
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', d)
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.setAttribute('content', d === 'dark' ? '#090B10' : '#F4F6FB')
  try {
    localStorage.setItem('voyra-theme', mode)
  } catch {
    /* 存储不可用：本次会话内仍生效 */
  }
}
applyTheme(readThemeMode())
try {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (readThemeMode() === 'system') applyTheme('system')
  })
} catch {
  /* 旧 WebView：无监听，跟随系统只在下次启动时生效 */
}

// —— 倒计时：每秒只改 [data-countdown] 的文字，不触发整页重绘 ——
// 懒启动：只在真正渲染出倒计时元素时才起定时器（render() 里调）。
function fmtCountdown(leftMs: number): string {
  const left = Math.max(0, leftMs)
  if (left <= 0) return '正在上课'
  const m = Math.floor(left / 60000)
  if (m < 1) return '马上开始'
  if (m < 60) return `约 ${m} 分钟后开始`
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest ? `约 ${h} 小时 ${rest} 分钟后开始` : `约 ${h} 小时后开始`
}
let countdownTickerStarted = false
function startCountdownTicker(): void {
  if (countdownTickerStarted) return
  countdownTickerStarted = true
  setInterval(() => {
    document.querySelectorAll<HTMLElement>('[data-countdown]').forEach((el) => {
      const target = Number(el.dataset['countdown'])
      if (!target) return
      el.textContent = fmtCountdown(target - Date.now())
    })
  }, 1000)
}

// —— 课程配色：8 色循环，按 courseId 哈希 ——
const COURSE_COLORS = ['#4F46E5', '#0EA5E9', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444', '#14B8A6', '#6366F1']
function courseColor(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

/** 课程封面 URL：剥掉会破坏 CSS url() 的字符，防止样式注入 */
function coverUrl(u: string): string {
  return String(u || '').trim().replace(/['"()\\]/g, '')
}

// —— 演示数据（Web 预览专用）：?demo=full / empty / fail / noclass ——
// 只在 URL 带 demo 参数时生效（Capacitor 包内无 query，默认关闭）；
// 只覆盖“读数据”的渲染入口（data.*），真实引擎与绑定逻辑一律不动。
type DemoVariant = 'full' | 'empty' | 'fail' | 'noclass'
let demoVariant: DemoVariant | null = null
try {
  if (typeof location !== 'undefined') {
    const v = new URLSearchParams(location.search).get('demo')
    if (v === '1' || v === 'full') demoVariant = 'full'
    else if (v === 'empty' || v === 'fail' || v === 'noclass') demoVariant = v
  }
} catch {
  demoVariant = null
}

const DEMO_COURSES = [
  { courseId: 'demo-math', classId: 'C101', courseName: '高等数学', teacherName: '王老师', imageUrl: '', isRetired: false },
  { courseId: 'demo-eng', classId: 'C102', courseName: '大学英语', teacherName: '李老师', imageUrl: '', isRetired: false },
  { courseId: 'demo-linalg', classId: 'C103', courseName: '线性代数', teacherName: '张老师', imageUrl: '', isRetired: false },
  { courseId: 'demo-phys', classId: 'C104', courseName: '大学物理', teacherName: '刘老师', imageUrl: '', isRetired: false },
]
function demoDayStart(): number {
  const n = new Date()
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime()
}
function demoEmptyTt(): Record<string, (string | null)[]> {
  const t: Record<string, (string | null)[]> = {}
  for (const d of WEEKDAYS) t[String(d)] = SLOTS.map(() => null)
  return t
}
const DEMO_TT_FULL: Record<string, (string | null)[]> = {
  '1': ['demo-math', 'demo-eng', null, null, 'demo-linalg', 'demo-phys', null, null],
  '2': ['demo-eng', 'demo-math', 'demo-phys', null, null, null, null, null],
  '3': ['demo-linalg', 'demo-eng', 'demo-math', null, null, null, null, null],
  '4': ['demo-phys', 'demo-linalg', null, null, 'demo-eng', null, null, null],
  '5': ['demo-math', 'demo-phys', null, null, null, null, null, null],
}
const DEMO_TT_NOCLASS: Record<string, (string | null)[]> = {
  ...DEMO_TT_FULL,
  '1': SLOTS.map(() => null),
}
/** 演示用只读引擎：实现渲染函数用到的读接口，写操作一律不提供（演示页不点保存/扫描）。 */
function makeDemoEngine(variant: DemoVariant): any {
  const dayStart = demoDayStart()
  const hasCourses = variant === 'full' || variant === 'noclass'
  const courses = hasCourses ? DEMO_COURSES : []
  const tt = variant === 'full' ? DEMO_TT_FULL : variant === 'noclass' ? DEMO_TT_NOCLASS : demoEmptyTt()
  const filled = Object.values(tt).flat().filter(Boolean).length
  const failed = variant === 'fail'
  const scanAt = dayStart + 7 * 60 * 60000 + 36 * 60000
  const hasHistory = variant === 'full'
  return {
    getStatus: () => ({
      booted: true,
      mode: 'im',
      imConnected: true,
      imAvailable: true,
      pollRunning: false,
      accounts: 1,
      courses: courses.length,
      lastScanAt: hasHistory ? scanAt : null,
      lastScanError: failed ? '拉取课程失败：网络超时（演示）' : null,
      hasPendingQr: false,
      lastFoundVia: hasHistory ? 'im' : null,
      lastFoundAt: hasHistory ? scanAt : null,
    }),
    getHistory: () =>
      hasHistory
        ? [
            { courseName: '高等数学', success: true, accountName: '演示账号', account: '13800000000', message: 'IM 推送发现签到，已自动提交', timestamp: scanAt },
            { courseName: '大学英语', success: true, accountName: '演示账号', account: '13800000000', message: 'IM 推送发现签到，已自动提交', timestamp: dayStart + 8 * 60 * 60000 + 47 * 60000 },
          ]
        : [],
    getLogs: () =>
      hasHistory
        ? [
            { at: dayStart + 7 * 60 * 60000 + 30 * 60000, text: '引擎已启动（IM 推送）' },
            { at: scanAt, text: '发现签到：高等数学' },
            { at: scanAt, text: '高等数学 签到成功' },
            { at: dayStart + 8 * 60 * 60000 + 47 * 60000, text: '大学英语 签到成功' },
          ]
        : [{ at: dayStart + 7 * 60 * 60000 + 30 * 60000, text: '引擎已启动（IM 推送）' }],
    getTimetableStatusInfo: () => ({ total: 40, filled, complete: filled >= 40, emptySlots: [] }),
    getTimetableInfo: () => tt,
    getCourses: () => courses,
    getCourseLocation: (id: string | number) => {
      const m: Record<string, { lat: number; lon: number; address: string }> = {
        'demo-math': { lat: 28.123, lon: 112.456, address: '教学楼A-302' },
        'demo-eng': { lat: 28.124, lon: 112.457, address: '教学楼B-201' },
        'demo-linalg': { lat: 28.125, lon: 112.458, address: '教学楼C-105' },
      }
      return m[String(id)] || null
    },
    getConfig: () => ({
      accounts: [{ username: '13800000000', name: '演示账号', schoolname: '演示大学' }],
      watchCourses: [],
      listener: { pollInterval: 30000 },
      geo: { locationRadius: 10 },
      checkin: { antiDetect: { gpsDrift: false } },
      notify: { channels: [], desktop: true, ringOnNewSignin: false },
    }),
    getWindowSummaryInfo: () => ({
      'demo-math': { text: '07:30–08:45 · 周一/周二/周五', known: true, samples: 3 },
      'demo-eng': { text: '08:45–10:00 · 周一/周二', known: true, samples: 2 },
      'demo-linalg': { text: '14:00–15:45 · 周一/周三', known: true, samples: 2 },
      'demo-phys': { text: '15:45–17:30 · 周一/周四', known: true, samples: 1 },
    }),
    getCommonLocations: () => [
      { id: 'demo-loc-1', name: '教学楼 A-302', address: '演示大学教学楼A', lat: 28.123, lon: 112.456 },
      { id: 'demo-loc-2', name: '图书馆', address: '演示大学图书馆', lat: 28.13, lon: 112.46 },
    ],
    getDiagnostics: () => [{ event: 'demo', at: Date.now(), detail: '演示数据' }],
    getDiagnosticsText: () => '演示数据：诊断日志为演示内容\n[demo] 演示账号 · 4 门课 · IM 已连接',
    getBootWarnings: () => [],
    getBootProgress: () => ({
      steps: [
        { label: '加载本地快照', state: 'done' },
        { label: '读配置', state: 'done' },
        { label: '建引擎', state: 'done' },
      ],
      done: true,
      error: null,
      warnings: [],
    }),
  }
}
/** 渲染层读数入口：演示模式走演示数据，否则走真实引擎。绑定与写操作永远走 engine。 */
let data: any

const $ = (sel: string) => document.querySelector(sel) as HTMLElement
/** 旧 WebView / 测试沙箱里 document.getElementById 可能不存在：统一降级成 null，不在加载期崩 */
const byId = (id: string) => (typeof document.getElementById === 'function' ? document.getElementById(id) : null)
const main = () => byId('appMain')

/** 壳层外的运行时容器：弹层 / Toast / 启动层 / 签到页公告与扫码台（index.html 里没有的） */
function ensureRuntimeLayers(): void {
  const body = document.body
  if (!body) return
  if (!byId('sheet-root')) {
    const root = document.createElement('div')
    root.id = 'sheet-root'
    body.appendChild(root)
  }
  if (!byId('toast')) {
    const t = document.createElement('div')
    t.id = 'toast'
    t.className = 'toast'
    t.hidden = true
    body.appendChild(t)
  }
  const m = main()
  if (m && !byId('bootLayer')) {
    const layer = document.createElement('section')
    layer.id = 'bootLayer'
    layer.className = 'boot-layer'
    m.appendChild(layer)
  }
  const panelCheckin = document.querySelector('.tab-panel[data-tab="checkin"]') as HTMLElement | null
  if (panelCheckin && !byId('checkinNotice')) {
    const notice = document.createElement('div')
    notice.id = 'checkinNotice'
    notice.className = 'subpanel'
    panelCheckin.insertBefore(notice, panelCheckin.firstElementChild)
  }
  if (panelCheckin && !byId('scanStage')) {
    const stage = document.createElement('div')
    stage.id = 'scanStage'
    stage.hidden = true
    const strip = panelCheckin.querySelector('.quick-strip')
    if (strip && strip.parentElement) strip.parentElement.insertBefore(stage, strip.nextSibling)
    else panelCheckin.appendChild(stage)
  }
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function toast(msg: string): void {
  ensureRuntimeLayers()
  const el = byId('toast')
  if (!el) return
  el.textContent = msg
  el.hidden = false
  setTimeout(() => {
    el.hidden = true
  }, 2600)
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** 读打包时注入的构建信息（build-meta.json，供版本水印用）。读不到就用默认版本，不阻塞。 */
async function loadBuildMeta(): Promise<void> {
  if (typeof fetch !== 'function') return
  try {
    const res = await fetch('build-meta.json', { cache: 'no-store' })
    if (!res.ok) return
    const meta = await res.json()
    if (meta && typeof meta === 'object') {
      buildMeta = meta
      render()
    }
  } catch {
    /* 没有 build-meta.json（开发/旧包）：只显示版本号，不报错 */
  }
}

function fmtBuildMeta(): string {
  if (!buildMeta) return `版本 ${APP_VERSION}`
  const parts = [`版本 ${buildMeta.version || APP_VERSION}`]
  if (buildMeta.builtAt) parts.push(`构建于 ${buildMeta.builtAt.replace('T', ' ').slice(0, 19)}`)
  if (buildMeta.appJsHash) parts.push(`app.js ${buildMeta.appJsHash}`)
  return parts.join(' · ')
}

// —— Tab 切换（与 ui-navigation 的类名口径一致，程序内跳转用） ——
function switchTab(next: Tab): void {
  tab = next
  document.querySelectorAll<HTMLElement>('.bottom-nav .nav-item').forEach((n) => {
    n.classList.toggle('is-active', (n.dataset['target'] || 'checkin') === next)
  })
  document.querySelectorAll<HTMLElement>('.app-main .tab-panel').forEach((p) => {
    p.classList.toggle('is-active', p.dataset['tab'] === next)
  })
  render()
}

function setCourseSub(next: CourseSub): void {
  courseSub = next
  render()
}

// —— 页头状态 + Hero（签到优先：一眼看到监听状态与下一步） ——
function renderStatus(): void {
  const st = engine.getStatus().booted ? data.getStatus() : engine.getStatus()
  const pill = byId('engineStatusPill')
  const dot = pill?.querySelector('.status-dot') as HTMLElement | null
  const text = pill?.querySelector('.status-text') as HTMLElement | null
  const badge = byId('heroModeBadge')
  const title = byId('heroStatusTitle')
  const desc = byId('heroStatusDesc')
  const initial = byId('headerAccountInitial')
  if (initial) {
    const first = data?.getConfig?.()?.accounts?.[0]
    initial.textContent = first ? String(first.name || first.username || '签').slice(0, 1) : '签'
  }
  if (!st.booted) {
    const prog = engine.getBootProgress()
    const active = prog.steps.find((s) => s.state === 'active')
    const failed = prog.steps.find((s) => s.state === 'error')
    if (dot) dot.className = 'status-dot' + (failed ? ' is-warn' : ' is-off')
    if (text) text.textContent = failed ? `启动遇到问题：${failed.label}` : active ? `正在${active.label}…` : '正在准备…'
    if (badge) badge.textContent = '启动中'
    if (title) title.textContent = '正在启动签到引擎'
    if (desc) desc.textContent = '本地数据就绪后即可使用；登录检查、拉课程、起监听在后台继续。'
    return
  }
  if (st.accounts === 0) {
    if (dot) dot.className = 'status-dot is-warn'
    if (text) text.textContent = '尚未添加账号'
    if (badge) badge.textContent = '未配置'
    if (title) title.textContent = '还没添加账号'
    if (desc) desc.textContent = '到「我的」添加学习通账号后，自动开始监听签到。'
    return
  }
  const listening = st.imConnected || st.pollRunning
  if (dot) dot.className = 'status-dot' + (listening ? ' is-pulse' : ' is-off')
  if (text) text.textContent = st.imConnected ? 'IM 实时监听中' : st.pollRunning ? '轮询监听中' : '监听未启动'
  if (badge) badge.textContent = st.imConnected ? 'IM 实时推送' : st.pollRunning ? '轮询检测' : '监听未启动'
  if (st.hasPendingQr) {
    if (title) title.textContent = '有二维码签到待处理'
    if (desc) desc.textContent = '老师发起了二维码签到：点下方「普通 / 扫码 / 签到码」拍照识别后确认签到。'
  } else {
    if (title) title.textContent = '正在守护您的课堂签到'
    if (desc) desc.textContent = '收到老师发起的普通、位置、二维码或拍照签到时，将第一时间自动响应或弹窗提醒。'
  }
}

// —— 启动期进度 / 致命错误 ——
function renderBoot(): string {
  const prog = engine.getBootProgress()
  const icon: Record<string, string> = { done: '✓', error: '!', active: '', pending: '' }
  return `
  ${slowBoot ? `<div class="warn-box"><b>启动缓慢，仍在尝试…</b>（已超过 8 秒）本地数据好了就能用；如果一直卡在这里，点下面「重试启动」，或等 30 秒看门狗给结论。</div>` : ''}
  ${data.getBootWarnings().map((w: string) => `<div class="warn-box">${esc(w)}</div>`).join('')}
  <div class="card">
    <h3>正在启动</h3>
    ${prog.steps
      .map(
        (s) => `
      <div class="boot-step ${s.state}">
        <div class="boot-ico">${icon[s.state] || ''}</div>
        <div><div>${esc(s.label)}</div>${s.detail ? `<div class="d">${esc(s.detail)}</div>` : ''}</div>
      </div>`,
      )
      .join('')}
    ${prog.error ? `<div class="danger-box" style="margin-top:12px">${esc(prog.error)}</div>
    <button class="btn btn-solid btn-block" id="btn-boot-retry" style="margin-top:12px">重试启动</button>` : ''}
    <div class="note-card" style="margin-top:12px">本地数据好了就能用；登录检查、拉课程、起监听在后台继续，哪步失败会在这里标出来，不用干等。</div>
  </div>`
}

function renderFatal(): string {
  return `
  <div class="card">
    <h3>启动失败</h3>
    <div class="empty" style="padding:12px 16px 4px">${ICON_EMPTY_OFFLINE}</div>
    <div class="danger-box">${esc(fatalError || '未知错误')}</div>
    <div class="note-card" style="margin-top:10px">这不是“一直启动中”：App 明确知道自己卡住了。常见原因：系统 WebView 太旧、存储被清理后首次初始化异常。点下面重试，或进安全模式（清理可疑缓存、旧数据会先备份，不删除账号）。</div>
    <button class="btn btn-solid btn-block" id="btn-boot-retry" style="margin-top:12px">重试启动</button>
    <button class="btn btn-soft btn-block" id="btn-boot-safe" style="margin-top:8px">进入安全模式</button>
  </div>`
}

function bindBootLayer(): void {
  const layer = byId('bootLayer')
  if (!layer) return
  layer.querySelector('#btn-boot-retry')?.addEventListener('click', () => location.reload())
  layer.querySelector('#btn-boot-safe')?.addEventListener('click', () => {
    try {
      localStorage.setItem('bootguard-force-safe', '1')
    } catch {
      /* 存储不可用：退化成普通重试 */
    }
    location.reload()
  })
}

// —— 签到页（Tab 1，核心） ——
function activityHtml(): string {
  const st = data.getStatus()
  const history = data.getHistory().slice(0, 8)
  const rows = history.length
    ? history
        .map(
          (r: any) => `
      <div class="list-item">
        <div class="t">${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>
        <div class="s">${esc(r.accountName || r.account)} · ${esc(r.message || '')}${r.timestamp ? ` · ${fmtTime(r.timestamp)}` : ''}</div>
      </div>`,
        )
        .join('')
    : `<div class="empty-state"><p>暂无最新签到动态，${st.accounts > 0 ? '监听服务运行正常' : '添加账号后开始监听'}</p></div>`
  const foot =
    st.accounts > 0 || st.lastScanAt || st.lastScanError
      ? `<div class="activity-meta">上次检测：${st.lastScanAt ? fmtTime(st.lastScanAt) : '—'}${st.lastScanError ? ` · 异常：${esc(st.lastScanError)}` : ''}</div>`
      : ''
  return rows + foot
}

/** 扫码台：签到页内嵌（拍照识别 → 选账号 → 确认签到） */
function scanStageHtml(): string {
  const cfg = data.getConfig()
  const accounts = cfg?.accounts || []
  const scanning = qrScanning || demoVariant === 'full'
  const frameCls = qrToken ? 'done' : scanning ? 'scanning' : 'idle'
  const status = qrToken
    ? { cls: 'ok', text: '已识别，请确认账号后点「确认签到」' }
    : scanning
      ? { cls: '', text: '正在扫描…请把取景框对准签到码' }
      : { cls: '', text: '相机未开启：点下方「开始扫描」拍照识别' }
  return `
  <div class="scan-frame ${frameCls}">
    <span class="scan-corner tl"></span><span class="scan-corner tr"></span><span class="scan-corner bl"></span><span class="scan-corner br"></span>
    ${
      qrImageUrl
        ? `<img class="qr-preview" src="${qrImageUrl}" alt="已识别的签到码" />`
        : `<div class="scan-center">${ICON_SCAN}<div class="t">${qrToken ? '' : scanning ? '正在扫描…' : '相机未开启'}</div><div class="t2">${scanning ? '正在识别，请稍候' : '点下方开始扫描'}</div></div>${scanning ? '<div class="scan-line"></div>' : ''}`
    }
  </div>
  <div class="scan-status ${status.cls}">${status.text}</div>
  <button class="btn btn-solid btn-block" id="btn-qr-camera" ${scanning && !qrToken ? 'disabled' : ''}>${scanning && !qrToken ? '正在扫描…' : '开始扫描'}</button>
  <button class="btn btn-soft btn-block" id="btn-qr-album">从相册选择</button>
  <button class="btn btn-soft btn-block" id="btn-qr-close">收起扫码台</button>
  ${
    qrToken
      ? `
  <div class="card">
    <h3>确认签到</h3>
    <div class="kv"><span>活动编号</span><span>${esc(qrAid || '（码里没有 aid，按待处理签到匹配）')}</span></div>
    <div class="kv"><span>会话密钥</span><span>${esc(qrEncMasked)}</span></div>
    <label>用以下账号签到</label>
    ${accounts
      .map(
        (a: any) =>
          `<label class="check"><input type="checkbox" data-qr-acc="${esc(a.username)}" ${qrSelected.has(a.username) ? 'checked' : ''} /> ${esc(a.name || a.username)}（${esc(a.username)}）</label>`,
      )
      .join('')}
    <button class="btn btn-solid btn-block" id="btn-qr-confirm" style="margin-top:12px">确认签到</button>
    <div class="note-card" style="margin-top:10px">二维码会话只放内存，10 分钟过期；二维码只用于本次签到，不上传、不保存原图。</div>
  </div>`
      : ''
  }
  <div id="qr-result"></div>`
}

function renderCheckin(): void {
  const st = data.getStatus()
  const notice = byId('checkinNotice')
  if (notice) {
    notice.innerHTML = [
      safeMode
        ? `<button class="safe-strip" id="btn-safe-diag"><span><b>安全模式</b> · 监听未自动启动</span><span class="safe-link">查看详情${ICON_CHEV_16}</span></button>`
        : '',
      ...data.getBootWarnings().map((w: string) => `<div class="warn-box">${esc(w)}</div>`),
      st.hasPendingQr ? `<div class="warn-box"><b>有二维码签到待处理</b>：点「普通 / 扫码 / 签到码」拍照识别。</div>` : '',
      demoVariant ? `<div class="note-card">演示数据：以下内容为演示内容，非真实账号数据。</div>` : '',
    ].join('')
  }
  const stage = byId('scanStage')
  if (stage) {
    stage.hidden = !scanOpen
    stage.innerHTML = scanOpen ? scanStageHtml() : ''
  }
  const normalBtn = byId('btnModeNormal')
  if (normalBtn) normalBtn.classList.toggle('is-active', scanOpen)
  const list = byId('checkinActivityList')
  if (list) list.innerHTML = activityHtml()
}

function setScanNowLabel(text: string): void {
  const span = byId('btnScanNow')?.querySelector('span')
  if (span) span.textContent = text
}

/** 立即检测待签任务：手动跑一轮扫描（engine.scanOnce），发现即按既有流程处理 */
async function scanNow(): Promise<void> {
  if (scanNowBusy) return
  if (demoVariant) {
    toast('演示模式：不执行真实检测')
    return
  }
  const st = engine.getStatus()
  if (!st.booted) {
    toast('引擎还在启动，请稍候')
    return
  }
  if (st.accounts === 0) {
    toast('请先到「我的」添加账号')
    return
  }
  scanNowBusy = true
  setScanNowLabel('正在检测…')
  try {
    const found = await engine.scanOnce('手动检测')
    toast(found > 0 ? `检测完成：发现 ${found} 个签到活动` : '检测完成：暂无待签任务')
  } catch (e: any) {
    toast(`检测失败：${e.message || '未知错误'}`)
  } finally {
    scanNowBusy = false
    setScanNowLabel('立即检测待签任务')
    render()
  }
}

function openScan(): void {
  scanOpen = true
  render()
  byId('scanStage')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

// —— 课程课表页（Tab 2，辅助） ——
function scheduleHtml(): string {
  const st = data.getStatus()
  const tt = data.getTimetableInfo()
  const courses = data.getCourses()
  const ttStatus = data.getTimetableStatusInfo()
  const map = new Map<string, any>(courses.map((c: any) => [String(c.courseId), c]))
  const now = new Date()
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const wd = now.getDay()
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const recordedToday = new Set(
    data
      .getHistory()
      .filter((h: any) => h.success && h.courseName && h.timestamp && h.timestamp >= dayStart)
      .map((h: any) => h.courseName as string),
  )
  const today = (tt[String(wd)] || []) as (string | null)[]
  const items = SLOTS.map((s, i) => {
    const cid = today[i]
    if (!cid) return null
    return { slot: s, courseId: String(cid), course: map.get(String(cid)) }
  }).filter((x): x is NonNullable<typeof x> => !!x)
  const next = items.find((it) => it.slot.startMin > nowMin)
  const nextTarget = next ? dayStart + next.slot.startMin * 60000 : 0
  const todayWd = now.getDay()
  const monday = new Date()
  monday.setDate(monday.getDate() - ((todayWd + 6) % 7))
  const dayDate = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + (courseDay - 1))
  const dateLabel = `${dayDate.getMonth() + 1}月${dayDate.getDate()}日 ${WEEKDAY_NAMES[courseDay]}${courseDay === todayWd ? ' · 今天' : ''}`
  const empty =
    st.accounts === 0
      ? `<div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">还没添加账号</div><div class="s">添加账号后自动同步学习通课表。</div><button class="btn btn-solid btn-block js-goto" data-goto="settings">去添加账号</button></div>`
      : courses.length === 0 && st.lastScanError
        ? `<div class="empty">${ICON_EMPTY_OFFLINE}<div class="t">加载失败</div><div class="s">${esc(st.lastScanError)}<br/>检查网络后重试。</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">重试</button></div>`
        : courses.length === 0
          ? `<div class="empty">${ICON_EMPTY_COURSES}<div class="t">课表未导入</div><div class="s">账号已添加，但还没有课程。先刷新课程列表。</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">刷新课程列表</button></div>`
          : `<div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">今天没课</div><div class="s">好好休息，明天见。</div><button class="btn btn-soft btn-block" data-goto-day="tomorrow">看看明天的课</button></div>`
  const timeline = items.length
    ? `<div class="tl">${items
        .map((it) => {
          const isNow = nowMin >= it.slot.startMin && nowMin < it.slot.endMin
          const isSoon = !isNow && it.slot.startMin > nowMin && it.slot.startMin - nowMin <= 30
          const isNext = !!next && it.courseId === next.courseId && it.slot.index === next.slot.index
          const name = it.course?.courseName || it.courseId
          const recorded = recordedToday.has(name)
          const pill = recorded
            ? `<span class="pill">本地已记录</span>`
            : isNow
              ? `<span class="pill pill-brand">进行中</span>`
              : isSoon
                ? `<span class="pill pill-warn">即将开始</span>`
                : isNext
                  ? `<span class="pill pill-brand">下一节</span>`
                  : `<span class="pill">未签到</span>`
          const preset = data.getCourseLocation(it.courseId)
          return `<div class="tl-row ${isNow ? 'now' : ''}" data-course-detail="${esc(it.courseId)}">
            <div class="tl-time">${it.slot.startText}<br/><span style="font-size:12px;font-weight:400;color:var(--text-muted)">${it.slot.endText}</span></div>
            <div class="tl-bar" style="--course-c:${courseColor(it.courseId)}"></div>
            <div class="tl-body">
              <div class="tl-name">${esc(name)}</div>
              <div class="tl-sub">${esc(it.course?.teacherName || '')}${preset ? ` · ${esc(preset.address || '已设预设位置')}` : ''}</div>
            </div>
            ${isNext && !isNow && !recorded ? `<span class="tl-next" title="下一节"></span>` : ''}
            ${pill}
          </div>`
        })
        .join('')}</div>`
    : empty
  const editor =
    courses.length > 0
      ? `
  <div class="card">
    <h3>编辑课表 · ${WEEKDAY_NAMES[courseDay]}</h3>
    <div class="courses-date">${esc(dateLabel)}</div>
    <div class="week-chips" style="margin:10px 0 12px">
      ${WEEKDAYS.map((d) => `<button class="wchip ${courseDay === d ? 'on' : ''}" data-course-day="${d}">${WEEKDAY_NAMES[d]}</button>`).join('')}
    </div>
    <p class="note" style="margin:0 0 10px">按天编辑：只改${WEEKDAY_NAMES[courseDay]}的 8 节课，其他几天不动。已填 ${ttStatus.filled}/${ttStatus.total} 格；未填满的课表不会保存（填一半比没填更危险）。</p>
    ${SLOTS.map((s) => {
      const cur = (tt[String(courseDay)] || [])[s.index] || ''
      return `<div class="tt-day-row"><div class="tt-day-slot">${s.label}<br/>${s.startText}–${s.endText}</div><select data-tt="${courseDay}:${s.index}">
        <option value="">—</option>
        ${courses.map((c: any) => `<option value="${esc(c.courseId)}" ${String(cur) === String(c.courseId) ? 'selected' : ''}>${esc(c.courseName)}</option>`).join('')}
      </select></div>`
    }).join('')}
    <button class="btn btn-solid btn-block" id="btn-tt-save">保存课表</button>
    <div class="form-err" id="tt-save-err" role="alert" hidden></div>
    <button class="btn btn-soft btn-block" id="btn-tt-autofill" style="margin-top:8px">按签到观测自动填充剩余空格</button>
  </div>`
      : ''
  return `
  <div class="card">
    <h3>今日课表</h3>
    ${next ? `<div class="note" style="margin:-4px 0 10px">下一节：${esc(next.course?.courseName || next.courseId)} · <span data-countdown="${nextTarget}">${fmtCountdown(nextTarget - Date.now())}</span></div>` : ''}
    ${st.accounts > 0 && !ttStatus.complete && items.length ? `<div class="info-box" style="margin-bottom:10px">课表还没填满（${ttStatus.filled}/${ttStatus.total} 格）：时间轴只显示已填的课。</div>` : ''}
    ${timeline}
  </div>
  ${editor}
  ${courses.length ? `<button class="btn btn-soft btn-block page-foot" id="btn-refresh-courses">刷新课程列表</button>` : ''}`
}

function allCoursesHtml(): string {
  const st = data.getStatus()
  const courses = data.getCourses()
  const cfg = data.getConfig()
  const windows = data.getWindowSummaryInfo()
  const tt = data.getTimetableInfo()
  const watch = new Set(cfg?.watchCourses || [])
  const slotOf = new Map<string, number>()
  for (const d of WEEKDAYS) {
    ;((tt[String(d)] || []) as (string | null)[]).forEach((id, i) => {
      if (id && !slotOf.has(String(id))) slotOf.set(String(id), i)
    })
  }
  if (st.accounts === 0) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">还没添加账号</div><div class="s">添加账号后，点「刷新课程列表」拉取课程。</div><button class="btn btn-solid btn-block js-goto" data-goto="settings">去添加账号</button></div></div>`
  }
  if (courses.length === 0 && st.lastScanError) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_OFFLINE}<div class="t">加载失败</div><div class="s">${esc(st.lastScanError)}<br/>检查网络后重试。</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">重试</button></div></div>`
  }
  if (courses.length === 0) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">课表未导入</div><div class="s">点「刷新课程列表」拉取课程；拉到课程后去「今日课表」按天排课。</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">刷新课程列表</button></div></div>`
  }
  const card = (c: any) => {
    const w = (windows as any)[String(c.courseId)]
    const preset = data.getCourseLocation(c.courseId)
    const slotIdx = slotOf.has(String(c.courseId)) ? slotOf.get(String(c.courseId))! : -1
    const timeText = slotIdx >= 0 ? `${SLOTS[slotIdx].startText}–${SLOTS[slotIdx].endText}` : w?.text || '时间未知'
    const watched = watch.size === 0 || watch.has(c.courseId)
    return `
    <div class="course-card" data-course-detail="${esc(c.courseId)}" style="--course-c:${courseColor(String(c.courseId))}">
      <div class="course-head">
        ${c.imageUrl ? `<div class="course-ico is-cover" style="background-image:url('${esc(coverUrl(c.imageUrl))}')"></div>` : `<div class="course-ico">${ICON_BOOK_24}</div>`}
        <div class="course-body">
          <div class="course-name">${esc(c.courseName)}</div>
          <div class="course-sub">${esc(c.teacherName || '')} · ${esc(timeText)}${c.isRetired ? ' · 已结课' : ''}</div>
        </div>
        <input type="checkbox" data-watch="${esc(c.courseId)}" ${watched ? 'checked' : ''} aria-label="监听${esc(c.courseName)}" />
      </div>
      <div class="course-foot">
        <span class="loc">${ICON_PIN} ${preset ? esc(preset.address || '已设预设位置') : '未设置预设位置'}</span>
        <button class="btn-text" data-preset-edit="${esc(c.courseId)}" data-preset-name="${esc(c.courseName)}">${preset ? '更换位置' : '设置位置'}</button>
      </div>
    </div>`
  }
  return `
  ${demoVariant ? `<div class="note-card">演示数据：以下课程为演示内容，非真实账号数据。</div>` : ''}
  <div class="note-card">点卡片看详情、设预设位置；开关 = 是否监听这门课。位置签到时，活动本身没带教师坐标就用预设位置（教师发了坐标就用教师的，那个最准）。</div>
  ${courses.map(card).join('')}
  <button class="btn btn-soft btn-block page-foot" id="btn-refresh-courses">刷新课程列表</button>`
}

function renderCourses(): void {
  document.querySelectorAll<HTMLElement>('.segmented-control .seg-btn').forEach((s) => {
    s.classList.toggle('is-active', s.dataset['subtab'] === courseSub)
  })
  const box = byId('coursesContainer')
  if (!box) return
  box.innerHTML = courseSub === 'schedule' ? scheduleHtml() : allCoursesHtml()
}

// —— 我的页（Tab 3：多账号 / 推送 / 主题 / 诊断） ——
function renderSettings(): void {
  const box = byId('settingsContainer')
  if (!box) return
  const cfg = data.getConfig()
  const st = data.getStatus()
  const logs = data.getLogs().slice(0, 30)
  const accounts = cfg?.accounts || []
  const first = accounts[0]
  const notifyDesktop = (cfg as any)?.notify?.desktop
  const ring = (cfg as any)?.notify?.ringOnNewSignin
  const updateChannel = (APP_VERSION || '').includes('-') ? '测试版' : '稳定版'
  // 平台决定安装条件文案：同一份 www 同时进 APK 与 IPA，构建期无法区分，只能运行时判定。
  const platform = Capacitor.getPlatform()
  const installNote =
    platform === 'android'
      ? '测试包 · debug 签名，可直接安装；覆盖安装需同一签名'
      : platform === 'ios'
        ? '未签名 IPA：需用 AltStore / Sideloadly 自签安装，免费 Apple ID 证书 7 天过期，到期重签'
        : '浏览器预览：请到 GitHub Releases 下载对应安装包'
  const safeDiag = safeMode ? data.getDiagnostics().find((e: any) => e.event === 'safe-mode') : null
  const safeReason = safeDiag?.detail?.includes('force=true') ? '手动进入' : safeDiag ? '连续启动失败后自动进入' : ''
  const themeMode = readThemeMode()
  box.innerHTML = `
  ${demoVariant ? `<div class="note-card">演示数据：账号与课程为演示内容，非真实账号数据。</div>` : ''}
  ${data.getBootWarnings().map((w: string) => `<div class="warn-box">${esc(w)}</div>`).join('')}
  <div class="card">
    <div class="row">
      <div class="avatar">${first ? esc(String(first.name || first.username || '?').slice(0, 1)) : ICON_USER_24}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:17px;font-weight:700;line-height:1.4">${first ? esc(first.name || first.username) : '尚未添加账号'}</div>
        <div class="note">${first ? `${esc(first.username)}${first.schoolname ? ` · ${esc(first.schoolname)}` : ''}` : '添加后自动开始监听签到'}</div>
      </div>
      <span class="pill ${accounts.length ? 'pill-ok' : 'pill-plain'}">${accounts.length} 个账号</span>
    </div>
  </div>
  <div class="group-title">账号</div>
  <div class="group">
    ${
      accounts
        .map(
          (a: any) => `
      <div class="grow">
        <div class="grow-main"><div class="grow-t">${esc(a.name || a.username)}</div><div class="grow-s">${esc(a.username)}${a.schoolname ? ` · ${esc(a.schoolname)}` : ''}</div></div>
        <button class="btn-danger-text" data-del-acc="${esc(a.username)}">删除</button>
      </div>`,
        )
        .join('') || '<div class="grow"><div class="grow-main"><div class="grow-t">尚未添加账号</div><div class="grow-s">点下方添加第一个账号</div></div></div>'
    }
    <button class="grow" id="btn-open-add-account"><div class="grow-main"><div class="grow-t" style="color:var(--accent)">添加账号</div></div><span class="chev">${ICON_CHEV_16}</span></button>
  </div>
  <div class="group-title">推送与外观</div>
  <div class="group">
    <div class="grow">
      <div class="grow-main"><div class="grow-t">提醒通知</div><div class="grow-s">${notifyDesktop === false ? '已关闭（配置）' : '已开启（配置）'} · 移动端按系统通知权限实际发送</div></div>
    </div>
    <div class="grow">
      <div class="grow-main"><div class="grow-t">签到响铃</div><div class="grow-s">${ring ? '已开启（配置）' : '已关闭（配置）'} · 只在桌面端生效，移动端暂未接线</div></div>
    </div>
    <div style="padding:12px 16px 16px">
      <div class="segmented-control cols-3" id="theme-seg">
        <button class="seg-btn ${themeMode === 'dark' ? 'is-active' : ''}" data-theme-val="dark" type="button">深色</button>
        <button class="seg-btn ${themeMode === 'light' ? 'is-active' : ''}" data-theme-val="light" type="button">浅色</button>
        <button class="seg-btn ${themeMode === 'system' ? 'is-active' : ''}" data-theme-val="system" type="button">跟随系统</button>
      </div>
      <div class="note" style="margin-top:8px">提醒开关与响铃的移动端接线需要后端接口，本版本只显示配置值、不造假开关。</div>
    </div>
  </div>
  <div class="group-title">常用位置</div>
  <div class="group">
    <button class="grow" id="btn-open-locations"><div class="grow-main"><div class="grow-t">管理常用位置</div><div class="grow-s">${data.getCommonLocations().length} 个 · 位置签到兜底坐标</div></div><span class="chev">${ICON_CHEV_16}</span></button>
  </div>
  <div class="group-title">关于与更新</div>
  <div class="group">
    <div class="grow">
      <div class="grow-main"><div class="grow-t">版本</div><div class="grow-s">${esc(buildMeta?.version || APP_VERSION)}</div>${buildMeta?.builtAt ? `<div class="grow-s ver-line">构建于 ${esc(buildMeta.builtAt.replace('T', ' ').slice(0, 19))}${buildMeta.appJsHash ? ` · app.js ${esc(buildMeta.appJsHash)}` : ''}</div>` : ''}</div>
      <button class="btn-text" id="btn-copy-version">复制</button>
    </div>
    <div class="grow"><div class="grow-main"><div class="grow-t">获取更新</div><div class="grow-s">当前 ${esc(APP_VERSION)} · ${updateChannel}</div><div class="grow-s">新版本请到 GitHub Releases 下载 · ${esc(installNote)}</div></div></div>
    <button class="grow" id="btn-open-repo"><div class="grow-main"><div class="grow-t">开源地址</div><div class="grow-s">github.com/liixnglinb/Superstar-checkin</div></div><span class="chev">${ICON_CHEV_16}</span></button>
  </div>
  <div class="group-title" id="group-diag">诊断</div>
  <div class="group">
    ${safeMode ? `<div class="grow"><div class="grow-main"><div class="grow-t">安全模式</div><div class="grow-s">监听未自动启动${safeReason ? ` · ${safeReason}` : ''}</div></div></div>` : ''}
    <div class="grow">
      <div class="grow-main"><div class="grow-t">连接详情</div><div class="grow-s">IM ${st.imConnected ? '已连接' : st.imAvailable ? '未连接 · 未验证' : '不可用'} · 轮询${st.pollRunning ? '运行中' : '未运行'}</div>${accounts.length === 0 ? '' : st.lastFoundVia ? `<div class="grow-s">最近发现：${VIA_LABEL[st.lastFoundVia]} · ${st.lastFoundAt ? fmtTime(st.lastFoundAt) : ''}</div>` : `<div class="grow-s">最近发现：暂无</div>`}</div>
    </div>
    <div style="padding:12px 16px 0">
      <label>轮询间隔（秒，默认 30）</label>
      <input id="set-poll" type="number" min="10" value="${Math.round(((cfg?.listener as any)?.pollInterval || 30000) / 1000)}" />
      <button class="btn btn-soft btn-block" id="btn-save-settings" style="margin-top:10px">保存设置（重启监听生效）</button>
    </div>
    <div class="grow">
      <div class="grow-main"><div class="grow-t">诊断信息</div><div class="grow-s">${data.getDiagnostics().length} 条 · 启动排查用，不含账号密码</div></div>
      <button class="btn-text" id="btn-copy-diag">复制诊断信息</button>
    </div>
    <div style="padding:12px 16px 16px">
      <details><summary style="font-size:14px">查看诊断原文</summary><pre id="diag-text" style="white-space:pre-wrap;word-break:break-all;font-size:12px;margin:10px 0 0">${esc(data.getDiagnosticsText())}</pre></details>
      <details style="margin-top:12px"><summary style="font-size:14px">查看运行日志</summary><div class="log" style="margin-top:10px">${logs.map((l: any) => `<div><b>${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div></details>
    </div>
  </div>
  <div class="note-card page-foot">学习通自动签到 ${APP_VERSION} · 纯开源，无广告、无会员、无付费墙。签到引擎与桌面版共用同一份代码；检测不到签到时请先确认：账号 Cookie 有效、课程在监听列表。</div>`
}

// —— 底部弹层 / 确认弹窗（独立于面板重绘） ——
type SheetState =
  | { kind: 'course'; courseId: string; courseName: string; edit: boolean }
  | { kind: 'addAccount' }
  | { kind: 'locations' }
  | { kind: 'photo' }
  | { kind: 'history' }
type ModalState = { title: string; msg: string; confirmLabel: string; onConfirm: () => void | Promise<void> } | null
let sheetState: SheetState | null = null
let modalState: ModalState = null
let lastSheetKey = ''
let lastModalKey = ''

function sheetKey(s: SheetState | null): string {
  if (!s) return ''
  return s.kind === 'course' ? `course:${s.courseId}:${s.edit ? 'edit' : 'view'}` : s.kind
}
function openSheet(s: SheetState): void {
  sheetState = s
  renderSheet()
}
function closeSheet(): void {
  sheetState = null
  presetEdit = null
  renderSheet()
}
function openConfirm(m: NonNullable<ModalState>): void {
  modalState = m
  renderSheet()
}
function closeModal(): void {
  modalState = null
  renderSheet()
}

/** 弹层内容：按 key 变化才重绘，输入中的焦点不会被引擎事件冲掉 */
function renderSheet(): void {
  ensureRuntimeLayers()
  const root = byId('sheet-root')
  if (!root) return
  const sKey = sheetKey(sheetState)
  if (sKey !== lastSheetKey) {
    lastSheetKey = sKey
    let layer = byId('sheet-layer')
    if (!layer) {
      layer = document.createElement('div')
      layer.id = 'sheet-layer'
      root.appendChild(layer)
    }
    layer.innerHTML = sheetState ? sheetHtml(sheetState) : ''
    bindSheet()
  }
  const mKey = modalState ? `${modalState.title}|${modalState.msg}` : ''
  if (mKey !== lastModalKey) {
    lastModalKey = mKey
    let layer = byId('modal-layer')
    if (!layer) {
      layer = document.createElement('div')
      layer.id = 'modal-layer'
      root.appendChild(layer)
    }
    layer.innerHTML = modalState
      ? `
      <div class="modal-backdrop" data-modal-backdrop>
        <div class="modal-card">
          <h3>${esc(modalState.title)}</h3>
          <p>${esc(modalState.msg)}</p>
          <div class="row">
            <button class="btn btn-soft" style="flex:1" data-modal-cancel>取消</button>
            <button class="btn btn-danger" style="flex:1" data-modal-confirm>${esc(modalState.confirmLabel)}</button>
          </div>
        </div>
      </div>`
      : ''
    bindModal()
  }
}

function sheetHtml(s: SheetState): string {
  if (s.kind === 'addAccount') {
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">添加账号<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <label>手机号 / 学号</label>
      <input id="acc-user" placeholder="学习通账号" autocomplete="off" />
      <label>密码</label>
      <input id="acc-pass" type="password" placeholder="学习通密码（加密存储，不上传）" />
      <div class="note-card" style="margin-top:12px">密码经 AES 加密后存 config.yaml，密钥在系统安全存储（Keychain / Keystore）。桌面 DPAPI 密文在手机上读不出来，需重新输入一次密码。</div>
      <div class="sheet-foot"><button class="btn btn-solid btn-block" id="btn-add-acc">添加账号并登录</button></div>
    </div>`
  }
  if (s.kind === 'photo') {
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">拍照签到<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="warn-box" style="margin-top:12px">拍照签到需要本人到场拍摄，本应用不代签。</div>
      <div class="note-card" style="margin-top:10px">监听服务发现拍照签到时会推送提醒；请在官方学习通 App 内手动完成拍照并提交。普通签到、位置签到仍由本应用自动处理。</div>
      <div class="sheet-foot">
        <a class="btn btn-solid btn-block" href="chaoxing://">打开学习通去签到</a>
        <a class="btn btn-soft btn-block" href="https://app.chaoxing.com" target="_blank" rel="noopener">未安装？去下载</a>
      </div>
    </div>`
  }
  if (s.kind === 'locations') {
    const locs = data.getCommonLocations()
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">位置签到 · 常用位置<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card" style="margin-top:12px">位置签到由监听自动完成：活动自带教师坐标时用教师的（最准）；没带坐标时用这门课的预设位置。常用位置用来快速填预设坐标。</div>
      <div class="group" style="margin-top:12px">
        ${
          locs
            .map(
              (l: any) => `
          <div class="grow">
            <div class="grow-main"><div class="grow-t">${esc(l.name)}</div><div class="grow-s">${esc(l.address || '')} · ${l.lat}, ${l.lon}</div></div>
            <button class="btn-danger-text" data-del-loc="${esc(l.id)}">删除</button>
          </div>`,
            )
            .join('') || '<div class="grow"><div class="grow-main"><div class="grow-t">暂无常用位置</div><div class="grow-s">在下方添加第一个</div></div></div>'
        }
      </div>
      <label>名称</label><input id="loc-name" placeholder="如：教学楼 A101" />
      <label>地址</label><input id="loc-addr" placeholder="地址（可空）" />
      <div class="row">
        <div style="flex:1"><label>纬度</label><input id="loc-lat" placeholder="lat" inputmode="decimal" /></div>
        <div style="flex:1"><label>经度</label><input id="loc-lon" placeholder="lon" inputmode="decimal" /></div>
      </div>
      <div class="form-err" id="loc-add-err" role="alert" hidden></div>
      <div class="sheet-foot">
        <button class="btn btn-soft btn-block" id="btn-loc-gps">用本机 GPS 填充经纬度</button>
        <button class="btn btn-solid btn-block" id="btn-add-loc">添加常用位置</button>
        <button class="btn btn-soft btn-block" id="btn-goto-presets">去课程页设置各课预设位置</button>
      </div>
    </div>`
  }
  if (s.kind === 'history') {
    const all = data.getHistory()
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">全部签到记录<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card" style="margin-top:12px">本地记录，仅供参考；官方结果以学习通 App 为准。共 ${all.length} 条。</div>
      <div class="subpanel" style="margin-top:12px">
        ${
          all
            .map(
              (r: any) => `
          <div class="list-item">
            <div class="t">${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>
            <div class="s">${esc(r.accountName || r.account)} · ${esc(r.message || '')}${r.timestamp ? ` · ${fmtTime(r.timestamp)}` : ''}</div>
          </div>`,
            )
            .join('') || '<div class="empty-state"><p>暂无签到记录</p></div>'
        }
      </div>
      <div class="sheet-foot"><button class="btn btn-soft btn-block" id="btn-copy-history">复制为文本</button></div>
    </div>`
  }
  // 课程详情
  const course = data.getCourses().find((c: any) => String(c.courseId) === String(s.courseId))
  const preset = data.getCourseLocation(s.courseId)
  const w = (data.getWindowSummaryInfo() as any)[String(s.courseId)]
  const name = course?.courseName || s.courseName || s.courseId
  if (s.edit) {
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">${esc(name)}<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card" style="margin-top:12px">预设位置：位置签到时，活动本身没带教师坐标就用这个位置签到（教师发了坐标就用教师的，那个最准）。保存后会替换这门课原有的全部配置坐标。</div>
      <label>从常用位置选</label>
      <select id="preset-loc-select">
        <option value="">手动输入…</option>
        ${data.getCommonLocations().map((l: any) => `<option value="${esc(l.id)}">${esc(l.name)}（${l.lat}, ${l.lon}）</option>`).join('')}
      </select>
      <div class="row">
        <div style="flex:1"><label>纬度</label><input id="preset-lat" placeholder="lat" inputmode="decimal" value="${preset ? preset.lat : ''}" /></div>
        <div style="flex:1"><label>经度</label><input id="preset-lon" placeholder="lon" inputmode="decimal" value="${preset ? preset.lon : ''}" /></div>
      </div>
      <label>地址文字</label><input id="preset-addr" placeholder="如：XX大学XX教学楼" value="${preset ? esc(preset.address || '') : ''}" />
      <div class="form-err" id="preset-save-err" role="alert" hidden></div>
      <div class="sheet-foot">
        <button class="btn btn-soft btn-block" id="btn-preset-gps">用本机 GPS 填充经纬度</button>
        <div class="row">
          <button class="btn btn-soft" style="flex:1" id="btn-preset-cancel">取消</button>
          <button class="btn btn-solid" style="flex:1" id="btn-preset-save">保存预设位置</button>
        </div>
      </div>
    </div>`
  }
  return `
  <div class="sheet-backdrop" data-sheet-backdrop></div>
  <div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-handle"></div>
    <div class="sheet-title"><span style="display:inline-block;width:4px;height:20px;border-radius:2px;background:${courseColor(s.courseId)}"></span>${esc(name)}<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
    ${demoVariant ? `<div class="note-card" style="margin-top:12px">演示数据：本课程为演示内容。</div>` : ''}
    <div class="kv" style="margin-top:8px"><span>教师</span><span>${esc(course?.teacherName || '—')}</span></div>
    <div class="kv"><span>课程编号</span><span>${esc(course?.courseId || s.courseId)} / ${esc(course?.classId || '')}</span></div>
    <div class="kv"><span>签到观测</span><span>${esc(w?.text || '暂无观测')}</span></div>
    <div class="kv"><span>预设位置</span><span>${preset ? `${esc(preset.address || '已设位置')}（${preset.lat}, ${preset.lon}）` : '未设置'}</span></div>
    <div class="note-card" style="margin-top:10px">位置签到时，活动本身没带教师坐标就用预设位置签到；教师发了坐标就用教师的，那个最准。</div>
    <div class="sheet-foot">
      <button class="btn btn-solid btn-block" data-sheet-preset-edit>设置位置</button>
      ${preset ? `<button class="btn btn-danger btn-block" data-sheet-preset-del>删除预设位置</button>` : ''}
    </div>
  </div>`
}

/** 弹层内控件绑定：弹层内容被整段替换时旧监听随旧节点一起消失，不会重复绑定 */
function bindSheet(): void {
  const root = byId('sheet-layer')
  if (!root) return
  root.querySelectorAll('[data-sheet-backdrop]').forEach((b) => b.addEventListener('click', () => closeSheet()))
  root.querySelectorAll('[data-sheet-close]').forEach((b) => b.addEventListener('click', () => closeSheet()))
  // 课程详情弹层：去设置位置 / 删除预设位置
  root.querySelector('[data-sheet-preset-edit]')?.addEventListener('click', () => {
    if (sheetState && sheetState.kind === 'course') {
      presetEdit = { courseId: sheetState.courseId, courseName: sheetState.courseName }
      openSheet({ kind: 'course', courseId: sheetState.courseId, courseName: sheetState.courseName, edit: true })
    }
  })
  root.querySelector('[data-sheet-preset-del]')?.addEventListener('click', () => {
    if (!sheetState || sheetState.kind !== 'course') return
    const id = sheetState.courseId
    const name = sheetState.courseName
    openConfirm({
      title: '删除预设位置？',
      msg: `将删除「${name}」的预设位置，之后位置签到不再用这个坐标兜底。`,
      confirmLabel: '删除',
      onConfirm: () => {
        if (engine.removeCourseLocation(id)) toast('预设位置已删除')
        else toast('删除失败')
        closeSheet()
        render()
      },
    })
  })
  // 预设位置表单：从常用位置选一个，自动填经纬度/地址
  const presetSelect = $('#preset-loc-select') as HTMLSelectElement | null
  if (presetSelect) {
    presetSelect.addEventListener('change', () => {
      const id = presetSelect.value
      if (!id) return
      const loc = engine.getCommonLocations().find((l) => l.id === id)
      if (!loc) return
      ;($('#preset-lat') as HTMLInputElement).value = String(loc.lat)
      ;($('#preset-lon') as HTMLInputElement).value = String(loc.lon)
      ;($('#preset-addr') as HTMLInputElement).value = loc.address || loc.name
    })
  }
  $('#btn-preset-gps')?.addEventListener('click', async () => {
    const pos = await engine.getDevicePosition()
    if (!pos) {
      toast('定位失败：请检查定位权限')
      return
    }
    ;($('#preset-lat') as HTMLInputElement).value = String(pos.lat)
    ;($('#preset-lon') as HTMLInputElement).value = String(pos.lon)
    toast('已填入本机 GPS')
  })
  $('#btn-preset-save')?.addEventListener('click', () => {
    if (!presetEdit) return
    const lat = parseFloat(($('#preset-lat') as HTMLInputElement).value)
    const lon = parseFloat(($('#preset-lon') as HTMLInputElement).value)
    const address = ($('#preset-addr') as HTMLInputElement).value.trim()
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      const err = $('#preset-save-err') as HTMLElement | null
      if (err) {
        err.textContent = '请填写正确的经纬度'
        err.hidden = false
      } else {
        toast('请填写正确的经纬度')
      }
      return
    }
    const r = engine.setCourseLocation(presetEdit.courseId, { lat, lon, address })
    toast(r.message)
    if (r.ok) {
      closeSheet()
      render()
    }
  })
  $('#btn-preset-cancel')?.addEventListener('click', () => {
    closeSheet()
    render()
  })
  // 添加账号（弹层内表单；调的还是同一个 engine.addAccount）
  $('#btn-add-acc')?.addEventListener('click', async () => {
    const u = ($('#acc-user') as HTMLInputElement).value.trim()
    const p = ($('#acc-pass') as HTMLInputElement).value
    if (!u || !p) {
      toast('请填写账号和密码')
      return
    }
    busy = true
    render()
    try {
      const name = await engine.addAccount(u, p)
      toast(`已添加：${name}`)
      closeSheet()
    } catch (e: any) {
      toast(`登录失败：${e.message}`)
    } finally {
      busy = false
      render()
    }
  })
  // 常用位置：删除 / GPS / 添加 / 去课程页设预设
  root.querySelectorAll('[data-del-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = (b as HTMLElement).getAttribute('data-del-loc')!
      const loc = engine.getCommonLocations().find((l) => l.id === id)
      openConfirm({
        title: '删除常用位置？',
        msg: `将删除「${loc?.name || id}」，已用它做预设位置的课程不受影响。`,
        confirmLabel: '删除',
        onConfirm: () => {
          engine.removeCommonLocation(id)
          toast('已删除')
          render()
          openSheet({ kind: 'locations' })
        },
      })
    })
  })
  $('#btn-loc-gps')?.addEventListener('click', async () => {
    const pos = await engine.getDevicePosition()
    if (!pos) {
      toast('定位失败：请检查定位权限')
      return
    }
    ;($('#loc-lat') as HTMLInputElement).value = String(pos.lat)
    ;($('#loc-lon') as HTMLInputElement).value = String(pos.lon)
    toast('已填入本机 GPS')
  })
  $('#btn-add-loc')?.addEventListener('click', () => {
    const name = ($('#loc-name') as HTMLInputElement).value.trim()
    const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
    const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
    const address = ($('#loc-addr') as HTMLInputElement).value.trim()
    if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
      const err = $('#loc-add-err') as HTMLElement | null
      if (err) {
        err.textContent = '请填写名称和正确的经纬度'
        err.hidden = false
      } else {
        toast('请填写名称和正确的经纬度')
      }
      return
    }
    engine.addCommonLocationInput({ name, address, lat, lon })
    toast('常用位置已添加')
    render()
    openSheet({ kind: 'locations' })
  })
  $('#btn-goto-presets')?.addEventListener('click', () => {
    closeSheet()
    courseSub = 'allcourses'
    switchTab('courses')
  })
  // 全部签到记录：复制为文本
  $('#btn-copy-history')?.addEventListener('click', async () => {
    const text = data
      .getHistory()
      .map(
        (r: any) =>
          `${r.timestamp ? fmtTime(r.timestamp) : ''} ${r.courseName || '签到'} ${r.success ? '成功' : '失败'} ${r.accountName || r.account || ''} ${r.message || ''}`.trim(),
      )
      .join('\n')
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text || '暂无签到记录')
        toast('签到记录已复制')
        return
      }
      throw new Error('clipboard unavailable')
    } catch {
      toast('复制失败：请长按记录手动复制')
    }
  })
}

function bindModal(): void {
  const root = byId('modal-layer')
  if (!root || !modalState) return
  const m = modalState
  root.querySelectorAll('[data-modal-backdrop]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      if (ev.target === b) closeModal()
    })
  })
  root.querySelectorAll('[data-modal-cancel]').forEach((b) => b.addEventListener('click', () => closeModal()))
  root.querySelectorAll('[data-modal-confirm]').forEach((b) => {
    b.addEventListener('click', () => {
      closeModal()
      void m.onConfirm()
    })
  })
}

// Esc 关闭弹层 / 确认弹窗（模块级监听，不动 boot()）
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return
  if (modalState) {
    closeModal()
    return
  }
  if (sheetState) closeSheet()
})

// —— 渲染：只写壳里的容器，不重建壳 ——
function render(): void {
  // 正在输入时不重绘，避免焦点丢失
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return
  ensureRuntimeLayers()
  renderStatus()
  const m = main()
  const booting = !!fatalError || !engine.getStatus().booted
  if (m) m.classList.toggle('is-booting', booting)
  const layer = byId('bootLayer')
  if (booting) {
    if (layer) layer.innerHTML = fatalError ? renderFatal() : renderBoot()
    bindBootLayer()
    renderSheet()
    return
  }
  if (layer) layer.innerHTML = ''
  renderCheckin()
  renderCourses()
  renderSettings()
  bindPanels()
  renderSheet()
  if (m && m.querySelector('[data-countdown]')) startCountdownTicker()
}

/** 面板内动态内容的绑定（每次重绘后重新绑；旧节点随 innerHTML 一起消失，不会重复） */
function bindPanels(): void {
  // 签到页：安全模式提示
  byId('checkinNotice')?.querySelector('#btn-safe-diag')?.addEventListener('click', () => {
    switchTab('settings')
    byId('group-diag')?.scrollIntoView({ block: 'start' })
  })
  // 扫码台
  const stage = byId('scanStage')
  if (stage) {
    stage.querySelector('#btn-qr-camera')?.addEventListener('click', () => void pickQr(CameraSource.Camera))
    stage.querySelector('#btn-qr-album')?.addEventListener('click', () => void pickQr(CameraSource.Photos))
    stage.querySelector('#btn-qr-close')?.addEventListener('click', () => {
      scanOpen = false
      render()
    })
    stage.querySelectorAll('[data-qr-acc]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const u = (cb as HTMLElement).getAttribute('data-qr-acc')!
        if ((cb as HTMLInputElement).checked) qrSelected.add(u)
        else qrSelected.delete(u)
      })
    })
    stage.querySelector('#btn-qr-confirm')?.addEventListener('click', async () => {
      if (!qrToken) return
      const users = [...qrSelected]
      if (!users.length) {
        toast('请至少选一个账号')
        return
      }
      busy = true
      render()
      try {
        const results = await engine.confirmQrSign(qrToken, users)
        const box = byId('qr-result')
        if (box) {
          box.innerHTML = results
            .map(
              (r) =>
                `<div class="list-item"><div class="t">${esc(r.accountName)} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div><div class="s">${esc(r.message)}</div></div>`,
            )
            .join('')
        }
        if (results.every((r) => r.success)) {
          qrToken = null
          qrAid = ''
          qrEncMasked = ''
        }
      } catch (e: any) {
        toast(`签到失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 课程课表页 + 我的页
  const coursesBox = byId('coursesContainer')
  const settingsBox = byId('settingsContainer')
  const scope = [coursesBox, settingsBox].filter(Boolean) as HTMLElement[]
  const q = (sel: string) => scope.flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(sel)))
  q('.js-goto').forEach((b) => {
    b.addEventListener('click', () => {
      const g = b.getAttribute('data-goto')
      if (g === 'checkin' || g === 'courses' || g === 'settings') switchTab(g)
    })
  })
  q('[data-goto-day]').forEach((b) => {
    b.addEventListener('click', () => {
      let d = new Date().getDay() + 1
      if (d > 5 || d < 1) d = 1
      courseDay = d
      courseSub = 'schedule'
      switchTab('courses')
    })
  })
  q('#btn-refresh-courses').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await engine.refreshCourses()
        toast('课程列表已刷新')
      } catch (e: any) {
        toast(`刷新失败：${e.message}`)
      }
      render()
    })
  })
  q('[data-watch]').forEach((cb) => {
    cb.addEventListener('click', (ev) => ev.stopPropagation())
    cb.addEventListener('change', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const id = (cb as HTMLElement).dataset['watch']!
      const checked = (cb as HTMLInputElement).checked
      const set = new Set(cfg.watchCourses || [])
      if (checked) set.add(id)
      else set.delete(id)
      cfg.watchCourses = [...set]
      engine.saveConfig()
      toast(checked ? '已加入监听' : '已取消监听')
    })
  })
  q('[data-course-detail]').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.getAttribute('data-course-detail')!
      const name = card.querySelector('.course-name')?.textContent || card.querySelector('.tl-name')?.textContent || id
      openSheet({ kind: 'course', courseId: id, courseName: name, edit: false })
    })
  })
  q('[data-preset-edit]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      presetEdit = {
        courseId: b.getAttribute('data-preset-edit')!,
        courseName: b.getAttribute('data-preset-name') || '',
      }
      openSheet({ kind: 'course', courseId: presetEdit.courseId, courseName: presetEdit.courseName, edit: true })
    })
  })
  q('[data-course-day]').forEach((b) => {
    b.addEventListener('click', () => {
      courseDay = Number(b.getAttribute('data-course-day'))
      render()
    })
  })
  // 课表保存 / 自动填充（校验失败就地提示，不重绘，保留已填下拉）
  byId('btn-tt-save')?.addEventListener('click', () => {
    const cur = engine.getTimetableInfo()
    const input: Record<string, (string | null)[]> = {}
    for (const d of WEEKDAYS) input[String(d)] = [...(cur[String(d)] || SLOTS.map(() => null))]
    coursesBox?.querySelectorAll('[data-tt]').forEach((sel) => {
      const [d, s] = (sel as HTMLElement).dataset['tt']!.split(':')
      input[d][Number(s)] = (sel as HTMLSelectElement).value || null
    })
    const r = engine.saveTimetableInput(input)
    if (!r.ok) {
      const err = $('#tt-save-err') as HTMLElement | null
      if (err) {
        err.textContent = r.message || '保存失败'
        err.hidden = false
      } else {
        toast(r.message || '保存失败')
      }
      return
    }
    toast(r.message || '课表已保存')
    render()
  })
  byId('btn-tt-autofill')?.addEventListener('click', () => {
    const courses = engine.getCourses()
    const nameOf = (id: string) => courses.find((c) => String(c.courseId) === id)?.courseName || id
    const r = suggestFromObservations(getObservations(), nameOf)
    const res = engine.saveTimetableInput(r.table)
    toast(`${res.message || ''}（本次填了 ${r.filled} 格）`)
    render()
  })
  // 我的：账号
  byId('btn-open-add-account')?.addEventListener('click', () => openSheet({ kind: 'addAccount' }))
  q('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', () => {
      const u = b.getAttribute('data-del-acc')!
      openConfirm({
        title: '删除账号？',
        msg: `将删除账号 ${u}（含本地保存的登录信息），已产生的签到记录不受影响。`,
        confirmLabel: '删除',
        onConfirm: async () => {
          await engine.removeAccount(u)
          toast('账号已删除')
          render()
        },
      })
    })
  })
  byId('btn-open-locations')?.addEventListener('click', () => openSheet({ kind: 'locations' }))
  // 我的：外观（主题三档）
  q('[data-theme-val]').forEach((b) => {
    b.addEventListener('click', () => {
      applyTheme(b.getAttribute('data-theme-val') as ThemeMode)
      render()
    })
  })
  // 我的：关于（复制版本水印 / 打开开源地址）
  byId('btn-copy-version')?.addEventListener('click', async () => {
    const text = fmtBuildMeta()
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        toast('版本信息已复制')
      } else {
        throw new Error('clipboard unavailable')
      }
    } catch {
      toast('复制失败：请长按版本文字手动复制')
    }
  })
  byId('btn-open-repo')?.addEventListener('click', () => {
    window.open('https://github.com/liixnglinb/Superstar-checkin', '_blank')
  })
  // 我的：设置
  byId('btn-save-settings')?.addEventListener('click', async () => {
    const cfg = engine.getConfig()
    if (!cfg) return
    const sec = parseInt(($('#set-poll') as HTMLInputElement).value, 10)
    if (!Number.isNaN(sec) && sec >= 10) (cfg.listener as any).pollInterval = sec * 1000
    const radiusEl = $('#set-radius') as HTMLInputElement | null
    if (radiusEl) {
      const radius = parseInt(radiusEl.value, 10)
      if (!Number.isNaN(radius)) radiusEl.value = String(engine.setLocationRadius(radius))
    }
    const driftEl = $('#set-drift') as HTMLInputElement | null
    if (driftEl && (cfg.checkin as any)?.antiDetect) (cfg.checkin as any).antiDetect.gpsDrift = driftEl.checked
    engine.saveConfig()
    await engine.setMode(engine.getStatus().mode)
    toast('设置已保存')
    render()
  })
  // 我的：诊断（复制诊断信息；剪贴板不可用时退化为选中原文手动复制）
  byId('btn-copy-diag')?.addEventListener('click', async () => {
    const text = engine.getDiagnosticsText()
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        toast('诊断信息已复制')
        return
      }
      throw new Error('clipboard unavailable')
    } catch {
      const pre = $('#diag-text') as HTMLElement | null
      if (pre) {
        const range = document.createRange()
        range.selectNodeContents(pre)
        const sel = window.getSelection()
        if (sel) {
          sel.removeAllRanges()
          sel.addRange(range)
        }
        toast('已选中诊断原文，长按复制')
      } else {
        toast('复制失败：请展开“查看诊断原文”手动复制')
      }
    }
  })
}

async function pickQr(source: CameraSource): Promise<void> {
  // 点「开始扫描」后、识别完成前，扫码台显示「正在扫描」态
  qrScanning = true
  render()
  try {
    const photo = await Camera.getPhoto({
      quality: 85,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source,
    })
    if (!photo.base64String) {
      qrScanning = false
      toast('未拿到图片')
      render()
      return
    }
    const bin = atob(photo.base64String)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    qrImageUrl = `data:image/${photo.format || 'jpeg'};base64,${photo.base64String}`
    const prev = await engine.decodeQrImage(bytes.buffer)
    qrToken = prev.token
    qrAid = prev.aid || ''
    qrEncMasked = prev.encMasked
    const cfg = engine.getConfig()
    qrSelected = new Set((cfg?.accounts || []).map((a) => a.username))
    qrScanning = false
    render()
  } catch (e: any) {
    qrScanning = false
    if (String(e?.message || '').includes('cancel')) {
      render()
      return
    }
    toast(`识别失败：${e.message}`)
    render()
  }
}

/** 壳层静态按钮：只绑一次（index.html 里的按钮不会被重绘替换） */
function bindShell(): void {
  bindMobileShellNavigation((next) => {
    tab = next
    render()
  })
  byId('btnScanNow')?.addEventListener('click', () => void scanNow())
  byId('btnModePhoto')?.addEventListener('click', () => openSheet({ kind: 'photo' }))
  byId('btnModeLocation')?.addEventListener('click', () => openSheet({ kind: 'locations' }))
  byId('btnModeNormal')?.addEventListener('click', () => openScan())
  byId('btnQuickQr')?.addEventListener('click', () => openScan())
  byId('btnQuickLocationPreset')?.addEventListener('click', () => openSheet({ kind: 'locations' }))
  byId('btnClearHistory')?.addEventListener('click', () => openSheet({ kind: 'history' }))
  byId('btnAccountQuick')?.addEventListener('click', () => switchTab('settings'))
  document.querySelectorAll<HTMLButtonElement>('.segmented-control .seg-btn').forEach((seg) => {
    seg.addEventListener('click', () => {
      setCourseSub(seg.dataset['subtab'] === 'allcourses' ? 'allcourses' : 'schedule')
    })
  })
}

async function boot(): Promise<void> {
  const bootStartedAt = Date.now()

  // —— D1：看门狗与错误兜底是 boot() 的第一行，在任何 await 之前 ——
  window.addEventListener('error', (ev) => {
    if (engine.getStatus().booted) return
    fatalError = `启动异常：${ev.message || '未知错误'}`
    render()
  })
  window.addEventListener('unhandledrejection', (ev) => {
    if (engine.getStatus().booted) return
    fatalError = `启动异常：${String((ev as any).reason?.message || (ev as any).reason || '未知错误')}`
    render()
  })
  // 8 秒看门狗：只打横幅、不打断（启动慢≠启动死）
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      slowBoot = true
      try {
        engine.recordDiag('watchdog-slow', '8s 未完成本地初始化')
      } catch {
        /* ignore */
      }
      render()
    }
  }, 8000)
  // 30 秒看门狗：判定卡住——记一次 stuck 死亡，显示错误卡 + 两个按钮
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      try {
        recordStuckDeath(localStorage, Date.now())
      } catch {
        /* ignore */
      }
      try {
        engine.recordDiag('watchdog-fatal', '30s 未完成本地初始化')
      } catch {
        /* ignore */
      }
      fatalError = '启动超时（30 秒）：本地初始化没有完成。请点“重试启动”，或进“安全模式”清理可疑缓存再试（旧数据会先备份，不删除账号）。'
      render()
    }
  }, 30000)
  // 启动中心跳：每 30 秒刷新一次，慢但活着的启动不被误判成卡住死亡
  const hbTimer = setInterval(() => {
    try {
      heartbeat(localStorage, Date.now())
    } catch {
      /* ignore */
    }
  }, 30000)

  // BootGuard：启动开始先记一条 starting；连续 2 次死在 starting，
  // 本次自动进安全模式（清可疑缓存、重置检测方式），而不是无限重试黑屏
  let guard: { safeMode: boolean; deaths: number }
  try {
    guard = beginBoot(localStorage, bootStartedAt)
  } catch {
    guard = { safeMode: false, deaths: 0 }
  }
  // 错误卡上的“进入安全模式”按钮：强制本次安全模式（下次启动恢复正常判断）
  let forceSafe = false
  try {
    forceSafe = localStorage.getItem('bootguard-force-safe') === '1'
    if (forceSafe) localStorage.removeItem('bootguard-force-safe')
  } catch {
    forceSafe = false
  }
  if (guard.safeMode || forceSafe) {
    safeMode = true
    // 清可疑缓存：WebView 会话存储 + Cache API + 检测方式重置回混合；
    // localStorage 只清杂项，保留 BootGuard 记录和启动诊断日志。
    // 账号与 config.yaml 不动——那是用户数据，绝不能因为启动失败就删掉。
    // 旧 fs 快照改名备份（mobile-fs-v1.bak.<时间戳>），本次用默认配置冷启动。
    try {
      const keep = new Set([BOOT_KEY, engine.DIAG_KEY])
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k) keys.push(k)
      }
      for (const k of keys) if (!keep.has(k)) localStorage.removeItem(k)
    } catch {
      /* 存储不可用就跳过 */
    }
    try {
      sessionStorage.clear()
    } catch {
      /* ignore */
    }
    try {
      await engine.withTimeout(
        (async () => {
          if (typeof caches !== 'undefined') {
            const keys = await caches.keys()
            await Promise.all(keys.map((k) => caches.delete(k)))
          }
        })(),
        5000,
        '清理缓存',
      )
    } catch {
      /* ignore */
    }
    try {
      fsBackupKey = await engine.withTimeout(backupFsSnapshot(), 5000, '备份旧快照')
    } catch {
      fsBackupKey = null
    }
    try {
      await engine.withTimeout(Preferences.remove({ key: engine.MODE_KEY }), 5000, '重置检测方式')
    } catch {
      /* ignore */
    }
    try {
      engine.recordDiag('safe-mode', `force=${forceSafe} fsBackup=${fsBackupKey || 'none'}`)
    } catch {
      /* ignore */
    }
  }
  bindShell()
  engine.onEngineChange(() => render())
  // 构建信息后台读，不阻塞启动（版本水印用）
  void loadBuildMeta()
  // 先渲染启动进度，再后台启动引擎
  render()
  try {
    await engine.bootEngine({ autoStartListeners: !safeMode })
  } catch (e: any) {
    fatalError = e.message || '启动失败'
  }
  // D3：booted 判定点 = 本地段完成 + 首次 render() 成功；markRunning 同步提前
  if (!fatalError && engine.getStatus().booted) {
    try {
      render()
      try {
        markRunning(localStorage, Date.now())
      } catch {
        /* ignore */
      }
      try {
        engine.recordDiag('first-render', `${Date.now() - bootStartedAt}ms`)
      } catch {
        /* ignore */
      }
    } catch (e: any) {
      fatalError = `首屏渲染失败：${e.message || '未知错误'}，请点“重试启动”。`
      render()
    }
  }
  clearInterval(hbTimer)
  // 核心状态最短保持 1500ms，防启动闪烁
  const wait = remainingHold(bootStartedAt, Date.now())
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  render()
}

let started = false
function start(): void {
  if (started) return
  started = true
  ensureRuntimeLayers()
  import('./engine')
    .then((module) => {
      engine = module
      data = demoVariant ? makeDemoEngine(demoVariant) : engine
      return boot()
    })
    .catch((e: any) => {
      // 引擎包加载失败（历史黑屏根因）：也要给一张可读的错误卡，不留白屏
      fatalError = `启动异常：${e?.message || '未知错误'}`
      const m = main()
      if (m) m.classList.add('is-booting')
      const layer = byId('bootLayer')
      if (layer) layer.innerHTML = renderFatal()
      bindBootLayer()
    })
}

// 入口：始终注册 DOMContentLoaded（浏览器沙箱回归测试依赖这个监听器存在）；
// 脚本是 module（deferred）时 readyState 可能已是 interactive，再直接起一次，start 幂等。
document.addEventListener('DOMContentLoaded', start)
if (document.readyState && document.readyState !== 'loading') start()
