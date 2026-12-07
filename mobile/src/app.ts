/**
 * 移动端 UI 入口（4 个 Tab：签到 / 课程 / 扫码 / 我的）。
 *
 * 设计：FlClash 式深色卡片首页 + 底部 Tab；启动不再是死板的“启动中”——
 * 首屏先出骨架屏，引擎在后台分步初始化并显示真实进度（加载本地数据 →
 * 检查登录 → 拉课程 → 起监听），哪步失败只标错、不黑屏。
 *
 * 2026-12-06 教训：app.js 曾在浏览器加载阶段就崩掉（im-listener 顶层
 * 引用裸 `global`、util 包顶层读 `process.env`），导致首页永远黑屏只剩
 * “启动中…”。本文件加了 window.onerror 兜底：任何启动期异常都会变成
 * 一张可读的错误卡 + 重试按钮，不再无声黑屏。回归测试见
 * tests/mobile-web-boot.test.js。
 *
 * beta.4（黑屏修复 D1–D5）：看门狗与错误兜底移到 boot() 第一行；8 秒
 * 只打横幅、30 秒才判卡住（记一次 stuck 死亡，错误卡给“重试启动 /
 * 进入安全模式”两个按钮）；markRunning 提前到本地段完成 + 首次 render()
 * 成功；安全模式清理时旧快照改名备份不删除；「我的」页加版本水印与
 * 诊断信息复制入口。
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
import { mountWorkspace } from './chat/mount'
import { tauri } from './chat/platform'
import { CHAT_STORAGE_KEY } from './chat/store'
import 'katex/dist/katex.min.css'
import './chat/styles.css'
import {
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
  suggestFromObservations,
} from '../../src/providers/timetable'
import { getObservations } from '../../src/providers/signin-window'

type Tab = 'sign' | 'courses' | 'qr' | 'mine'

/** 版本号唯一来源见 mobile/src/version.ts（build-meta.json / Android versionName 也读它） */

const VIA_LABEL: Record<string, string> = {
  im: 'IM 推送',
  poll: '轮询',
  timetable: '课表触发',
  manual: '手动扫描',
}

let tab: Tab = 'sign'
let qrToken: string | null = null
/** 扫码进行中（点「开始扫描」后、识别完成前）：扫码页据此区分「相机未开启」与「正在扫描」 */
let qrScanning = false
let qrAid = ''
let qrEncMasked = ''
let qrImageUrl = ''
let qrSelected = new Set<string>()
let busy = false
/** 启动期致命错误（JS 加载异常 / 本地初始化失败 / 启动超时）：有值时首页只显示错误卡 */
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
// 重设计新增：今日无课（日历）、加载失败（断线）、课程图标、扫码框、定位针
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
/** 课程页当前选中的星期（1=周一…5=周五，默认今天， weekend 退到周一） */
let courseDay: number = (() => {
  const d = new Date().getDay()
  return d >= 1 && d <= 5 ? d : 1
})()

// —— 主题（重设计新增；浅色主题是设计工作，见 DESIGN-SPEC §3/§6.4） ——
type ThemeMode = 'dark' | 'light' | 'system'
let themeMode: ThemeMode = (() => {
  try {
    const v = localStorage.getItem('voyra-theme')
    return v === 'light' || v === 'system' ? v : 'dark'
  } catch {
    return 'dark'
  }
})()
function resolveTheme(m: ThemeMode): 'dark' | 'light' {
  if (m === 'light') return 'light'
  if (m === 'system') {
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
    } catch {
      return 'dark'
    }
  }
  return 'dark'
}
function applyTheme(): void {
  const d = resolveTheme(themeMode)
  try {
    document.documentElement.setAttribute('data-theme', d)
  } catch {
    /* 浏览器沙箱/旧 WebView：documentElement 不可用时跳过，仍用默认深色 */
  }
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', d)
  try {
    localStorage.setItem('voyra-theme', themeMode)
  } catch {
    /* 存储不可用：本次会话内仍生效 */
  }
}
applyTheme()
try {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (themeMode === 'system') applyTheme()
  })
} catch {
  /* 旧 WebView：无监听，跟随系统只在下次启动时生效 */
}

// —— 首页倒计时：每秒只改 [data-countdown] 的文字，不触发整页重绘 ——
// 懒启动：只在首页真正渲染出倒计时元素时才起定时器（render() 里调）。
// 不能放模块顶层——浏览器沙箱加载测试会因为这个定时器导致测试进程退不出。
// 文案带单位（「约 26 分钟后开始」），不只给冷冰冰的 mm:ss。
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

// —— 课程配色：8 色循环，按 courseId 哈希（与 styles.css --course-0..7 等值） ——
const COURSE_COLORS = ['#2e7d64', '#426987', '#8a6d3b', '#7c5cbf', '#b4455a', '#3e7cb1', '#c2691e', '#5b8c5a']
function courseColor(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

// —— 演示数据（Web 预览专用）：?demo=full / empty / fail / noclass ——
// 只在 URL 带 demo 参数时生效（Capacitor 包内无 query，默认关闭）；
// 只覆盖“读数据”的渲染入口（data.*），真实引擎与绑定逻辑一律不动。
// 演示内容在界面上标「演示数据」，不得用于真实签到。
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
  // 当天无课（noclass）：今天没有课，自然也没有今日签到记录与最近发现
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
const page = () => $('#page') as HTMLElement

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function toast(msg: string): void {
  const el = $('#toast') as HTMLElement
  el.textContent = msg
  el.hidden = false
  setTimeout(() => {
    el.hidden = true
  }, 2600)
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** 启动期降级提示横幅（超时/失败但继续启动时留下的说明，首页和「我的」页都展示） */
function renderBootWarnings(): string {
  const warnings = data.getBootWarnings()
  if (!warnings.length) return ''
  return warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join('')
}

/** 读打包时注入的构建信息（build-meta.json，供「我的」页版本水印用）。读不到就用默认版本，不阻塞。 */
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

// —— 状态栏 ——
// 启动完成前读真实引擎（演示数据只在启动完成后接管渲染），启动完成后读 data。
function renderStatus(): void {
  const st = engine.getStatus().booted ? data.getStatus() : engine.getStatus()
  const dot = $('#status-dot')
  const text = $('#status-text')
  // 未添加账号：页头只留页面标题，状态行隐藏（状态与引导由首页卡片承担，不在页头重复）
  const sub = document.querySelector('.appbar-sub') as HTMLElement | null
  if (sub) sub.style.display = st.booted && st.accounts === 0 ? 'none' : ''
  if (!st.booted) {
    const prog = engine.getBootProgress()
    const active = prog.steps.find((s) => s.state === 'active')
    const failed = prog.steps.find((s) => s.state === 'error')
    dot.className = 'dot ' + (failed ? 'dot-warn' : 'dot-off')
    text.textContent = failed
      ? `启动遇到问题：${failed.label}`
      : active
        ? `正在${active.label}…`
        : '正在准备…'
    return
  }
  // 没账号时不显示全零统计（0 个账号 / 0 门课），只说状态
  if (st.accounts === 0) {
    text.textContent = '尚未添加账号'
    dot.className = 'dot dot-warn'
    return
  }
  // 状态行：只显示账号/课程事实；IM/轮询等技术状态归入「我的」→ 诊断，不在页眉展示
  // （模式切换 UI 已按 Kai 精简决定删除，检测 IM-only；模式名与连接细节不再是用户需要看到的东西）
  text.textContent = `${st.accounts} 个账号 · ${st.courses} 门课`
  dot.className = 'dot dot-on'
}

// —— 启动期骨架 + 进度 ——
function renderBoot(): string {
  const prog = engine.getBootProgress()
  const icon: Record<string, string> = { done: '✓', error: '!', active: '', pending: '' }
  return `
  ${slowBoot ? `<div class="warn-box"><b>启动缓慢，仍在尝试…</b>（已超过 8 秒）本地数据好了就能用；如果一直卡在这里，点下面「重试启动」，或等 30 秒看门狗给结论。</div>` : ''}
  ${renderBootWarnings()}
  <div class="card">
    <h3>正在启动</h3>
    ${prog.steps.map((s) => `
      <div class="boot-step ${s.state}">
        <div class="boot-ico">${icon[s.state] || ''}</div>
        <div><div>${esc(s.label)}</div>${s.detail ? `<div class="d">${esc(s.detail)}</div>` : ''}</div>
      </div>`).join('')}
    ${prog.error ? `<div class="danger-box" style="margin-top:12px">${esc(prog.error)}</div>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>` : ''}
    <div class="note-card">本地数据好了就能用；登录检查、拉课程、起监听在后台继续，哪步失败会在这里标出来，不用干等。</div>
  </div>
  <div class="skel-hero"><div class="skel skel-hero-title"></div><div class="skel skel-hero-sub"></div><div class="skel-hero-chips"><span class="skel skel-chip"></span><span class="skel skel-chip"></span><span class="skel skel-chip"></span></div></div>
  <div class="skel skel-btn"></div>
  <div class="card"><div class="skel skel-title"></div><div class="skel skel-line"></div><div class="skel skel-line" style="width:70%"></div></div>
  <div class="card"><div class="skel skel-title"></div><div class="skel skel-line"></div><div class="skel skel-line" style="width:85%"></div></div>
  <div class="skel skel-line page-foot" style="width:45%"></div>`
}

function renderFatal(): string {
  return `
  <div class="card">
    <h3>启动失败</h3>
    <div class="empty" style="padding:12px 16px 4px">${ICON_EMPTY_OFFLINE}</div>
    <div class="danger-box">${esc(fatalError || '未知错误')}</div>
    <div class="note-card">这不是“一直启动中”：App 明确知道自己卡住了。常见原因：系统 WebView 太旧、存储被清理后首次初始化异常。点下面重试，或进安全模式（清理可疑缓存、旧数据会先备份，不删除账号）。</div>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>
    <button class="btn btn-ghost btn-block" id="btn-boot-safe">进入安全模式</button>
  </div>`
}

// —— 首页空状态（四态分开，文案与下一步不混用） ——
// 未配置：没账号；未导入：有账号没课程；加载失败：拉课程报错；当天无课：今天没排课。
function homeEmptyState(st: any): string {
  if (st.accounts === 0) {
    // 未添加账号：时间轴只用一句话说明用途，不重复引导、不放第二个按钮
    return `<div class="tl-note">添加账号并填好课表后，这里会显示今天的课。</div>`
  }
  const courses = data.getCourses()
  if (courses.length === 0 && st.lastScanError) {
    return `<div class="empty">${ICON_EMPTY_OFFLINE}<div class="t">加载失败</div><div class="s">${esc(st.lastScanError)}<br/>检查网络后重试，或去学习通 App 里手动签到。</div><button class="btn btn-primary btn-block" id="btn-refresh-courses">重试</button></div>`
  }
  if (courses.length === 0) {
    return `<div class="empty">${ICON_EMPTY_COURSES}<div class="t">课表未导入</div><div class="s">账号已添加，但还没有课程。先刷新课程列表，再去「课程」页填课表。</div><button class="btn btn-primary btn-block" id="btn-refresh-courses">刷新课程列表</button><button class="btn btn-ghost btn-block js-goto" data-goto="courses">去「课程」页填课表</button></div>`
  }
  return `<div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">今天没课</div><div class="s">好好休息，明天见。</div><button class="btn btn-ghost btn-block" data-goto-day="tomorrow">看看明天的课</button></div>`
}

// —— 签到页（首页） ——
// 新方向（v3.15.3，Kai 2026-12-07）：首页只回答三件事：下一节课是什么、
// 什么时候开始（带单位倒计时）、去哪里签到（打开官方学习通 App）。
// 应用里不做自动签到流程；监听/轮询等技术状态与运行日志归入「我的」→ 诊断。
// 底层引擎与绑定逻辑不动。
function renderSign(): string {
  const st = data.getStatus()
  const history = data.getHistory().slice(0, 10)
  const ttStatus = data.getTimetableStatusInfo()
  // —— 今日时间轴：课表 + 课程 + 今日已记录（提前算：Hero 倒计时与 chip 都要用） ——
  const now = new Date()
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const wd = now.getDay()
  const tt = data.getTimetableInfo()
  const courses = data.getCourses()
  const byId = new Map<string, any>(courses.map((c: any) => [String(c.courseId), c]))
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const recordedToday = new Set(
    data
      .getHistory()
      .filter((h) => h.success && h.courseName && h.timestamp && h.timestamp >= dayStart)
      .map((h) => h.courseName as string),
  )
  const today = (tt[String(wd)] || []) as (string | null)[]
  const todayItems = SLOTS.map((s, i) => {
    const cid = today[i]
    if (!cid) return null
    return { slot: s, courseId: String(cid), course: byId.get(String(cid)) }
  }).filter((x): x is NonNullable<typeof x> => !!x)
  const next = todayItems.find((it) => it.slot.startMin > nowMin)
  const nextTarget = next ? dayStart + next.slot.startMin * 60000 : 0
  // 下一节课的起止时间与教室：优先用该课预设位置的地址文字（如“教学楼A-302”），没有则用教师名
  const nextRoom = next ? data.getCourseLocation(next.courseId)?.address || '' : ''
  const nextMeta = next
    ? `${next.slot.startText}–${next.slot.endText}${nextRoom ? ` · ${nextRoom}` : next.course?.teacherName ? ` · ${next.course.teacherName}` : ''}`
    : ''
  // Hero 优先显示下一节课（课名 + 起止时间 + 教室），不再显示监听运行状态
  const heroState =
    st.accounts === 0
      ? { cls: 'off', bar: 'var(--hero-bar-off)', title: '还没添加账号', sub: '添加账号后可导入课表。' }
      : next
        ? { cls: '', bar: 'var(--ok)', title: next.course?.courseName || next.courseId, sub: nextMeta }
        : todayItems.length
          ? { cls: 'off', bar: 'var(--hero-bar-off)', title: '今天的课都上完了', sub: '好好休息，明天见。' }
          : { cls: 'off', bar: 'var(--hero-bar-off)', title: '今天没课', sub: '好好休息，明天见。' }
  // 一个场景只给一个主按钮：没账号 → 去加账号；有待处理二维码 → 去扫码；
  // 其余 → 打开官方学习通 App（签到在官方客户端完成，本应用不做自动签到流程）
  // 打开方式是纯链接（chaoxing://），不新增绑定逻辑；未安装时页内另给官方下载页入口
  const heroAction =
    st.accounts === 0
      ? `<button class="btn btn-primary btn-hero" id="btn-hero-action" data-goto="mine">去添加账号</button>`
      : st.hasPendingQr
        ? `<button class="btn btn-primary btn-hero" id="btn-hero-action" data-goto="qr">去处理待签二维码</button>`
        : `<a class="btn btn-primary btn-hero" id="btn-open-chaoxing" href="chaoxing://">打开学习通去签到</a>`
  return `
  ${safeMode ? `<button class="safe-strip" id="btn-safe-diag"><span><b>安全模式</b> · 监听未自动启动</span><span class="safe-link">查看详情${ICON_CHEV_16}</span></button>` : ''}
  ${renderBootWarnings()}
  ${st.hasPendingQr ? `<div class="warn-box"><b>有二维码签到待处理</b>，请到「扫码」页拍照。</div>` : ''}
  <div class="hero" style="--hero-bar:${heroState.bar}">
    <div class="hero-state"><span class="hero-dot ${heroState.cls}"></span><span class="hero-title">${esc(heroState.title)}</span></div>
    <div class="hero-sub">${esc(heroState.sub)}</div>
    ${next ? `<div class="hero-count"><span data-countdown="${nextTarget}">${fmtCountdown(nextTarget - Date.now())}</span></div>` : ''}
    ${st.accounts > 0 ? `<div class="chips">
      ${demoVariant ? `<span class="chip chip-demo">演示数据</span>` : ''}
      <span class="chip">${st.accounts} 个账号</span>
      <span class="chip">${st.courses} 门课</span>
      <span class="chip">已记录 ${recordedToday.size} 门</span>
    </div>` : ''}
  </div>
  ${heroAction}
  ${st.accounts > 0 && !st.hasPendingQr ? `<div class="note-card">签到在官方学习通 App 里完成；未安装学习通？<a href="https://app.chaoxing.com" target="_blank" rel="noopener">去下载</a></div>` : ''}
  <div class="card">
    <h3>今日时间轴</h3>
    ${st.accounts > 0 && !ttStatus.complete && todayItems.length ? `<div class="info-box">课表还没填满（${ttStatus.filled}/${ttStatus.total} 格）：时间轴只显示已填的课，去「课程」页补全课表。</div>` : ''}
    ${todayItems.length
      ? `<div class="tl">${todayItems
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
              <div class="tl-time">${it.slot.startText}<br/><span style="color:var(--ink-tertiary);font-weight:400;font-size:12px">${it.slot.endText}</span></div>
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
      : homeEmptyState(st)}
    ${st.accounts > 0 || st.lastScanAt || st.lastScanError ? `<div class="card-foot">上次扫描：${st.lastScanAt ? fmtTime(st.lastScanAt) : '—'}${st.lastScanError ? ` · 扫描异常：${esc(st.lastScanError)}` : ''}</div>` : ''}
  </div>
  <div class="card">
    <h3>签到记录</h3>
    <div class="note" style="margin:-4px 0 10px">本地记录，仅供参考；官方结果以学习通 App 为准。</div>
    ${history.length
      ? history
          .map(
            (r) => `
      <div class="list-item">
        <div class="t">${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>
        <div class="s">${esc(r.accountName || r.account)} · ${esc(r.message || '')} · ${r.timestamp ? fmtTime(r.timestamp) : ''}</div>
      </div>`,
          )
          .join('')
      : `<div class="empty">${ICON_EMPTY_HISTORY}<div class="t">暂无签到记录</div><div class="s">有签到被发现并处理后，这里会显示结果。${st.accounts > 0 ? '<br/>签到请在官方学习通 App 里完成。' : ''}</div></div>`}
  </div>`
}

// —— 课程页 ——
// 重设计：按天分组的课程卡（色条 + 图标 + 时间/位置/状态），点卡片开详情弹层；
// 预设位置编辑表单搬进弹层，卡片只留「设置位置」入口。监听开关改成 iOS 尺寸开关。
// 课表编辑也在这里，按天编辑（「我的」页的 5 天网格已搬走，手机上没法填）。
function renderCourses(): string {
  const courses = data.getCourses()
  const cfg = data.getConfig()
  const windows = data.getWindowSummaryInfo()
  const tt = data.getTimetableInfo()
  const ttStatus = data.getTimetableStatusInfo()
  const st = data.getStatus()
  const watch = new Set(cfg?.watchCourses || [])
  const dayIds = ((tt[String(courseDay)] || []) as (string | null)[]).filter(Boolean) as string[]
  const inTimetable = new Set<string>()
  for (const d of WEEKDAYS) {
    for (const id of (tt[String(d)] || []) as (string | null)[]) if (id) inTimetable.add(String(id))
  }
  const dayCourses = dayIds
    .map((id) => courses.find((c) => String(c.courseId) === String(id)))
    .filter((c): c is NonNullable<typeof c> => !!c)
  const unassigned = courses.filter((c) => !inTimetable.has(String(c.courseId)))
  // 日期标题：选中这天是本周的哪一天，「今天」标在标题旁，不塞进星期按钮里
  const todayWd = new Date().getDay()
  const monday = new Date()
  monday.setDate(monday.getDate() - ((todayWd + 6) % 7))
  const dayDate = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + (courseDay - 1))
  const dateLabel = `${dayDate.getMonth() + 1}月${dayDate.getDate()}日 ${WEEKDAY_NAMES[courseDay]}${courseDay === todayWd ? ' · 今天' : ''}`
  const card = (c: (typeof courses)[number], slotIdx: number) => {
    const w = (windows as any)[String(c.courseId)]
    const preset = data.getCourseLocation(c.courseId)
    const timeText = slotIdx >= 0 ? `${SLOTS[slotIdx].startText}–${SLOTS[slotIdx].endText}` : w?.text || '时间未知'
    const watched = watch.size === 0 || watch.has(c.courseId)
    return `
    <div class="course-card" data-course-detail="${esc(c.courseId)}" style="--course-c:${courseColor(String(c.courseId))}">
      <div class="course-head">
        <div class="course-ico">${ICON_BOOK_24}</div>
        <div class="course-body">
          <div class="course-name">${esc(c.courseName)}</div>
          <div class="course-sub">${esc(c.teacherName || '')} · ${esc(timeText)}${c.isRetired ? ' · 已结课' : ''}</div>
        </div>
        <input type="checkbox" data-watch="${esc(c.courseId)}" ${watched ? 'checked' : ''} aria-label="监听${esc(c.courseName)}" />
      </div>
      <div class="course-foot">
        <span class="loc">${ICON_PIN} ${preset ? esc(preset.address || '已设预设位置') : '未设置预设位置'}</span>
        <button class="btn btn-ghost" data-preset-edit="${esc(c.courseId)}" data-preset-name="${esc(c.courseName)}">${preset ? '更换位置' : '设置位置'}</button>
      </div>
    </div>`
  }
  // 课程页空状态（与首页四态同一口径）
  const coursesEmpty =
    st.accounts === 0
      ? `<div class="card"><div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">还没添加账号</div><div class="s">添加账号后，点「刷新课程列表」拉取课程，再到下方填课表。</div><button class="btn btn-primary btn-block js-goto" data-goto="mine">去添加账号</button></div></div>`
      : courses.length === 0 && st.lastScanError
        ? `<div class="card"><div class="empty">${ICON_EMPTY_OFFLINE}<div class="t">加载失败</div><div class="s">${esc(st.lastScanError)}<br/>检查网络后重试。</div><button class="btn btn-primary btn-block" id="btn-refresh-courses">重试</button></div></div>`
        : courses.length === 0
          ? `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">课表未导入</div><div class="s">点「刷新课程列表」拉取课程；拉到课程后，在下方按天填课表。</div><button class="btn btn-primary btn-block" id="btn-refresh-courses">刷新课程列表</button></div></div>`
          : `<div class="empty">${ICON_EMPTY_CALENDAR}<div class="t">${WEEKDAY_NAMES[courseDay]}没排课</div><div class="s">课表里这天没有安排；在下方按天编辑，给这天排课。</div><button class="btn btn-ghost btn-block" data-goto-day="tomorrow">看看明天的课</button></div>`
  // 按天编辑课表：只改选中这天的 8 节课，其他几天不动（保存时从现有一份课表出发，只覆盖这天）
  const editor =
    courses.length > 0
      ? `
  <div class="group-title">编辑课表 · ${WEEKDAY_NAMES[courseDay]}</div>
  <div class="group">
    <div style="padding:12px 16px 16px">
      <p class="note" style="margin-top:0">按天编辑：只改${WEEKDAY_NAMES[courseDay]}的 8 节课，其他几天不动。已填 ${ttStatus.filled}/${ttStatus.total} 格；未填满的课表不会保存（填一半比没填更危险）。</p>
      ${SLOTS.map((s) => {
        const cur = (tt[String(courseDay)] || [])[s.index] || ''
        return `<div class="tt-day-row"><div class="tt-day-slot">${s.label}<br/>${s.startText}–${s.endText}</div><select data-tt="${courseDay}:${s.index}">
          <option value="">—</option>
          ${courses.map((c) => `<option value="${esc(c.courseId)}" ${String(cur) === String(c.courseId) ? 'selected' : ''}>${esc(c.courseName)}</option>`).join('')}
        </select></div>`
      }).join('')}
      <button class="btn btn-ghost btn-block" id="btn-tt-save">保存课表</button>
      <div class="form-err" id="tt-save-err" role="alert" hidden></div>
      <button class="btn btn-ghost btn-block" id="btn-tt-autofill">按签到观测自动填充剩余空格</button>
    </div>
  </div>`
      : ''
  return `
  <div class="courses-date">${esc(dateLabel)}</div>
  <div class="week-chips">
    ${WEEKDAYS.map((d) => `<button class="wchip ${courseDay === d ? 'on' : ''}" data-course-day="${d}">${WEEKDAY_NAMES[d]}</button>`).join('')}
  </div>
  ${demoVariant ? `<div class="note-card">演示数据：以下课程与课表为演示内容，非真实账号数据。</div>` : ''}
  ${dayCourses.length || unassigned.length ? `<div class="note-card">点卡片看详情、设预设位置；开关 = 是否监听这门课。每门课可以提前设一个预设位置：位置签到时，活动本身没带教师坐标就用这个位置签到（教师发了坐标就用教师的，那个最准）。</div>` : ''}
  ${dayCourses.length
    ? dayCourses
        .map((c) => {
          const slotIdx = (tt[String(courseDay)] as (string | null)[]).findIndex((id) => String(id) === String(c.courseId))
          return card(c, slotIdx)
        })
        .join('')
    : coursesEmpty}
  ${unassigned.length && dayCourses.length ? `<div class="note-card">未排进课表的课（${unassigned.length} 门）：</div>${unassigned.map((c) => card(c, -1)).join('')}` : ''}
  ${editor}
  ${courses.length ? `<button class="btn btn-ghost btn-block page-foot" id="btn-refresh-courses">刷新课程列表</button>` : ''}`
}

// —— 扫码页 ——
// 重设计：240×240 扫码台（四角框 + 扫描线），拍照/相册两个入口，识别后出结果卡。
// 注意：引擎只有拍照解码，没有实时摄像头流——扫码台是取景框视觉，识别仍走拍照。
// 待机分两态：「相机未开启」（默认，扫描线停住）与「正在扫描」（点开始扫描后，识别完成前）。
function renderQr(): string {
  const cfg = data.getConfig()
  const accounts = cfg?.accounts || []
  // 演示模式下扫码页固定展示「正在扫描」态（真实态是相机未开启，见无演示截图）
  const scanning = qrScanning || demoVariant === 'full'
  const frameCls = qrToken ? 'done' : scanning ? 'scanning' : 'idle'
  const status = qrToken
    ? { cls: 'ok', text: '已识别，请确认账号后点「确认签到」' }
    : scanning
      ? { cls: '', text: '正在扫描…请把取景框对准签到码' }
      : { cls: '', text: '相机未开启：点下方「开始扫描」拍照识别' }
  return `
  ${demoVariant ? `<div class="note-card">演示数据：当前扫描状态为演示内容。</div>` : ''}
  <div class="scan-stage">
    <div class="scan-frame ${frameCls}">
      <span class="scan-corner tl"></span><span class="scan-corner tr"></span><span class="scan-corner bl"></span><span class="scan-corner br"></span>
      ${qrImageUrl
        ? `<img class="qr-preview" src="${qrImageUrl}" style="margin:0;width:100%;height:100%;object-fit:cover;border-radius:22px" />`
        : `<div class="scan-center">${ICON_SCAN}<div class="t">${qrToken ? '' : scanning ? '正在扫描…' : '相机未开启'}</div><div class="t2">${scanning ? '正在识别，请稍候' : '点下方开始扫描'}</div></div>${scanning ? '<div class="scan-line"></div>' : ''}`}
    </div>
    <div class="scan-status ${status.cls}">${status.text}</div>
    <button class="btn btn-primary btn-block" id="btn-qr-camera" ${scanning && !qrToken ? 'disabled' : ''}>${scanning && !qrToken ? '正在扫描…' : '开始扫描'}</button>
    <button class="btn btn-ghost btn-block" id="btn-qr-album">从相册选择</button>
  </div>
  ${qrToken ? `
  <div class="card">
    <h3>确认签到</h3>
    <div class="kv"><span>活动编号</span><span>${esc(qrAid || '（码里没有 aid，按待处理签到匹配）')}</span></div>
    <div class="kv"><span>会话密钥</span><span>${esc(qrEncMasked)}</span></div>
    <label>用以下账号签到</label>
    ${accounts.map((a) => `
      <label class="check"><input type="checkbox" data-qr-acc="${esc(a.username)}" ${qrSelected.has(a.username) ? 'checked' : ''} /> ${esc((a as any).name || a.username)}（${esc(a.username)}）</label>`).join('')}
    <button class="btn btn-primary btn-block" id="btn-qr-confirm">确认签到</button>
    <div class="note-card">二维码会话只放内存，10 分钟过期；二维码只用于本次签到，不上传、不保存原图。</div>
  </div>` : ''}
  <div class="note-card page-foot">位置签到、手势签到不在扫码页处理：位置签到由检测到活动后自动处理（活动没带坐标时用该课的预设位置）；手势/拍照签到请在官方学习通 App 里手动完成。考勤操作请以官方学习通 App 为准。</div>
  <div id="qr-result"></div>`
}

// —— 我的页 ——
// 重设计：iOS 风格分组列表（账号 / 提醒与外观 / 常用位置 / 关于与更新 / 诊断）。
// 添加账号表单搬进底部弹层；课表编辑已搬到「课程」页按天编辑，不在这里。
// 提醒/响铃：移动端通知只按系统权限实际发送，配置里的桌面通知/响铃开关移动端未接线——
// 本页只显示配置值、不造假开关（缺的接口见后端缺口清单）。
// 定位绕检相关设置与说明（漂移半径、GPS 漂移、位置签到报送说明）已从界面移除，后端不动。
// 本分支不含应用内检查更新——本页只显示真实状态（版本/渠道/安装方式），新版本请用户到 GitHub Releases 手动下载。
function renderMine(): string {
  const cfg = data.getConfig()
  const st = data.getStatus()
  const logs = data.getLogs().slice(0, 30)
  const accounts = cfg?.accounts || []
  const locs = data.getCommonLocations()
  const first = accounts[0]
  const notifyDesktop = (cfg as any)?.notify?.desktop
  const ring = (cfg as any)?.notify?.ringOnNewSignin
  const updateChannel = (APP_VERSION || '').includes('-') ? '测试版' : '稳定版'
  // 平台决定安装条件文案：同一份 www 同时进 APK 与 IPA，构建期无法区分，只能运行时判定。
  // getPlatform() 在真机返回 'android' / 'ios'，浏览器预览返回 'web'。
  const platform = Capacitor.getPlatform()
  const installNote =
    platform === 'android'
      ? '测试包 · debug 签名，可直接安装；覆盖安装需同一签名'
      : platform === 'ios'
        ? '未签名 IPA：需用 AltStore / Sideloadly 自签安装，免费 Apple ID 证书 7 天过期，到期重签'
        : '浏览器预览：请到 GitHub Releases 下载对应安装包'
  // 安全模式状态行：原因只读已有诊断日志里的 safe-mode 条目（force= 标记手动/自动进入），不新增数据来源
  const safeDiag = safeMode ? data.getDiagnostics().find((e: any) => e.event === 'safe-mode') : null
  const safeReason = safeDiag?.detail?.includes('force=true') ? '手动进入' : safeDiag ? '连续启动失败后自动进入' : ''
  return `
  ${demoVariant ? `<div class="note-card">演示数据：账号与课程为演示内容，非真实账号数据。</div>` : ''}
  ${renderBootWarnings()}
  <div class="card">
    <div class="row">
      <div class="avatar">${first ? esc(((first as any)?.name || first?.username || '?').slice(0, 1)) : ICON_USER_24}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:17px;font-weight:700;line-height:1.4">${first ? esc((first as any).name || first.username) : '尚未添加账号'}</div>
        <div class="note">${first ? `${esc(first.username)}${(first as any).schoolname ? ` · ${esc((first as any).schoolname)}` : ''}` : '添加后自动开始监听签到'}</div>
      </div>
      <span class="pill ${accounts.length ? 'pill-ok' : 'pill-plain'}">${accounts.length} 个账号</span>
    </div>
  </div>
  <div class="group-title">账号</div>
  <div class="group">
    ${accounts.map((a) => `
      <div class="grow">
        <div class="grow-main"><div class="grow-t">${esc((a as any).name || a.username)}</div><div class="grow-s">${esc(a.username)}${(a as any).schoolname ? ` · ${esc((a as any).schoolname)}` : ''}</div></div>
        <button class="btn-danger-text" data-del-acc="${esc(a.username)}">删除</button>
      </div>`).join('') || '<div class="grow"><div class="grow-main"><div class="grow-t">尚未添加账号</div><div class="grow-s">点下方添加第一个账号</div></div></div>'}
    <button class="grow" id="btn-open-add-account"><div class="grow-main"><div class="grow-t" style="color:var(--brand)">添加账号</div></div><span class="chev">${ICON_CHEV_16}</span></button>
  </div>
  <div class="group-title">提醒与外观</div>
  <div class="group">
    <div class="grow">
      <div class="grow-main"><div class="grow-t">提醒通知</div><div class="grow-s">${notifyDesktop === false ? '已关闭（配置）' : '已开启（配置）'} · 移动端按系统通知权限实际发送</div></div>
    </div>
    <div class="grow">
      <div class="grow-main"><div class="grow-t">签到响铃</div><div class="grow-s">${ring ? '已开启（配置）' : '已关闭（配置）'} · 只在桌面端生效，移动端暂未接线</div></div>
    </div>
    <div style="padding:12px 16px 16px">
      <div class="seg-ctl" id="theme-seg">
        <button data-theme-val="dark" class="${themeMode === 'dark' ? 'on' : ''}">深色</button>
        <button data-theme-val="light" class="${themeMode === 'light' ? 'on' : ''}">浅色</button>
        <button data-theme-val="system" class="${themeMode === 'system' ? 'on' : ''}">跟随系统</button>
      </div>
      <div style="font-size:12px;color:var(--ink-tertiary);line-height:1.6;margin-top:8px">提醒开关与响铃的移动端接线需要后端接口，本版本只显示配置值、不造假开关。</div>
    </div>
  </div>
  <div class="group-title">常用位置</div>
  <div class="group">
    ${locs.map((l) => `
      <div class="grow">
        <div class="grow-main"><div class="grow-t">${esc(l.name)}</div><div class="grow-s">${esc(l.address || '')} · ${l.lat}, ${l.lon}</div></div>
        <button class="btn-danger-text" data-del-loc="${esc(l.id)}">删除</button>
      </div>`).join('') || '<div class="grow"><div class="grow-main"><div class="grow-t">暂无常用位置</div><div class="grow-s">位置签到优先用常用位置兜底</div></div></div>'}
    <div style="padding:12px 16px 16px">
      <label>名称</label><input id="loc-name" placeholder="如：教学楼 A101" />
      <label>地址</label><input id="loc-addr" placeholder="地址（可空）" />
      <div class="row">
        <div style="flex:1"><label>纬度</label><input id="loc-lat" placeholder="lat" inputmode="decimal" /></div>
        <div style="flex:1"><label>经度</label><input id="loc-lon" placeholder="lon" inputmode="decimal" /></div>
      </div>
      <button class="btn btn-ghost btn-block" id="btn-loc-gps">用本机 GPS 填充经纬度</button>
      <button class="btn btn-primary btn-block" id="btn-add-loc">添加常用位置</button>
      <div class="form-err" id="loc-add-err" role="alert" hidden></div>
    </div>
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
      <button class="btn btn-ghost btn-block" id="btn-save-settings">保存设置（重启监听生效）</button>
    </div>
    <div class="grow">
      <div class="grow-main"><div class="grow-t">诊断信息</div><div class="grow-s">${data.getDiagnostics().length} 条 · 启动排查用，不含账号密码</div></div>
      <button class="btn-text" id="btn-copy-diag">复制诊断信息</button>
    </div>
    <div style="padding:12px 16px 16px">
      <details><summary style="font-size:14px">查看诊断原文</summary><pre id="diag-text" style="white-space:pre-wrap;word-break:break-all;font-size:12px;margin:10px 0 0">${esc(data.getDiagnosticsText())}</pre></details>
      <details style="margin-top:12px"><summary style="font-size:14px">查看运行日志</summary><div class="log" style="margin-top:10px">${logs.map((l) => `<div><b>${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div></details>
    </div>
  </div>
  <div class="note-card page-foot">学习通自动签到 ${APP_VERSION} · 纯开源，无广告、无会员、无付费墙。签到引擎与桌面版共用同一份代码；检测不到签到时请先确认：账号 Cookie 有效、课程在监听列表。</div>`
}

// —— 底部弹层 / 确认弹窗（重设计新增；弹层在 #page 外，独立于页面重绘） ——
type SheetState =
  | { kind: 'course'; courseId: string; courseName: string; edit: boolean }
  | { kind: 'addAccount' }
type ModalState = { title: string; msg: string; confirmLabel: string; onConfirm: () => void | Promise<void> } | null
let sheetState: SheetState | null = null
let modalState: ModalState = null
let lastSheetKey = ''
let lastModalKey = ''

function sheetKey(s: SheetState | null): string {
  if (!s) return ''
  return s.kind === 'course' ? `course:${s.courseId}:${s.edit ? 'edit' : 'view'}` : 'addAccount'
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
  const root = document.getElementById('sheet-root')
  if (!root) return
  const sKey = sheetKey(sheetState)
  if (sKey !== lastSheetKey) {
    lastSheetKey = sKey
    let layer = document.getElementById('sheet-layer')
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
    let layer = document.getElementById('modal-layer')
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
            <button class="btn btn-ghost" style="flex:1" data-modal-cancel>取消</button>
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
      <div class="note-card">密码经 AES 加密后存 config.yaml，密钥在系统安全存储（Keychain / Keystore）。桌面 DPAPI 密文在手机上读不出来，需重新输入一次密码。</div>
      <div class="sheet-foot"><button class="btn btn-primary btn-block" id="btn-add-acc">添加账号并登录</button></div>
    </div>`
  }
  // 课程详情
  const course = data.getCourses().find((c) => String(c.courseId) === String(s.courseId))
  const preset = data.getCourseLocation(s.courseId)
  const w = (data.getWindowSummaryInfo() as any)[String(s.courseId)]
  const name = course?.courseName || s.courseName || s.courseId
  if (s.edit) {
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">${esc(name)}<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card">预设位置：位置签到时，活动本身没带教师坐标就用这个位置签到（教师发了坐标就用教师的，那个最准）。保存后会替换这门课原有的全部配置坐标。</div>
      <label>从常用位置选</label>
      <select id="preset-loc-select">
        <option value="">手动输入…</option>
        ${data.getCommonLocations().map((l) => `<option value="${esc(l.id)}">${esc(l.name)}（${l.lat}, ${l.lon}）</option>`).join('')}
      </select>
      <div class="row">
        <div style="flex:1"><label>纬度</label><input id="preset-lat" placeholder="lat" inputmode="decimal" value="${preset ? preset.lat : ''}" /></div>
        <div style="flex:1"><label>经度</label><input id="preset-lon" placeholder="lon" inputmode="decimal" value="${preset ? preset.lon : ''}" /></div>
      </div>
      <label>地址文字</label><input id="preset-addr" placeholder="如：XX大学XX教学楼" value="${preset ? esc(preset.address || '') : ''}" />
      <button class="btn btn-ghost btn-block" id="btn-preset-gps">用本机 GPS 填充经纬度</button>
      <div class="form-err" id="preset-save-err" role="alert" hidden></div>
      <div class="sheet-foot">
        <div class="row">
          <button class="btn btn-ghost" style="flex:1" id="btn-preset-cancel">取消</button>
          <button class="btn btn-primary" style="flex:1" id="btn-preset-save">保存预设位置</button>
        </div>
      </div>
    </div>`
  }
  return `
  <div class="sheet-backdrop" data-sheet-backdrop></div>
  <div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-handle"></div>
    <div class="sheet-title"><span style="display:inline-block;width:4px;height:20px;border-radius:2px;background:${courseColor(s.courseId)}"></span>${esc(name)}<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
    ${demoVariant ? `<div class="note-card">演示数据：本课程为演示内容。</div>` : ''}
    <div class="kv"><span>教师</span><span>${esc(course?.teacherName || '—')}</span></div>
    <div class="kv"><span>课程编号</span><span>${esc(course?.courseId || s.courseId)} / ${esc(course?.classId || '')}</span></div>
    <div class="kv"><span>签到观测</span><span>${esc(w?.text || '暂无观测')}</span></div>
    <div class="kv"><span>预设位置</span><span>${preset ? `${esc(preset.address || '已设位置')}（${preset.lat}, ${preset.lon}）` : '未设置'}</span></div>
    <div class="note-card">位置签到时，活动本身没带教师坐标就用预设位置签到；教师发了坐标就用教师的，那个最准。</div>
    <div class="sheet-foot">
      <button class="btn btn-primary btn-block" data-sheet-preset-edit>设置位置</button>
      ${preset ? `<button class="btn btn-danger btn-block" data-sheet-preset-del>删除预设位置</button>` : ''}
    </div>
  </div>`
}

/** 弹层内控件绑定：弹层内容被整段替换时旧监听随旧节点一起消失，不会重复绑定 */
function bindSheet(): void {
  const root = document.getElementById('sheet-layer')
  if (!root) return
  root.querySelectorAll('[data-sheet-backdrop]').forEach((b) => {
    b.addEventListener('click', () => closeSheet())
  })
  root.querySelectorAll('[data-sheet-close]').forEach((b) => {
    b.addEventListener('click', () => closeSheet())
  })
  // 课程详情弹层：去设置位置 / 删除预设位置
  const toEdit = root.querySelector('[data-sheet-preset-edit]')
  if (toEdit) {
    toEdit.addEventListener('click', () => {
      if (sheetState && sheetState.kind === 'course') {
        presetEdit = { courseId: sheetState.courseId, courseName: sheetState.courseName }
        openSheet({ kind: 'course', courseId: sheetState.courseId, courseName: sheetState.courseName, edit: true })
      }
    })
  }
  const delPreset = root.querySelector('[data-sheet-preset-del]')
  if (delPreset) {
    delPreset.addEventListener('click', () => {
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
  }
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
  // 预设位置表单：GPS 填充
  const presetGps = $('#btn-preset-gps')
  if (presetGps) {
    presetGps.addEventListener('click', async () => {
      const pos = await engine.getDevicePosition()
      if (!pos) {
        toast('定位失败：请检查定位权限')
        return
      }
      ;($('#preset-lat') as HTMLInputElement).value = String(pos.lat)
      ;($('#preset-lon') as HTMLInputElement).value = String(pos.lon)
      toast('已填入本机 GPS')
    })
  }
  // 预设位置表单：保存 / 取消
  const presetSave = $('#btn-preset-save')
  if (presetSave) {
    presetSave.addEventListener('click', () => {
      if (!presetEdit) return
      const lat = parseFloat(($('#preset-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#preset-lon') as HTMLInputElement).value)
      const address = ($('#preset-addr') as HTMLInputElement).value.trim()
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        // 校验失败：在保存按钮附近行内说明缺项，弹层不关闭——已填内容原样保留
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
  }
  const presetCancel = $('#btn-preset-cancel')
  if (presetCancel) {
    presetCancel.addEventListener('click', () => {
      closeSheet()
      render()
    })
  }
  // 添加账号（弹层内表单；调的还是同一个 engine.addAccount）
  const addAcc = $('#btn-add-acc')
  if (addAcc) {
    addAcc.addEventListener('click', async () => {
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
  }
}

function bindModal(): void {
  const root = document.getElementById('modal-layer')
  if (!root || !modalState) return
  const m = modalState
  root.querySelectorAll('[data-modal-backdrop]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      if (ev.target === b) closeModal()
    })
  })
  root.querySelectorAll('[data-modal-cancel]').forEach((b) => {
    b.addEventListener('click', () => closeModal())
  })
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

function render(): void {
  // 正在输入时不重绘，避免焦点丢失
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return
  renderStatus()
  // 页眉大标题随页切换（启动中保持应用名）
  const titleEl = $('#appbar-title')
  if (titleEl) {
    titleEl.textContent =
      fatalError || !engine.getStatus().booted
        ? '学习通自动签到'
        : tab === 'sign'
          ? '今天'
          : tab === 'courses'
            ? '课程'
            : tab === 'qr'
              ? '扫码'
              : '我的'
  }
  const el = page()
  if (fatalError) {
    el.innerHTML = renderFatal()
  } else if (!engine.getStatus().booted) {
    el.innerHTML = renderBoot()
  } else {
    el.innerHTML =
      tab === 'sign' ? renderSign() : tab === 'courses' ? renderCourses() : tab === 'qr' ? renderQr() : renderMine()
  }
  bindPage()
  renderSheet()
  // 首页有下一节课倒计时才起每秒刷新
  if (page().querySelector('[data-countdown]')) startCountdownTicker()
}

function bindPage(): void {
  // 启动重试（骨架页 / 错误卡）
  const retryBtn = $('#btn-boot-retry')
  if (retryBtn) retryBtn.addEventListener('click', () => location.reload())
  // 错误卡：进入安全模式（下次启动强制安全模式：清可疑缓存、旧快照先备份）
  const safeBtn = $('#btn-boot-safe')
  if (safeBtn) {
    safeBtn.addEventListener('click', () => {
      try {
        localStorage.setItem('bootguard-force-safe', '1')
      } catch {
        /* 存储不可用：退化成普通重试 */
      }
      location.reload()
    })
  }
  // 我的：复制诊断信息（剪贴板不可用时退化为选中原文手动复制）
  const copyDiagBtn = $('#btn-copy-diag')
  if (copyDiagBtn) {
    copyDiagBtn.addEventListener('click', async () => {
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
  // 首页主按钮：去添加账号 / 去扫码（二选一场景按钮；切页逻辑与底部导航一致）
  const heroAct = $('#btn-hero-action')
  if (heroAct) {
    heroAct.addEventListener('click', () => {
      const g = (heroAct as HTMLElement).dataset['goto']
      if (g === 'mine' || g === 'qr') {
        tab = g as Tab
        document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', (x as HTMLElement).dataset['tab'] === g))
        render()
      }
    })
  }
  // 空状态里的跨页跳转按钮（.js-goto，与首页主按钮 data-goto 语义一致）
  page().querySelectorAll('.js-goto').forEach((b) => {
    b.addEventListener('click', () => {
      const g = (b as HTMLElement).getAttribute('data-goto')
      if (g === 'mine' || g === 'qr' || g === 'courses' || g === 'sign') {
        tab = g as Tab
        document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', (x as HTMLElement).dataset['tab'] === g))
        render()
      }
    })
  })
  // 空状态「看看明天的课」：切到课程页并选中明天（周六/日顺延到周一）
  page().querySelectorAll('[data-goto-day]').forEach((b) => {
    b.addEventListener('click', () => {
      let d = new Date().getDay() + 1
      if (d > 5 || d < 1) d = 1
      courseDay = d
      tab = 'courses'
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', (x as HTMLElement).dataset['tab'] === 'courses'))
      render()
    })
  })
  // 安全模式短提示：点一下去「我的」→ 诊断，看完整说明
  const safeDiag = $('#btn-safe-diag')
  if (safeDiag) {
    safeDiag.addEventListener('click', () => {
      tab = 'mine'
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', (x as HTMLElement).dataset['tab'] === 'mine'))
      render()
      document.getElementById('group-diag')?.scrollIntoView({ block: 'start' })
    })
  }
  // 刷新课程
  page().querySelectorAll('#btn-refresh-courses').forEach((b) => {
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
  // 课程监听开关（卡片里的开关：点开关不打开详情弹层）
  page().querySelectorAll('[data-watch]').forEach((cb) => {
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
  // 课程卡：点卡片开详情弹层
  page().querySelectorAll('[data-course-detail]').forEach((card) => {
    card.addEventListener('click', () => {
      const id = (card as HTMLElement).getAttribute('data-course-detail')!
      const name = card.querySelector('.course-name')?.textContent || card.querySelector('.tl-name')?.textContent || id
      openSheet({ kind: 'course', courseId: id, courseName: name, edit: false })
    })
  })
  // 每课预设位置：打开课程详情弹层（编辑模式）
  page().querySelectorAll('[data-preset-edit]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      presetEdit = {
        courseId: (b as HTMLElement).getAttribute('data-preset-edit')!,
        courseName: (b as HTMLElement).getAttribute('data-preset-name') || '',
      }
      openSheet({ kind: 'course', courseId: presetEdit.courseId, courseName: presetEdit.courseName, edit: true })
    })
  })
  // 课程页：星期切换（预设位置表单已搬进弹层，见 bindSheet）
  page().querySelectorAll('[data-course-day]').forEach((b) => {
    b.addEventListener('click', () => {
      courseDay = Number((b as HTMLElement).getAttribute('data-course-day'))
      render()
    })
  })
  // 扫码
  const camBtn = $('#btn-qr-camera')
  if (camBtn) camBtn.addEventListener('click', () => void pickQr(CameraSource.Camera))
  const albumBtn = $('#btn-qr-album')
  if (albumBtn) albumBtn.addEventListener('click', () => void pickQr(CameraSource.Photos))
  page().querySelectorAll('[data-qr-acc]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const u = (cb as HTMLElement).getAttribute('data-qr-acc')!
      if ((cb as HTMLInputElement).checked) qrSelected.add(u)
      else qrSelected.delete(u)
    })
  })
  const confirmBtn = $('#btn-qr-confirm')
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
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
        const box = $('#qr-result')
        if (box) {
          box.innerHTML = results.map((r) => `<div class="list-item"><div class="t">${esc(r.accountName)} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div><div class="s">${esc(r.message)}</div></div>`).join('')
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
  // 我的：账号（添加表单在底部弹层里，见 bindSheet）
  const openAddAcc = $('#btn-open-add-account')
  if (openAddAcc) openAddAcc.addEventListener('click', () => openSheet({ kind: 'addAccount' }))
  page().querySelectorAll('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', () => {
      const u = (b as HTMLElement).getAttribute('data-del-acc')!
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
  // 我的：常用位置
  const gpsBtn = $('#btn-loc-gps')
  if (gpsBtn) {
    gpsBtn.addEventListener('click', async () => {
      const pos = await engine.getDevicePosition()
      if (!pos) {
        toast('定位失败：请检查定位权限')
        return
      }
      ;($('#loc-lat') as HTMLInputElement).value = String(pos.lat)
      ;($('#loc-lon') as HTMLInputElement).value = String(pos.lon)
      toast('已填入本机 GPS')
    })
  }
  const addLoc = $('#btn-add-loc')
  if (addLoc) {
    addLoc.addEventListener('click', () => {
      const name = ($('#loc-name') as HTMLInputElement).value.trim()
      const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
      const address = ($('#loc-addr') as HTMLInputElement).value.trim()
      if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
        // 校验失败：在按钮附近行内说明缺项，不重绘——已填内容原样保留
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
    })
  }
  page().querySelectorAll('[data-del-loc]').forEach((b) => {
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
        },
      })
    })
  })
  // 我的：课表
  const ttSave = $('#btn-tt-save')
  if (ttSave) {
    ttSave.addEventListener('click', () => {
      const cur = engine.getTimetableInfo()
      const input: Record<string, (string | null)[]> = {}
      for (const d of WEEKDAYS) input[String(d)] = [...(cur[String(d)] || SLOTS.map(() => null))]
      page().querySelectorAll('[data-tt]').forEach((sel) => {
        const [d, s] = (sel as HTMLElement).dataset['tt']!.split(':')
        const v = (sel as HTMLSelectElement).value || null
        input[d][Number(s)] = v
      })
      const r = engine.saveTimetableInput(input)
      // 校验失败：在保存按钮附近行内说明缺项，不重绘——已填的下拉选择原样保留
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
  }
  const ttAuto = $('#btn-tt-autofill')
  if (ttAuto) {
    ttAuto.addEventListener('click', () => {
      const courses = engine.getCourses()
      const nameOf = (id: string) => courses.find((c) => String(c.courseId) === id)?.courseName || id
      const r = suggestFromObservations(getObservations(), nameOf)
      const res = engine.saveTimetableInput(r.table)
      toast(`${res.message || ''}（本次填了 ${r.filled} 格）`)
      render()
    })
  }
  // 我的：设置
  const saveSet = $('#btn-save-settings')
  if (saveSet) {
    saveSet.addEventListener('click', async () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const sec = parseInt(($('#set-poll') as HTMLInputElement).value, 10)
      if (!Number.isNaN(sec) && sec >= 10) (cfg.listener as any).pollInterval = sec * 1000
      const radiusEl = $('#set-radius') as HTMLInputElement | null
      if (radiusEl) {
        const radius = parseInt(radiusEl.value, 10)
        if (!Number.isNaN(radius)) {
          const v = engine.setLocationRadius(radius)
          radiusEl.value = String(v)
        }
      }
      const driftEl = $('#set-drift') as HTMLInputElement | null
      if (driftEl && (cfg.checkin as any)?.antiDetect) (cfg.checkin as any).antiDetect.gpsDrift = driftEl.checked
      engine.saveConfig()
      await engine.setMode(engine.getStatus().mode)
      toast('设置已保存')
      render()
    })
  }
  // 我的：外观（主题三档）
  page().querySelectorAll('[data-theme-val]').forEach((b) => {
    b.addEventListener('click', () => {
      themeMode = (b as HTMLElement).getAttribute('data-theme-val') as ThemeMode
      applyTheme()
      render()
    })
  })
  // 我的：关于（复制版本水印 / 打开开源地址）
  const copyVer = $('#btn-copy-version')
  if (copyVer) {
    copyVer.addEventListener('click', async () => {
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
  }
  const openRepo = $('#btn-open-repo')
  if (openRepo) {
    openRepo.addEventListener('click', () => {
      window.open('https://github.com/liixnglinb/Superstar-checkin', '_blank')
    })
  }
}

async function pickQr(source: CameraSource): Promise<void> {
  // 点「开始扫描」后、识别完成前，扫码页显示「正在扫描」态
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

async function boot(): Promise<void> {
  const bootStartedAt = Date.now()

  // —— D1：看门狗与错误兜底是 boot() 的第一行，在任何 await 之前 ——
  // 兜底：启动期任何未捕获异常都变成可读的错误卡，不再无声黑屏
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
      try { engine.recordDiag('watchdog-slow', '8s 未完成本地初始化') } catch { /* ignore */ }
      render()
    }
  }, 8000)
  // 30 秒看门狗：判定卡住——记一次 stuck 死亡，显示错误卡 + 两个按钮
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      try { recordStuckDeath(localStorage, Date.now()) } catch { /* ignore */ }
      try { engine.recordDiag('watchdog-fatal', '30s 未完成本地初始化') } catch { /* ignore */ }
      fatalError = '启动超时（30 秒）：本地初始化没有完成。请点“重试启动”，或进“安全模式”清理可疑缓存再试（旧数据会先备份，不删除账号）。'
      render()
    }
  }, 30000)
  // 启动中心跳：每 30 秒刷新一次，慢但活着的启动不被误判成卡住死亡
  const hbTimer = setInterval(() => {
    try { heartbeat(localStorage, Date.now()) } catch { /* ignore */ }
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
      const keep = new Set([BOOT_KEY, engine.DIAG_KEY, CHAT_STORAGE_KEY])
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k) keys.push(k)
      }
      for (const k of keys) if (!keep.has(k)) localStorage.removeItem(k)
    } catch { /* 存储不可用就跳过 */ }
    try { sessionStorage.clear() } catch { /* ignore */ }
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
    } catch { /* ignore */ }
    try {
      fsBackupKey = await engine.withTimeout(backupFsSnapshot(), 5000, '备份旧快照')
    } catch {
      fsBackupKey = null
    }
    try { await engine.withTimeout(Preferences.remove({ key: engine.MODE_KEY }), 5000, '重置检测方式') } catch { /* ignore */ }
    try { engine.recordDiag('safe-mode', `force=${forceSafe} fsBackup=${fsBackupKey || 'none'}`) } catch { /* ignore */ }
    // 注意：上面只清了杂项、没动 BootGuard 记录，所以不用像以前那样
    // 清完再 beginBoot 一次——beginBoot 记的 starting 还在。
  }
  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => {
      tab = (b as HTMLElement).dataset['tab'] as Tab
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b))
      render()
    })
  })
  engine.onEngineChange(() => render())
  // 构建信息后台读，不阻塞启动（「我的」页版本水印用）
  void loadBuildMeta()
  // 先渲染骨架屏 + 进度，再后台启动引擎
  render()
  try {
    await engine.bootEngine({ autoStartListeners: !safeMode })
  } catch (e: any) {
    fatalError = e.message || '启动失败'
  }
  // D3：booted 判定点 = 本地段完成 + 首次 render() 成功；markRunning 同步提前，
  // 不再等网络段、也不再等 1500ms 防闪烁等待。
  if (!fatalError && engine.getStatus().booted) {
    try {
      render()
      try { markRunning(localStorage, Date.now()) } catch { /* ignore */ }
      try { engine.recordDiag('first-render', `${Date.now() - bootStartedAt}ms`) } catch { /* ignore */ }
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

document.addEventListener('DOMContentLoaded', () => {
  const chat = document.getElementById('chat-workspace')!
  const original = document.getElementById('app')!
  const showChat = () => { original.hidden = true; chat.hidden = false }
  let bootTask: Promise<void> | undefined
  const startCourses = () => {
    bootTask ??= import('./engine').then(module => {
      engine = module
      data = demoVariant ? makeDemoEngine(demoVariant) : engine
      return boot()
    }).catch(() => {
      const page = document.getElementById('page')
      if (page) page.textContent = '课程界面启动失败，请重新打开应用。'
    })
    return bootTask
  }
  const showCourses = () => {
    chat.hidden = true
    original.hidden = false
    tab = 'courses'
    document.querySelectorAll('.tab').forEach(button =>
      button.classList.toggle('active', (button as HTMLElement).dataset['tab'] === 'courses'))
    if (engine) render()
    else void startCourses()
  }
  const syncTheme = (next: string) => {
    if (next === 'light' || next === 'dark' || next === 'system') {
      themeMode = next
      applyTheme()
    }
  }
  document.getElementById('open-workspace')?.addEventListener('click', showChat)
  mountWorkspace(showCourses, syncTheme)
  const params = new URLSearchParams(location.search)
  if (tauri || (!params.has('demo') && params.get('view') !== 'courses')) showChat()
  else void startCourses()
  if (!tauri && Capacitor.isNativePlatform()) void startCourses()
})
