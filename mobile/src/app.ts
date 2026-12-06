/**
 * 移动端 UI 入口（4 个 Tab：今天 / 课表 / 记录 / 设置）。
 *
 * 设计：docs/UI-REDESIGN.md（课程工作台）。
 * 今天页只回答三件事：下一节是什么课、什么时候需要行动、这条出勤记录
 * 是否已核对。状态只用三个：已提醒（监听中且进了提醒窗口）、我已记录
 * （本地已有这门课的签到记录）、待核对（本地记录不等于官方回执，没有
 * 可信来源时一律标待核对，官方确认平时不出现）。
 *
 * 演示模式：?demo=1（与桌面 UI_DEMO=1 共用 src/demo-data.ts），页面顶部
 * 显示「演示数据」，不写真实配置与课表，不启动监听。
 *
 * 2026-12-06 教训：app.js 曾在浏览器加载阶段就崩掉（im-listener 顶层
 * 引用裸 `global`、util 包顶层读 `process.env`），导致首页永远黑屏只剩
 * “启动中…”。本文件加了 window.onerror 兜底：任何启动期异常都会变成
 * 一张可读的错误卡 + 重试按钮，不再无声黑屏。回归测试见
 * tests/mobile-web-boot.test.js。
 */
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import * as engine from './engine'
import { Preferences } from '@capacitor/preferences'
import {
  beginBoot,
  markRunning,
  remainingHold,
} from './boot-guard'
import {
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
  suggestFromObservations,
  type SlotDef,
} from '../../src/providers/timetable'
import { getObservations } from '../../src/providers/signin-window'
import { teachingWeekLabel, mondayOf } from '../../src/utils/teaching-week'
import {
  DEMO_COURSES,
  DEMO_TIMETABLE,
  DEMO_ACCOUNTS,
  DEMO_SEMESTER_START,
  demoHistoryWithTimestamps,
} from '../../src/demo-data'
import type { CheckinResult } from '../../src/types'
import type { CourseInfo } from '../../src/core/course'

type Tab = 'today' | 'schedule' | 'records' | 'settings'
type ThemePref = 'system' | 'light' | 'dark'

const APP_VERSION = '3.15.0-beta.3'
const LEARN_URL = 'https://mobilelearn.chaoxing.com'
/** 演示模式：?demo=1，只读演示数据，不写真实配置/课表、不启动监听 */
function isDemoMode(): boolean {
  try {
    return new URLSearchParams(location.search).get('demo') === '1'
  } catch {
    // 极旧 WebView / 测试沙箱里没有 URLSearchParams 时退回正则判断
    return /(?:\?|&)demo=1(?:&|$)/.test(location.search || '')
  }
}
const DEMO = isDemoMode()

let tab: Tab = 'today'
let qrToken: string | null = null
let qrAid = ''
let qrEncMasked = ''
let qrImageUrl = ''
let qrSelected = new Set<string>()
let busy = false
/** 启动期致命错误（JS 加载异常 / 本地初始化失败 / 启动超时）：有值时首页只显示错误卡 */
let fatalError: string | null = null
/** 安全模式（BootGuard）：连续 2 次死在 starting 后触发，已清可疑缓存 */
let safeMode = false

/** 空状态图标：64px 线性 SVG（不许用 ✓/○ 字符凑合） */
const ICON_EMPTY_HISTORY =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22h40l-3.5 24a4 4 0 0 1-4 3.5h-25a4 4 0 0 1-4-3.5z"/><path d="M12 22l5.5-8h29l5.5 8"/><path d="M26 32h12"/></svg>'
const ICON_EMPTY_COURSES =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M32 14c-5-4-13-5-19-3v38c6-2 14-1 19 3 5-4 13-5 19-3V11c-6-2-14-1-19 3z"/><path d="M32 14v38"/></svg>'
/** 正在设置预设位置的课程（课程详情弹层内联表单用） */
let presetEdit: { courseId: string; courseName: string } | null = null

// —— 今天页状态：正在看哪一天（默认今天） ——
let viewedDate = startOfDay(new Date())
// —— 课表页状态：正在看哪一周的哪一天 ——
let scheduleWeekStart = mondayOf(new Date())
let scheduleDay = todayWeekday()
// —— 记录页筛选 ——
let recFilter: { range: 'all' | 'today' | '7d'; course: string; status: 'all' | 'ok' | 'fail' } = {
  range: 'all',
  course: '',
  status: 'all',
}
// —— 课表编辑草稿（渲染时保留用户已输入内容，保存失败也不丢） ——
let ttDraft: Record<string, (string | null)[]> | null = null
let ttPreviewError = ''
// —— 设置页异步状态（导出 / 检查更新：显示实际进度、失败原因和重试入口） ——
let exportState: 'idle' | 'working' | 'done' | 'error' = 'idle'
let exportError = ''
let updateState: 'idle' | 'checking' | 'latest' | 'newer' | 'error' = 'idle'
let updateError = ''
let updateTag = ''
// —— 主题与默认提醒提前量 ——
let themePref: ThemePref = 'system'
let remindDefault = 10

const $ = (sel: string) => document.querySelector(sel) as HTMLElement
const page = () => $('#page') as HTMLElement

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}
function todayWeekday(): number {
  const d = new Date().getDay()
  return d >= 1 && d <= 5 ? d : 1
}
function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function addDays(d: Date, n: number): Date {
  const out = new Date(d)
  out.setDate(out.getDate() + n)
  return out
}
function isToday(d: Date): boolean {
  return dateKey(d) === dateKey(new Date())
}
function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}
function fmtDateTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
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

// —— 数据访问（演示模式走演示数据，其余走引擎；演示模式不写真实数据） ——
function coursesView(): CourseInfo[] {
  if (!DEMO) return engine.getCourses()
  return DEMO_COURSES.map((c) => ({
    courseId: String(c.courseId),
    classId: String(c.classId),
    courseName: c.courseName,
    teacherName: c.teacherName,
    imageUrl: '',
    isRetired: c.isRetired,
  }))
}
function timetableView(): Record<string, (string | null)[]> {
  return DEMO ? JSON.parse(JSON.stringify(DEMO_TIMETABLE)) : engine.getTimetableInfo()
}
function timetableStatusView(): { total: number; filled: number; complete: boolean } {
  if (!DEMO) {
    const s = engine.getTimetableStatusInfo()
    return { total: s.total, filled: s.filled, complete: s.complete }
  }
  let filled = 0
  for (const d of WEEKDAYS) {
    for (const v of DEMO_TIMETABLE[String(d)] || []) if (v) filled++
  }
  return { total: 40, filled, complete: filled === 40 }
}
function historyView(): CheckinResult[] {
  if (!DEMO) return engine.getHistory()
  return demoHistoryWithTimestamps().map((r) => ({
    account: r.account,
    accountName: r.accountName,
    success: r.success,
    message: r.message,
    type: r.type,
    courseName: r.courseName,
    aid: '',
    timestamp: r.timestamp,
  }))
}
function semesterStartView(): string | undefined {
  return DEMO ? DEMO_SEMESTER_START : engine.getConfig()?.semesterStart
}
function accountsView(): Array<{ username: string; name?: string; schoolname?: string }> {
  if (DEMO) return DEMO_ACCOUNTS.map((a) => ({ username: a.username, name: a.name, schoolname: a.schoolname }))
  return (engine.getConfig()?.accounts || []).map((a) => ({
    username: a.username,
    name: (a as any).name,
    schoolname: (a as any).schoolname,
  }))
}
function isWatchedView(courseId: string | number): boolean {
  if (DEMO) return DEMO_COURSES.find((c) => String(c.courseId) === String(courseId))?.watching ?? true
  return engine.isCourseWatched(courseId)
}
function coursesLoadErrorView(): string | null {
  return DEMO ? null : engine.getCoursesLoadError()
}
/** 演示模式下拦截写操作：只读演示数据，不动真实配置/课表 */
function guardDemo(): boolean {
  if (DEMO) {
    toast('演示模式：不会保存真实数据')
    return true
  }
  return false
}

// —— 课程颜色：每门课固定一个色，各处名称和颜色一致 ——
// 注意：课程配色令牌第一路还没给（见汇报），这里先用 8 色占位；
// 集成时把 .cc0–.cc7 换成共享令牌，不要改调用处。
function courseColorIndex(courseId: string | number): number {
  const s = String(courseId)
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h % 8
}
function courseDot(courseId: string | number): string {
  return `<span class="course-dot cc${courseColorIndex(courseId)}"></span>`
}
function courseNameOf(courseId: string | number): string | null {
  return coursesView().find((c) => String(c.courseId) === String(courseId))?.courseName || null
}
function courseOf(courseId: string | number): CourseInfo | undefined {
  return coursesView().find((c) => String(c.courseId) === String(courseId))
}
/** 记录里只有课程名时，按名反查 courseId（只为取固定颜色，查不到就按名字哈希） */
function courseIdByName(courseName: string | undefined): string {
  if (!courseName) return ''
  return coursesView().find((c) => c.courseName === courseName)?.courseId || courseName
}

// —— 当天课程（课表 × 节次） ——
interface DayClass {
  slot: SlotDef
  courseId: string | null
  course?: CourseInfo
}
function dayClasses(date: Date): DayClass[] {
  const dow = date.getDay()
  if (dow < 1 || dow > 5) return []
  const row = timetableView()[String(dow)] || []
  return SLOTS.map((slot) => {
    const courseId = row[slot.index] || null
    return { slot, courseId, course: courseId ? courseOf(courseId) : undefined }
  }).filter((c) => c.courseId)
}
/** 今天的下一节（或正在上的一节）；看别的日期时取当天第一节 */
function nextClassOf(date: Date): { item: DayClass; state: 'now' | 'next' | 'first' } | null {
  const list = dayClasses(date)
  if (!list.length) return null
  if (!isToday(date)) return { item: list[0], state: 'first' }
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
  for (const item of list) {
    if (nowMin >= item.slot.startMin && nowMin < item.slot.endMin) return { item, state: 'now' }
    if (item.slot.startMin > nowMin) return { item, state: 'next' }
  }
  return null // 今天的课都上完了
}
/** 提醒状态（设计定义）：已提醒 = 监听中且进了提醒窗口（上课前 30 分钟起，或正在上课） */
function remindStatusOf(item: DayClass, date: Date): { label: string; cls: string } {
  if (!item.courseId) return { label: '未监听', cls: '' }
  const watched = isWatchedView(item.courseId)
  if (!watched) return { label: '未监听', cls: '' }
  const reminder = DEMO ? undefined : engine.findClassReminder(item.courseId, dateKey(date), item.slot.index)
  if (isToday(date)) {
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
    if (nowMin >= item.slot.startMin - 30 && nowMin < item.slot.endMin) return { label: '已提醒', cls: 'ok' }
  }
  if (reminder) return { label: `已设置提醒 · 课前 ${reminder.minutesBefore} 分钟`, cls: 'accent' }
  return { label: '监听中', cls: '' }
}
/** 今天这门课有没有本地签到记录（我已记录） */
function todayRecordFor(courseName: string | undefined): CheckinResult | undefined {
  if (!courseName) return undefined
  const start = startOfDay(new Date()).getTime()
  return historyView().find((r) => r.courseName === courseName && (r.timestamp || 0) >= start)
}

// —— 主题 ——
function applyTheme(): void {
  const dark = themePref === 'dark' || (themePref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset['theme'] = dark ? 'dark' : 'light'
}
async function loadThemePref(): Promise<void> {
  try {
    const { value } = await Preferences.get({ key: 'mob-theme' })
    if (value === 'light' || value === 'dark' || value === 'system') themePref = value
    const { value: mins } = await Preferences.get({ key: 'mob-remind-default' })
    const n = parseInt(mins || '', 10)
    if (!Number.isNaN(n) && [5, 10, 15, 30].includes(n)) remindDefault = n
  } catch {
    /* 读不到就用默认，不阻塞 */
  }
  applyTheme()
}
async function setThemePref(next: ThemePref): Promise<void> {
  themePref = next
  try {
    await Preferences.set({ key: 'mob-theme', value: next })
  } catch {
    /* ignore */
  }
  applyTheme()
  render()
}

// —— 底部弹层（课程详情 / 提醒编辑 / 扫码 / 课表编辑 / 预览） ——
interface SheetDef {
  kind: string
  html: () => string
  bind: () => void
}
let sheetDef: SheetDef | null = null
let sheetPushed = false

function paintSheet(): void {
  const el = $('#sheet') as HTMLElement
  const mask = $('#sheet-mask') as HTMLElement
  if (!sheetDef) {
    el.hidden = true
    mask.hidden = true
    el.innerHTML = ''
    return
  }
  el.hidden = false
  mask.hidden = false
  el.innerHTML = `<div class="sheet-handle"></div>${sheetDef.html()}<button class="btn btn-block sheet-close" data-sheet-close>关闭</button>`
  el.querySelector('[data-sheet-close]')?.addEventListener('click', () => closeSheet())
  sheetDef.bind()
}
function openSheet(def: SheetDef): void {
  sheetDef = def
  if (!sheetPushed) {
    sheetPushed = true
    try {
      history.pushState({ sheet: 1 }, '')
    } catch {
      /* 历史记录不可用时弹层照常用，只是返回键关不掉它（仍有可见的关闭按钮） */
    }
  }
  paintSheet()
}
/** 关闭弹层：有可见的关闭入口；Android 返回键经 history 也能关（popstate 兜底） */
function closeSheet(): void {
  sheetDef = null
  paintSheet()
  if (sheetPushed) {
    sheetPushed = false
    try {
      history.back()
    } catch {
      /* ignore */
    }
  }
}
function onSheetPopState(): void {
  // 返回键把 pushState 的那一条历史弹掉：弹层跟着关掉
  if (sheetDef) {
    sheetDef = null
    sheetPushed = false
    paintSheet()
  } else {
    sheetPushed = false
  }
}

// —— 状态栏 ——
function renderStatus(): void {
  const dot = $('#status-dot')
  const text = $('#status-text')
  const badge = $('#demo-badge')
  if (badge) badge.hidden = !DEMO
  if (DEMO) {
    dot.className = 'dot dot-warn'
    text.textContent = '演示模式 · 演示数据，仅供预览'
    return
  }
  const st = engine.getStatus()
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
  const parts: string[] = [`${engine.MODE_LABEL[st.mode]}`]
  if (st.mode === 'hybrid' || st.mode === 'im') {
    parts.push(st.imConnected ? 'IM 已连接' : 'IM 未连接')
  }
  if (st.pollRunning) parts.push('轮询运行中')
  parts.push(`${st.accounts} 个账号 · ${st.courses} 门课`)
  text.textContent = parts.join(' · ')
  dot.className = 'dot ' + (st.imConnected || st.pollRunning ? 'dot-on' : 'dot-warn')
}

// —— 启动期骨架 + 进度 ——
function renderBoot(): string {
  const prog = engine.getBootProgress()
  const icon: Record<string, string> = { done: '✓', error: '!', active: '', pending: '' }
  return `
  <div class="card">
    <h3>正在启动</h3>
    ${prog.steps.map((s) => `
      <div class="boot-step ${s.state}">
        <div class="boot-ico">${icon[s.state] || ''}</div>
        <div><div>${esc(s.label)}</div>${s.detail ? `<div class="d">${esc(s.detail)}</div>` : ''}</div>
      </div>`).join('')}
    ${prog.error ? `<div class="danger-box" style="margin-top:12px">${esc(prog.error)}</div>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>` : ''}
    <p>本地数据好了就能用；登录检查、拉课程、起监听在后台继续，哪步失败会在这里标出来，不用干等。</p>
  </div>
  <div class="hero"><div class="skel skel-title"></div><div class="skel skel-line" style="width:80%"></div><div class="skel skel-line" style="width:60%"></div></div>
  <div class="card"><div class="skel skel-title"></div><div class="skel skel-line"></div><div class="skel skel-line" style="width:70%"></div><div class="skel skel-btn"></div></div>`
}

function renderFatal(): string {
  return `
  <div class="card">
    <h3>启动失败</h3>
    <div class="danger-box">${esc(fatalError || '未知错误')}</div>
    <p>这不是“一直启动中”：App 明确知道自己卡住了。常见原因：系统 WebView 太旧、存储被清理后首次初始化异常。点下面重试，或重启 App 再试一次。</p>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>
  </div>`
}

// —— 今天页 ——
function renderToday(): string {
  const st = DEMO ? null : engine.getStatus()
  const today = isToday(viewedDate)
  const weekLabel = teachingWeekLabel(semesterStartView(), viewedDate)
  const next = nextClassOf(viewedDate)
  const list = dayClasses(viewedDate)
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
  const history = historyView()
  const todayStart = startOfDay(new Date()).getTime()
  const todayRecords = history.filter((r) => (r.timestamp || 0) >= todayStart)
  const pending7d = history.filter((r) => (r.timestamp || 0) >= Date.now() - 7 * 86400000).length
  const dateTitle = `${viewedDate.getMonth() + 1}月${viewedDate.getDate()}日 ${WEEKDAY_NAMES[viewedDate.getDay()]}`
  const windows = DEMO ? {} : (engine.getWindowSummaryInfo() as Record<string, { text?: string }>)

  let hero = ''
  if (next) {
    const { item, state } = next
    const name = item.course?.courseName || `课程 ${item.courseId}`
    const loc = !DEMO && item.courseId ? engine.getCourseLocation(item.courseId) : null
    const winText = item.courseId ? windows[String(item.courseId)]?.text : undefined
    const rs = remindStatusOf(item, viewedDate)
    const rec = today ? todayRecordFor(item.course?.courseName) : undefined
    const watched = item.courseId ? isWatchedView(item.courseId) : false
    const stateLabel = state === 'now' ? '正在上' : state === 'next' ? '下一节' : '当天第一节'
    hero = `
    <div class="hero">
      <div class="hero-state"><span class="hero-dot ${state === 'now' ? '' : 'off'}"></span><span class="hero-title">${stateLabel} · ${esc(name)}</span></div>
      <div class="hero-time num">${esc(item.slot.startText)}–${esc(item.slot.endText)} <span style="font-size:13px;font-weight:400;color:var(--ink-secondary)">${esc(item.slot.label)}</span></div>
      <div class="hero-sub">地点：${loc?.address ? esc(loc.address) : '未设地点（可在课表页点课程设置预设位置）'}</div>
      ${winText ? `<div class="hero-sub">备注：${esc(winText)}</div>` : ''}
      <div class="chips">
        <span class="chip ${rs.cls === 'ok' ? 'ok' : rs.cls === 'accent' ? 'accent' : ''}"><span class="cdot"></span>${esc(rs.label)}</span>
        ${rec ? `<span class="chip ok"><span class="cdot"></span>我已记录 · 待核对</span>` : ''}
      </div>
      ${watched
        ? `<button class="btn btn-primary btn-block" data-open-learn>打开学习通</button>
           <p>这门课已在监听中，去官方学习通处理签到。</p>`
        : `<button class="btn btn-primary btn-block" data-remind="${esc(String(item.courseId))}" data-slot="${item.slot.index}">设置提醒</button>
           <p>这门课还没进监听：设提醒会把它加入监听，并在上课前通知你。</p>`}
    </div>`
  }

  const timeline = list.map((item) => {
    const name = item.course?.courseName || `课程 ${item.courseId}`
    const isNow = today && nowMin >= item.slot.startMin && nowMin < item.slot.endMin
    const isNext = today && !isNow && next?.item === item
    const rs = remindStatusOf(item, viewedDate)
    const rec = today ? todayRecordFor(item.course?.courseName) : undefined
    return `
    <li class="tl-item ${isNow ? 'is-now' : ''} ${isNext ? 'is-next' : ''}" data-course-open="${esc(String(item.courseId))}" data-slot="${item.slot.index}" role="button" tabindex="0">
      <div class="tl-time num">${esc(item.slot.startText)}<br/>${esc(item.slot.endText)}</div>
      <div class="tl-body">
        <div class="t">${courseDot(item.courseId || '')} ${esc(name)}${isNow ? ' · 正在上' : isNext ? ' · 下一节' : ''}</div>
        <div class="s">${esc(item.slot.label)} · ${esc(rs.label)}${rec ? ' · 我已记录 · 待核对' : ''}${item.course?.teacherName ? ` · ${esc(item.course.teacherName)}` : ''}</div>
      </div>
    </li>`
  }).join('')

  return `
  ${safeMode ? `<div class="warn-box">安全模式：连续两次启动失败，已清理可疑缓存并把检测方式重置为「混合」（账号与配置已保留）。监听没有自动启动，请检查没问题后点“立即扫描”手动试一次；确认正常后，下次启动会自动恢复。</div>` : ''}
  ${!DEMO && st?.mode === 'im' ? `<div class="warn-box">仅 IM 推送模式：环信直连刚恢复、未经真实账号验证。若收不到签到，请切回「混合」或「仅轮询」。</div>` : ''}
  ${!DEMO && st?.hasPendingQr ? `<div class="warn-box">有二维码签到待处理，请点下面「扫码签到」拍照。</div>` : ''}
  <div class="date-nav">
    <button class="btn btn-ghost" data-day-shift="-1" aria-label="前一天">‹</button>
    <div class="d">${esc(dateTitle)}<span class="sub">${weekLabel ? esc(weekLabel) : '教学周未设置'}${today ? ' · 今天' : ''}</span></div>
    <button class="btn btn-ghost" data-day-shift="1" aria-label="后一天">›</button>
  </div>
  ${!today ? `<button class="btn btn-block" data-back-today>回到今天</button>` : ''}
  ${!weekLabel ? `<div class="info-box">教学周未设置：去「设置 → 显示 → 学期开始日期」填一下，今天页才会显示第几周。</div>` : ''}
  ${hero}
  ${!list.length ? `
  <div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">这天没课</div><div class="s">好好休息，或者看看课表确认一下。</div></div>
  <button class="btn btn-block" data-goto-schedule>查看课表</button></div>` : `
  <div class="card">
    <h3>今日课程（${list.length} 节）</h3>
    <ul class="tl">${timeline}</ul>
    <p>点一节课查看时间、地点、备注和提醒。</p>
  </div>`}
  <div class="card">
    <h3>扫码签到</h3>
    <p>教室里的学习通签到码：先识别（只显示活动编号，不直接签），确认账号后点「确认签到」。二维码会话只放内存，10 分钟过期。</p>
    <button class="btn btn-block" data-open-qr>扫码签到</button>
    ${!DEMO && st?.hasPendingQr ? `<p>检测到二维码签到活动待处理，请尽快拍照。</p>
    <button class="btn btn-block" data-open-share>分享给同学</button>
    <p>把这次二维码签到分享给同学：同学用他自己的超星账号登录签到。分享链接由电脑控制台提供，手机 App 本身不搭服务器。</p>` : ''}
  </div>
  <div class="card">
    <h3>手动扫描</h3>
    <p>监听没跑起来或想立刻试一次时，手动扫全部课程的活动列表。</p>
    <button class="btn btn-block" id="btn-scan" ${busy ? 'disabled' : ''}>立即扫描全部课程</button>
    <button class="btn btn-block" id="btn-refresh-courses">刷新课程列表</button>
  </div>
  <div class="card">
    <h3>近期提醒与待核对</h3>
    <div class="stat-row">
      <div class="stat"><div class="v num">${todayRecords.length}</div><div class="k">今日记录</div></div>
      <div class="stat"><div class="v num">${pending7d}</div><div class="k">过去 7 天待核对</div></div>
    </div>
    <p>本地记录不等于官方回执，最终考勤以学习通官方记录为准；没有可信来源时，记录一律标「待核对」。</p>
    <button class="btn btn-block" data-goto-records>查看全部记录</button>
  </div>
  ${!DEMO && st && st.accounts === 0 ? `
  <div class="card">
    <h3>还没添加账号</h3>
    <p>先去「设置」页添加学习通账号，添加后自动开始监听签到。</p>
    <button class="btn btn-primary btn-block" data-goto-settings>去设置添加账号</button>
  </div>` : ''}`
}

// —— 课程详情弹层（时间、地点、备注、提醒、监听、预设位置） ——
function courseSheetDef(courseId: string, date: Date, slotIndex: number): SheetDef {
  const course = courseOf(courseId)
  const slot = SLOTS[slotIndex]
  const name = course?.courseName || `课程 ${courseId}`
  const loc = DEMO ? null : engine.getCourseLocation(courseId)
  const windows = DEMO ? {} : (engine.getWindowSummaryInfo() as Record<string, { text?: string }>)
  const winText = windows[String(courseId)]?.text
  const watched = isWatchedView(courseId)
  const reminder = DEMO ? undefined : engine.findClassReminder(courseId, dateKey(date), slotIndex)
  const editing = presetEdit && String(presetEdit.courseId) === String(courseId)
  return {
    kind: `course-${courseId}-${slotIndex}`,
    html: () => `
    <h3>${esc(name)}</h3>
    <div class="kv"><span>时间</span><span class="num">${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_NAMES[date.getDay()]} · ${esc(slot.label)} ${esc(slot.startText)}–${esc(slot.endText)}</span></div>
    ${course?.teacherName ? `<div class="kv"><span>老师</span><span>${esc(course.teacherName)}</span></div>` : ''}
    <div class="kv"><span>地点</span><span>${loc?.address ? esc(loc.address) : '未设置'}</span></div>
    ${winText ? `<div class="kv"><span>备注</span><span>${esc(winText)}</span></div>` : ''}
    <div class="kv"><span>监听</span><span>${watched ? '监听中' : '未监听'}</span></div>
    <div class="kv"><span>提醒</span><span>${reminder ? `已设置 · 课前 ${reminder.minutesBefore} 分钟` : '未设置'}</span></div>
    <div class="row" style="margin-top:12px">
      ${reminder
        ? `<button class="btn" style="flex:1" data-cancel-remind="${esc(reminder.id)}">取消提醒</button>`
        : `<button class="btn btn-primary" style="flex:1" data-remind="${esc(String(courseId))}" data-slot="${slotIndex}">设置提醒</button>`}
      <button class="btn" style="flex:1" data-toggle-watch="${esc(String(courseId))}">${watched ? '取消监听' : '加入监听'}</button>
    </div>
    <h3 style="margin-top:16px">预设位置</h3>
    <p>位置签到时，活动本身没带教师坐标就用这个位置签到（教师发了坐标就用教师的，那个最准）。</p>
    <div class="kv"><span>当前预设</span><span>${loc ? `${esc(loc.address || '已设位置')}（${loc.lat}, ${loc.lon}）` : '未设置'}</span></div>
    <div class="row" style="margin-top:8px">
      <button class="btn btn-ghost" data-preset-edit="${esc(String(courseId))}" data-preset-name="${esc(name)}">${loc ? '更换位置' : '设置位置'}</button>
      ${loc ? `<button class="btn btn-danger" data-preset-del="${esc(String(courseId))}">删除位置</button>` : ''}
    </div>
    ${editing ? `
    <div style="margin-top:10px">
      <label>从常用位置选</label>
      <select id="preset-loc-select">
        <option value="">手动输入…</option>
        ${DEMO ? '' : engine.getCommonLocations().map((l) => `<option value="${esc(l.id)}">${esc(l.name)}（${l.lat}, ${l.lon}）</option>`).join('')}
      </select>
      <div class="row">
        <div style="flex:1"><label>纬度</label><input id="preset-lat" placeholder="lat" inputmode="decimal" value="${loc ? loc.lat : ''}" /></div>
        <div style="flex:1"><label>经度</label><input id="preset-lon" placeholder="lon" inputmode="decimal" value="${loc ? loc.lon : ''}" /></div>
      </div>
      <label>地址文字</label><input id="preset-addr" placeholder="如：XX大学XX教学楼" value="${loc ? esc(loc.address || '') : ''}" />
      <button class="btn btn-block" id="btn-preset-gps">用本机 GPS 填充经纬度</button>
      <div class="row" style="margin-top:8px">
        <button class="btn btn-primary" style="flex:1" id="btn-preset-save">保存预设位置</button>
        <button class="btn" id="btn-preset-cancel">取消</button>
      </div>
      <p>保存后会替换这门课原有的全部配置坐标。签到时优先用教师发布坐标，预设只在活动没带坐标时生效。</p>
    </div>` : ''}`,
    bind: () => bindCourseSheet(courseId, date, slotIndex),
  }
}

function bindCourseSheet(courseId: string, date: Date, slotIndex: number): void {
  const sheet = $('#sheet')
  // 设置 / 取消提醒
  sheet.querySelectorAll('[data-remind]').forEach((b) => {
    b.addEventListener('click', () => {
      openSheet(remindSheetDef(courseId, date, slotIndex))
    })
  })
  sheet.querySelectorAll('[data-cancel-remind]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (guardDemo()) return
      await engine.cancelClassReminder((b as HTMLElement).dataset.cancelRemind!)
      toast('提醒已取消')
      openSheet(courseSheetDef(courseId, date, slotIndex))
      render()
    })
  })
  // 监听开关
  sheet.querySelectorAll('[data-toggle-watch]').forEach((b) => {
    b.addEventListener('click', () => {
      if (guardDemo()) return
      const cfg = engine.getConfig()
      if (!cfg) return
      const set = new Set(cfg.watchCourses || [])
      if (set.has(courseId as never)) {
        set.delete(courseId as never)
        toast('已取消监听')
      } else {
        set.add(courseId as never)
        toast('已加入监听')
      }
      cfg.watchCourses = [...set]
      engine.saveConfig()
      openSheet(courseSheetDef(courseId, date, slotIndex))
      render()
    })
  })
  // 预设位置：打开编辑表单
  sheet.querySelectorAll('[data-preset-edit]').forEach((b) => {
    b.addEventListener('click', () => {
      presetEdit = {
        courseId: (b as HTMLElement).dataset.presetEdit!,
        courseName: (b as HTMLElement).dataset.presetName || '',
      }
      paintSheet()
    })
  })
  // 预设位置：删除
  sheet.querySelectorAll('[data-preset-del]').forEach((b) => {
    b.addEventListener('click', () => {
      if (guardDemo()) return
      if (engine.removeCourseLocation((b as HTMLElement).dataset.presetDel!)) toast('预设位置已删除')
      else toast('删除失败')
      openSheet(courseSheetDef(courseId, date, slotIndex))
      render()
    })
  })
  const presetSelect = $('#preset-loc-select') as HTMLSelectElement | null
  if (presetSelect) {
    presetSelect.addEventListener('change', () => {
      const id = presetSelect.value
      if (!id || DEMO) return
      const l = engine.getCommonLocations().find((x) => x.id === id)
      if (!l) return
      ;($('#preset-lat') as HTMLInputElement).value = String(l.lat)
      ;($('#preset-lon') as HTMLInputElement).value = String(l.lon)
      ;($('#preset-addr') as HTMLInputElement).value = l.address || l.name
    })
  }
  const presetGps = $('#btn-preset-gps')
  if (presetGps) {
    presetGps.addEventListener('click', async () => {
      if (guardDemo()) return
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
  const presetSave = $('#btn-preset-save')
  if (presetSave) {
    presetSave.addEventListener('click', () => {
      if (guardDemo()) return
      if (!presetEdit) return
      const lat = parseFloat(($('#preset-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#preset-lon') as HTMLInputElement).value)
      const address = ($('#preset-addr') as HTMLInputElement).value.trim()
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        toast('请填写正确的经纬度')
        return
      }
      const r = engine.setCourseLocation(presetEdit.courseId, { lat, lon, address })
      toast(r.message)
      if (r.ok) presetEdit = null
      openSheet(courseSheetDef(courseId, date, slotIndex))
      render()
    })
  }
  const presetCancel = $('#btn-preset-cancel')
  if (presetCancel) {
    presetCancel.addEventListener('click', () => {
      presetEdit = null
      paintSheet()
    })
  }
}

// —— 提醒编辑弹层（选提前量；权限未授权时先引导开权限） ——
function remindSheetDef(courseId: string, date: Date, slotIndex: number): SheetDef {
  const course = courseOf(courseId)
  const name = course?.courseName || `课程 ${courseId}`
  const slot = SLOTS[slotIndex]
  const perm = DEMO ? 'granted' : engine.getNotifPermission()
  let picked = remindDefault
  return {
    kind: `remind-${courseId}-${slotIndex}`,
    html: () => `
    <h3>设置提醒</h3>
    <p>${esc(name)} · ${date.getMonth() + 1}月${date.getDate()}日 ${esc(slot.label)} ${esc(slot.startText)} 上课</p>
    ${perm === 'granted' ? '' : `
    <div class="warn-box">通知${perm === 'denied' ? '未授权' : perm === 'unknown' ? '状态未知' : '尚未询问'}：提醒要靠系统通知才能准时送到。
    ${perm === 'denied' ? '请到系统设置里手动打开：Android：设置 &gt; 应用 &gt; 通知；iOS：设置 &gt; 通知。' : '请先允许通知，再设提醒。'}</div>
    ${perm === 'denied' ? '' : `<button class="btn btn-block" data-notif-request>开启通知</button>`}`}
    <label>提前多久提醒</label>
    <div class="seg">
      ${[5, 10, 15, 30].map((m) => `<button class="btn ${picked === m ? 'btn-on' : ''}" data-mins="${m}">${m} 分钟</button>`).join('')}
    </div>
    <p>设提醒会把这门课加入监听，并在上课前通知你。提醒存在手机系统里，App 关掉也能响。</p>
    <button class="btn btn-primary btn-block" data-remind-confirm ${perm === 'granted' ? '' : 'disabled'}>确认设置提醒</button>`,
    bind: () => {
      const sheet = $('#sheet')
      sheet.querySelectorAll('[data-mins]').forEach((b) => {
        b.addEventListener('click', () => {
          picked = Number((b as HTMLElement).dataset['mins'])
          try {
            void Preferences.set({ key: 'mob-remind-default', value: String(picked) })
          } catch {
            /* ignore */
          }
          remindDefault = picked
          paintSheet()
        })
      })
      const reqBtn = sheet.querySelector('[data-notif-request]')
      if (reqBtn) {
        reqBtn.addEventListener('click', async () => {
          if (guardDemo()) return
          const p = await engine.requestNotifPermission()
          if (p === 'granted') {
            toast('通知已开启')
            openSheet(remindSheetDef(courseId, date, slotIndex))
          } else {
            toast('通知仍未开启：请到系统设置里手动打开')
            openSheet(remindSheetDef(courseId, date, slotIndex))
          }
          render()
        })
      }
      const confirm = sheet.querySelector('[data-remind-confirm]')
      if (confirm) {
        confirm.addEventListener('click', async () => {
          if (guardDemo()) return
          const r = await engine.scheduleClassReminder(courseId, name, date, slotIndex, picked)
          toast(r.message)
          if (r.ok) {
            engine.watchCourse(courseId)
            closeSheet()
            render()
          }
        })
      }
    },
  }
}

// —— 扫码签到弹层（拍照 / 相册 → 识别 → 确认账号 → 签到） ——
function qrSheetDef(): SheetDef {
  const accounts = accountsView()
  return {
    kind: 'qr',
    html: () => `
    <h3>二维码签到</h3>
    <p>拍教室里的学习通签到码：先识别（只显示活动编号，不直接签），确认账号后点「确认签到」。二维码会话只放内存，10 分钟过期。</p>
    <button class="btn btn-primary btn-block" id="btn-qr-camera">拍照签到</button>
    <button class="btn btn-block" id="btn-qr-album">从相册选择</button>
    ${qrImageUrl ? `<img class="qr-preview" src="${qrImageUrl}" />` : ''}
    ${qrToken ? `
      <div class="kv"><span>活动编号</span><span>${esc(qrAid || '（码里没有 aid，按待处理签到匹配）')}</span></div>
      <div class="kv"><span>会话密钥</span><span>${esc(qrEncMasked)}</span></div>
      <label>用以下账号签到</label>
      ${accounts.map((a) => `
        <label class="check"><input type="checkbox" data-qr-acc="${esc(a.username)}" ${qrSelected.has(a.username) ? 'checked' : ''} /> ${esc(a.name || a.username)}（${esc(a.username)}）</label>`).join('')}
      <button class="btn btn-primary btn-block" id="btn-qr-confirm">确认签到</button>
      <button class="btn btn-block" id="btn-qr-share">分享给同学</button>
    ` : ''}
    <div id="qr-result"></div>
    <p>位置签到、手势签到不在这里处理：位置签到由检测到活动后自动按教师坐标 + 漂移提交（活动没带坐标时用该课的预设位置）；手势/拍照签到请在学习通 App 里手动完成。</p>`,
    bind: () => {
      const sheet = $('#sheet')
      const camBtn = sheet.querySelector('#btn-qr-camera')
      if (camBtn) camBtn.addEventListener('click', () => void pickQr(CameraSource.Camera))
      const albumBtn = sheet.querySelector('#btn-qr-album')
      if (albumBtn) albumBtn.addEventListener('click', () => void pickQr(CameraSource.Photos))
      sheet.querySelectorAll('[data-qr-acc]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const u = (cb as HTMLElement).dataset.qrAcc!
          if ((cb as HTMLInputElement).checked) qrSelected.add(u)
          else qrSelected.delete(u)
        })
      })
      const confirmBtn = sheet.querySelector('#btn-qr-confirm')
      if (confirmBtn) {
        confirmBtn.addEventListener('click', async () => {
          if (!qrToken) return
          const users = [...qrSelected]
          if (!users.length) {
            toast('请至少选一个账号')
            return
          }
          busy = true
          paintSheet()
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
            paintSheet()
            render()
          }
        })
      }
      const shareBtn = sheet.querySelector('#btn-qr-share')
      if (shareBtn) shareBtn.addEventListener('click', () => openSheet(shareSheetDef()))
    },
  }
}

// —— 分享给同学弹层（feat/share-qr） ——
// 手机 App 是独立运行的完整引擎，没有 HTTP 服务端，不能向同学的浏览器提供分享页，
// 所以这里不伪造链接：只讲清当前待处理活动与去电脑控制台创建分享的准确路径。
function shareSheetDef(): SheetDef {
  const pending = DEMO ? [] : engine.getPendingQrActivities()
  return {
    kind: 'share',
    html: () => `
    <h3>分享给同学</h3>
    <p>把这次二维码签到分享给同学：同学打开链接后，用他自己的超星账号登录签到，不会用到你的账号。链接 10 分钟有效，可随时撤销。</p>
    ${pending.length ? `
    <div class="kv"><span>待处理活动</span><span>${esc(pending.map((p) => p.courseName).join('、'))}</span></div>` : `
    <p>当前没有检测到的二维码签到活动：IM 检测到后，这里会列出课程名。</p>`}
    ${qrToken ? `
    <div class="kv"><span>已识别</span><span>活动编号 ${esc(qrAid || '（码里没有 aid）')}，会话密钥 ${esc(qrEncMasked)}</span></div>
    <p>这张码已经识别过了，去电脑控制台用同一张码创建分享即可。</p>` : `
    <p>还没有识别过的码分享不了：先点「扫码签到」拍下教室里的二维码完成识别。</p>`}
    <div class="warn-box">手机 App 不提供分享页：同学的浏览器需要连上一台在运行的电脑控制台。请在电脑上打开控制台 → 点「有二维码待签」→「分享给同学」，用同一张二维码创建分享链接。手机 App 本身不搭服务器，不会生成一个打不开的假链接。</div>
    <p>同一 Wi-Fi 下的同学可以直接打开链接；不在同一局域网时打不开（默认只做局域网，不会把服务暴露到公网）。</p>`,
    bind: () => {},
  }
}

async function pickQr(source: CameraSource): Promise<void> {
  if (guardDemo()) return
  try {
    const photo = await Camera.getPhoto({
      quality: 85,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source,
    })
    if (!photo.base64String) {
      toast('未拿到图片')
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
    openSheet(qrSheetDef())
    render()
  } catch (e: any) {
    if (String(e?.message || '').includes('cancel')) return
    toast(`识别失败：${e.message}`)
    paintSheet()
  }
}

// —— 课表页（按天阅读的列表视图；星期/日期快速切换） ——
function renderSchedule(): string {
  const ttStatus = timetableStatusView()
  const loadError = coursesLoadErrorView()
  const selDate = addDays(scheduleWeekStart, scheduleDay - 1)
  const list = dayClasses(selDate)
  const dayChips = WEEKDAYS.map((d) => {
    const date = addDays(scheduleWeekStart, d - 1)
    return `<button class="day-chip ${scheduleDay === d ? 'on' : ''}" data-schedule-day="${d}">
      <span class="dow">${WEEKDAY_NAMES[d]}</span>${date.getMonth() + 1}/${date.getDate()}
    </button>`
  }).join('')
  const weekLabel = `${scheduleWeekStart.getMonth() + 1}月${scheduleWeekStart.getDate()}日那周`

  let body = ''
  if (ttStatus.filled === 0 && !loadError) {
    body = `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">课表未导入</div><div class="s">还没填过课表：手动编辑，或者按过去的签到观测自动填充。</div></div>
    <button class="btn btn-primary btn-block" data-tt-edit>编辑课表</button>
    <button class="btn btn-block" data-tt-autofill>按签到观测自动填充</button></div>`
  } else if (ttStatus.filled === 0 && loadError) {
    body = `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">加载失败</div><div class="s">${esc(loadError)}</div></div>
    <button class="btn btn-primary btn-block" id="btn-refresh-courses">重试加载课程</button></div>`
  } else {
    body = `
    ${loadError ? `<div class="warn-box">课程列表加载失败：${esc(loadError)}。课表照常显示，但课程名可能对不上号，点「重试加载课程」再试一次。</div>` : ''}
    <div class="date-nav">
      <button class="btn btn-ghost" data-week-shift="-1" aria-label="上一周">‹</button>
      <div class="d">${esc(weekLabel)}<span class="sub">${dateKey(scheduleWeekStart) === dateKey(mondayOf(new Date())) ? '本周' : '非本周'}</span></div>
      <button class="btn btn-ghost" data-week-shift="1" aria-label="下一周">›</button>
    </div>
    ${dateKey(scheduleWeekStart) !== dateKey(mondayOf(new Date())) ? `<button class="btn btn-block" data-week-this>回到本周</button>` : ''}
    <div class="day-chips">${dayChips}</div>
    ${list.length ? `
    <div class="card">
      <h3>${WEEKDAY_NAMES[scheduleDay]} · ${selDate.getMonth() + 1}月${selDate.getDate()}日（${list.length} 节）</h3>
      <ul class="tl">
        ${list.map((item) => {
          const name = item.course?.courseName || `课程 ${item.courseId}`
          const rs = remindStatusOf(item, selDate)
          return `
          <li class="tl-item" data-course-open="${esc(String(item.courseId))}" data-slot="${item.slot.index}" data-date="${dateKey(selDate)}" role="button" tabindex="0">
            <div class="tl-time num">${esc(item.slot.startText)}<br/>${esc(item.slot.endText)}</div>
            <div class="tl-body">
              <div class="t">${courseDot(item.courseId || '')} ${esc(name)}</div>
              <div class="s">${esc(item.slot.label)} · ${esc(rs.label)}${item.course?.teacherName ? ` · ${esc(item.course.teacherName)}` : ''}${item.course ? '' : ' · 课程已不在列表中'}</div>
            </div>
          </li>`
        }).join('')}
      </ul>
      <p>点一节课查看时间、地点、备注和提醒。</p>
    </div>` : `
    <div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">这天没课</div><div class="s">${WEEKDAY_NAMES[scheduleDay]}没有排课。</div></div></div>`}
    <div class="card">
      <h3>课表（已填 ${ttStatus.filled}/${ttStatus.total} 格${ttStatus.complete ? '，已填满' : '，未填满'}）</h3>
      <p>课表模式按这张表识别上课时段；未填满的课表不会保存，填一半比没填更危险。</p>
      <button class="btn btn-block" data-tt-edit>编辑课表</button>
      <button class="btn btn-block" data-tt-autofill>按签到观测自动填充剩余空格</button>
    </div>`
  }

  const locs = DEMO ? [] : engine.getCommonLocations()
  return `
  ${body}
  <div class="card">
    <h3>常用位置（位置签到优先用）</h3>
    ${locs.map((l) => `
      <div class="list-item"><div class="row">
        <div><div class="t">${esc(l.name)}</div><div class="s">${esc(l.address || '')} · ${l.lat}, ${l.lon}</div></div>
        <button class="btn btn-danger" data-del-loc="${esc(l.id)}">删除</button>
      </div></div>`).join('') || '<p>暂无常用位置</p>'}
    <label>名称</label><input id="loc-name" placeholder="如：教学楼 A101" />
    <label>地址</label><input id="loc-addr" placeholder="地址（可空）" />
    <div class="row">
      <div style="flex:1"><label>纬度</label><input id="loc-lat" placeholder="lat" inputmode="decimal" /></div>
      <div style="flex:1"><label>经度</label><input id="loc-lon" placeholder="lon" inputmode="decimal" /></div>
    </div>
    <button class="btn btn-block" id="btn-loc-gps">用本机 GPS 填充经纬度</button>
    <button class="btn btn-primary btn-block" id="btn-add-loc">添加常用位置</button>
  </div>`
}

// —— 课表编辑弹层（改完先预览 + 冲突，确认后才保存；失败保留草稿） ——
function ttEditorDef(): SheetDef {
  if (!ttDraft) ttDraft = timetableView()
  const draft = ttDraft
  const courses = coursesView()
  return {
    kind: 'tt-edit',
    html: () => `
    <h3>编辑课表</h3>
    <p>周一至周五 × 8 节。改完点「预览并保存」，确认变更和冲突后才真正保存；保存失败时你填的内容不会丢。</p>
    <div class="tt-grid">
      <div class="h"></div>${WEEKDAYS.map((d) => `<div class="h">${WEEKDAY_NAMES[d]}</div>`).join('')}
      ${SLOTS.map((s) => `
        <div class="tt-slot">${s.label}<br/>${s.startText}</div>
        ${WEEKDAYS.map((d) => {
          const cur = (draft[String(d)] || [])[s.index] || ''
          return `<select data-tt="${d}:${s.index}">
            <option value="">—</option>
            ${courses.map((c) => `<option value="${esc(c.courseId)}" ${String(cur) === String(c.courseId) ? 'selected' : ''}>${esc(c.courseName)}</option>`).join('')}
          </select>`
        }).join('')}
      `).join('')}
    </div>
    <button class="btn btn-primary btn-block" data-tt-preview>预览并保存</button>`,
    bind: () => {
      const sheet = $('#sheet')
      sheet.querySelectorAll('[data-tt]').forEach((sel) => {
        sel.addEventListener('change', () => {
          if (!ttDraft) return
          const [d, s] = (sel as HTMLElement).dataset['tt']!.split(':')
          if (!ttDraft[d]) ttDraft[d] = SLOTS.map(() => null)
          ttDraft[d][Number(s)] = (sel as HTMLSelectElement).value || null
        })
      })
      sheet.querySelector('[data-tt-preview]')?.addEventListener('click', () => {
        if (!ttDraft) return
        ttPreviewError = ''
        openSheet(ttPreviewDef(ttDraft, '手动编辑'))
      })
    },
  }
}

interface TtChange {
  weekday: number
  slot: number
  fromId: string | null
  toId: string | null
}
function computeTtPreview(input: Record<string, (string | null)[]>): {
  changes: TtChange[]
  conflicts: string[]
  emptyCount: number
} {
  const current = timetableView()
  const changes: TtChange[] = []
  const conflicts: string[] = []
  let emptyCount = 0
  for (const d of WEEKDAYS) {
    for (const s of SLOTS) {
      const to = (input[String(d)] || [])[s.index] || null
      const from = (current[String(d)] || [])[s.index] || null
      if (!to) emptyCount++
      if (String(from || '') !== String(to || '')) {
        changes.push({ weekday: d, slot: s.index, fromId: from, toId: to })
        if (from && to && from !== to) {
          conflicts.push(`${WEEKDAY_NAMES[d]} ${SLOTS[s.index].label}：${courseNameOf(from) || from} → ${courseNameOf(to) || to}（覆盖原课程）`)
        }
        if (to && !courseOf(to)) {
          conflicts.push(`${WEEKDAY_NAMES[d]} ${SLOTS[s.index].label}：课程 ${to} 已不在课程列表中`)
        }
      }
    }
  }
  return { changes, conflicts, emptyCount }
}

function ttPreviewDef(input: Record<string, (string | null)[]>, source: string): SheetDef {
  const { changes, conflicts, emptyCount } = computeTtPreview(input)
  const canSave = emptyCount === 0
  return {
    kind: 'tt-preview',
    html: () => `
    <h3>保存前确认（${esc(source)}）</h3>
    ${changes.length === 0
      ? '<p>没有任何改动，不用保存。</p>'
      : `<p>本次改动 ${changes.length} 格：</p>
      ${changes.slice(0, 20).map((c) => `
        <div class="kv"><span>${WEEKDAY_NAMES[c.weekday]} ${SLOTS[c.slot].label}</span><span>${c.fromId ? esc(courseNameOf(c.fromId) || c.fromId) : '空'} → ${c.toId ? esc(courseNameOf(c.toId) || c.toId) : '空'}</span></div>`).join('')}
      ${changes.length > 20 ? `<p>……还有 ${changes.length - 20} 格改动</p>` : ''}`}
    ${conflicts.length ? `<div class="warn-box">冲突（${conflicts.length} 条）：<br/>${conflicts.map((c) => esc(c)).join('<br/>')}</div>` : '<p>没有冲突。</p>'}
    ${!canSave ? `<div class="warn-box">还有 ${emptyCount} 格未填：未填满的课表不会保存（填一半比没填更危险）。请先把空格填满，或回到编辑页继续填。</div>` : ''}
    ${ttPreviewError ? `<div class="danger-box">${esc(ttPreviewError)}</div>` : ''}
    <button class="btn btn-primary btn-block" data-tt-confirm ${canSave && changes.length ? '' : 'disabled'}>确认保存</button>
    <button class="btn btn-block" data-tt-back-edit>回到编辑继续改</button>`,
    bind: () => {
      const sheet = $('#sheet')
      sheet.querySelector('[data-tt-back-edit]')?.addEventListener('click', () => {
        openSheet(ttEditorDef())
      })
      sheet.querySelector('[data-tt-confirm]')?.addEventListener('click', () => {
        if (guardDemo()) return
        const r = engine.saveTimetableInput(input)
        if (r.ok) {
          ttDraft = null
          ttPreviewError = ''
          toast(r.message || '课表已保存')
          closeSheet()
          render()
        } else {
          // 保存失败：草稿还在，错误留在预览页里，用户改完可再试
          ttPreviewError = r.message || '保存失败'
          toast('保存失败：草稿已保留')
          paintSheet()
        }
      })
    },
  }
}

// —— 记录页（列表 + 日期/课程/状态筛选；本地记录一律待核对） ——
function renderRecords(): string {
  const all = [...historyView()].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
  const now = Date.now()
  const todayStart = startOfDay(new Date()).getTime()
  const courseNames = [...new Set(all.map((r) => r.courseName || '').filter(Boolean))].sort()
  const filtered = all.filter((r) => {
    const ts = r.timestamp || 0
    if (recFilter.range === 'today' && ts < todayStart) return false
    if (recFilter.range === '7d' && ts < now - 7 * 86400000) return false
    if (recFilter.course && r.courseName !== recFilter.course) return false
    if (recFilter.status === 'ok' && !r.success) return false
    if (recFilter.status === 'fail' && r.success) return false
    return true
  })
  const okCount = all.filter((r) => r.success).length
  const pending7d = all.filter((r) => (r.timestamp || 0) >= now - 7 * 86400000).length
  const hasFilter = recFilter.range !== 'all' || recFilter.course !== '' || recFilter.status !== 'all'
  const typeLabel: Record<string, string> = { normal: '普通签到', location: '位置签到', qr: '二维码签到' }

  return `
  <div class="info-box">本地记录不等于官方回执，最终考勤以学习通官方记录为准。目前没有任何回查超星出勤结果的接口，所以这里的记录一律标「待核对」；「官方确认」只在真的拿到可信来源时才出现。</div>
  <div class="stat-row" style="margin-bottom:12px">
    <div class="stat"><div class="v num">${all.length}</div><div class="k">全部记录</div></div>
    <div class="stat"><div class="v num">${okCount}</div><div class="k">成功</div></div>
    <div class="stat"><div class="v num">${pending7d}</div><div class="k">过去 7 天待核对</div></div>
  </div>
  <div class="filter-row">
    ${(['all', 'today', '7d'] as const).map((v) => `<button class="fchip ${recFilter.range === v ? 'on' : ''}" data-rec-range="${v}">${v === 'all' ? '全部日期' : v === 'today' ? '今天' : '近 7 天'}</button>`).join('')}
    ${(['all', 'ok', 'fail'] as const).map((v) => `<button class="fchip ${recFilter.status === v ? 'on' : ''}" data-rec-status="${v}">${v === 'all' ? '全部状态' : v === 'ok' ? '成功' : '失败'}</button>`).join('')}
  </div>
  <div class="card" style="padding:12px 16px">
    <label style="margin-top:0">按课程筛选</label>
    <select id="rec-course">
      <option value="">全部课程</option>
      ${courseNames.map((n) => `<option value="${esc(n)}" ${recFilter.course === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
    </select>
    ${hasFilter ? `<button class="btn btn-block" data-rec-clear>清空筛选</button>` : ''}
  </div>
  <div class="card">
    <h3>签到记录（${filtered.length} 条）</h3>
    ${filtered.length ? filtered.map((r) => `
      <div class="list-item">
        <div class="t">${courseDot(courseIdByName(r.courseName))} ${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span> <span class="verify">本人记录 · 待核对</span></div>
        <div class="s">${esc(r.accountName || r.account)} · ${esc(typeLabel[r.type] || '签到')} · ${r.timestamp ? esc(fmtDateTime(r.timestamp)) : ''}</div>
        ${r.message ? `<div class="s">${esc(r.message)}</div>` : ''}
        <div class="s">来源：本 App 本地记录（检测到活动后自动处理的结果）</div>
      </div>`).join('') : `
      <div class="empty">${ICON_EMPTY_HISTORY}<div class="t">没有符合条件的记录</div><div class="s">筛选条件还在上面留着，改一下日期或课程就能再看。<br/>也可以直接清空筛选。</div></div>
      ${hasFilter ? `<button class="btn btn-block" data-rec-clear>清空筛选</button>` : ''}`}
  </div>`
}

// —— 设置页（提醒真实权限状态 / 显示 / 签到检测 / 账号 / 本地数据 / 关于 / 日志） ——
function renderSettings(): string {
  const cfg = DEMO ? null : engine.getConfig()
  const st = DEMO ? null : engine.getStatus()
  const perm = DEMO ? 'granted' : engine.getNotifPermission()
  const permText: Record<string, string> = {
    granted: '已授权',
    denied: '未授权',
    prompt: '尚未询问',
    'prompt-with-rationale': '尚未询问',
    unknown: '无法确认',
  }
  const accounts = accountsView()
  const history = historyView()

  return `
  <div class="card">
    <h3>提醒</h3>
    <div class="kv"><span>通知权限</span><span>${permText[perm] || '无法确认'}</span></div>
    ${perm === 'granted'
      ? '<p>通知已授权：上课提醒和签到结果通知可以正常送达。</p>'
      : perm === 'denied'
        ? '<p>通知未授权：提醒和签到结果通知都发不出去。请到系统设置里手动打开：Android：设置 &gt; 应用 &gt; 通知；iOS：设置 &gt; 通知。打开后回到这里点「刷新权限状态」确认。</p>'
        : perm === 'unknown'
          ? '<p>当前环境查不到通知权限状态（可能是 Web 预览环境）。在真机上会显示已授权 / 未授权。</p>'
          : '<p>还没问过你要不要开通知。点「开启通知」会弹出系统授权框；拒绝后这里会如实显示未授权。</p>'}
    <div class="row">
      ${perm !== 'granted' && perm !== 'denied' ? `<button class="btn btn-primary" style="flex:1" id="btn-notif-request">开启通知</button>` : ''}
      <button class="btn" style="flex:1" id="btn-notif-refresh">刷新权限状态</button>
    </div>
    <label>默认提醒提前量</label>
    <div class="seg">
      ${[5, 10, 15, 30].map((m) => `<button class="btn ${remindDefault === m ? 'btn-on' : ''}" data-remind-default="${m}">${m} 分钟</button>`).join('')}
    </div>
    <p>在「今天」页或课程详情里点「设置提醒」时，默认按这个提前量通知。</p>
  </div>
  <div class="card">
    <h3>显示</h3>
    <label>主题</label>
    <div class="seg">
      ${(['system', 'light', 'dark'] as const).map((v) => `<button class="btn ${themePref === v ? 'btn-on' : ''}" data-theme="${v}">${v === 'system' ? '跟随系统' : v === 'light' ? '浅色' : '深色'}</button>`).join('')}
    </div>
    <label>学期开始日期（用于算教学周）</label>
    <input id="set-semester" type="date" value="${esc(semesterStartView() || '')}" />
    <p>按周一为周首算：学期开始日期所在的周是第 1 周。不填时今天页不显示周数，不会编一个周数给你。</p>
    <button class="btn btn-block" id="btn-save-semester">保存学期开始日期</button>
  </div>
  <div class="card">
    <h3>签到检测</h3>
    ${!DEMO && st ? `
    <div class="kv"><span>检测方式</span><span>${esc(engine.MODE_LABEL[st.mode])}</span></div>
    <div class="kv"><span>IM 连接</span><span>${st.imConnected ? '已连接' : st.imAvailable ? '未连接' : '不可用'}</span></div>
    <div class="kv"><span>轮询</span><span>${st.pollRunning ? '运行中' : '未运行'}</span></div>
    <div class="kv"><span>上次扫描</span><span>${st.lastScanAt ? esc(fmtTime(st.lastScanAt)) : '—'}</span></div>
    ${st.lastScanError ? `<div class="kv"><span>扫描异常</span><span>${esc(st.lastScanError)}</span></div>` : ''}` : ''}
    ${(['hybrid', 'poll', 'im', 'timetable'] as engine.DetectionMode[]).map((m) => `
      <div class="mode-row ${!DEMO && st?.mode === m ? 'on' : ''}" data-mode="${m}">
        <div class="mode-radio"></div>
        <div><div class="t">${engine.MODE_LABEL[m]}</div><div class="s">${engine.MODE_DESC[m]}</div></div>
      </div>`).join('')}
    <p>IM 是首选实时通道；轮询是兜底，不会删——IM 未经真实课堂验证通过前，轮询是唯一已验证通道。等真实课堂验证 IM 成功后，下一步再删轮询。</p>
    <label>轮询间隔（秒，默认 30）</label>
    <input id="set-poll" type="number" min="10" value="${Math.round(((cfg?.listener as any)?.pollInterval || 30000) / 1000)}" />
    <label>位置签到漂移半径（米，5–30，默认 10）</label>
    <input id="set-radius" type="number" min="5" max="30" value="${(cfg?.geo as any)?.locationRadius || 10}" />
    <label class="check"><input type="checkbox" id="set-drift" ${(cfg?.checkin as any)?.antiDetect?.gpsDrift ? 'checked' : ''} /> 位置签到 GPS 漂移（防检测）</label>
    <button class="btn btn-block" id="btn-save-settings">保存设置（重启监听生效）</button>
    <div class="info-box" style="margin-top:12px">位置签到怎么报上去：优先用教师发布的坐标，在它周围 10 米内随机取一个点提交（漂移），多人签到不会撞在同一个点上；活动没带坐标时用该课的预设位置。实话：超星的虚拟定位判定是事后抽查式的，教师端会直接标红提示，签到当时显示成功不等于没被发现；不要关漂移、不要把半径设得过大、不要用云服务器 IP 提交。</div>
    <p>移动端不支持代理：config 里的代理设置会被忽略。</p>
  </div>
  <div class="card">
    <h3>账号</h3>
    ${accounts.map((a) => `
      <div class="list-item">
        <div class="row">
          <div><div class="t">${esc(a.name || a.username)}</div><div class="s">${esc(a.username)}${a.schoolname ? ` · ${esc(a.schoolname)}` : ''}</div></div>
          <button class="btn btn-danger" data-del-acc="${esc(a.username)}">删除</button>
        </div>
      </div>`).join('') || '<p>尚未添加账号</p>'}
    <label>手机号 / 学号</label>
    <input id="acc-user" placeholder="学习通账号" autocomplete="off" />
    <label>密码</label>
    <input id="acc-pass" type="password" placeholder="学习通密码（加密存储，不上传）" />
    <button class="btn btn-primary btn-block" id="btn-add-acc">添加账号并登录</button>
    <p>密码经 AES 加密后存 config.yaml，密钥在系统安全存储（Keychain / Keystore）。桌面 DPAPI 密文在手机上读不出来，需重新输入一次密码。</p>
  </div>
  <div class="card">
    <h3>本地数据</h3>
    <div class="kv"><span>签到记录</span><span class="num">${history.length} 条</span></div>
    <div class="kv"><span>已设提醒</span><span class="num">${DEMO ? 0 : engine.getClassReminders().length} 条</span></div>
    <p>导出一份本地数据（账号密码已隐去，只留账号名；含课表、签到记录、已设提醒），JSON 文件。</p>
    ${exportState === 'working' ? '<p>正在准备导出文件…</p>' : ''}
    ${exportState === 'done' ? '<p>导出文件已生成（已触发下载）。</p>' : ''}
    ${exportState === 'error' ? `<div class="danger-box">导出失败：${esc(exportError)}</div>` : ''}
    <button class="btn btn-block" id="btn-export" ${exportState === 'working' ? 'disabled' : ''}>${exportState === 'error' ? '重试导出' : '导出本地数据'}</button>
  </div>
  <div class="card">
    <h3>关于</h3>
    <p>学习通自动签到 ${APP_VERSION} · 纯开源，无广告、无会员、无付费墙。</p>
    <div class="kv"><span>当前版本</span><span>${APP_VERSION}</span></div>
    ${updateState === 'checking' ? '<p>正在检查更新…</p>' : ''}
    ${updateState === 'latest' ? '<p>已是最新版本。</p>' : ''}
    ${updateState === 'newer' ? `<p>发现新版本 ${esc(updateTag)}：请到 GitHub Releases 下载安装包（App 内不自动下载安装）。</p>` : ''}
    ${updateState === 'error' ? `<div class="danger-box">检查更新失败：${esc(updateError)}</div>` : ''}
    <button class="btn btn-block" id="btn-check-update" ${updateState === 'checking' ? 'disabled' : ''}>${updateState === 'error' ? '重试检查更新' : '检查更新'}</button>
    <p>签到引擎与桌面版共用同一份代码；检测不到签到时请先确认：账号 Cookie 有效、课程在监听列表、检测模式正确。</p>
  </div>
  <div class="card">
    <h3>运行日志</h3>
    <div class="log">${DEMO ? '演示模式：没有真实运行日志。' : engine.getLogs().slice(0, 30).map((l) => `<div><b>${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div>
  </div>`
}

// —— 渲染总入口 ——
function render(): void {
  // 正在输入时不重绘，避免焦点丢失
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return
  renderStatus()
  const el = page()
  if (DEMO) {
    el.innerHTML =
      tab === 'today' ? renderToday() : tab === 'schedule' ? renderSchedule() : tab === 'records' ? renderRecords() : renderSettings()
  } else if (fatalError) {
    el.innerHTML = renderFatal()
  } else if (!engine.getStatus().booted) {
    el.innerHTML = renderBoot()
  } else {
    el.innerHTML =
      tab === 'today' ? renderToday() : tab === 'schedule' ? renderSchedule() : tab === 'records' ? renderRecords() : renderSettings()
  }
  bindPage()
  paintSheet()
}

function bindPage(): void {
  // 启动重试（骨架页 / 错误卡）
  const retryBtn = $('#btn-boot-retry')
  if (retryBtn) retryBtn.addEventListener('click', () => location.reload())

  // 今天页：日期切换
  page().querySelectorAll('[data-day-shift]').forEach((b) => {
    b.addEventListener('click', () => {
      viewedDate = startOfDay(addDays(viewedDate, Number((b as HTMLElement).dataset.dayShift)))
      render()
    })
  })
  const backToday = $('[data-back-today]')
  if (backToday) backToday.addEventListener('click', () => {
    viewedDate = startOfDay(new Date())
    render()
  })
  // 今天页：打开学习通
  page().querySelectorAll('[data-open-learn]').forEach((b) => {
    b.addEventListener('click', () => {
      window.open(LEARN_URL, '_blank', 'noopener')
    })
  })
  // 今天页 / 课程详情：设置提醒
  page().querySelectorAll('[data-remind]').forEach((b) => {
    b.addEventListener('click', () => {
      const courseId = (b as HTMLElement).dataset['remind']!
      const slotIndex = Number((b as HTMLElement).dataset['slot']!)
      const date = (b as HTMLElement).dataset['date'] ? new Date((b as HTMLElement).dataset['date'] + 'T00:00:00') : viewedDate
      openSheet(remindSheetDef(courseId, date, slotIndex))
    })
  })
  // 跳转
  const gotoSchedule = $('[data-goto-schedule]')
  if (gotoSchedule) gotoSchedule.addEventListener('click', () => switchTab('schedule'))
  const gotoRecords = $('[data-goto-records]')
  if (gotoRecords) gotoRecords.addEventListener('click', () => switchTab('records'))
  const gotoSettings = $('[data-goto-settings]')
  if (gotoSettings) gotoSettings.addEventListener('click', () => switchTab('settings'))
  // 时间轴 / 课表列表：点课程开详情弹层
  page().querySelectorAll('[data-course-open]').forEach((item) => {
    const open = () => {
      const courseId = (item as HTMLElement).dataset.courseOpen!
      const slotIndex = Number((item as HTMLElement).dataset['slot']!)
      const dateAttr = (item as HTMLElement).dataset['date']
      const date = dateAttr ? new Date(dateAttr + 'T00:00:00') : viewedDate
      openSheet(courseSheetDef(courseId, date, slotIndex))
    }
    item.addEventListener('click', open)
    item.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') open()
    })
  })
  // 扫码入口（今天页）
  const openQr = $('[data-open-qr]')
  if (openQr) openQr.addEventListener('click', () => openSheet(qrSheetDef()))
  // 分享入口（今天页，仅有待处理二维码活动时渲染）
  const openShare = $('[data-open-share]')
  if (openShare) openShare.addEventListener('click', () => openSheet(shareSheetDef()))
  // 立即扫描
  const scanBtn = $('#btn-scan')
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      if (guardDemo()) return
      busy = true
      render()
      try {
        await engine.scanOnce('手动扫描')
        toast('扫描完成')
      } catch (e: any) {
        toast(`扫描失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 刷新课程
  page().querySelectorAll('#btn-refresh-courses').forEach((b) => {
    b.addEventListener('click', async () => {
      if (guardDemo()) return
      try {
        await engine.refreshCourses()
        toast('课程列表已刷新')
      } catch (e: any) {
        toast(`刷新失败：${e.message}`)
      }
      render()
    })
  })
  // 课表页：星期/周切换
  page().querySelectorAll('[data-schedule-day]').forEach((b) => {
    b.addEventListener('click', () => {
      scheduleDay = Number((b as HTMLElement).dataset.scheduleDay)
      render()
    })
  })
  page().querySelectorAll('[data-week-shift]').forEach((b) => {
    b.addEventListener('click', () => {
      scheduleWeekStart = addDays(scheduleWeekStart, Number((b as HTMLElement).dataset.weekShift) * 7)
      render()
    })
  })
  const weekThis = $('[data-week-this]')
  if (weekThis) weekThis.addEventListener('click', () => {
    scheduleWeekStart = mondayOf(new Date())
    scheduleDay = todayWeekday()
    render()
  })
  // 课表页：编辑 / 自动填充
  page().querySelectorAll('[data-tt-edit]').forEach((b) => {
    b.addEventListener('click', () => {
      if (guardDemo()) return
      ttDraft = timetableView()
      ttPreviewError = ''
      openSheet(ttEditorDef())
    })
  })
  page().querySelectorAll('[data-tt-autofill]').forEach((b) => {
    b.addEventListener('click', () => {
      if (guardDemo()) return
      const courses = engine.getCourses()
      const nameOf = (id: string) => courses.find((c) => String(c.courseId) === id)?.courseName || id
      const r = suggestFromObservations(getObservations(), nameOf)
      ttDraft = r.table as Record<string, (string | null)[]>
      ttPreviewError = ''
      toast(`按观测推断出 ${r.filled} 格，请核对后确认保存`)
      openSheet(ttPreviewDef(ttDraft, '按签到观测自动填充'))
    })
  })
  // 课表页：常用位置
  const gpsBtn = $('#btn-loc-gps')
  if (gpsBtn) {
    gpsBtn.addEventListener('click', async () => {
      if (guardDemo()) return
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
      if (guardDemo()) return
      const name = ($('#loc-name') as HTMLInputElement).value.trim()
      const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
      const address = ($('#loc-addr') as HTMLInputElement).value.trim()
      if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
        toast('请填写名称和正确的经纬度')
        return
      }
      engine.addCommonLocationInput({ name, address, lat, lon })
      toast('常用位置已添加')
      render()
    })
  }
  page().querySelectorAll('[data-del-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      if (guardDemo()) return
      engine.removeCommonLocation((b as HTMLElement).dataset.delLoc!)
      toast('已删除')
      render()
    })
  })
  // 记录页：筛选
  page().querySelectorAll('[data-rec-range]').forEach((b) => {
    b.addEventListener('click', () => {
      recFilter.range = (b as HTMLElement).dataset.recRange as typeof recFilter.range
      render()
    })
  })
  page().querySelectorAll('[data-rec-status]').forEach((b) => {
    b.addEventListener('click', () => {
      recFilter.status = (b as HTMLElement).dataset.recStatus as typeof recFilter.status
      render()
    })
  })
  const recCourse = $('#rec-course') as HTMLSelectElement | null
  if (recCourse) {
    recCourse.addEventListener('change', () => {
      recFilter.course = recCourse.value
      render()
    })
  }
  page().querySelectorAll('[data-rec-clear]').forEach((b) => {
    b.addEventListener('click', () => {
      recFilter = { range: 'all', course: '', status: 'all' }
      render()
    })
  })
  // 设置页：通知权限
  const notifReq = $('#btn-notif-request')
  if (notifReq) {
    notifReq.addEventListener('click', async () => {
      if (guardDemo()) return
      const p = await engine.requestNotifPermission()
      toast(p === 'granted' ? '通知已开启' : p === 'denied' ? '通知被拒绝：请到系统设置里手动打开' : '通知仍未开启')
      render()
    })
  }
  const notifRefresh = $('#btn-notif-refresh')
  if (notifRefresh) {
    notifRefresh.addEventListener('click', async () => {
      if (guardDemo()) return
      await engine.refreshNotifPermission()
      toast('权限状态已刷新')
      render()
    })
  }
  page().querySelectorAll('[data-remind-default]').forEach((b) => {
    b.addEventListener('click', async () => {
      remindDefault = Number((b as HTMLElement).dataset.remindDefault)
      try {
        await Preferences.set({ key: 'mob-remind-default', value: String(remindDefault) })
      } catch {
        /* ignore */
      }
      toast(`默认提醒提前量：${remindDefault} 分钟`)
      render()
    })
  })
  // 设置页：主题
  page().querySelectorAll('[data-theme]').forEach((b) => {
    b.addEventListener('click', () => {
      void setThemePref((b as HTMLElement).dataset['theme'] as ThemePref)
    })
  })
  // 设置页：学期开始日期
  const saveSemester = $('#btn-save-semester')
  if (saveSemester) {
    saveSemester.addEventListener('click', () => {
      if (guardDemo()) return
      const cfg = engine.getConfig()
      if (!cfg) return
      const v = ($('#set-semester') as HTMLInputElement).value.trim()
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
        toast('日期格式不对，请用 YYYY-MM-DD')
        return
      }
      cfg.semesterStart = v || undefined
      engine.saveConfig()
      toast(v ? '学期开始日期已保存' : '已清除学期开始日期')
      render()
    })
  }
  // 设置页：检测模式切换
  page().querySelectorAll('[data-mode]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (guardDemo()) return
      const m = (b as HTMLElement).dataset['mode'] as engine.DetectionMode
      busy = true
      render()
      try {
        await engine.setMode(m)
        toast(`已切换：${engine.MODE_LABEL[m]}`)
      } catch (e: any) {
        toast(`切换失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  })
  // 设置页：保存检测设置
  const saveSet = $('#btn-save-settings')
  if (saveSet) {
    saveSet.addEventListener('click', async () => {
      if (guardDemo()) return
      const cfg = engine.getConfig()
      if (!cfg) return
      const sec = parseInt(($('#set-poll') as HTMLInputElement).value, 10)
      if (!Number.isNaN(sec) && sec >= 10) (cfg.listener as any).pollInterval = sec * 1000
      const radius = parseInt(($('#set-radius') as HTMLInputElement).value, 10)
      if (!Number.isNaN(radius)) {
        const v = engine.setLocationRadius(radius)
        ;($('#set-radius') as HTMLInputElement).value = String(v)
      }
      ;(cfg.checkin as any).antiDetect.gpsDrift = ($('#set-drift') as HTMLInputElement).checked
      engine.saveConfig()
      await engine.setMode(engine.getStatus().mode)
      toast('设置已保存')
      render()
    })
  }
  // 设置页：账号
  const addAcc = $('#btn-add-acc')
  if (addAcc) {
    addAcc.addEventListener('click', async () => {
      if (guardDemo()) return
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
      } catch (e: any) {
        toast(`登录失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  page().querySelectorAll('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (guardDemo()) return
      await engine.removeAccount((b as HTMLElement).dataset.delAcc!)
      toast('账号已删除')
      render()
    })
  })
  // 设置页：导出本地数据
  const exportBtn = $('#btn-export')
  if (exportBtn) {
    exportBtn.addEventListener('click', () => void doExport())
  }
  // 设置页：检查更新
  const updateBtn = $('#btn-check-update')
  if (updateBtn) {
    updateBtn.addEventListener('click', () => void doCheckUpdate())
  }
}

function switchTab(next: Tab): void {
  tab = next
  document.querySelectorAll('.tab').forEach((x) => {
    const on = (x as HTMLElement).dataset['tab'] === next
    x.classList.toggle('active', on)
    if (on) x.setAttribute('aria-current', 'page')
    else x.removeAttribute('aria-current')
  })
  closeSheet()
  render()
}

// —— 导出本地数据（显示实际进度、失败原因和重试入口） ——
async function doExport(): Promise<void> {
  if (DEMO) {
    toast('演示模式：不会导出真实数据')
    return
  }
  exportState = 'working'
  exportError = ''
  render()
  try {
    const payload = {
      app: 'Superstar-checkin',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      accounts: accountsView().map((a) => ({ username: a.username, name: a.name, schoolname: a.schoolname })),
      timetable: timetableView(),
      history: historyView(),
      reminders: engine.getClassReminders(),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `checkin-export-${dateKey(new Date())}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    exportState = 'done'
  } catch (e: any) {
    exportState = 'error'
    exportError = e?.message || '未知错误'
  }
  render()
}

// —— 检查更新（GitHub Releases 最新 tag；失败给原因 + 重试） ——
function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [base, pre] = v.split('-')
    return { nums: base.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || '' }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const d = (pa.nums[i] || 0) - (pb.nums[i] || 0)
    if (d !== 0) return d
  }
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1 // 正式版 > 预发布
  if (!pb.pre) return -1
  return pa.pre < pb.pre ? -1 : 1
}

async function doCheckUpdate(): Promise<void> {
  updateState = 'checking'
  updateError = ''
  updateTag = ''
  render()
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10000)
    let res: Response
    try {
      res = await fetch('https://api.github.com/repos/liixnglinb/Superstar-checkin/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctrl.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`)
    const j = await res.json()
    const tag = String(j.tag_name || '').replace(/^v/, '')
    if (!tag) throw new Error('没读到版本号')
    updateTag = tag
    updateState = compareVersions(tag, APP_VERSION) > 0 ? 'newer' : 'latest'
  } catch (e: any) {
    updateState = 'error'
    updateError = String(e?.name || '') === 'AbortError' ? '请求超时（10 秒），请检查网络后重试' : e?.message || '网络异常，请检查网络后重试'
  }
  render()
}

async function boot(): Promise<void> {
  const bootStartedAt = Date.now()
  // BootGuard：启动开始先记一条 starting；连续 2 次死在 starting，
  // 本次自动进安全模式（清可疑缓存、重置检测方式），而不是无限重试黑屏
  let guard: { safeMode: boolean; deaths: number }
  try {
    guard = beginBoot(localStorage, bootStartedAt)
  } catch {
    guard = { safeMode: false, deaths: 0 }
  }
  if (guard.safeMode) {
    safeMode = true
    // 清可疑缓存：WebView 本地/会话存储 + Cache API；检测方式重置回混合。
    // 账号与 config.yaml 不动——那是用户数据，绝不能因为启动失败就删掉。
    try { localStorage.clear() } catch { /* 存储不可用就跳过 */ }
    try { sessionStorage.clear() } catch { /* ignore */ }
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys()
        await Promise.all(keys.map((k) => caches.delete(k)))
      }
    } catch { /* ignore */ }
    try { await Preferences.remove({ key: engine.MODE_KEY }) } catch { /* ignore */ }
    // 清完后重新记一条 starting（计数已清零，正常起步）
    try { beginBoot(localStorage, Date.now()) } catch { /* ignore */ }
  }
  // 主题尽早落下，避免闪烁；跟随系统时监听系统切换
  void loadThemePref()
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (themePref === 'system') applyTheme()
  })
  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => {
      switchTab((b as HTMLElement).dataset['tab'] as Tab)
    })
  })
  // 弹层：点遮罩关、Esc 关、Android 返回键（history）关
  const mask = $('#sheet-mask')
  if (mask) mask.addEventListener('click', () => closeSheet())
  window.addEventListener('popstate', onSheetPopState)
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && sheetDef) closeSheet()
  })
  engine.onEngineChange(() => render())
  // 兜底：启动期任何未捕获异常都变成可读的错误卡，不再无声黑屏
  window.addEventListener('error', (ev) => {
    if (DEMO || engine.getStatus().booted) return
    fatalError = `启动异常：${ev.message || '未知错误'}`
    render()
  })
  window.addEventListener('unhandledrejection', (ev) => {
    if (DEMO || engine.getStatus().booted) return
    fatalError = `启动异常：${String((ev as any).reason?.message || (ev as any).reason || '未知错误')}`
    render()
  })
  // 演示模式：不启动引擎（不读真实配置、不起监听），直接用演示数据渲染
  if (DEMO) {
    render()
    return
  }
  // 看门狗：30 秒本地初始化还没完成，明确告诉用户而不是一直转
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      fatalError = '启动超时（30 秒）：本地初始化没有完成，请点“重试启动”，或重启 App 再试。'
      render()
    }
  }, 30000)
  // 先渲染骨架屏 + 进度，再后台启动引擎
  render()
  try {
    await engine.bootEngine({ autoStartListeners: !safeMode })
  } catch (e: any) {
    fatalError = e.message || '启动失败'
  }
  // 核心状态最短保持 1500ms，防启动闪烁
  const wait = remainingHold(bootStartedAt, Date.now())
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  render()
  // 首屏成功渲染后才标 running：这次启动算活下来了
  if (!fatalError && engine.getStatus().booted) {
    try { markRunning(localStorage, Date.now()) } catch { /* ignore */ }
  }
  if (safeMode && !fatalError) {
    toast('安全模式：已清理可疑缓存，监听未自动启动，请手动扫描一次')
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void boot()
})
