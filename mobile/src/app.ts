/**
 * 移动端 UI 入口（3 个 Tab：签到 / 课程课表 / 我的）。
 *
 * 信息优先级：签到绝对优先（实时监听状态 + 位置签到 / 扫码·签到码两大入口），
 * 课程课表退居二线（分段控制器切换「今日课表 / 全部课程」），我的管账号、推送与主题。
 * 位置签到自动完成；二维码签到等用户扫码确认；普通签到、拍照签到、手势签到等不支持的类型本应用一律不处理（不签、不提醒），用户自己在学习通里签。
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
  recordStuckDeath,
  heartbeat,
  BOOT_KEY,
} from './boot-guard'
import { backupFsSnapshot } from './mobile-fs'
import { APP_VERSION } from './version'
import { saveDonateQr } from './donate-native'
import {
  checkForUpdate,
  checkPreviewUpdate,
  fetchLatestStableApk,
  readAutoUpdate,
  writeAutoUpdate,
  rankSources,
  pickFastest,
  hasInAppUpdater,
  startInAppDownload,
  getDownloadProgress,
  installDownloaded,
  openInstallPermissionSettings,
  fileNameFromUrl,
  formatBytes,
  fetchReleaseNotesSince,
  REPO_URL,
  type UpdateCheckResult,
  type SourceProbe,
  type ReleaseNote,
  type NoteItem,
} from './update'
import { Capacitor } from '@capacitor/core'
import { platform } from './platform'
import { runGuardCheck, showGuardBlock, startGuardWatch } from './guard'
import { applySystemBars } from './system-bars'
import { fetchSystemAccent } from './system-accent'
import type { LocationPickerHandle } from './location-picker'
import { bindMobileShellNavigation, hapticLight, hapticSelection, hapticSuccess, hapticError, hapticsEnabled, setHapticsEnabled, type MainTab } from './ui-navigation'
import { bindOnce } from './bind-once'
import {
  startKeepAlive,
  isIgnoringBatteryOptimizations,
  requestIgnoreBatteryOptimizations,
} from './keep-alive'
import { SLOTS, WEEKDAYS } from '../../src/providers/timetable'
// 扫码确认卡要显示真实课名：按 aid 只读二维码待处理项（引擎内部用的就是这一个模块实例）
import { peekPendingQr } from '../../src/providers/sign-state'
import { wgs84ToGcj02 } from '../../src/utils/gcj'
import { humanizeImError } from '../../src/utils/im-status'

type Tab = MainTab

/** 版本号唯一来源见 mobile/src/version.ts（build-meta.json / Android versionName 也读它） */

let tab: Tab = 'checkin'
/** 全屏选点器句柄（同一时间只允许一个） */
let activePicker: LocationPickerHandle | null = null
let embedPicker: LocationPickerHandle | null = null
let pickerRequestToken = 0
function closePicker(): void {
  pickerRequestToken++
  activePicker?.close()
  activePicker = null
  embedPicker?.close()
  embedPicker = null
}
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
const ICON_EYE_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>'
const ICON_EYE_OFF_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.2A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.3 4.1"/><path d="M6.6 6.7A17 17 0 0 0 2 12s3.6 6 10 6a9.8 9.8 0 0 0 4.5-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>'
/** 正在设置预设位置的课程（课程详情弹层内表单用） */
let presetEdit: { courseId: string; courseName: string } | null = null

/* 分享弹窗用的线性图标（24px，与全站图标同一套画法） */
const ICON_SHARE_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>'
const ICON_PHONE_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>'
const ICON_GLOBE_24 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14.5 14.5 0 0 1 0 18 14.5 14.5 0 0 1 0-18z"/></svg>'
const ICON_STAR_24 =
  '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4 6.2 20.5l1.1-6.5L2.6 9.4l6.5-.9z"/></svg>'

// —— 外观扩展项（主题页）：纯黑 / 主题色 / 配色风格 / 液态玻璃 / 字体 / 文本缩放 ——
type BlackMode = 'standard' | 'pure'
type ColorScheme = 'vivid' | 'soft'
type GlassMode = 'none' | 'standard' | 'ultra'
type FontMode = 'default' | 'serif' | 'mono'
type TextScaleMode = 'system' | 'custom'

const BLACK_KEY = 'voyra-black-mode'
const ACCENT_KEY = 'voyra-accent'
/** 色板第一格「跟随系统」：主色取系统强调色（Material You） */
const ACCENT_SYSTEM_KEY = 'voyra-accent-system'
/** 系统强调色的缓存值：首帧（theme-init.js）与冷启动先用它，插件返回后再刷新 */
const ACCENT_SYSTEM_VALUE_KEY = 'voyra-accent-system-value'
/** 用户用「＋」加进来的自定义色（JSON 数组，色板上可长按编辑 / 删除） */
const ACCENT_CUSTOM_KEY = 'voyra-accent-custom'
const SCHEME_KEY = 'voyra-color-scheme'
const GLASS_KEY = 'voyra-glass'
const FONT_KEY = 'voyra-font'
const TEXT_SCALE_MODE_KEY = 'voyra-text-scale-mode'
const TEXT_SCALE_KEY = 'voyra-text-scale'

function readStr(key: string): string {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
function writeStr(key: string, v: string): void {
  try {
    localStorage.setItem(key, v)
  } catch {
    /* 存不了就只影响本次会话 */
  }
}
function readBlackMode(): BlackMode {
  return readStr(BLACK_KEY) === 'pure' ? 'pure' : 'standard'
}
function readColorScheme(): ColorScheme {
  return readStr(SCHEME_KEY) === 'soft' ? 'soft' : 'vivid'
}
function readGlass(): GlassMode {
  const v = readStr(GLASS_KEY)
  if (v === 'none' || v === 'standard' || v === 'ultra') return v
  // 自带内核的安卓预览版（构建时注入 window.__VOYRA_PREVIEW__）默认「无」：磨砂是页面上最贵的一笔
  return (window as any).__VOYRA_PREVIEW__ ? 'none' : 'standard'
}
/** 界面上显示的版本号：预览版（自带 Chromium 内核）显示自己的预览版本号，其余显示打包版本 */
function displayVersion(): string {
  const p = String((window as any).__VOYRA_PREVIEW__ || '')
  return p ? p.replace(/^v/, '') : buildMeta?.version || APP_VERSION
}
function readFont(): FontMode {
  const v = readStr(FONT_KEY)
  return v === 'serif' || v === 'mono' ? v : 'default'
}
function readTextScaleMode(): TextScaleMode {
  return readStr(TEXT_SCALE_MODE_KEY) === 'custom' ? 'custom' : 'system'
}
function readTextScale(): number {
  const n = Number(readStr(TEXT_SCALE_KEY))
  return Number.isFinite(n) && n >= 85 && n <= 130 ? Math.round(n) : 100
}
/** 主题色：空串 = 没选过，用设计系统默认主色 */
function readAccent(): string {
  const v = readStr(ACCENT_KEY).trim()
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : ''
}
/** 色板第一格「跟随系统」是否选中 */
function readAccentSystem(): boolean {
  return readStr(ACCENT_SYSTEM_KEY) === '1'
}
/** 系统强调色的缓存值（插件还没返回 / 不支持时为空串） */
function readSystemAccentValue(): string {
  const v = readStr(ACCENT_SYSTEM_VALUE_KEY).trim()
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : ''
}
/** 用户加进来的自定义色（去重、统一大写；坏数据当空列表） */
function readCustomAccents(): string[] {
  try {
    const raw = readStr(ACCENT_CUSTOM_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    const out: string[] = []
    for (const item of arr) {
      const hex = String(item || '').trim().toUpperCase()
      if (/^#[0-9A-F]{6}$/.test(hex) && !out.includes(hex)) out.push(hex)
    }
    return out
  } catch {
    return []
  }
}
function writeCustomAccents(list: string[]): void {
  writeStr(ACCENT_CUSTOM_KEY, JSON.stringify(list))
}
/** 主题页色板：10 个预设（含默认靛蓝）+ 「＋」自定义 */
const ACCENT_PRESETS: { hex: string; name: string }[] = [
  { hex: '#4F46E5', name: '靛蓝' },
  { hex: '#A8C7FA', name: '浅蓝' },
  { hex: '#1A73E8', name: '蓝' },
  { hex: '#9333EA', name: '紫' },
  { hex: '#F43F5E', name: '玫红' },
  { hex: '#EF4444', name: '红' },
  { hex: '#F97316', name: '橙' },
  { hex: '#FACC15', name: '黄' },
  { hex: '#22C55E', name: '绿' },
  { hex: '#9AA0A6', name: '灰' },
]
/** 没选过主题色时，色板上把默认主色当作选中项 */
const DEFAULT_ACCENT = '#4F46E5'
/** 当前生效的主色（色板选中态、预览、自定义面板初值都用它） */
function currentAccent(): string {
  if (readAccentSystem()) return readSystemAccentValue() || DEFAULT_ACCENT
  return readAccent() || DEFAULT_ACCENT
}
/** 主题色彩是不是默认值（默认 = 跟随系统关、没自定义色、配色风格鲜明）——决定「重置」按钮显不显示 */
function isAccentDefault(): boolean {
  return !readAccentSystem() && !readAccent() && readCustomAccents().length === 0 && readColorScheme() === 'vivid'
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '').trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}
function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}
/** 两个颜色按比例混合（ratio = 0 全是 a，1 全是 b） */
function mixHex(a: string, b: string, ratio: number): string {
  const x = hexToRgb(a)
  const y = hexToRgb(b)
  if (!x || !y) return a
  return rgbToHex(x.r + (y.r - x.r) * ratio, x.g + (y.g - x.g) * ratio, x.b + (y.b - x.b) * ratio)
}
function hexToRgba(hex: string, alpha: number): string {
  const c = hexToRgb(hex)
  return c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})` : hex
}

/** 相对亮度（WCAG 2.x） */
function relLuminance(hex: string): number {
  const c = hexToRgb(hex)
  if (!c) return 0
  const lin = (v: number): number => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
}
/** 两个颜色的对比度（WCAG 2.x，1 ~ 21） */
function contrastRatio(a: string, b: string): number {
  const la = relLuminance(a)
  const lb = relLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
/** 实心主色上的文字：白字对比度够（≥ 4.5）才用白，否则用深字 —— 浅青 / 鹅黄 / 淡粉这类高明度色上白字会糊掉 */
function onAccentColor(hex: string): string {
  return contrastRatio(hex, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#1F1F1F'
}
/** 表面上的文字 / 图标用色：对比度不够就朝 target 混（每步 4%），直到 ≥ 4.5 */
function readableOn(hex: string, bg: string, target: string): string {
  let out = hex
  for (let i = 0; i <= 23; i++) {
    out = mixHex(hex, target, i * 0.04)
    if (contrastRatio(out, bg) >= 4.5) break
  }
  return out
}

/**
 * 主题色：写到 <html> 的行内 CSS 变量上（整屏立刻生效）；
 * 没选过就清掉行内值，回落到 tokens.css / themes.css 里的默认主色。
 *
 * 派生的几个变量全部按相对亮度算（与 theme-init.js 同一套算法）：
 *   --accent-ink          表面上的文字 / 图标（浅色下压暗、深色下提亮，保证能读）
 *   --accent-on           实心 --accent 上的文字（高亮度配深字，低亮度配白字）
 *   --accent-on-gradient  --accent-gradient 上的文字
 *   --accent-on-dark      深色面板（地图选点器）上的主色
 */
function applyAccent(): void {
  let root: HTMLElement | undefined
  try {
    root = document.documentElement
  } catch {
    /* 浏览器沙箱 / 旧 WebView：documentElement 不可用时跳过 */
  }
  if (!root || !root.style) return
  // 「跟随系统」时用系统强调色（没缓存就回落设计系统默认主色）
  const custom = readAccentSystem() ? readSystemAccentValue() : readAccent()
  const keys = [
    '--accent',
    '--accent-hover',
    '--accent-soft',
    '--accent-ink',
    '--accent-on',
    '--accent-on-gradient',
    '--accent-on-dark',
    '--accent-gradient',
  ]
  if (!custom) {
    for (const k of keys) root.style.removeProperty(k)
    return
  }
  const base = readColorScheme() === 'soft' ? mixHex(custom, '#80868B', 0.3) : custom
  const dark = resolveTheme(readThemeMode()) === 'dark'
  const gradEnd = mixHex(base, '#FFFFFF', 0.18)
  root.style.setProperty('--accent', base)
  root.style.setProperty('--accent-hover', dark ? mixHex(base, '#FFFFFF', 0.14) : mixHex(base, '#000000', 0.12))
  root.style.setProperty('--accent-soft', hexToRgba(base, dark ? 0.22 : 0.13))
  root.style.setProperty('--accent-ink', readableOn(base, dark ? '#131314' : '#FFFFFF', dark ? '#FFFFFF' : '#000000'))
  root.style.setProperty('--accent-on', onAccentColor(base))
  root.style.setProperty('--accent-on-gradient', onAccentColor(gradEnd))
  root.style.setProperty('--accent-on-dark', readableOn(base, '#12161E', '#FFFFFF'))
  root.style.setProperty('--accent-gradient', `linear-gradient(135deg, ${base} 0%, ${gradEnd} 100%)`)
}

// —— 主题（与 theme-init.js 共用 localStorage 键 voyra-theme） ——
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
/** 只改属性与系统栏，不做过渡（首屏与系统主题变化走这条） */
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
  if (themeColor) themeColor.setAttribute('content', d === 'dark' ? '#131314' : '#FFFFFF')
  applySystemBars(d, readBlackMode() === 'pure')
  // 主题色跟着深浅档走（柔和底色的透明度两档不一样）
  applyAccent()
  try {
    localStorage.setItem('voyra-theme', mode)
  } catch {
    /* 存储不可用：本次会话内仍生效 */
  }
}
applyTheme(readThemeMode())
/**
 * 启动后拉一次系统强调色（Material You）。
 * 首帧先用缓存值（theme-init.js 里读），这里拿到真值后再刷新一次，避免冷启动闪一下默认色。
 */
void fetchSystemAccent().then((hex) => {
  if (!hex) return
  const changed = readSystemAccentValue() !== hex
  writeStr(ACCENT_SYSTEM_VALUE_KEY, hex)
  if (!changed || !readAccentSystem()) return
  applyAppearance()
  if (themeOpen) syncThemePageState()
})
/** 系统状态栏 / 导航栏跟着当前主题 + 纯黑模式刷新（纯黑时两边都要 #000000） */
function syncSystemBars(): void {
  applySystemBars(resolveTheme(readThemeMode()), readBlackMode() === 'pure')
}
try {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (readThemeMode() === 'system') applyTheme('system')
  })
} catch {
  /* 旧 WebView：无监听，跟随系统只在下次启动时生效 */
}

// —— 外观开关：底栏样式（悬浮胶囊 / 固定通栏）与选项卡动画（滑动 / 淡入）——
type NavStyle = 'floating' | 'docked'
type TabAnim = 'slide' | 'fade'
const NAV_STYLE_KEY = 'voyra-nav-style'
const TAB_ANIM_KEY = 'voyra-tab-anim'

function readNavStyle(): NavStyle {
  try {
    return localStorage.getItem(NAV_STYLE_KEY) === 'docked' ? 'docked' : 'floating'
  } catch {
    return 'floating'
  }
}
function writeNavStyle(v: NavStyle): void {
  try {
    localStorage.setItem(NAV_STYLE_KEY, v)
  } catch {
    /* 存不了就只影响本次会话 */
  }
}
function readTabAnim(): TabAnim {
  try {
    // 2026-12-11：默认改成淡入淡出（用户要求）；显式存过 'slide' 的仍按存的值走
    return localStorage.getItem(TAB_ANIM_KEY) === 'slide' ? 'slide' : 'fade'
  } catch {
    return 'fade'
  }
}
function writeTabAnim(v: TabAnim): void {
  try {
    localStorage.setItem(TAB_ANIM_KEY, v)
  } catch {
    /* 存不了就只影响本次会话 */
  }
}
/** 把外观开关全部挂到 <html> 上，CSS 按属性选择器生效（主题页预览也读它） */
function applyAppearance(): void {
  try {
    const root = document.documentElement
    root.setAttribute('data-nav', readNavStyle())
    root.setAttribute('data-tab-anim', readTabAnim())
    root.setAttribute('data-black', readBlackMode())
    root.setAttribute('data-glass', readGlass())
    root.setAttribute('data-font', readFont())
    // 文本缩放：跟随系统 = 100%；自定义 = 85% ~ 130%
    const scale = readTextScaleMode() === 'custom' ? readTextScale() : 100
    root.style.setProperty('--ts', String(scale / 100))
  } catch {
    /* 旧 WebView：忽略 */
  }
  applyAccent()
}
applyAppearance()

// —— 帧率浮层（诊断页开关）：rAF 实测帧数 + 屏幕刷新率，用来确认高刷是否真的生效 ——
const FPS_METER_KEY = 'voyra-fps-meter'
function readFpsMeter(): boolean {
  return readStr(FPS_METER_KEY) === '1'
}
function writeFpsMeter(on: boolean): void {
  writeStr(FPS_METER_KEY, on ? '1' : '')
}
let fpsEl: HTMLElement | null = null
let fpsRaf = 0
let fpsHz = 0
function setFpsMeter(on: boolean): void {
  if (!on) {
    if (fpsRaf) cancelAnimationFrame(fpsRaf)
    fpsRaf = 0
    fpsEl?.remove()
    fpsEl = null
    return
  }
  if (fpsEl) return
  const el = document.createElement('div')
  el.className = 'fps-meter'
  el.textContent = '… fps'
  document.body.appendChild(el)
  fpsEl = el
  // 屏幕刷新率问原生插件（没有插件的浏览器 / iOS 静默跳过）
  try {
    void (window as any).Capacitor?.Plugins?.Display?.getInfo?.()
      ?.then((r: any) => {
        fpsHz = Number(r?.refreshRate || 0)
      })
      ?.catch?.(() => {})
  } catch {
    /* 插件不可用：只显示实测帧数 */
  }
  let frames = 0
  let last = performance.now()
  const tick = (now: number): void => {
    frames++
    if (now - last >= 500) {
      const fps = (frames * 1000) / (now - last)
      el.textContent = `${fps.toFixed(0)} fps${fpsHz ? ` · 屏幕 ${fpsHz.toFixed(0)}Hz` : ''}`
      frames = 0
      last = now
    }
    fpsRaf = requestAnimationFrame(tick)
  }
  fpsRaf = requestAnimationFrame(tick)
}
setFpsMeter(readFpsMeter())

/** 下拉箭头（设置分组行用，展开时转 180°） */
const ICON_CHEV_DOWN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>'
/** 对勾（下拉菜单 / 主题页选中项） */
const ICON_CHECK_20 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'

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

/**
 * 封面图：超星封面无登录态打开返回 403（2026-12-08 实测），不能直接当外链用。
 * 先渲染成带 data-cover-src 的占位，再由 hydrateCovers() 走引擎带 Cookie 拉成 data URL 贴上；
 * 拉不到就保持首字色块（不露破图）。
 */
const coverResolved = new Map<string, string>()
const coverPending = new Set<string>()
/** 封面 data URL 是整张图的 base64：只留最近用到的 60 张，别让缓存随学期无限涨 */
const COVER_CACHE_MAX = 60
/** 记一张已取到的封面；超过上限就淘汰最久没用的 */
function rememberCover(url: string, dataUrl: string): void {
  if (coverResolved.has(url)) coverResolved.delete(url)
  coverResolved.set(url, dataUrl)
  while (coverResolved.size > COVER_CACHE_MAX) {
    const oldest = coverResolved.keys().next().value
    if (oldest === undefined) break
    coverResolved.delete(oldest)
  }
}
function coverAttrs(rawUrl: string): string {
  const url = coverUrl(rawUrl)
  if (!url) return ''
  const hit = coverResolved.get(url)
  if (!hit) return ` data-cover-src="${esc(url)}"`
  // 命中也挪到队尾：常用的封面不会被淘汰
  coverResolved.delete(url)
  coverResolved.set(url, hit)
  return ` style="background-image:url('${hit}')"`
}
/** 把一张已取到的图贴到所有还挂着这个地址的占位上 */
function applyCover(url: string): void {
  const hit = coverResolved.get(url)
  if (!hit) return
  document.querySelectorAll('[data-cover-src]').forEach((el) => {
    const target = el as HTMLElement
    if (target.getAttribute('data-cover-src') !== url) return
    target.style.backgroundImage = `url('${hit}')`
    target.removeAttribute('data-cover-src')
  })
}
const coverFailedAt = new Map<string, number>()
const COVER_FAIL_TTL_MS = 5 * 60 * 1000

async function hydrateCovers(root: ParentNode = document): Promise<void> {
  const now = Date.now()
  const urls = Array.from(
    new Set(
      Array.from(root.querySelectorAll('[data-cover-src]'))
        .map((el) => el.getAttribute('data-cover-src') || '')
        .filter((u) => {
          if (!u) return false
          const failTs = coverFailedAt.get(u)
          return !failTs || now - failTs >= COVER_FAIL_TTL_MS
        }),
    ),
  )
  if (!urls.length) return
  // 6 张并发：串行时 27 门课要 5 秒左右才一张张出齐，并发后 1 秒内基本出齐
  const queue = urls.slice()
  const worker = async (): Promise<void> => {
    while (queue.length) {
      const url = queue.shift()
      if (!url) return
      if (coverResolved.has(url)) {
        applyCover(url)
        continue
      }
      if (coverPending.has(url)) continue
      coverPending.add(url)
      let dataUrl: string | null = null
      try {
        dataUrl = (await (engine as any).fetchImageDataUrl?.(url)) || null
      } catch {
        dataUrl = null
      }
      coverPending.delete(url)
      if (!dataUrl) {
        coverFailedAt.set(url, Date.now())
        continue
      }
      coverFailedAt.delete(url)
      rememberCover(url, dataUrl)
      applyCover(url)
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => worker()))
}

/**
 * 预加载课程封面与账号头像：不等用户切到课程 / 我的才现拉。
 * 预取完写进 coverResolved，之后任何 Tab 重建 DOM 都直接内联 data URL，不再每次切换都重新加载一遍。
 */
let preloadRunning = false
/** 已经尝试预取过的地址（失败也不无限重试，避免把主线程拖死） */
const preloadAttempted = new Set<string>()
function preloadImages(): void {
  if (preloadRunning) return
  const urls = new Set<string>()
  try {
    for (const c of ((data as any).getCourses?.() || []) as any[]) {
      const u = c?.imageUrl ? coverUrl(String(c.imageUrl)) : ''
      if (u && !coverResolved.has(u) && !coverPending.has(u) && !preloadAttempted.has(u)) urls.add(u)
    }
  } catch {
    /* 数据还没就绪时跳过 */
  }
  try {
    for (const a of ((data as any).getConfig?.()?.accounts || []) as any[]) {
      const u = a?.avatar ? coverUrl(String(a.avatar)) : ''
      if (u && !coverResolved.has(u) && !coverPending.has(u) && !preloadAttempted.has(u)) urls.add(u)
    }
  } catch {
    /* 数据还没就绪时跳过 */
  }
  if (!urls.size) return
  preloadRunning = true
  const queue = Array.from(urls)
  for (const u of queue) preloadAttempted.add(u)
  const worker = async (): Promise<void> => {
    while (queue.length) {
      const url = queue.shift()
      if (!url) return
      if (coverResolved.has(url)) {
        applyCover(url)
        continue
      }
      if (coverPending.has(url)) continue
      coverPending.add(url)
      let dataUrl: string | null = null
      try {
        dataUrl = (await (engine as any).fetchImageDataUrl?.(url)) || null
      } catch {
        dataUrl = null
      }
      coverPending.delete(url)
      if (!dataUrl) continue
      rememberCover(url, dataUrl)
      applyCover(url)
    }
  }
  void Promise.all(Array.from({ length: 4 }, () => worker())).then(() => {
    preloadRunning = false
    // 预取期间数据又更新了（新课程 / 新头像）：只补跑没尝试过的新地址
    try {
      const more =
        ((data as any).getCourses?.() || []).some(
          (c: any) => c?.imageUrl && !coverResolved.has(coverUrl(String(c.imageUrl))) && !preloadAttempted.has(coverUrl(String(c.imageUrl))),
        ) ||
        ((data as any).getConfig?.()?.accounts || []).some(
          (a: any) => a?.avatar && !coverResolved.has(coverUrl(String(a.avatar))) && !preloadAttempted.has(coverUrl(String(a.avatar))),
        )
      if (more) preloadImages()
    } catch {
      /* ignore */
    }
  })
}

/**
 * 账号头像（学习通头像与课程封面同源：无登录态打开返回 403）。
 * 先渲染成带 data-cover-src 的占位，再由 hydrateCovers() 带 Cookie 拉成 data URL 贴上；
 * 拉不到就露出下层的首字母色块，不露破图。
 */
function avatarHtml(a: { avatar?: string; name?: string; username?: string }, cls = 'mine-avatar'): string {
  const label = String(a?.name || a?.username || '?').trim().slice(0, 1) || '?'
  const url = a?.avatar ? coverUrl(String(a.avatar)) : ''
  return `<div class="${cls}"><span class="avatar-fallback">${esc(label)}</span>${url ? `<span class="avatar-photo"${coverAttrs(url)}></span>` : ''}</div>`
}

/** 立刻把一张图解析成可直接用的地址（扫码结果卡不走 hydrateCovers，用完即贴） */
async function resolveImageUrl(raw: string): Promise<string> {
  const url = coverUrl(raw)
  if (!url) return ''
  const hit = coverResolved.get(url)
  if (hit) return hit
  try {
    const dataUrl = (await (engine as any).fetchImageDataUrl?.(url)) || null
    if (dataUrl) {
      rememberCover(url, dataUrl)
      return dataUrl
    }
  } catch {
    /* 拉不到就回落直链 */
  }
  return url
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
      notificationsEnabled: true,
      imAccounts: [{ username: '13800000000', name: '演示账号', state: 'connected', reason: null }],
      imError: null,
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
      notify: { channels: [], desktop: true },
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
    t.setAttribute('role', 'status')
    t.setAttribute('aria-live', 'polite')
    t.setAttribute('aria-atomic', 'true')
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
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

/** 轻提示（底栏上方）。tone = 'error' 时顺带一次错误触感 */
let toastTimer = 0
function toast(msg: string, tone: 'info' | 'error' = 'info'): void {
  ensureRuntimeLayers()
  const el = byId('toast')
  if (!el) return
  // 成功 / 提示用对勾，失败用感叹号；底色跟随主题表面，不再是黑底
  el.className = tone === 'error' ? 'toast is-error' : 'toast'
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status')
  el.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite')
  el.innerHTML = `<span class="toast-ico">${tone === 'error' ? ICON_STATUS_WARN : ICON_STATUS_OK}</span><span class="toast-txt">${esc(msg)}</span>`
  el.hidden = false
  // 点一下提示可以立刻收起（长错误文案不用干等）
  el.onclick = () => {
    window.clearTimeout(toastTimer)
    el.hidden = true
  }
  if (tone === 'error') hapticError()
  // 连着弹多条时，上一条的定时器不能把新提示提前收掉；错误文案停留更久
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    el.hidden = true
  }, tone === 'error' ? 4200 : 2600)
}

/** 当前键盘高度（CSS px）：0 = 没弹起 */
let kbInset = 0

/**
 * 输入法盖在页面上时，把聚焦的输入框滚到键盘上方。
 * WebView 不再因为键盘变矮（见 capacitor.config.ts 的 resizeOnFullScreen），浏览器不知道键盘挡了哪里，
 * 不会自己滚，得手动滚最近的可滚动祖先；弹层 / 对话框本身已经靠 --kb-inset 整体上移，这里不会动它们。
 */
function revealFocused(): void {
  const el = document.activeElement as HTMLElement | null
  if (!el || kbInset <= 0 || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
  let scroller: HTMLElement | null = el.parentElement
  while (scroller && scroller !== document.body) {
    const oy = getComputedStyle(scroller).overflowY
    if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight + 1) break
    scroller = scroller.parentElement
  }
  if (!scroller) return
  const sr = scroller.getBoundingClientRect()
  const top = Math.max(sr.top, 12)
  const bottom = Math.min(sr.bottom, window.innerHeight - kbInset - 12)
  const r = el.getBoundingClientRect()
  if (r.bottom > bottom) scroller.scrollTop += r.bottom - bottom
  else if (r.top < top) scroller.scrollTop -= top - r.top
}

/**
 * 软键盘弹起时把键盘高度写进 --kb-inset：底部弹层整体上移、居中对话框在剩余空间里重新居中。
 *
 * 输入法直接盖在页面上（WebView 不 resize，壳层不重排 —— 键盘弹起不再让整个界面跳一下），
 * 高度取 Keyboard 插件的 keyboardWillShow / keyboardWillHide（读的是系统输入法自己的高度，最准）。
 * 浏览器预览里没有插件，退回 visualViewport 的高度差；收不到键盘动画事件的老系统同理。
 */
function bindKeyboardInset(): void {
  const root = document.documentElement
  let fromPlugin = false
  const set = (px: number): void => {
    kbInset = Math.max(0, Math.round(px))
    root.style.setProperty('--kb-inset', `${kbInset}px`)
  }
  const kb = (window as any).Capacitor?.Plugins?.Keyboard
  if (kb && typeof kb.addListener === 'function') {
    void kb.addListener('keyboardWillShow', (e: any) => {
      fromPlugin = true
      set(Number(e?.keyboardHeight) || 0)
      window.requestAnimationFrame(revealFocused)
    })
    void kb.addListener('keyboardWillHide', () => {
      fromPlugin = true
      set(0)
    })
    // 键盘已经弹着时换到另一个输入框：同样要保证它没被挡住
    document.addEventListener('focusin', () => window.requestAnimationFrame(revealFocused))
  }
  const vv = (window as any).visualViewport
  if (!vv) return
  const apply = (): void => {
    if (fromPlugin) return
    set(window.innerHeight - vv.height - (vv.offsetTop || 0))
  }
  vv.addEventListener('resize', apply)
  vv.addEventListener('scroll', apply)
  apply()
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** 登录 / 刷新失败时的错误翻译（不把英文 Network Error 直接甩给用户） */
function humanizeLoginError(e: any): string {
  const msg = String(e?.message || e || '登录失败').replace(/^登录失败[:：]\s*/, '')
  if (/network|fetch failed|ECONN|ENOTFOUND|ERR_NETWORK/i.test(msg)) return '网络连接失败，请检查网络后重试'
  if (/timeout|超时/i.test(msg)) return '请求超时，请检查网络后重试'
  if (!msg || /^error$/i.test(msg)) return '登录失败，请检查账号或密码'
  return msg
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
  if (!buildMeta) return `版本 ${displayVersion()}`
  const parts = [`版本 ${displayVersion()}`]
  if (buildMeta.builtAt) parts.push(`构建于 ${buildMeta.builtAt.replace('T', ' ').slice(0, 19)}`)
  if (buildMeta.appJsHash) parts.push(`app.js ${buildMeta.appJsHash}`)
  return parts.join(' · ')
}

// —— Tab 切换（与 ui-navigation 的类名口径一致，程序内跳转用） ——
const TAB_TITLE: Record<Tab, string> = { checkin: '签到助手', courses: '课程', mine: '我的' }
/** 底栏从左到右的 Tab 顺序：决定切换方向（向右切 / 向左切）与蓝色指示器停在哪一格 */
const TAB_LIST: Tab[] = ['checkin', 'courses', 'mine']
let prevTabIdx = 0

function navSlot(t: Tab): number {
  return Math.max(0, TAB_LIST.indexOf(t))
}

function applyTabClasses(next: Tab): void {
  const nextIdx = navSlot(next)
  const dir = nextIdx > prevTabIdx ? 1 : nextIdx < prevTabIdx ? -1 : 0
  // 选项卡动画：滑动（按方向滑入）/ 淡入（不带位移）
  const dirClass =
    readTabAnim() === 'fade'
      ? 'anim-fade'
      : nextIdx > prevTabIdx
        ? 'anim-right'
        : nextIdx < prevTabIdx
          ? 'anim-left'
          : ''
  prevTabIdx = nextIdx
  const nav = document.querySelector<HTMLElement>('.bottom-nav')
  if (nav) nav.style.setProperty('--nav-idx', String(nextIdx))
  document.querySelectorAll<HTMLElement>('.bottom-nav .nav-item').forEach((n) => {
    const active = (n.dataset['target'] || 'checkin') === next
    n.classList.toggle('is-active', active)
    if (active) n.setAttribute('aria-current', 'page')
    else n.removeAttribute('aria-current')
  })
  document.querySelectorAll<HTMLElement>('.app-main .tab-panel').forEach((p) => {
    const active = p.dataset['tab'] === next
    p.classList.remove('anim-right', 'anim-left', 'anim-fade')
    p.classList.toggle('is-active', active)
    if (active && dirClass) p.classList.add(dirClass)
  })
  // 左上角标题：旧字滑出 → 换字 → 新字滑入（直接改 textContent 会生硬跳变）
  const title = byId('appTitle')
  if (title) swapTitle(title, TAB_TITLE[next], dir)
  // 状态胶囊只在签到页有意义：其它页顶栏只留标题（淡出淡入 + 收放宽度）
  const pill = byId('engineStatusPill')
  if (pill) setHeaderVisible(pill, next === 'checkin')
  // 分享只在签到页出现，课程 / 我的页不占顶栏
  const shareBtn = byId('btnShare')
  if (shareBtn) setHeaderVisible(shareBtn, next === 'checkin')
  // 设置入口（三个杠）只在「我的」页出现
  const setBtn = byId('btnOpenSettings')
  if (setBtn) setHeaderVisible(setBtn, next === 'mine')
}

let titleSwapTimer = 0
let titleSwapToken = 0
/**
 * 标题换字动画：旧字原地淡出 → 换文本 → 新字原地淡入（不带位移）。
 * 快速连点时以最后一次为准（旧定时器作废），不会闪回旧标题。
 *
 * 注意：即使目标文字就是当前文字也要先作废挂起的定时器 —— 否则「切到课程又立刻切回签到」
 * 会让 200ms 前的定时器把标题改成「课程」，页面停在签到页标题却写着课程（2026-12-13 实测）。
 */
function swapTitle(el: HTMLElement, text: string, dir: number): void {
  const token = ++titleSwapToken
  window.clearTimeout(titleSwapTimer)
  el.classList.remove('is-in-right', 'is-in-left', 'is-out-left', 'is-out-right')
  if (el.textContent === text) return
  el.classList.add(dir >= 0 ? 'is-out-left' : 'is-out-right')
  titleSwapTimer = window.setTimeout(() => {
    if (token !== titleSwapToken) return
    el.textContent = text
    el.classList.remove('is-out-left', 'is-out-right')
    el.classList.add(dir >= 0 ? 'is-in-right' : 'is-in-left')
  }, 200)
}

/** 顶栏右侧控件的显隐：淡入淡出 + 宽度收放（不用 hidden 硬切） */
function setHeaderVisible(el: HTMLElement, show: boolean): void {
  el.classList.toggle('is-hidden', !show)
  el.setAttribute('aria-hidden', show ? 'false' : 'true')
}

function switchTab(next: Tab): void {
  if (next === tab) return
  tab = next
  applyTabClasses(next)
  // 顶栏在滚动内容里：切 Tab 回到顶部，否则顶栏和页面开头会停在上一页滚走的位置
  const m = main()
  if (m) m.scrollTop = 0
  // 切 Tab 只切类：动画先跑，DOM 重建放到下一帧之后（双 rAF），
  // 而且只有这个 Tab 的数据真的变了才重建 —— 切页第一帧不再同步销毁整页。
  if (!dirtyTabs[next]) return
  window.requestAnimationFrame(() =>
    window.requestAnimationFrame(() => {
      if (tab !== next) return
      needBind = false
      renderTab(next)
      if (needBind) bindPanels()
    }),
  )
}

/**
 * 底栏长按拖动：蓝色指示器跟着手指左右走，松手后跳到手指所在的那一格。
 *
 * 长按 380ms 抬起后进入拖动：指示器关掉过渡直接跟手（--nav-idx 写成小数），
 * 手指落在哪一格，那一格的图标就先亮起来；松手吸附到最近的一格并切到对应界面。
 * 手指在抬起前先动了（> 8px）就当普通滑动取消；拖动结束后那一下 click 不算切页。
 */
function bindNavScrub(): void {
  const nav = document.querySelector<HTMLElement>('.bottom-nav')
  if (!nav) return
  const indicator = nav.querySelector<HTMLElement>('.nav-indicator')
  const items = (): HTMLElement[] => Array.from(nav.querySelectorAll<HTMLElement>('.nav-item'))
  const last = TAB_LIST.length - 1
  let pressTimer = 0
  let swallowTimer = 0
  let pressed: { x: number; y: number } | null = null
  let scrubbing = false
  let swallowClick = false

  /**
   * 拖动期间底栏的几何量不会变：进入拖动时量一次，pointermove 只做算术
   * （每帧省掉 getBoundingClientRect + getComputedStyle 两次强制同步布局）。
   */
  let geom: { left: number; pad: number; gap: number; w: number } | null = null
  const measure = (): { left: number; pad: number; gap: number; w: number } => {
    const r = nav.getBoundingClientRect()
    const cs = getComputedStyle(nav)
    return {
      left: r.left,
      pad: parseFloat(cs.paddingLeft) || 0,
      gap: parseFloat(cs.columnGap) || 0,
      w: indicator?.offsetWidth || 0,
    }
  }
  /** 手指 x → 指示器的格位（0 ~ 2 的小数）：指示器中心跟着手指走 */
  const idxAt = (clientX: number): number => {
    const g = geom || measure()
    if (!g.w) return navSlot(tab)
    return Math.max(0, Math.min(last, (clientX - g.left - g.pad - g.w / 2) / (g.w + g.gap)))
  }
  /** 拖动途中：手指所在的那一格先亮起来 */
  const markTarget = (idx: number): void => {
    const target = TAB_LIST[Math.round(idx)]
    items().forEach((n) => n.classList.toggle('is-scrub-target', (n.dataset['target'] || 'checkin') === target))
  }
  const clearPress = (): void => {
    window.clearTimeout(pressTimer)
    pressTimer = 0
    pressed = null
  }
  const endScrub = (): void => {
    scrubbing = false
    geom = null
    nav.classList.remove('is-scrubbing')
    items().forEach((n) => n.classList.remove('is-scrub-target'))
    // 只拦松手后的这一下 click（新一次按下会立刻清掉，不会误吞后面的正常点按）
    swallowClick = true
    window.clearTimeout(swallowTimer)
    swallowTimer = window.setTimeout(() => (swallowClick = false), 500)
  }

  nav.addEventListener('pointerdown', (ev) => {
    swallowClick = false
    if (scrubbing || ev.button > 0) return
    clearPress()
    pressed = { x: ev.clientX, y: ev.clientY }
    pressTimer = window.setTimeout(() => {
      pressTimer = 0
      const p = pressed
      pressed = null
      if (!p) return
      scrubbing = true
      nav.classList.add('is-scrubbing')
      geom = measure()
      const idx = idxAt(p.x)
      nav.style.setProperty('--nav-idx', String(idx))
      markTarget(idx)
      hapticLight()
    }, 380)
  })
  window.addEventListener('pointermove', (ev) => {
    if (scrubbing) {
      const idx = idxAt(ev.clientX)
      nav.style.setProperty('--nav-idx', String(idx))
      markTarget(idx)
      return
    }
    if (pressed && (Math.abs(ev.clientX - pressed.x) > 8 || Math.abs(ev.clientY - pressed.y) > 8)) clearPress()
  })
  window.addEventListener('pointerup', (ev) => {
    const wasScrubbing = scrubbing
    clearPress()
    if (!wasScrubbing) return
    const target = TAB_LIST[Math.round(idxAt(ev.clientX))]
    endScrub()
    if (target !== tab) {
      hapticLight()
      switchTab(target)
    } else {
      nav.style.setProperty('--nav-idx', String(navSlot(tab)))
    }
  })
  window.addEventListener('pointercancel', () => {
    clearPress()
    if (!scrubbing) return
    endScrub()
    nav.style.setProperty('--nav-idx', String(navSlot(tab)))
  })
  // 长按按钮会弹上下文菜单：底栏上不要
  nav.addEventListener('contextmenu', (ev) => ev.preventDefault())
  // 捕获阶段先于按钮自己的监听：拖动后的那一下 click 吞掉
  nav.addEventListener(
    'click',
    (ev) => {
      if (!swallowClick) return
      swallowClick = false
      ev.stopPropagation()
      ev.preventDefault()
    },
    true,
  )
}

// —— 页头状态 + 状态卡：一眼看到「现在能不能收到签到」 ——
const ICON_STATUS_OK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>'
const ICON_STATUS_WARN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><circle cx="12" cy="12" r="9"/></svg>'
const ICON_STATUS_BAD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M8.5 8.5A9 9 0 0 0 4 12"/><path d="M20 12a9 9 0 0 0-4.6-7.9"/><path d="M12 20a9 9 0 0 0 4.6-1.3"/></svg>'
const ICON_STATUS_QR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><rect x="9" y="9" width="6" height="6" rx="1"/></svg>'
const ICON_STATUS_USER = ICON_USER_24

/**
 * 把底层异常翻译成一句中文。
 * 认不出来的英文（fetch failed / ETIMEDOUT 之类）一律不往界面上放——
 * 用户看到的是「正在连接」或一句人话，而不是一串乱码。
 *
 * 2026-12-10 改用 src/utils/im-status.ts 的 humanizeImError：旧版把任何含 “token”
 * 的报错都翻译成「登录态失效」，而环信换 token 被拒的报错本身就带 token，
 * 于是 IM 口令问题被说成登录态失效，用户按提示重新登录也修不好。
 */
const humanizeReason = humanizeImError

function renderStatus(): void {
  const st = engine.getStatus().booted ? data.getStatus() : engine.getStatus()
  // 已过期的签到只留在列表里画「已过期」卡片，不算待处理、不进顶部数量提示
  const activePending = pendingList().filter((p: any) => !p.expired)
  const pill = byId('engineStatusPill')
  const dot = pill?.querySelector('.status-dot') as HTMLElement | null
  const text = pill?.querySelector('.status-text') as HTMLElement | null
  const card = byId('statusCard')
  const icon = byId('statusIcon')
  const title = byId('heroStatusTitle')
  const desc = byId('heroStatusDesc')
  const retry = byId('btnReconnect') as HTMLButtonElement | null

  let tone: 'ok' | 'warn' | 'bad' = 'ok'
  let iconSvg = ICON_STATUS_OK
  let head = ''
  let body = ''
  let pillText = ''
  let action: '' | 'retry' | 'add' | 'start' | 'refresh' = ''

  // 引擎起来后预取一次本机位置（地图选点要用）+ 起后台保活（各只做一次）
  if (st.booted) {
    prefetchDevicePosition()
    ensureKeepAlive()
  }

  if (!st.booted) {
    const prog = engine.getBootProgress()
    const active = prog.steps.find((s) => s.state === 'active')
    const failed = prog.steps.find((s) => s.state === 'error')
    tone = failed ? 'bad' : 'warn'
    iconSvg = failed ? ICON_STATUS_BAD : ICON_STATUS_WARN
    head = failed ? '启动遇到问题' : '正在启动'
    body = failed ? humanizeReason(failed.detail) || failed.label : active ? `正在${active.label}…` : '本地数据就绪后即可使用'
    pillText = failed ? '启动异常' : '正在启动'
  } else if (st.accounts === 0) {
    tone = 'warn'
    iconSvg = ICON_STATUS_USER
    head = '还没有添加账号'
    body = '添加学习通账号后，自动开始监听签到'
    pillText = '未添加账号'
    action = 'add'
  } else if (activePending.length > 0) {
    // 有待处理签到：说清是哪个课、几种；同时不能遮住 IM 断连告警
    const pending = activePending
    const count = pending.length
    const first = pending[0]
    const imAccounts: any[] = st.imAccounts || []
    const failedIm = imAccounts.filter((a: any) => a.state === 'failed').length
    const imIssue = !st.imConnected || failedIm > 0
    tone = 'warn'
    iconSvg = imIssue ? ICON_STATUS_WARN : ICON_STATUS_QR
    head = count > 1 ? `有 ${count} 个签到待处理` : '有签到待处理'
    const pendingWhat = first
      ? `${first.courseName || '签到'}：${first.kind === 'qr' ? '需要扫码' : '需要先选位置'}`
      : ''
    // 带「重新连接」按钮时文字列更窄：通道异常文案收紧到两行内，避免被状态卡的 2 行截断省略
    body = imIssue
      ? `${pendingWhat ? `${pendingWhat}；` : ''}另有签到通道异常`
      : pendingWhat
        ? `${pendingWhat}（在下方「最近签到」里处理）`
        : '在下方「最近签到」里处理'
    pillText = imIssue ? '通道异常 · 有待处理' : '有待处理签到'
    if (imIssue) action = 'retry'
  } else if (st.imConnected) {
    const failed = (st.imAccounts || []).filter((a: any) => a.state === 'failed').length
    if (failed > 0) {
      tone = 'warn'
      iconSvg = ICON_STATUS_WARN
      head = `${failed} 个账号没连上`
      body = humanizeReason(st.imError) || '点「重新连接」再试一次'
      pillText = `${(st.imAccounts || []).length - failed}/${(st.imAccounts || []).length} 已连接`
      action = 'retry'
    } else if (st.lastScanError) {
      tone = 'warn'
      iconSvg = ICON_STATUS_WARN
      head = '课程列表同步失败'
      body = `${st.lastScanError}。已保存的课程仍可用，可点「刷新课程」重试`
      pillText = '课程同步失败'
      action = 'refresh'
    } else {
      const cfg: any = data.getConfig?.() || {}
      const autoOn = cfg?.geo?.autoSign !== false
      const courses: any[] = data.getCourses?.() || []
      let presetCount = 0
      for (const c of courses) {
        try {
          if (data.getCourseLocation?.(c.courseId)) presetCount++
        } catch {
          /* 读不到预设不影响状态卡 */
        }
      }
      const notifyOff = st.notificationsEnabled === false
      let bodyText = ''
      if (!autoOn) {
        bodyText = '自动完成已关闭，位置签到请手动选位置；二维码需扫码'
      } else if (courses.length > 0 && presetCount === 0) {
        bodyText = `先到课程页设置签到位置（0/${courses.length}）；二维码扫码，普通/拍照/手势等不代签`
      } else if (courses.length > 0) {
        bodyText = `${presetCount}/${courses.length} 门课已设位置 · 二维码需扫码 · 普通/拍照/手势等不代签`
      } else {
        bodyText = '位置签到自动完成 · 二维码需扫码 · 普通/拍照/手势等不代签'
      }
      if (notifyOff) bodyText += ' · 系统通知未开启'
      head = '正在守护签到'
      body = bodyText
      pillText = '监听中'
    }
  } else {
    // 还没连上：一律用暖色提示（首屏不拿红色吓人），也不把底层英文错误直接甩给用户。
    // 只有「正在连接」和「还没连上、正在自动重试」两种说法。
    tone = 'warn'
    iconSvg = ICON_STATUS_WARN
    const imAccounts: any[] = st.imAccounts || []
    const connecting = imAccounts.filter((a: any) => a.state === 'connecting').length
    const failed = imAccounts.filter((a: any) => a.state === 'failed').length
    if (safeMode && !st.imConnected) {
      // 安全模式（BootGuard）：引擎这次没自动起监听。写「正在连接签到通道」会永远等下去，
      // 所以直接说没启动，并给一个手动启动的入口
      head = '监听未启动'
      body = '这次是安全模式启动，签到监听没有自动开始；确认软件正常后点「立即启动监听」'
      pillText = '监听未启动'
      action = 'start'
    } else if (connecting > 0 || failed === 0) {
      head = '正在连接签到通道'
      body = '正在连接学习通的推送通道，连上后会自动开始守护签到'
      pillText = '连接中'
    } else {
      head = '签到通道还没连上'
      body = humanizeReason(st.imError) || '正在自动重试，也可以点「重新连接」再试一次'
      pillText = '重连中'
      action = 'retry'
    }
  }

  if (dot) dot.className = `status-dot ${tone === 'ok' ? 'is-pulse' : tone === 'warn' ? 'is-warn' : 'is-bad'}`
  if (pill) pill.setAttribute('aria-label', `查看连接状态：${pillText}`)
  if (text) {
    // 先作废挂起的换字定时器，避免 180ms 内状态切回原值时被旧定时器覆盖成过期文案
    window.clearTimeout((text as any).__swapTimer)
    if (text.textContent !== pillText) {
      // 状态文字换字：先淡出再淡入，别在原地硬跳（样式见 layout.css 的 .status-text）
      text.classList.add('is-swapping')
      ;(text as any).__swapTimer = window.setTimeout(() => {
        text.textContent = pillText
        text.classList.remove('is-swapping')
      }, 180)
    } else {
      text.classList.remove('is-swapping')
    }
  }
  // 「守护中」且没有待处理签到（tone === 'ok' 只在这个分支出现）：状态卡收紧成一条轻 Banner，
  // 把拇指区让给「位置签到 / 扫码签到」和最近签到
  if (card) card.className = `status-card ${tone === 'ok' ? 'is-ok is-compact' : tone === 'warn' ? 'is-warn' : 'is-bad'}`
  if (icon) icon.innerHTML = iconSvg
  if (title) title.textContent = head
  if (desc) desc.textContent = body
  if (retry) {
    retry.hidden = action === ''
    retry.textContent =
      action === 'add' ? '添加账号' : action === 'start' ? '立即启动监听' : action === 'refresh' ? '刷新课程' : '重新连接'
    retry.dataset['action'] = action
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
        <div><div>${esc(s.label)}</div>${s.detail ? `<div class="d">${esc(humanizeReason(s.detail) || s.detail)}</div>` : ''}</div>
      </div>`,
      )
      .join('')}
    ${prog.error ? `<div class="danger-box" style="margin-top:12px">${esc(humanizeReason(prog.error) || prog.error)}</div>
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
/**
 * 签到记录行：学习通头像 + 课程 + 结果 + 账号姓名 + 手机号。
 * 「折叠签到信息」只收起时间与结果说明，账号身份（头像 / 姓名 / 手机号）始终显示。
 * 点整行打开签到详情（idx = 这条记录在 getHistory() 里的位置）。
 * accountCount > 1：同一个签到活动有多个账号参与时，标出账号数（卡片只展示最新一次结果）。
 */
function cleanResultMessage(msg: any): string {
  return String(msg || '—')
    .replace(/\s*\[已核对✓\]/g, '')
    .replace(/\s*\[补交后已核对✓\]/g, '')
    .replace(/\s*\[已提交，核对暂不可用\]/g, '')
    .replace(/\s*\[核对失败\]/g, '')
    .replace(/\s*\[⚠ 提交成功但平台未确认已签到，请手动检查\]/g, '（平台暂未确认，请手动检查）')
    .trim() || '—'
}

/** 同一个活动按账号取最新一条记录（用于多账号结果汇总 / 详情逐账号展示） */
function summarizeAidHistory(aid: string): { total: number; ok: number; failed: number; rows: any[] } {
  const seen = new Set<string>()
  const rows: any[] = []
  const history: any[] = data.getHistory?.() || []
  for (const r of history) {
    if (!r || String(r.aid || '') !== String(aid)) continue
    const k = String(r.account || '')
    if (seen.has(k)) continue
    seen.add(k)
    rows.push(r)
  }
  rows.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
  const ok = rows.filter((r) => r.success).length
  return { total: rows.length, ok, failed: rows.length - ok, rows }
}

function accountsSummaryHtml(aid: string): string {
  if (!aid) return ''
  const s = summarizeAidHistory(aid)
  if (s.total <= 1) return ''
  const rows = s.rows
    .map((r) => {
      const cfgAccounts: any[] = data.getConfig()?.accounts || []
      const acc = cfgAccounts.find((a: any) => String(a.username) === String(r.account))
      const name = String(r.accountName || acc?.name || r.account || '未知账号')
      const phone = String(r.account || '')
      return `<div class="acc-result-row"><span>${esc(name)}${phone && phone !== name ? ` · ${esc(phone)}` : ''}</span><span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>`
    })
    .join('')
  return `<div class="note-card" style="margin-top:10px"><div class="acc-result-title">各账号结果（${s.ok} 成功 / 共 ${s.total} 个账号）</div>${rows}</div>`
}

function historyRowHtml(
  r: any,
  collapse: boolean,
  idx: number,
  accountCount = 1,
  okCount = r.success ? 1 : 0,
  failedCount = accountCount - okCount,
): string {
  const cfgAccounts: any[] = data.getConfig()?.accounts || []
  const acc = cfgAccounts.find((a: any) => String(a.username) === String(r.account))
  const name = String(r.accountName || acc?.name || r.account || '')
  const phone = String(r.account || acc?.username || '')
  // 时间单独不换行：避免日期和时间被折行拆开（如「12/17」在上行、「07:36:00」在下行）
  const timeHtml = r.timestamp ? `<span class="nowrap">${fmtTime(r.timestamp)}</span>` : ''
  const detail = [r.message ? esc(cleanResultMessage(r.message)) : '', timeHtml].filter(Boolean).join(' · ')
  const multi = accountCount > 1
  const pill = multi
    ? failedCount === 0
      ? `<span class="pill pill-ok">${okCount}/${accountCount} 成功</span>`
      : okCount > 0
        ? `<span class="pill pill-warn">${okCount}/${accountCount} 成功</span>`
        : `<span class="pill pill-bad">0/${accountCount} 成功</span>`
    : `<span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span>`
  const sub = multi
    ? `共 ${accountCount} 个账号 · ${okCount} 成功${failedCount ? ` · ${failedCount} 失败` : ''}${timeHtml ? ` · ${timeHtml}` : ''}`
    : `${esc(name)}${phone && phone !== name ? ` · ${esc(phone)}` : ''}`
  return `
  <div class="list-item history-row is-tappable" data-history-idx="${idx}" role="button" tabindex="0" aria-label="${esc(r.courseName || '签到')} 签到详情">
    ${avatarHtml({ avatar: acc?.avatar, name, username: phone })}
    <div class="history-main">
      <div class="t">${esc(r.courseName || '签到')} ${pill}</div>
      <div class="s">${sub}</div>
      ${collapse || !detail ? '' : `<div class="s">${detail}</div>`}
    </div>
    <span class="chev" aria-hidden="true">${ICON_CHEV_16}</span>
  </div>`
}

function activityHtml(): string {
  const st = data.getStatus()
  const history: any[] = data.getHistory()
  if (!history.length) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_HISTORY}<div class="t">${st.accounts > 0 ? '还没有签到记录' : '添加账号后开始监听'}</div><div class="s">${
      st.accounts > 0 ? '收到签到并完成后会出现在这里；也可以先到课程页给课程设置签到位置' : '添加学习通账号后，自动开始监听老师发布的签到'
    }</div>${
      st.accounts > 0
        ? '<button class="btn btn-solid btn-block js-goto" data-goto="courses" type="button">去课程页设置签到位置</button>'
        : '<button class="btn btn-solid btn-block js-goto" data-goto="settings" type="button">去添加账号</button>'
    }</div></div>`
  }
  const collapse = !!data.getConfig()?.ui?.collapseSigninDetails
  // 同一个签到活动（aid）只显示一张卡片，聚合多账号结果；失败后重签只刷新状态，不刷重复卡片
  const groups = new Map<string, { latest: any; latestIdx: number; byAccount: Map<string, any> }>()
  history.forEach((r: any, idx: number) => {
    const key = r.aid ? `aid:${r.aid}` : `rec:${idx}`
    const accountKey = String(r.account || '')
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { latest: r, latestIdx: idx, byAccount: new Map([[accountKey, r]]) })
    } else if (!g.byAccount.has(accountKey)) {
      g.byAccount.set(accountKey, r)
    }
  })
  const inPlace = settledCardAids()
  const visible = Array.from(groups.values())
    .filter((g) => !(g.latest.aid && inPlace.has(String(g.latest.aid))))
    .sort((a, b) => a.latestIdx - b.latestIdx)
  const rows = visible
    .slice(0, 5)
    .map((g) => {
      const results = Array.from(g.byAccount.values())
      const ok = results.filter((r: any) => r.success).length
      return historyRowHtml(g.latest, collapse, g.latestIdx, results.length, ok, results.length - ok)
    })
    .join('')
  const more =
    visible.length > 5
      ? `<div class="list-hint">仅显示最近 5 个签到活动，点「全部记录」查看全部 ${visible.length} 个活动</div>`
      : ''
  return rows + more
}

/**
 * 上一次渲染时最新一条签到记录（时间戳 + 结果）。
 * 后台自动签到出新结果时给一次触感反馈：成功 = 成功通知，失败 = 错误通知。
 * 首次渲染只记基线，不震。
 */
let lastHistoryTop: { at: number; ok: boolean } | null = null
function noteHistoryForHaptics(): void {
  const top = data.getHistory()[0]
  const cur = top && top.timestamp ? { at: Number(top.timestamp), ok: !!top.success } : null
  if (cur && lastHistoryTop && cur.at !== lastHistoryTop.at) {
    if (cur.ok) hapticSuccess()
    else hapticError()
  }
  lastHistoryTop = cur
}

/**
 * 课程列表正在拉取（手动刷新 / 刚登录完的后台首拉）：列表还是空的时候先放骨架屏，内容到了再换。
 * 已经有课程（本地缓存）时照常显示列表，不拿骨架把内容盖掉。
 */
let coursesRefreshing = false
let coursesRefreshTimer = 0
function beginCoursesRefresh(): void {
  coursesRefreshing = true
  window.clearTimeout(coursesRefreshTimer)
  // 兜底：引擎那边 20 秒超时，这里 25 秒后无论如何都收掉骨架
  coursesRefreshTimer = window.setTimeout(() => {
    coursesRefreshing = false
    render()
  }, 25000)
}
function endCoursesRefresh(): void {
  if (!coursesRefreshing) return
  coursesRefreshing = false
  window.clearTimeout(coursesRefreshTimer)
}
/** 课程到了、或登录后的 IM 握手已经出结果（说明后台拉课程那一段跑完了）就收掉骨架 */
function endCoursesRefreshIfSettled(): void {
  if (!coursesRefreshing) return
  const im: any[] = engine.getStatus().imAccounts || []
  const settled = data.getCourses().length > 0 || (im.length > 0 && im.every((a: any) => a.state !== 'connecting'))
  if (settled) endCoursesRefresh()
}
/** 冷启动时引擎的「拉取课程列表」这一步还没跑完（没有本地缓存可显示） */
function coursesBootFetching(): boolean {
  if (demoVariant) return false
  try {
    const step = engine.getBootProgress().steps.find((s) => s.id === 'courses')
    return !!step && (step.state === 'pending' || step.state === 'active')
  } catch {
    return false
  }
}
function skeletonCardsHtml(n: number): string {
  return Array.from({ length: n })
    .map(
      () => `
    <div class="skeleton-card" aria-hidden="true">
      <span class="skeleton-ico"></span>
      <span class="skeleton-lines"><i class="skeleton-line"></i><i class="skeleton-line is-short"></i></span>
    </div>`,
    )
    .join('')
}

/** 待处理签到（二维码 / 等选位置的位置签到）；演示引擎没有这个接口时返回空 */
function pendingList(): any[] {
  const getter = (data as any).getPendingActivities || (engine as any).getPendingActivities
  if (typeof getter !== 'function') return []
  try {
    const list = getter.call((data as any).getPendingActivities ? data : engine)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** 待处理卡片的快照：签完后引擎会撤掉待处理项，卡片要靠快照留在原位（不能消失后跑到列表最底下） */
const pendingSnapshots = new Map<string, any>()
/** 每张卡片上一次画出来的状态：状态变了才播一次「消失再显现」的入场动画 */
const pendingCardState = new Map<string, string>()

/** 这个活动最新的一条签到记录（历史新的在前） */
function latestRecordOf(aid: string): any | null {
  const history: any[] = (data as any).getHistory?.() || []
  for (const r of history) if (r && String(r.aid || '') === String(aid)) return r
  return null
}

/** 要画的卡片：还在待处理的 + 已经签完但要留在原位的（最新收到的排最上面） */
function pendingCards(): any[] {
  const list = pendingList()
  // 快照不带「正在签到 / 已排队」：签完后引擎会撤掉待处理项，卡片靠快照留在原位，
  // 快照里要是留着签到中的状态，卡片就会永远卡在「正在签到」（2026-12-16 真机实测）。
  for (const p of list) pendingSnapshots.set(String(p.aid), { ...p, signing: false, queued: false })
  const items: any[] = list.map((p: any) => ({ ...p, settled: false }))
  for (const [aid, snap] of Array.from(pendingSnapshots.entries())) {
    if (list.some((p: any) => String(p.aid) === aid)) continue
    const rec = latestRecordOf(aid)
    // 没有签到记录（待处理项过期被清 / 被撤销）就不再占位
    if (!rec) {
      pendingSnapshots.delete(aid)
      continue
    }
    items.push({ ...snap, settled: true, record: rec, signing: false, queued: false })
  }
  // 快照别无限涨：只留最近 60 个
  if (pendingSnapshots.size > 60) {
    const keys = Array.from(pendingSnapshots.keys())
    for (const k of keys.slice(0, keys.length - 60)) pendingSnapshots.delete(k)
  }
  return items.sort((a: any, b: any) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
}

/** 已经签完、原地变成结果卡的 aid：「最近签到」里不再重复出现同一条 */
function settledCardAids(): Set<string> {
  const out = new Set<string>()
  for (const p of pendingCards()) {
    const aid = String(p.aid)
    const rec = p.record || latestRecordOf(aid)
    if (!rec || p.signing || p.queued) continue
    if (p.settled || p.failed) out.add(aid)
  }
  return out
}

/**
 * 状态切换（未签到 → 正在签到 → 成功 / 失败）时给这张卡片一次淡入：
 * 旧内容消失、新内容原地显现，位置不变，切换看起来是丝滑的。
 */
function animatePendingCards(): void {
  const box = byId('pendingList')
  if (!box) return
  const seen = new Set<string>()
  box.querySelectorAll<HTMLElement>('[data-pending-aid]').forEach((el) => {
    const aid = el.getAttribute('data-pending-aid') || ''
    const state = el.getAttribute('data-pending-state') || ''
    seen.add(aid)
    const prev = pendingCardState.get(aid)
    pendingCardState.set(aid, state)
    if (prev === undefined || prev === state) return
    el.classList.remove('is-swap')
    // 强制重排，保证同一个元素上动画能重新播放
    void el.offsetWidth
    el.classList.add('is-swap')
  })
  for (const aid of Array.from(pendingCardState.keys())) if (!seen.has(aid)) pendingCardState.delete(aid)
}

/** 删除签到卡片 / 记录：确认后删掉这个活动的签到记录（还没签到的连待处理项一起撤掉） */
function confirmDeleteCard(opts: { aid?: string; record?: any; courseName?: string; kind?: string }): void {
  const name = opts.courseName || '签到'
  const aid = String(opts.aid || opts.record?.aid || '')
  // 删的是这个活动全部账号的全部记录：确认框要把条数写明，别让人以为只删一条
  const total = aid ? ((data as any).getHistory?.() || []).filter((r: any) => String(r?.aid || '') === aid).length : 0
  openConfirm({
    title: total > 0 ? '删除这个签到的全部记录？' : '删除这条签到记录？',
    msg:
      total > 0
        ? `${name}：将删除该活动的全部 ${total} 条签到记录，删除后无法恢复。`
        : `${name} 的这条记录会从列表里删掉，删除后无法恢复。`,
    confirmLabel: '删除',
    onConfirm: () => {
      // 先让确认框收起来（淡出立刻开始），删除与重绘放到下一拍：点「删除」那一下不卡
      window.setTimeout(() => {
        const byAid = (data as any).deleteHistoryByAid || (engine as any).deleteHistoryByAid
        const at = (data as any).deleteHistoryAt || (engine as any).deleteHistoryAt
        const target = (data as any).deleteHistoryByAid ? data : engine
        try {
          if (aid && typeof byAid === 'function') byAid.call(target, aid)
          else if (opts.record && typeof at === 'function') at.call(target, Number(opts.record.timestamp), String(opts.record.account || ''))
        } catch (e: any) {
          // 删除前要先备份，备份写不下去就整条不删（删除不可逆）：记录原样留着，告诉用户为什么没删掉
          toast(`删除失败：${e?.message || e}`)
          return
        }
        // 还没签到的卡片：把待处理项也撤掉，不然下一条推送它还在。
        // 二维码卡片要撤二维码待处理项 —— 以前只撤位置的，二维码卡片删不掉、只能等过期
        if (opts.aid) {
          const kind = String(opts.kind || pendingList().find((p: any) => String(p.aid) === aid)?.kind || 'location')
          const dismiss =
            kind === 'qr'
              ? (data as any).dismissPendingQr || (engine as any).dismissPendingQr
              : (data as any).dismissPendingLocation || (engine as any).dismissPendingLocation
          if (typeof dismiss === 'function') dismiss.call(target, String(opts.aid))
        }
        if (aid) {
          pendingSnapshots.delete(aid)
          pendingCardState.delete(aid)
        }
        // 从详情弹层里删的：删完把详情也关掉，不留在原地显示已删除的内容
        if (sheetState?.kind === 'pendingDetail' || sheetState?.kind === 'historyDetail') closeSheet()
        render()
      }, 60)
    },
  })
}

/**
 * 「待处理签到」列表：哪个课发了哪种签到、多个签到全部列出。
 * 二维码 → 去扫码；位置签到没有预设位置 → 选位置后立刻签（并存成该课预设）。
 *
 * 2026-12-16 用户要求：
 *   · 卡片尺寸与签到完成后的记录卡一致（同一套 .activity-list / .list-item.history-row 结构）；
 *   · 老师指定的地址、可签到范围放在「点开详情」里，不占卡片外面；
 *   · 选完位置签完后卡片不消失、不跑到列表最底下：留在原位直接变成结果卡
 *     （未签到 → 成功 / 失败），头像从课程头像换成对应账号的头像。
 */
function pendingHtml(): string {
  const items = pendingCards()
  if (!items.length) return ''
  // 自动完成关着时不能写「选好后自动签」——那会让人以为放着不管就行
  const autoOn = (data as any).getConfig?.()?.geo?.autoSign !== false
  const collapse = !!data.getConfig()?.ui?.collapseSigninDetails
  const cfgAccounts: any[] = data.getConfig()?.accounts || []
  const rows = items
    .map((p: any) => {
      const aid = String(p.aid)
      const isQr = p.kind === 'qr'
      const rec = p.record || latestRecordOf(aid)
      const signing = !isQr && !!p.signing
      const queued = !isQr && !signing && !!p.queued
      // 引擎标记的过期卡片：只显示「已过期」，不给任何操作按钮（点开详情可以删除）
      const expired = !!p.expired
      // 签完了：引擎撤掉了待处理项（靠快照补回原位），或上次没签上还留在卡片上
      const settled = !expired && !!rec && !signing && !queued && (!!p.settled || !!p.failed)
      const agg = settled ? summarizeAidHistory(aid) : null
      const accountsTotal = agg && agg.total > 1 ? agg.total : 1
      const okCount = agg && agg.total > 1 ? agg.ok : rec?.success ? 1 : 0
      const failedCount = accountsTotal - okCount
      const allOk = settled && failedCount === 0
      const state = expired ? 'expired' : signing ? 'signing' : queued ? 'queued' : settled ? (allOk ? 'ok' : 'failed') : 'todo'
      const acc = settled ? cfgAccounts.find((a: any) => String(a.username) === String(rec.account)) : null
      const accName = settled ? String(rec.accountName || acc?.name || rec.account || '') : ''
      const accPhone = settled ? String(rec.account || acc?.username || '') : ''
      const settledSub = accountsTotal > 1
        ? `共 ${accountsTotal} 个账号 · ${okCount} 成功${failedCount ? ` · ${failedCount} 失败` : ''}`
        : `${accName}${accPhone && accPhone !== accName ? ` · ${accPhone}` : ''}`
      const sub = expired
        ? `${isQr ? '二维码签到' : '位置签到'}已过期`
        : isQr
          ? '老师刚发了二维码签到（约 10 分钟有效）'
          : signing
            ? '正在签到…'
            : queued
              ? '已排队，稍后自动签到'
              : settled
                ? settledSub
                : autoOn
                  ? '还没设置位置，选好后自动签'
                  : '请手动选择位置后签到'
      const detail = settled
        ? [rec.message ? esc(cleanResultMessage(rec.message)) : '', rec.timestamp ? `<span class="nowrap">${fmtTime(rec.timestamp)}</span>` : ''].filter(Boolean).join(' · ')
        : ''
      // 待处理一律用琥珀色：红色只留给「失败」，不然待处理和失败撞色分不清
      const pill = settled
        ? accountsTotal > 1
          ? failedCount === 0
            ? `<span class="pill pill-ok">${okCount}/${accountsTotal} 成功</span>`
            : okCount > 0
              ? `<span class="pill pill-warn">${okCount}/${accountsTotal} 成功</span>`
              : `<span class="pill pill-bad">0/${accountsTotal} 成功</span>`
          : `<span class="pill ${rec.success ? 'pill-ok' : 'pill-bad'}">${rec.success ? '成功' : '失败'}</span>`
        : expired
          ? `<span class="pill pill-plain">已过期</span>`
          : `<span class="pill pill-warn">${isQr ? '二维码' : '位置'}</span>`
      // 签完后头像换成对应账号的头像（未签到时是课程头像）
      const avatar = settled ? avatarHtml({ avatar: acc?.avatar, name: accName, username: accPhone }) : avatarHtml({ avatar: p.courseAvatar, name: p.courseName })
      const action = expired
        ? ''
        : isQr
          ? `<button class="btn btn-soft" data-pending-qr="${esc(aid)}" type="button">去扫码</button>`
          : `<button class="btn btn-soft" data-pending-loc="${esc(aid)}" type="button"${signing ? ' disabled' : ''}>${signing ? '正在签到' : settled ? '重新选择位置' : '选择位置'}</button>`
      // 位置签到失败：给一个次要入口，拿这门课现在保存的预设位置直接再签一次（点了才签，不自动重试）
      const preset =
        !isQr && settled && !allOk && p.courseId !== undefined && p.courseId !== null && p.courseId !== ''
          ? engine.getCourseLocation(p.courseId)
          : null
      const retry = preset ? `<button class="btn-text" data-pending-retry="${esc(aid)}" type="button">用上次的位置再试一次</button>` : ''
      const chev = `<span class="chev" aria-hidden="true">${ICON_CHEV_16}</span>`
      return `
    <div class="list-item history-row is-tappable" data-pending-open="${esc(aid)}" data-pending-aid="${esc(aid)}" data-pending-state="${state}" role="button" tabindex="0" aria-label="${esc(p.courseName || '签到')} 签到详情">
      ${avatar}
      <div class="history-main">
        <div class="t">${esc(p.courseName || '签到')} ${pill}</div>
        <div class="s">${esc(sub)}</div>
        ${collapse || !detail ? '' : `<div class="s">${detail}</div>`}
        ${retry}
      </div>
      ${expired || allOk ? chev : action}
    </div>`
    })
    .join('')
  // 和签到记录同一套容器与行结构：卡片尺寸一致，签完后原地变成结果卡
  return `<div class="activity-list">${rows}</div>`
}

/**
 * 这门课最近一次老师发布的位置签到坐标（演示引擎没有这个接口时返回 null）。
 * 选位置时在地图上标出来，课程预设里可以一键填入。
 */
function teacherLocationOf(courseId: number | string | undefined | null): any | null {
  if (courseId === undefined || courseId === null || courseId === '') return null
  const getter = (data as any).getTeacherLocation || (engine as any).getTeacherLocation
  if (typeof getter !== 'function') return null
  try {
    return getter.call((data as any).getTeacherLocation ? data : engine, courseId) || null
  } catch {
    return null
  }
}

/** 选点器要的参考点（老师发布的签到位置）；没有坐标（老师只填了地址）时返回 null */
function teacherReference(courseId: number | string | undefined | null): any | null {
  const t = teacherLocationOf(courseId)
  if (!t || typeof t.lat !== 'number' || typeof t.lon !== 'number') return null
  return { lat: t.lat, lon: t.lon, label: '老师发布的签到位置', address: t.address || '', range: t.range || '' }
}

/**
 * 老师只填了地址、没在地图上选点时的搜索线索（选点器列表顶部「老师指定：…」+「搜索这个地址」）。
 * 有坐标时返回 null —— 那种情况地图上已经标出参考点，不用再给线索。
 */
function teacherAddressReference(courseId: number | string | undefined | null): { address: string; range?: string } | null {
  const t = teacherLocationOf(courseId)
  if (!t || (typeof t.lat === 'number' && typeof t.lon === 'number')) return null
  const address = String(t.address || '').trim()
  if (!address) return null
  return { address, range: t.range ? String(t.range) : undefined }
}

/** 给「等选位置」的签到选位置：选完立刻签（不等 10~30 秒随机延迟），并存成这门课的预设位置 */
async function pickLocationForPending(aid: string): Promise<void> {
  if (!aid) return
  closePicker()
  const reqToken = ++pickerRequestToken
  const { openLocationPicker } = await import('./location-picker')
  if (reqToken !== pickerRequestToken) return
  // 这门课老师最近发布的位置：地图直接以它为中心打开，并标出橙色标记
  const item = pendingList().find((p: any) => String(p.aid) === String(aid))
  const ref = teacherReference(item?.courseId)
  // 老师只填了地址、没选点：地图上没有参考点可标，只能给一条搜索线索
  const refAddr = ref ? null : teacherAddressReference(item?.courseId)
  const dev = cachedDevicePos ? wgs84ToGcj02(cachedDevicePos.lat, cachedDevicePos.lon) : null
  activePicker?.close()
  activePicker = openLocationPicker({
    initial: ref ? { lat: ref.lat, lon: ref.lon } : dev,
    initialIsDeviceCache: !ref,
    device: cachedDevicePos,
    reference: ref,
    referenceAddress: refAddr,
    requestDevice: () => engine.locateDevice(),
    onDone: (r) => {
      activePicker = null
      const sign = (data as any).signPendingLocation || (engine as any).signPendingLocation
      if (typeof sign !== 'function') {
        toast('当前版本不支持在软件里选位置签到', 'error')
        return
      }
      toast('正在签到…')
      void sign
        .call((data as any).signPendingLocation ? data : engine, aid, {
          lat: r.lat,
          lon: r.lon,
          address: r.name || r.address,
        })
        .then((results: any[]) => {
          const ok = (results || []).filter((x: any) => x.success).length
          // 成功震成功通知；失败由下面 error 语气的提示带一次错误通知
          if (ok) hapticSuccess()
          // 失败时卡片不会撤：用户可以在卡片上重新选择位置再签
          toast(
            ok
              ? `签到成功（${ok} 个账号），位置已存为该课预设`
              : '签到未成功，可在卡片上重新选择位置',
            ok ? 'info' : 'error',
          )
          render()
        })
        .catch((e: any) => {
          toast(`签到失败：${e?.message || e}（可在卡片上重新选择位置）`, 'error')
          render()
        })
    },
    onCancel: () => {
      activePicker = null
    },
  })
}

/**
 * 失败卡片上「用上次的位置再试一次」：直接拿这门课现在保存的预设位置重签一次。
 * 只有用户点了才签 —— 位置签到失败不自动重试是定稿。
 */
async function retryWithSavedLocation(aid: string): Promise<void> {
  if (!aid) return
  const item = pendingList().find((p: any) => String(p.aid) === String(aid))
  const courseId = item?.courseId
  const preset = courseId === undefined || courseId === null || courseId === '' ? null : engine.getCourseLocation(courseId)
  if (!preset) {
    toast('这门课还没有保存的位置，请先重新选择位置', 'error')
    return
  }
  const sign = (data as any).signPendingLocation || (engine as any).signPendingLocation
  if (typeof sign !== 'function') {
    toast('当前版本不支持在软件里选位置签到', 'error')
    return
  }
  toast('正在签到…')
  try {
    const results: any[] = await sign.call((data as any).signPendingLocation ? data : engine, aid, {
      lat: preset.lat,
      lon: preset.lon,
      address: preset.address || '',
    })
    const ok = (results || []).filter((x: any) => x.success).length
    if (ok) hapticSuccess()
    toast(
      ok ? `签到成功（${ok} 个账号）` : '签到未成功，可在卡片上重新选择位置',
      ok ? 'info' : 'error',
    )
  } catch (e: any) {
    toast(`签到失败：${e?.message || e}（可在卡片上重新选择位置）`, 'error')
  }
  render()
}

function renderCheckin(): boolean {
  let changed = false
  const notice = byId('checkinNotice')
  if (notice) {
    if (
      setHtmlIfChanged(
        notice,
        'checkinNotice',
        [
          safeMode
            ? `<button class="safe-strip" id="btn-safe-diag"><span><b>安全模式</b> · 监听未自动启动</span><span class="safe-link">查看诊断${ICON_CHEV_16}</span></button>`
            : '',
          ...data.getBootWarnings().map((w: string) => `<div class="warn-box">${esc(w)}</div>`),
          demoVariant ? `<div class="note-card">演示数据</div>` : '',
        ].join(''),
      )
    ) {
      changed = true
    }
  }
  const list = byId('checkinActivityList')
  const listChanged = setHtmlIfChanged(list, 'checkinActivityList', activityHtml())
  // 签到记录里的头像同样要带登录态拉一次
  if (listChanged) {
    changed = true
    void hydrateCovers()
  }
  // 待处理签到（哪个课发了哪种签到；多个全部列出）
  const pendingBox = byId('pendingList')
  if (pendingBox && setHtmlIfChanged(pendingBox, 'pendingList', pendingHtml())) {
    changed = true
    // 卡片左侧的课程头像要带登录态才拉得到
    void hydrateCovers()
  }
  // 状态变了（未签到 → 正在签到 → 成功 / 失败）的卡片原地淡入一次
  animatePendingCards()
  // 今日签到统计（签到页专门负责签到与预设位置，统计也放这里）
  const stats = byId('signinStats')
  if (stats) {
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const today = data.getHistory().filter((h: any) => h.timestamp && h.timestamp >= dayStart.getTime())
    const ok = today.filter((h: any) => h.success).length
    if (
      setHtmlIfChanged(
        stats,
        'signinStats',
        `
    <div class="signin-stat"><b>${ok}</b><span>今日签到成功</span></div>
    <div class="signin-stat"><b>${today.length - ok}</b><span>今日签到失败</span></div>`,
      )
    ) {
      changed = true
    }
  }
  return changed
}

/** 打开全屏扫码（微信式取景框；识别成功后在底部弹出确认卡） */
async function openScan(): Promise<void> {
  closePicker()
  const cfg = data.getConfig()
  const accounts = (cfg?.accounts || []).map((a: any) => ({ username: a.username, name: a.name || a.username }))
  if (!accounts.length) {
    toast('先添加账号')
    openAddAccount()
    return
  }
  // 扫码模块（jsQR + Worker 源码，约 400 KB）按需加载：首屏不必解析它
  const { openScanner } = await import('./scanner')
  openScanner({
    accounts,
    onDetect: (text: string) => engine.decodeQrText(text),
    onPickAlbum: () => pickQr(CameraSource.Photos),
    // 确认卡显示真实课名：按 aid 只读取二维码待处理项；取不到就返回空串，确认卡不显示课程行
    getCourseName: (aid: string) => {
      try {
        return peekPendingQr(aid)?.courseName || ''
      } catch {
        return ''
      }
    },
    // 每帧取帧/取图/解码耗时写进诊断，真机上看是哪一步慢
    onDiag: (msg: string) => {
      try {
        engine.recordDiag('scan', msg)
      } catch {
        /* 诊断失败不影响扫码 */
      }
    },
    onConfirm: async (token: string, usernames: string[]) => {
      const results = await engine.confirmQrSign(token, usernames)
      // 签到结果出来就震一下：全成功 = 成功通知，有失败 = 错误通知
      if (results.length > 0 && results.every((r: any) => r.success)) hapticSuccess()
      else hapticError()
      const cfgAccounts: any[] = data.getConfig()?.accounts || []
      const courses: any[] = data.getCourses() || []
      // 成功卡片要能一眼看出「哪个账号（名字 + 手机号 + 头像）、哪门课、在哪签的」
      const lines = await Promise.all(
        results.map(async (r: any) => {
          const acc = cfgAccounts.find((a: any) => String(a.username) === String(r.account))
          const course = courses.find((c: any) => String(c.courseName) === String(r.courseName))
          const preset = course ? engine.getCourseLocation(course.courseId) : null
          return {
            name: r.accountName || acc?.name || r.account,
            username: String(r.account || acc?.username || ''),
            ok: !!r.success,
            message: r.message || '',
            // 学习通头像无登录态 403：这里先带 Cookie 拉成 data URL 再给卡片
            avatar: acc?.avatar ? await resolveImageUrl(String(acc.avatar)) : '',
            courseName: r.courseName || '二维码签到',
            address: preset?.address || '',
          }
        }),
      )
      return {
        ok: results.length > 0 && results.every((r: any) => r.success),
        lines,
      }
    },
    onClose: () => render(),
  })
}

/** 从相册选图识别（扫描页的次要入口）；识别不出签到码时返回 null */
async function pickQr(source: CameraSource): Promise<{ token: string; aid?: string; encMasked: string } | null> {
  try {
    const photo = await Camera.getPhoto({
      quality: 85,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source,
    })
    if (!photo.base64String) return null
    const bin = atob(photo.base64String)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return await engine.decodeQrImage(bytes.buffer)
  } catch (e: any) {
    if (String(e?.message || '').includes('cancel')) return null
    throw e
  }
}


// —— 课程页（Tab 2）——
function allCoursesHtml(): string {
  const st = data.getStatus()
  const courses = data.getCourses()
  const windows = data.getWindowSummaryInfo()
  if (st.accounts === 0) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">还没有账号</div><div class="s">添加学习通账号后自动同步课程</div><button class="btn btn-solid btn-block js-goto" data-goto="settings">去添加账号</button></div></div>`
  }
  // 首次拉取 / 刷新中且手里还没有课程：先放骨架屏，内容到了再换（不空白、不突然弹出）
  if (courses.length === 0 && !st.lastScanError && (coursesRefreshing || coursesBootFetching())) {
    return skeletonCardsHtml(4)
  }
  if (courses.length === 0 && st.lastScanError) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_OFFLINE}<div class="t">课程加载失败</div><div class="s">${esc(st.lastScanError)}</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">重试</button></div></div>`
  }
  if (courses.length === 0) {
    return `<div class="card"><div class="empty">${ICON_EMPTY_COURSES}<div class="t">还没有课程</div><div class="s">点下面刷新一次课程列表</div><button class="btn btn-solid btn-block" id="btn-refresh-courses">刷新课程</button></div></div>`
  }
  const card = (c: any) => {
    const w = (windows as any)[String(c.courseId)]
    const preset = data.getCourseLocation(c.courseId)
    const timeText = w?.text || ''
    return `
    <div class="course-card" data-course-detail="${esc(c.courseId)}" style="--course-c:${courseColor(String(c.courseId))}">
      <div class="course-head">
        ${c.imageUrl ? `<div class="course-ico is-cover"><span class="cover-fallback">${ICON_BOOK_24}</span><span class="cover-img"${coverAttrs(c.imageUrl)}></span></div>` : `<div class="course-ico">${ICON_BOOK_24}</div>`}
        <div class="course-body">
          <div class="course-name">${esc(c.courseName)}</div>
          <div class="course-sub">${esc(c.teacherName || '—')}${timeText ? ` · ${esc(timeText)}` : ''}${c.isRetired ? ' · 已结课' : ''}</div>
        </div>
      </div>
      <div class="course-foot">
        <span class="loc">${ICON_PIN} ${preset ? esc(preset.address || '已设位置') : '未设位置'}</span>
        <button class="btn-text" data-preset-edit="${esc(c.courseId)}" data-preset-name="${esc(c.courseName)}">${preset ? '更换' : '设置位置'}</button>
      </div>
    </div>`
  }
  return `
  ${courses.map(card).join('')}
  ${classGroupsHtml()}
  <button class="btn btn-soft btn-block page-foot" id="btn-refresh-courses">刷新课程</button>`
}

/** 班级群（由引擎枚举群 + 按群拉历史得到；取不到就整块不显示） */
function classGroupsHtml(): string {
  const getter = (data as any).getClassGroups || (engine as any).getClassGroups
  let groups: any[] = []
  try {
    groups = typeof getter === 'function' ? getter.call((data as any).getClassGroups ? data : engine) || [] : []
  } catch {
    groups = []
  }
  if (!Array.isArray(groups) || !groups.length) return ''
  return `
  <div class="group-title" style="margin-top:14px">班级群</div>
  <div class="group">
    ${groups
      .map((g: any) => {
        const act = g.latestActivity
        const actText = act ? `最新活动：${esc(act.atypeName || act.title || String(act.aid))}` : '暂无签到活动'
        return `
    <div class="grow">
      <div class="grow-main">
        <div class="grow-t">${esc(g.name || '未命名群')}</div>
        <div class="grow-s">${esc(g.courseName || '未匹配到课程')} · ${actText}</div>
      </div>
    </div>`
      })
      .join('')}
  </div>`
}

function renderCourses(): boolean {
  const box = byId('coursesContainer')
  if (!box) return false
  const changed = setHtmlIfChanged(box, 'coursesContainer', allCoursesHtml())
  if (changed) void hydrateCovers()
  return changed
}

// —— 我的页（Tab 3：多账号 / 推送 / 主题 / 诊断） ——
// —— 我的页（只管账号：多账号列表 + 添加；签到概览与监听状态都在「签到」页） ——
function renderMine(): boolean {
  const box = byId('mineContainer')
  if (!box) return false
  const cfg = data.getConfig()
  const st = data.getStatus()
  const accounts = cfg?.accounts || []
  const imAccounts: any[] = st.imAccounts || []
  /** 账号在线状态只用一个色点表示（不写「监听中」这类文案） */
  const stateOf = (username: string): 'online' | 'connecting' | 'offline' => {
    const hit = imAccounts.find((a: any) => String(a.username) === String(username))
    return hit?.state === 'connected' ? 'online' : hit?.state === 'connecting' ? 'connecting' : 'offline'
  }

  const rows = accounts
    .map((a: any) => {
      const state = stateOf(a.username)
      const label = a.name || a.username
      const stateText = state === 'online' ? '在线' : state === 'connecting' ? '连接中' : '离线'
      return `
    <div class="acct-row is-tappable" data-acc-info="${esc(a.username)}" role="button" tabindex="0" aria-label="${esc(label)} 账号信息，${stateText}">
      ${avatarHtml(a)}
      <div class="grow-main">
        <div class="grow-t">${esc(label)}</div>
        <div class="grow-s">${esc(a.username)}${a.schoolname ? ` · ${esc(a.schoolname)}` : ''}</div>
      </div>
      <span class="acct-status"><span class="acct-dot is-${state}" aria-hidden="true"></span><span>${stateText}</span></span>
    </div>`
    })
    .join('')

  const changed = setHtmlIfChanged(
    box,
    'mineContainer',
    `
  ${data.getBootWarnings().map((w: string) => `<div class="warn-box">${esc(w)}</div>`).join('')}
  ${
    accounts.length
      ? `<div class="group-title">账号（${accounts.length}）</div>
  <div class="group">${rows}</div>`
      : `<div class="card">
    <div class="empty">${ICON_EMPTY_COURSES}<div class="t">还没有账号</div><div class="s">添加学习通账号后，自动开始监听签到</div></div>
  </div>`
  }
  <button class="btn btn-tonal btn-block mine-cta" id="btn-open-add-account" type="button">${accounts.length ? '添加另一个账号' : '添加账号'}</button>
  `,
  )
  // 学习通头像要带登录态才拉得到：渲染完统一补一次
  if (changed) void hydrateCovers()
  return changed
}

// —— 设置页（三个杠打开；分组卡片 + 图标行，点行在下方展开） ——
type SettingsSection = 'account' | 'push' | 'location' | 'appearance' | 'donate' | 'about' | 'diag'
let settingsOpen = false
let settingsSection: SettingsSection | null = null

/**
 * 设置页图标：统一「线性无填充」一套（2px 描边 + 圆头圆角），
 * 不再混用实心填充，和「主题」那枚保持同一个视觉语言。
 */
const ICON_SET_ACCOUNT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>'
const ICON_SET_PUSH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5L19.5 18h-15L6 16.5z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>'
const ICON_SET_LOCATION =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>'
const ICON_SET_APPEARANCE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>'
const ICON_SET_THEME =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.3-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A4.6 4.6 0 0 0 22 11.4C22 6.9 17.5 3 12 3z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/></svg>'
/** 主题页各分组标题左侧的小图标（同一套线性风格） */
const ICON_THEME_MODE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2.5 12h2M19.5 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/></svg>'
const ICON_THEME_BLACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>'
const ICON_THEME_LAYERS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>'
const ICON_THEME_TAB =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h9M3 12h6M3 16h9"/><circle cx="17.5" cy="12" r="3.5"/></svg>'
const ICON_THEME_GLASS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11z"/></svg>'
const ICON_THEME_FONT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19l6-14h2l6 14"/><path d="M8 14h8"/></svg>'
const ICON_THEME_SCALE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V5h10v2M9 5v14"/><path d="M14.5 12v-1.5h8V12M18.5 10.5V19"/></svg>'
const ICON_PLUS_20 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'
/** 吸管：色板「跟随系统」格右下角的小徽标（取的是系统强调色） */
const ICON_EYEDROPPER_16 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5l4 4"/><path d="M15 5l2.2-2.2a2.1 2.1 0 0 1 3 3L18 8"/><path d="M16.5 7.5L7 17v3H4v-3l9.5-9.5"/></svg>'
/** 撤销箭头：分组标题右侧的「重置」 */
const ICON_RESET_16 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v4h4"/></svg>'
/** 缩略图里折线卡的小折线（颜色跟着 currentColor 走） */
const ICON_SPARK =
  '<svg viewBox="0 0 24 9" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 7 L6 4 L11 6 L16 2 L23 5"/></svg>'
/** 设置页「主题」行副标题：当前主题模式 */
function themeLabel(): string {
  const m = readThemeMode()
  return m === 'light' ? '浅色' : m === 'dark' ? '深色' : '跟随系统'
}
const ICON_SET_ABOUT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>'
const ICON_SET_DONATE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.3-7-9.5A4 4 0 0 1 12 7.4 4 4 0 0 1 19 10.5c0 5.2-7 9.5-7 9.5z"/><path d="M12 14.5c1.2-1.6 2.3-2.6 3.6-3"/></svg>'
const ICON_CHICKEN_20 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4.5a4.5 4.5 0 0 1 4.4 5.5c-.4 1.8-2 3.2-3.8 3.5l-6.6 6.6a2 2 0 0 1-2.8-2.8l6.6-6.6c.3-1.8 1.7-3.4 3.5-3.8"/><path d="M16.5 3l1 1.8M19.5 5.5l1.8 1"/></svg>'

/** 打赏收款码：直接打进安装包（www 本地文件），离线可用，不依赖网络 */
const DONATE_ALIPAY_FILE = 'donate-alipay.jpg'
const DONATE_WECHAT_FILE = 'donate-wechat.jpg'

/** 设置页「打赏作者」分组内容：两张收款码 */
function donatePanelHtml(): string {
  return `
    <div class="donate-hero">
      <div class="donate-hero-icon">${ICON_SET_DONATE}</div>
      <div class="donate-hero-title">小小打赏，大大鼓励</div>
      <div class="donate-hero-sub">如果这个软件帮到了你，可以请作者吃个鸡腿或喝杯奶茶哟～完全自愿，不影响任何功能。</div>
    </div>
    <div class="donate-qrs">
      <div class="donate-qr-card">
        <img src="./${DONATE_ALIPAY_FILE}" alt="支付宝打赏收款码" data-donate-qr="alipay" data-donate-file="${DONATE_ALIPAY_FILE}" />
        <div class="donate-qr-title">支付宝</div>
        <div class="donate-qr-sub">长按保存到相册</div>
      </div>
      <div class="donate-qr-card">
        <img src="./${DONATE_WECHAT_FILE}" alt="微信打赏收款码" data-donate-qr="wechat" data-donate-file="${DONATE_WECHAT_FILE}" />
        <div class="donate-qr-title">微信</div>
        <div class="donate-qr-sub">长按保存到相册</div>
      </div>
    </div>
    <div class="donate-note">长按收款码即可保存到相册；打赏完全自愿，感谢你的支持～</div>`
}

/** 给设置分组里的收款码图片挂长按保存与加载失败兜底 */
function bindDonateQrs(root: ParentNode = document): void {
  root.querySelectorAll<HTMLImageElement>('img[data-donate-qr]').forEach((img) => {
    const card = img.closest('.donate-qr-card')
    if (!card) return
    if (img.dataset['donateBound'] === '1') return
    img.dataset['donateBound'] = '1'
    const markMissing = (): void => {
      img.style.display = 'none'
      if (!card.querySelector('.donate-qr-missing')) {
        const tip = document.createElement('div')
        tip.className = 'donate-qr-missing'
        tip.textContent = '收款码加载失败'
        card.insertBefore(tip, card.firstChild)
      }
    }
    if (img.complete && img.naturalWidth === 0) markMissing()
    else img.addEventListener('error', markMissing)

    const file = img.getAttribute('data-donate-file') || ''
    if (!file) return
    let timer = 0
    let triggered = false
    let startX = 0
    let startY = 0
    const clear = (): void => {
      if (timer) {
        window.clearTimeout(timer)
        timer = 0
      }
    }
    const trigger = async (): Promise<void> => {
      clear()
      triggered = true
      if (img.dataset['saving'] === '1') return
      img.dataset['saving'] = '1'
      try {
        const msg = await saveDonateQr(file)
        toast(msg || '已保存到相册')
      } catch (e: any) {
        toast(`保存失败：${e?.message || '请重试'}`, 'error')
      } finally {
        delete img.dataset['saving']
        window.setTimeout(() => {
          triggered = false
        }, 450)
      }
    }
    img.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches.length !== 1) return
        const t = ev.touches[0]
        startX = t.clientX
        startY = t.clientY
        triggered = false
        clear()
        timer = window.setTimeout(() => {
          void trigger()
        }, 550)
      },
      { passive: true },
    )
    img.addEventListener(
      'touchmove',
      (ev) => {
        const t = ev.touches[0]
        if (!t) return
        if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) clear()
      },
      { passive: true },
    )
    img.addEventListener('touchend', clear, { passive: true })
    img.addEventListener('touchcancel', clear, { passive: true })
    img.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      void trigger()
    })
    img.addEventListener('click', (ev) => {
      if (triggered) {
        ev.preventDefault()
        ev.stopPropagation()
      }
    })
  })
}

let donateTipTimer = 0
let donateRemoveTimer = 0
/** 签到成功后：顶部弹出可点击的打赏小提示，点击跳到设置里的打赏分组 */
function showDonateTip(): void {
  if (typeof document === 'undefined' || !document.body) return
  window.clearTimeout(donateRemoveTimer)
  donateRemoveTimer = 0
  let tip = byId('donateTip')
  if (!tip) {
    tip = document.createElement('div')
    tip.id = 'donateTip'
    tip.className = 'donate-tip'
    tip.setAttribute('role', 'button')
    tip.setAttribute('tabindex', '0')
    tip.setAttribute('aria-label', '如果有帮到你的话，可以选择打赏哟')
    tip.innerHTML = `
      <span class="donate-tip-ico" aria-hidden="true">${ICON_CHICKEN_20}</span>
      <span class="donate-tip-text">如果有帮到你的话，可以选择打赏哟</span>
      <span class="donate-tip-go">去打赏</span>
      <button class="donate-tip-close" type="button" aria-label="关闭提示">×</button>`
    const openDonate = (): void => {
      hideDonateTip()
      if (disclaimerOpen) closeDisclaimer()
      if (aboutOpen) closeAbout()
      if (themeOpen) closeTheme()
      switchTab('mine')
      openSettings()
      openSection('donate')
    }
    tip.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('.donate-tip-close')) return
      openDonate()
    })
    tip.addEventListener('keydown', (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement).closest('.donate-tip-close')) return
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        openDonate()
      }
    })
    tip.querySelector('.donate-tip-close')?.addEventListener('click', (ev) => {
      ev.stopPropagation()
      hideDonateTip()
    })
    document.body.appendChild(tip)
  } else {
    tip.classList.remove('is-hiding')
  }
  window.setTimeout(() => tip?.classList.add('is-show'), 16)
  window.clearTimeout(donateTipTimer)
  donateTipTimer = window.setTimeout(() => hideDonateTip(), 9000)
}

function hideDonateTip(): void {
  window.clearTimeout(donateTipTimer)
  window.clearTimeout(donateRemoveTimer)
  const tip = byId('donateTip')
  if (!tip) return
  tip.classList.remove('is-show')
  tip.classList.add('is-hiding')
  donateRemoveTimer = window.setTimeout(() => {
    donateRemoveTimer = 0
    try {
      tip.remove()
    } catch {
      /* ignore */
    }
  }, 260)
}
const ICON_SET_DIAG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h2M7 13h2M11.5 9h5.5M11.5 13h5.5"/></svg>'
const ICON_SET_UPDATE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4h-4"/></svg>'
const ICON_SET_CHANNEL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3.5-6 7.5"/></svg>'
const ICON_SET_DOWNLOAD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/></svg>'
const ICON_SET_PROJECT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 8l-4 4 4 4"/><path d="M15 8l4 4-4 4"/></svg>'
const ICON_SET_DISCLAIMER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.5-3 7.9-7 9-4-1.1-7-4.5-7-9V6z"/><path d="M12 9v4"/><path d="M12 16h.01"/></svg>'
const ICON_EXT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4"/></svg>'

/** 更新检查状态（设置页「更新」分组用；只影响本次会话） */
let updateChecking = false
let updateStatusText = ''
let updateResult: UpdateCheckResult | null = null

/** 打开外部链接：优先用系统浏览器插件（WebView 里 window.open 可能被吞掉），否则退回 window.open */
async function openExternal(url: string): Promise<void> {
  try {
    const browser = (window as any).Capacitor?.Plugins?.Browser
    if (browser && typeof browser.open === 'function') {
      await browser.open({ url })
      return
    }
  } catch {
    /* 插件不可用：走下面兜底 */
  }
  try {
    window.open(url, '_blank')
  } catch {
    /* 打不开也不影响主流程 */
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 正在进行的应用内下载（同一地址复用，不重复下） */
let updateDownload: { id: number; path: string; url: string } | null = null
let updateDownloading = false

/**
 * 弹窗还在就原地改文案与按钮（不重挂 DOM）。
 * 整卡重绘会让弹窗每隔一秒「跳」一下（入场动画重播 + 文本闪），所以测速 / 下载进度一律走这里。
 */
/** 弹窗判重键：内容 / 按钮变了才整卡重绘 */
function modalKey(m: NonNullable<ModalState>): string {
  return `${m.title}|${m.msg}|${m.html ? `${m.html.length}:${m.html.slice(0, 48)}` : ''}|${m.bodyClass || ''}|${m.cardClass || ''}|${m.confirmLabel}|${m.cancelLabel || ''}|${m.confirmDisabled ? 1 : 0}`
}

function syncModalDom(): void {
  const m = modalState
  if (!m) return
  const card = document.querySelector<HTMLElement>('#modal-layer .modal-card')
  if (!card) {
    renderSheet()
    return
  }
  const title = card.querySelector('h3')
  if (title) title.textContent = m.title
  const box = card.querySelector<HTMLElement>('.modal-body') || card.querySelector('p')
  if (box) {
    if (m.html !== undefined) box.innerHTML = m.html
    else box.textContent = m.msg
  }
  const ok = card.querySelector<HTMLButtonElement>('[data-modal-confirm]')
  if (ok) {
    ok.textContent = m.confirmLabel
    ok.disabled = !!m.confirmDisabled
  }
  // 判重键同步成当前状态：之后真正的重绘不会把已经改好的 DOM 再刷一遍
  lastModalKey = modalKey(m)
}

/** 弹窗还在就原地刷新正文 HTML（测速 / 下载进度用；用户已经关掉就不再改） */
function refreshUpdateDialog(
  dlg: NonNullable<ModalState>,
  html: string,
  confirmLabel?: string,
  confirmDisabled?: boolean,
): void {
  dlg.html = html
  dlg.msg = ''
  if (confirmLabel) dlg.confirmLabel = confirmLabel
  if (confirmDisabled !== undefined) dlg.confirmDisabled = confirmDisabled
  if (modalState && modalState.title === dlg.title) {
    modalState = { ...dlg }
    syncModalDom()
  }
}

/** 剩余秒数 → 「约 25 秒」/「约 1 分 20 秒」 */
function formatEta(sec: number): string {
  const s = Math.max(1, Math.round(sec))
  if (s < 60) return `约 ${s} 秒`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `约 ${m} 分 ${rest} 秒` : `约 ${m} 分钟`
}

/**
 * 应用内下载 → 拉起系统安装器。
 * 任何环节失败都回落「系统浏览器下载」，不让用户卡在更新上。
 */
async function runInAppUpdate(url: string, dlg: NonNullable<ModalState>, base: string): Promise<void> {
  if (updateDownloading) return
  updateDownloading = true
  // 点了「立即更新」必须立刻有反馈：按钮禁用 + 弹窗原地显示状态 + 一条提示。
  // （以前点完弹窗直接关掉，下载在后台跑，界面上什么都不显示，用户以为没反应。）
  refreshUpdateDialog(dlg, `${base}<div class="upd-status">正在准备下载…<br>下载在后台进行，通知栏也能看进度。</div>`, '下载中…', true)
  toast('已开始下载，可在通知栏查看进度')
  try {
    if (!updateDownload || updateDownload.url !== url) {
      const r = await startInAppDownload(url, fileNameFromUrl(url))
      updateDownload = { id: r.id, path: r.path, url }
    }
    // 预计剩余时间：按最近几秒的实时速度做指数平滑，比「总平均」更能反映当前网络
    let lastBytes = 0
    let lastAt = Date.now()
    let bps = 0
    for (;;) {
      const p = await getDownloadProgress(updateDownload.id)
      if (p.status === 'success') break
      if (p.status === 'failed') throw new Error('下载失败')
      const now = Date.now()
      const dt = (now - lastAt) / 1000
      if (dt >= 0.4) {
        const instant = Math.max(0, p.downloaded - lastBytes) / dt
        bps = bps > 0 ? bps * 0.6 + instant * 0.4 : instant
        lastBytes = p.downloaded
        lastAt = now
      }
      const pct = p.total > 0 ? Math.min(99, Math.round((p.downloaded / p.total) * 100)) : 0
      const remain = p.total > 0 ? Math.max(0, p.total - p.downloaded) : 0
      const eta = bps > 0 && remain > 0 ? remain / bps : 0
      const etaLine = eta > 0 ? `<br>预计还需 ${formatEta(eta)}` : ''
      refreshUpdateDialog(
        dlg,
        `${base}<div class="upd-status">正在应用内下载 ${pct}%${etaLine}<br>${formatBytes(p.downloaded)} / ${formatBytes(p.total)}<br>下载在后台进行，通知栏也能看进度。</div>`,
        '下载中…',
        true,
      )
      await sleep(500)
    }
    const res = await installDownloaded(updateDownload.path, updateDownload.id)
    if (res.needPermission) {
      await openInstallPermissionSettings()
      refreshUpdateDialog(
        dlg,
        `${base}<div class="upd-status">安装包已下载完成。<br>系统要求先允许「安装未知应用」：请在刚打开的设置页里打开开关，回来再点一次「立即安装」。</div>`,
        '立即安装',
        false,
      )
      return
    }
    refreshUpdateDialog(
      dlg,
      `${base}<div class="upd-status">安装包已下载完成，系统安装器已拉起。<br>如果没看到安装界面，请再点一次「立即安装」。</div>`,
      '立即安装',
      false,
    )
  } catch (e: any) {
    updateDownload = null
    const why = e?.message || '未知错误'
    // 失败也要说清楚：弹窗写明原因与下一步，同时自动用浏览器兜底
    refreshUpdateDialog(
      dlg,
      `${base}<div class="upd-status">应用内下载失败（${esc(why)}）。<br>已自动改用浏览器下载：下载完成后请手动安装。<br>也可以点「重试下载」再试一次。</div>`,
      '重试下载',
      false,
    )
    toast(`应用内下载失败（${why}），已改用浏览器下载`, 'error')
    void openExternal(url)
  } finally {
    updateDownloading = false
  }
}

// —— 更新内容按条展示（每条一个标签 + 一句话）——
/** 标签 → 样式类 */
function noteTagClass(tag: NoteItem['tag']): string {
  return tag === '新增' ? 'is-add' : tag === '修复' ? 'is-fix' : tag === '优化' ? 'is-perf' : 'is-other'
}
function noteListHtml(items: NoteItem[]): string {
  if (!items.length) return '<div class="note-empty">这次更新没有附带说明</div>'
  return `<ul class="note-list">${items
    .map(
      (it) =>
        `<li class="note-item"><span class="note-tag ${noteTagClass(it.tag)}">${esc(it.tag)}</span><span class="note-text">${esc(it.text)}</span></li>`,
    )
    .join('')}</ul>`
}
/** 弹窗顶部的版本信息块（发现新版本 / 更新后说明都用它） */
function versionHeadHtml(latest: string, current: string): string {
  return `<div class="upd-head"><div class="upd-ver">最新正式版 <b>v${esc(latest)}</b></div><div class="upd-cur">当前版本 v${esc(current)}</div></div>`
}
/** 更新后说明里的单个版本块：版本号 + 详情链接 + 条目 */
function releaseBlockHtml(n: ReleaseNote): string {
  return `<div class="rel-block"><div class="rel-head"><span class="rel-ver">v${esc(n.version)}</span><button class="rel-more" type="button" data-rel-url="${esc(n.url)}">详情</button></div>${noteListHtml(n.items)}</div>`
}

// —— 更新后首次进入：告诉用户这次更新改了什么（隔代更新把中间版本也列出来）——
const LAST_VERSION_KEY = 'voyra-last-version'
function readLastVersion(): string {
  try {
    return localStorage.getItem(LAST_VERSION_KEY) || ''
  } catch {
    return ''
  }
}
function writeLastVersion(v: string): void {
  try {
    localStorage.setItem(LAST_VERSION_KEY, v)
  } catch {
    /* 存不了就下次再提示一次 */
  }
}
/**
 * 装完新版第一次进来：列出「上一版 → 这一版」之间每个版本改了什么。
 * 内容就是更新弹窗里已经拉过并缓存的那份（fetchReleaseNotesSince），离线也能显示。
 */
async function showWhatsNew(oldVersion: string, onDone: () => void): Promise<void> {
  const now = displayVersion()
  let releases: ReleaseNote[] = []
  try {
    releases = await fetchReleaseNotesSince(oldVersion, 6)
  } catch {
    releases = []
  }
  const body = releases.length
    ? releases.map(releaseBlockHtml).join('')
    : '<div class="note-empty">这次更新没有附带说明</div>'
  openConfirm({
    title: `已更新到 v${now}`,
    msg: '',
    html: `<div class="upd-head"><div class="upd-cur">自 v${esc(oldVersion)} 以来的更新</div></div>${body}`,
    confirmLabel: '知道了',
    cancelLabel: '查看完整更新内容',
    danger: false,
    onConfirm: () => onDone(),
    onCancel: () => {
      void openExternal(`${REPO_URL}/releases`)
      onDone()
    },
  })
}

// —— 感谢与支持 / 官方网站 / 更新日志 ——
const SITE_URL = 'https://lxlrwxs.top/checkin/'
const RELEASES_URL = `${REPO_URL}/releases`
const STAR_KEY = 'voyra-star-dismissed'
const ICON_STAR_20 =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.6l2.9 6 6.5.9-4.7 4.5 1.1 6.5L12 17.5l-5.8 3 1.1-6.5L2.6 9.5l6.5-.9z"/></svg>'
const ICON_GLOBE_20 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>'
const ICON_LOG_20 =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h1M4 12h1M4 18h1"/></svg>'

function readStarDismissed(): boolean {
  try {
    return localStorage.getItem(STAR_KEY) === '1'
  } catch {
    return false
  }
}
function writeStarDismissed(): void {
  try {
    localStorage.setItem(STAR_KEY, '1')
  } catch {
    /* 存不了就下次再弹 */
  }
}
/** 感谢与支持横幅（关于页常驻；进入软件时也弹一次，点 × 后不再弹） */
function starBannerHtml(): string {
  return `<div class="star-banner" data-star-banner>
    <span class="star-ico">${ICON_STAR_20}</span>
    <span class="star-text">如果学习通自动签到帮到了你，请在 GitHub 点个 Star，这对我们意义重大</span>
    <button class="star-go" type="button" data-star-go>去点 Star</button>
    <button class="star-close" type="button" data-star-close aria-label="关闭">×</button>
  </div>`
}
function bindStarBanner(root: ParentNode): void {
  root.querySelector('[data-star-go]')?.addEventListener('click', () => {
    writeStarDismissed()
    void openExternal(REPO_URL)
  })
  root.querySelector('[data-star-close]')?.addEventListener('click', () => {
    writeStarDismissed()
    root.querySelector('[data-star-banner]')?.remove()
  })
}
/** 进入软件时弹一次感谢横幅（点过 × 就不再弹） */
function showEntryStarBanner(): void {
  if (readStarDismissed()) return
  let layer = byId('star-layer')
  if (!layer) {
    layer = document.createElement('div')
    layer.id = 'star-layer'
    document.body.appendChild(layer)
  }
  layer.innerHTML = starBannerHtml()
  bindStarBanner(layer)
}

async function runUpdateCheck(manual: boolean): Promise<void> {
  if (updateChecking) return
  updateChecking = true
  updateStatusText = '正在检查…'
  if (settingsOpen) {
    renderSettingsPage()
    bindPanels()
  }
  // 预览版（自带 Chromium 内核）走自己的通道：只认预发布里的预览包，不会下到正式版
  const previewTag = String((window as any).__VOYRA_PREVIEW__ || '')
  const r = previewTag ? await checkPreviewUpdate(previewTag) : await checkForUpdate()
  updateChecking = false
  updateResult = r
  if (r.status === 'new') {
    updateStatusText = `发现新版本 ${r.latest}`
    const current = displayVersion()
    const asset = r.apkUrl
    let target = asset || r.releaseUrl || REPO_URL
    const inApp = !!asset && hasInAppUpdater()
    const latestVer = String(r.latest || '')
    const head = versionHeadHtml(latestVer, current)
    // 测速期间按钮禁用；测速完只补「这次更新改了什么」。
    // 测速数值不给用户看：走哪条线路是后台自己定的，写出来只会让人以为要自己判断。
    const dlg: NonNullable<ModalState> = {
      title: '发现新版本',
      msg: '',
      html: asset
        ? `${head}<div class="upd-status">正在测速…</div>`
        : `${head}<div class="upd-status">该版本没有附带安装包，将打开 Release 页面。</div>`,
      confirmLabel: asset ? '正在测速' : '前往下载',
      confirmDisabled: !!asset,
      danger: false,
      // 应用内下载要在弹窗里原地显示进度，不能点完就关
      keepOpen: inApp,
      onConfirm: () => {
        if (inApp) void runInAppUpdate(target, dlg, head)
        else {
          toast('已在浏览器打开下载页，下载完成后请手动安装')
          void openExternal(target)
        }
      },
    }
    openConfirm(dlg)
    if (asset) {
      let probes: SourceProbe[] = []
      let releases: ReleaseNote[] = []
      try {
        const [p, n] = await Promise.all([
          rankSources(asset),
          previewTag ? Promise.resolve([] as ReleaseNote[]) : fetchReleaseNotesSince(current, 6),
        ])
        probes = p
        releases = n
      } catch {
        /* 拿不到就只显示版本信息 */
      }
      // 跨版本更新：中间漏掉的版本列出来，明确告诉用户「直接装最新版」
      const skipped = releases.map((n) => n.version).filter((v) => v !== latestVer)
      const skipLine = skipped.length
        ? `<div class="upd-skip">将跳过中间版本 ${skipped.slice(0, 5).map((v) => `v${esc(v)}`).join('、')}${skipped.length > 5 ? ' 等' : ''}，直接更新到最新版</div>`
        : ''
      const items = releases.find((n) => n.version === latestVer)?.items || []
      const best = pickFastest(probes)
      if (best) target = best.url
      dlg.html = `${head}${skipLine}<div class="upd-notes"><div class="upd-notes-title">本次更新</div>${noteListHtml(items)}</div>`
      dlg.confirmLabel = '立即更新'
      dlg.confirmDisabled = false
      // 用户已经关掉弹窗就别再改它
      if (modalState && modalState.title === dlg.title) {
        modalState = { ...dlg }
        syncModalDom()
      }
    }
  } else if (r.status === 'latest') {
    updateStatusText = `已是最新（${r.latest}）`
    if (manual) toast('已是最新版本')
  } else {
    updateStatusText = `检查失败：${r.message || '未知错误'}`
    if (manual) toast(`检查更新失败：${r.message || '未知错误'}`, 'error')
  }
  if (settingsOpen) {
    renderSettingsPage()
    bindPanels()
  }
  if (aboutOpen) {
    renderAboutPage()
    bindAbout()
  }
}

// —— 悬浮下拉菜单：锚在触发行下方，点外部 / 滚动 / 返回键都能关 ——
type MenuKind = 'section' | 'channel' | 'scheme' | 'font' | 'accent'
let menuState: { kind: MenuKind; id?: SettingsSection; hex?: string; anchor: HTMLElement } | null = null
/** 各分组的下拉内容：渲染设置页时生成，弹窗直接取用（重绘后自动同步） */
let settingsPanels: Partial<Record<SettingsSection, string>> = {}
/** 各分组页底部的主按钮（添加账号 / 添加常用位置 / 重新连接），固定在屏幕下方 */
let settingsFooters: Partial<Record<SettingsSection, string>> = {}
const SECTION_LABEL: Record<SettingsSection, string> = {
  account: '账号管理',
  push: '签到通道',
  location: '常用位置',
  appearance: '通用设置',
  donate: '打赏作者',
  diag: '诊断与日志',
  about: '关于',
}

function ensurePopupLayer(): HTMLElement {
  let layer = byId('popup-layer')
  if (!layer) {
    layer = document.createElement('div')
    layer.id = 'popup-layer'
    layer.className = 'popup-layer'
    layer.hidden = true
    layer.innerHTML =
      '<div class="popup-scrim" data-popup-close></div><div class="popup-menu" id="popup-menu" role="menu"></div>'
    document.body.appendChild(layer)
    layer.querySelector('[data-popup-close]')?.addEventListener('click', () => closePopupMenu())
  }
  return layer
}

/** 弹窗锚点：设置页重绘后旧节点会失效，按选择器重新找 */
function findMenuAnchor(): HTMLElement | null {
  if (!menuState) return null
  if (menuState.anchor && document.body.contains(menuState.anchor)) return menuState.anchor
  const sel =
    menuState.kind === 'section'
      ? `[data-set-section="${menuState.id}"]`
      : menuState.kind === 'channel'
        ? '[data-update-channel]'
        : menuState.kind === 'accent'
          ? `[data-accent-owned="${menuState.hex || ''}"]`
          : `[data-theme-menu="${menuState.kind}"]`
  const scope = aboutOpen ? byId('aboutBody') : themeOpen ? byId('themeBody') : byId('settingsBody')
  return scope?.querySelector<HTMLElement>(sel) || document.querySelector<HTMLElement>(sel)
}

function positionPopupMenu(anchor: HTMLElement, menu: HTMLElement): void {
  const r = anchor.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.max(220, Math.min(r.width, vw - 24))
  menu.style.width = `${Math.round(width)}px`
  menu.style.left = `${Math.round(Math.max(12, Math.min(r.left, vw - width - 12)))}px`
  menu.style.top = `${Math.round(r.bottom + 6)}px`
  const h = menu.offsetHeight
  // 下方放不下就向上展开；两边都放不下就贴着底部
  if (r.bottom + 6 + h > vh - 12) {
    const up = r.top - 6 - h
    menu.style.top = `${Math.round(up >= 12 ? up : Math.max(12, vh - h - 12))}px`
  }
}

function renderPopupMenu(): void {
  const layer = ensurePopupLayer()
  const menu = layer.querySelector<HTMLElement>('#popup-menu')
  if (!menu) return
  if (!menuState) {
    layer.hidden = true
    menu.innerHTML = ''
    return
  }
  const anchor = findMenuAnchor()
  if (!anchor) {
    closePopupMenu()
    return
  }
  const pick = (kind: 'scheme' | 'font', value: string, label: string, selected: boolean): string =>
    `<button class="menu-item" type="button" data-menu-pick="${kind}:${value}"><span>${label}</span>${selected ? `<span class="check">${ICON_CHECK_20}</span>` : ''}</button>`
  menu.innerHTML =
    menuState.kind === 'section'
      ? `<div class="menu-title">${esc(SECTION_LABEL[menuState.id!] || '')}</div>${settingsPanels[menuState.id!] || ''}`
      : menuState.kind === 'channel'
        ? `<div class="menu-title">更新渠道</div>
         <button class="menu-item" type="button" data-channel-pick="stable"><span>正式版</span><span class="check">${ICON_CHECK_20}</span></button>`
        : menuState.kind === 'accent'
          ? `<div class="menu-title">${esc(menuState.hex || '')}</div>
         <button class="menu-item" type="button" data-accent-edit="${esc(menuState.hex || '')}"><span>编辑</span></button>
         <button class="menu-item is-danger" type="button" data-accent-del="${esc(menuState.hex || '')}"><span>删除</span></button>`
          : menuState.kind === 'scheme'
            ? `<div class="menu-title">配色风格</div>
         ${pick('scheme', 'vivid', '鲜明', readColorScheme() === 'vivid')}
         ${pick('scheme', 'soft', '柔和', readColorScheme() === 'soft')}`
            : `<div class="menu-title">字体</div>
         ${pick('font', 'default', '默认', readFont() === 'default')}
         ${pick('font', 'serif', '衬线', readFont() === 'serif')}
         ${pick('font', 'mono', '等宽', readFont() === 'mono')}`
  layer.hidden = false
  positionPopupMenu(anchor, menu)
  menu.querySelector('[data-channel-pick]')?.addEventListener('click', () => closePopupMenu())
  // 色板长按菜单：编辑（打开自定义颜色面板预填）/ 删除（确认后从色板移除）
  menu.querySelector<HTMLElement>('[data-accent-edit]')?.addEventListener('click', () => {
    const hex = menu.querySelector<HTMLElement>('[data-accent-edit]')?.getAttribute('data-accent-edit') || ''
    closePopupMenu()
    if (hex) openCustomPanelFn?.(hex, hex)
  })
  menu.querySelector<HTMLElement>('[data-accent-del]')?.addEventListener('click', () => {
    const hex = menu.querySelector<HTMLElement>('[data-accent-del]')?.getAttribute('data-accent-del') || ''
    closePopupMenu()
    if (!hex) return
    openConfirm({
      title: '删除颜色',
      msg: `把 ${hex} 从色板里删掉？`,
      confirmLabel: '删除',
      danger: true,
      onConfirm: () => {
        writeCustomAccents(readCustomAccents().filter((c) => c !== hex))
        // 删掉的正好是当前主色：回落默认主色
        if (!readAccentSystem() && readAccent().toUpperCase() === hex) writeStr(ACCENT_KEY, '')
        applyAppearance()
        refreshSwatches()
      },
    })
  })
  // 主题页的两类下拉（配色风格 / 字体）：选中后立刻生效并重绘主题页
  menu.querySelectorAll<HTMLElement>('[data-menu-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      const [kind, value] = (b.getAttribute('data-menu-pick') || '').split(':')
      closePopupMenu()
      if (kind === 'scheme') writeStr(SCHEME_KEY, value)
      else if (kind === 'font') writeStr(FONT_KEY, value)
      applyAppearance()
      if (themeOpen) syncThemePageState()
    }),
  )
}

/** 滚动就收起：悬浮菜单不跟着内容一起滚 */
function bindPopupDismiss(): void {
  for (const id of ['settingsBody', 'aboutBody', 'themeBody']) {
    const el = byId(id)
    if (el && !(el as any).__popupBound) {
      ;(el as any).__popupBound = true
      el.addEventListener('scroll', () => closePopupMenu(), { passive: true })
    }
  }
}

function openSectionMenu(id: SettingsSection, anchor: HTMLElement): void {
  menuState = { kind: 'section', id, anchor }
  settingsSection = id
  bindPopupDismiss()
  renderSettingsPage() // 末尾会顺带把弹窗内容刷新出来
  bindPanels() // 弹窗里的控件也要绑事件
}

function openChannelMenu(anchor: HTMLElement): void {
  menuState = { kind: 'channel', anchor }
  bindPopupDismiss()
  renderPopupMenu()
}

/** 主题页里的下拉（配色风格 / 字体） */
function openThemeMenu(kind: 'scheme' | 'font', anchor: HTMLElement): void {
  menuState = { kind, anchor }
  bindPopupDismiss()
  renderPopupMenu()
}

/** 色板里自定义色的长按菜单（编辑 / 删除） */
function openAccentMenu(hex: string, anchor: HTMLElement): void {
  menuState = { kind: 'accent', hex, anchor }
  bindPopupDismiss()
  renderPopupMenu()
}

function closePopupMenu(): void {
  if (!menuState) return
  const wasSection = menuState.kind === 'section'
  menuState = null
  if (wasSection) {
    settingsSection = null
    if (settingsOpen) {
      renderSettingsPage()
      bindPanels()
    }
  }
  renderPopupMenu()
}

/** 设置分组行：和「主题」一样，右侧是向右箭头，点进去是独立整页（不再向下展开 / 弹下拉） */
function settingsRowHtml(id: SettingsSection, icon: string, label: string): string {
  return `<button class="set-line set-line-btn" type="button" data-set-section="${id}">${icon}<div class="grow-main"><div class="grow-t">${label}</div></div><span class="chev">${ICON_CHEV_16}</span></button>`
}

/**
 * 开关就地切换：只改类名与 aria，不整页重绘。
 * 整页重绘会换掉 DOM 节点，CSS 过渡就没了——开关看上去是「啪」一下跳过去的。
 */
function setSwitch(btn: HTMLElement, on: boolean): void {
  btn.classList.toggle('is-on', on)
  btn.setAttribute('aria-checked', String(on))
}

/**
 * 整页滑入 / 滑出：只有动画期间才开 will-change。
 * 5 个隐藏的设置页常驻 will-change: transform 会一直占着 WebView 的 GPU 纹理内存。
 * 同时同步「被盖住的下层页面」：挂 .is-under（左移 16% + 遮罩），上层页面左缘带阴影，
 * 推入时有纵深感，底下的页面不再完全静止。
 */
function syncUnderPages(): void {
  const zOf = (p: HTMLElement): number => {
    try {
      return parseInt(window.getComputedStyle(p).zIndex, 10) || 0
    } catch {
      return 0
    }
  }
  const allPages = Array.from(document.querySelectorAll<HTMLElement>('.settings-page'))
  allPages.forEach((p) => {
    if (!p.classList.contains('is-open')) p.classList.remove('is-under')
  })
  const open = allPages
    .filter((p) => p.classList.contains('is-open'))
    .sort((a, b) => zOf(a) - zOf(b))
  open.forEach((p, i) => p.classList.toggle('is-under', i < open.length - 1))
}
function slidePage(page: HTMLElement | null, open: boolean): void {
  if (!page) return
  page.classList.add('is-sliding')
  page.classList.toggle('is-open', open)
  page.setAttribute('aria-hidden', open ? 'false' : 'true')
  syncUnderPages()
  window.clearTimeout((page as any).__slideTimer)
  ;(page as any).__slideTimer = window.setTimeout(() => page.classList.remove('is-sliding'), 420)
}

/** 当前打开的设置分组页（null = 没开） */
let sectionOpen: SettingsSection | null = null

function fillSectionPage(id: SettingsSection): void {
  const body = byId('sectionBody')
  const title = byId('sectionTitle')
  const foot = byId('sectionFoot')
  if (title) title.textContent = SECTION_LABEL[id] || '设置'
  const footHtml = settingsFooters[id] || ''
  // 主按钮放在滚动区外面（#sectionFoot）：永远是页面底部的一条，不随列表滚动
  if (foot) {
    setHtmlIfChanged(foot, 'sectionFoot', footHtml)
    foot.hidden = !footHtml
  }
  // 分组页共用一个滚动容器：缓存键必须固定，否则切过分组再回来会因命中上次的键而保留旧内容
  const changed = setHtmlIfChanged(body, 'sectionBody', `<div class="group">${settingsPanels[id] || ''}</div>`)
  // 分组页里的账号头像同样要带登录态拉一次
  if (changed && body) void hydrateCovers(body)
  if (id === 'appearance') void refreshKeepAliveStatus()
}

let sectionFocusReturn: HTMLElement | null = null
function focusPageControl(id: string): void {
  const el = byId(id)
  if (!el) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    /* 旧内核不支持 focus options */
  }
}
function openSection(id: SettingsSection): void {
  const page = byId('sectionPage')
  if (!page) return
  sectionFocusReturn = (document.activeElement as HTMLElement | null) || null
  sectionOpen = id
  fillSectionPage(id)
  slidePage(page, true)
  // 分组页里的控件（删除账号、开关、按钮）也要绑
  bindPanels()
  focusPageControl('btnSectionBack')
}

function closeSection(): void {
  const page = byId('sectionPage')
  sectionOpen = null
  slidePage(page, false)
  const back = sectionFocusReturn
  sectionFocusReturn = null
  restoreFocus(back)
}

function renderSettingsPage(): void {
  const box = byId('settingsBody')
  if (!box) return
  // 整页重绘会丢滚动位置：点开关 / 折叠分组时不能把用户弹回顶部
  const prevScroll = box.scrollTop
  const cfg = data.getConfig()
  const st = data.getStatus()
  const logs = data.getLogs().slice(0, 30)
  const accounts = cfg?.accounts || []
  const imAccounts: any[] = st.imAccounts || []

  // 分组内容不再行内展开：存起来给悬浮下拉菜单用
  const panel = (id: SettingsSection, html: string): string => {
    settingsPanels[id] = html
    return ''
  }
  // 分组页底部的主按钮：固定在屏幕下方，不和上面的卡片连在一起
  // ⚠️ 必须返回空串：它是被写进模板字符串里的，返回 void 会把 "undefined" 渲染到页面上
  const footer = (id: SettingsSection, html: string): string => {
    settingsFooters[id] = html
    return ''
  }
  const commonLocations = data.getCommonLocations()

  const settingsHtml = `
  <div class="group">
    ${settingsRowHtml('account', ICON_SET_ACCOUNT, '账号管理')}
    ${panel(
      'account',
      `${
        accounts.length
          ? accounts
              .map(
                (a: any) => `
        <div class="acct-row is-tappable" data-acc-info="${esc(a.username)}" role="button" tabindex="0" aria-label="${esc(a.name || a.username)} 账号信息">
          ${avatarHtml(a)}
          <div class="grow-main"><div class="grow-t">${esc(a.name || a.username)}</div><div class="grow-s">${esc(a.username)}${a.schoolname ? ` · ${esc(a.schoolname)}` : ''}</div></div>
          <button class="btn-danger-text" data-del-acc="${esc(a.username)}" type="button">删除</button>
        </div>`,
              )
              .join('')
          : '<div class="grow set-panel-row"><div class="grow-main"><div class="grow-s">还没有账号</div></div></div>'
      }`,
    )}
    ${footer('account', '<button class="btn btn-solid btn-block" id="btn-set-add-account" type="button">添加账号</button>')}
    ${settingsRowHtml('location', ICON_SET_LOCATION, '常用位置')}
    ${panel(
      'location',
      `${
        commonLocations.length
          ? commonLocations
              .map(
                (l: any) => `
        <div class="acct-row">
          <span class="loc-ico">${ICON_PIN}</span>
          <div class="grow-main"><div class="grow-t">${esc(l.name)}</div><div class="grow-s">${esc(l.address || '未填地址')} · ${l.lat}, ${l.lon}</div></div>
          <button class="btn-danger-text" data-del-loc="${esc(l.id)}">删除</button>
        </div>`,
              )
              .join('')
          : '<div class="grow set-panel-row"><div class="grow-main"><div class="grow-s">还没有常用位置</div></div></div>'
      }`,
    )}
    ${footer('location', '<button class="btn btn-solid btn-block" id="btn-open-locations" type="button">添加常用位置</button>')}
    ${settingsRowHtml('push', ICON_SET_PUSH, '签到通道')}
    ${panel(
      'push',
      `${
        imAccounts.length
          ? imAccounts
              .map((a: any) => {
                const acc = accounts.find((x: any) => String(x.username) === String(a.username))
                return `
        <div class="acct-row is-tappable" data-acc-info="${esc(a.username)}" role="button" tabindex="0" aria-label="${esc(a.name || acc?.name || a.username)} 账号信息">
          ${avatarHtml({ avatar: acc?.avatar, name: a.name || acc?.name, username: a.username })}
          <div class="grow-main"><div class="grow-t">${esc(a.name || acc?.name || a.username)}</div><div class="grow-s">${esc(a.username)}${a.state === 'connected' ? ' · 已连接' : a.reason ? ` · ${esc(a.reason)}` : ''}</div></div>
          <span class="pill ${a.state === 'connected' ? 'pill-ok' : a.state === 'connecting' ? 'pill-plain' : 'pill-bad'}">${a.state === 'connected' ? '在线' : a.state === 'connecting' ? '连接中' : '离线'}</span>
        </div>`
              })
              .join('')
          : '<div class="grow set-panel-row"><div class="grow-main"><div class="grow-s">添加账号后自动连接</div></div></div>'
      }`,
    )}
    ${footer('push', '<button class="btn btn-solid btn-block" id="btn-set-reconnect" type="button">重新连接签到通道</button>')}
  </div>

  <div class="group">
    <button class="set-line set-line-btn" type="button" id="btn-open-theme">
      ${ICON_SET_THEME}
      <div class="grow-main"><div class="grow-t">主题</div><div class="grow-s">${esc(themeLabel())}</div></div>
      <span class="chev">${ICON_CHEV_16}</span>
    </button>
    ${settingsRowHtml('appearance', ICON_SET_APPEARANCE, '通用设置')}
    ${panel(
      'appearance',
      `<div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">连续扫码</div><div class="grow-s">扫完一张自动继续扫下一张，直到手动停止</div></div>
        <button class="switch ${readContinuousScan() ? 'is-on' : ''}" type="button" role="switch" aria-checked="${readContinuousScan()}" data-continuous-scan aria-label="连续扫码"></button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">折叠签到信息</div><div class="grow-s">签到记录收起时间与结果说明</div></div>
        <button class="switch ${cfg?.ui?.collapseSigninDetails ? 'is-on' : ''}" type="button" role="switch" aria-checked="${!!cfg?.ui?.collapseSigninDetails}" data-collapse-details aria-label="折叠签到信息"></button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">触感反馈</div><div class="grow-s">点按、切换与签到结果时轻震</div></div>
        <button class="switch ${hapticsEnabled() ? 'is-on' : ''}" type="button" role="switch" aria-checked="${hapticsEnabled()}" data-haptics aria-label="触感反馈"></button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">签到结果提醒</div><div class="grow-s">签到成功 / 失败与新签到任务的系统通知</div></div>
        <button class="switch ${cfg?.notify?.desktop === false ? '' : 'is-on'}" type="button" role="switch" aria-checked="${cfg?.notify?.desktop !== false}" data-notify aria-label="签到结果提醒"></button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">异常告警</div><div class="grow-s is-wrap">通道断开、签到过期、登录失效等异常通知（建议保持开启）</div></div>
        <button class="switch ${cfg?.notify?.alerts === false ? '' : 'is-on'}" type="button" role="switch" aria-checked="${cfg?.notify?.alerts !== false}" data-notify-alerts aria-label="异常告警"></button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">系统通知权限</div><div class="grow-s${st.notificationsEnabled === false ? ' is-warn-text' : ''}">${st.notificationsEnabled === false ? '未开启：收不到签到与异常提醒' : '已开启'}</div></div>
        ${st.notificationsEnabled === false ? '<button class="btn-text" id="btn-notify-perm" type="button">去开启</button>' : ''}
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">后台运行权限</div><div class="grow-s is-wrap" id="keepalive-status">正在检查电池优化状态…</div></div>
        <button class="btn-text" id="btn-keepalive-open" type="button">去设置</button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">位置签到自动完成</div><div class="grow-s is-wrap">关闭后每次位置签到都要手动选位置；开启时只有提前预设好位置的课程才会自动签</div></div>
        <button class="switch ${cfg?.geo?.autoSign === false ? '' : 'is-on'}" type="button" role="switch" aria-checked="${cfg?.geo?.autoSign !== false}" data-geo-auto aria-label="位置签到自动完成"></button>
      </div>`,
    )}
  </div>

  <div class="group-title">其他</div>
  <div class="group">
    ${settingsRowHtml('diag', ICON_SET_DIAG, '诊断与日志')}
    ${panel(
      'diag',
      `<div class="grow set-panel-row">
        <div class="grow-main"><div class="grow-t">诊断信息</div><div class="grow-s" id="diag-entry-count">${data.getDiagnostics().length} 条</div></div>
        <button class="btn-text" id="btn-copy-diag" aria-label="复制诊断信息">复制</button>
      </div>
      <div class="set-line set-line-plain">
        <div class="grow-main"><div class="grow-t">显示帧率</div><div class="grow-s">左上角实时显示帧数与屏幕刷新率</div></div>
        <button class="switch ${readFpsMeter() ? 'is-on' : ''}" type="button" role="switch" aria-checked="${readFpsMeter()}" data-fps-meter aria-label="显示帧率"></button>
      </div>
      <details class="diag-details">
        <summary><div class="grow-main"><div class="grow-t">运行日志</div><div class="grow-s" id="diag-log-count">最近 ${logs.length} 条</div></div><span class="chev">${ICON_CHEV_16}</span></summary>
        <div class="diag-body"><div class="log" id="diag-log-list">${logs.map((l: any) => `<div><b class="nowrap">${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div></div>
      </details>
      <details class="diag-details">
        <summary><div class="grow-main"><div class="grow-t">诊断原文</div><div class="grow-s">排查问题时发给开发者</div></div><span class="chev">${ICON_CHEV_16}</span></summary>
        <div class="diag-body"><pre id="diag-text">${esc(data.getDiagnosticsText())}</pre></div>
      </details>`,
    )}
    ${settingsRowHtml('donate', ICON_SET_DONATE, '打赏作者')}
    ${panel('donate', donatePanelHtml())}
    <button class="set-line set-line-btn" type="button" id="btn-open-about">
      ${ICON_SET_ABOUT}
      <div class="grow-main"><div class="grow-t">关于</div><div class="grow-s">版本、更新与免责声明</div></div>
      <span class="chev">${ICON_CHEV_16}</span>
    </button>
  </div>`
  const settingsChanged = setHtmlIfChanged(box, 'settingsBody', settingsHtml)
  if (settingsChanged) box.scrollTop = prevScroll
  // 分组内容变了（账号增删、状态变化）：分组页开着就同步刷新
  if (sectionOpen) fillSectionPage(sectionOpen)
  else void refreshKeepAliveStatus()
  // 设置页重绘后同步刷新打开着的下拉菜单（内容与锚点都变了）
  if (menuState) renderPopupMenu()
  // 账号头像要带登录态才拉得到
  if (settingsChanged) void hydrateCovers(box)
}

/** 后台运行权限（电池优化）状态：设置页打开时刷新文案 */
async function refreshKeepAliveStatus(): Promise<void> {
  const el = byId('keepalive-status')
  if (!el) return
  try {
    const ok = await isIgnoringBatteryOptimizations()
    const fresh = byId('keepalive-status')
    if (fresh) {
      fresh.textContent = ok ? '已允许后台运行' : '未关闭电池优化，后台可能收不到签到提醒'
      fresh.classList.toggle('is-warn-text', !ok)
    }
    const btn = byId('btn-keepalive-open') as HTMLButtonElement | null
    if (btn) btn.hidden = ok
  } catch {
    /* 拿不到状态就保留默认提示 */
  }
}

/** 连续扫码开关（扫描器读同一个 localStorage 键） */
const CONTINUOUS_SCAN_KEY = 'voyra-continuous-scan'
function readContinuousScan(): boolean {
  try {
    return localStorage.getItem(CONTINUOUS_SCAN_KEY) === '1'
  } catch {
    return false
  }
}
function writeContinuousScan(on: boolean): void {
  try {
    localStorage.setItem(CONTINUOUS_SCAN_KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只影响本次会话 */
  }
}

function renderAboutPage(): void {
  const body = byId('aboutBody')
  if (!body) return
  const version = displayVersion()
  body.innerHTML = `
  <div class="about-hero">
    <img class="about-icon" src="./icon.png" alt="学习通签到助手" />
    <div class="about-name">学习通签到助手</div>
    <div class="about-badges">
      <span class="badge badge-ver">${esc(version)}</span>
    </div>
    <p class="about-desc">位置签到自动提交，二维码签到需你扫码确认；普通 / 拍照 / 手势等暂不支持的签到请回官方学习通完成。</p>
    <button class="about-check-btn" type="button" id="btn-about-check"${updateChecking ? ' disabled' : ''}>
      ${ICON_SET_UPDATE}<span>${updateChecking ? '检查中…' : '检查更新'}</span>
    </button>
  </div>

  <div class="about-links">
    <button class="about-link" type="button" data-about-site>${ICON_GLOBE_20}<span>官方网站</span></button>
    <button class="about-link" type="button" data-about-log>${ICON_LOG_20}<span>更新日志</span></button>
  </div>

  <div class="group-title">更新</div>
  <div class="group">
    <div class="set-line">
      ${ICON_SET_UPDATE}
      <div class="grow-main"><div class="grow-t">自动检查更新</div><div class="grow-s">启动时静默查一次新版本</div></div>
      <button class="switch ${readAutoUpdate() ? 'is-on' : ''}" type="button" role="switch" aria-checked="${readAutoUpdate()}" data-auto-update aria-label="自动检查更新"></button>
    </div>
    <button class="set-line set-line-btn" type="button" data-update-channel>
      ${ICON_SET_CHANNEL}
      <div class="grow-main"><div class="grow-t">更新渠道</div></div>
      <span class="set-value">正式版</span>
      <span class="chev">${ICON_CHEV_DOWN}</span>
    </button>
    <div class="set-line">
      ${ICON_SET_DOWNLOAD}
      <div class="grow-main"><div class="grow-t">检查更新</div><div class="grow-s is-wrap" id="about-update-status">${esc(updateStatusText || `当前版本 ${version}`)}</div></div>
      <button class="btn-text" type="button" id="btn-check-update"${updateChecking ? ' disabled' : ''}>${updateChecking ? '检查中' : '检查'}</button>
    </div>
  </div>

  <div class="group-title">更多</div>
  <div class="group">
    <button class="set-line set-line-btn" type="button" id="btn-about-project">
      ${ICON_SET_PROJECT}
      <div class="grow-main"><div class="grow-t">项目</div><div class="grow-s">github.com/liixnglinb/Superstar-checkin</div></div>
      <span class="ext">${ICON_EXT}</span>
    </button>
    <button class="set-line set-line-btn" type="button" id="btn-about-disclaimer">
      ${ICON_SET_DISCLAIMER}
      <div class="grow-main"><div class="grow-t">免责声明</div><div class="grow-s">使用前请先阅读</div></div>
      <span class="chev">${ICON_CHEV_16}</span>
    </button>
  </div>
  ${starBannerHtml()}`
}

let aboutOpen = false
let aboutFocusReturn: HTMLElement | null = null
/** 关于页自己的控件（它不在 bindPanels 的作用域里，单独绑） */
function bindAbout(): void {
  const body = byId('aboutBody')
  if (!body) return
  body.querySelectorAll<HTMLElement>('[data-auto-update]').forEach((b) =>
    b.addEventListener('click', () => {
      const on = !readAutoUpdate()
      writeAutoUpdate(on)
      // 就地切换（不整页重绘），开关动画才连贯
      setSwitch(b, on)
    }),
  )
  body.querySelector('#btn-about-check')?.addEventListener('click', () => void runUpdateCheck(true))
  body.querySelector('#btn-check-update')?.addEventListener('click', () => void runUpdateCheck(true))
  body.querySelector('#btn-about-project')?.addEventListener('click', () => void openExternal(REPO_URL))
  body.querySelector('#btn-about-disclaimer')?.addEventListener('click', () => {
    openDisclaimer()
  })
  body.querySelectorAll<HTMLElement>('[data-update-channel]').forEach((b) =>
    b.addEventListener('click', () => openChannelMenu(b)),
  )
  body.querySelector('[data-about-site]')?.addEventListener('click', () => void openExternal(SITE_URL))
  body.querySelector('[data-about-log]')?.addEventListener('click', () => void openExternal(RELEASES_URL))
  bindStarBanner(body)
}
function openAbout(): void {
  aboutFocusReturn = (document.activeElement as HTMLElement | null) || null
  aboutOpen = true
  const page = byId('aboutPage')
  if (page) {
    slidePage(page, true)
  }
  renderAboutPage()
  bindAbout()
  focusPageControl('btnAboutBack')
}
function closeAbout(): void {
  aboutOpen = false
  const page = byId('aboutPage')
  if (page) {
    slidePage(page, false)
  }
  const back = aboutFocusReturn
  aboutFocusReturn = null
  restoreFocus(back)
}

// —— 主题页：顶部实时预览 + 主题模式 / 纯黑 / 主题色彩 / 底栏 / 选项卡动画 / 液态玻璃 / 字体 / 文本缩放 ——
// 每一项都是即切换即生效（写 localStorage + applyAppearance()），互相联动。
let themeOpen = false

const FONT_LABEL: Record<FontMode, string> = { default: '默认', serif: '衬线', mono: '等宽' }

/**
 * 迷你屏幕：按给定外观画一个「我的 App」缩略图；没指定的项一律跟随当前设置。
 * 每项写成 data-tt-*（写死值或 current），点选项后只改类名、不重建缩略图，预览能平滑过渡。
 */
function miniScreenHtml(
  opts: { nav?: NavStyle; anim?: TabAnim; glass?: GlassMode; mode?: 'light' | 'dark' | 'auto'; black?: BlackMode } = {},
): string {
  const attr = (k: string, v?: string): string => ` data-tt-${k}="${v || 'current'}"`
  return `
  <span class="tt-screen"${attr('mode', opts.mode)}${attr('black', opts.black)}${attr('nav', opts.nav)}${attr('anim', opts.anim)}${attr('glass', opts.glass)}>
    <span class="tt-card"><i class="tt-avatar"></i><i class="tt-lines"><b></b><b class="is-short"></b></i></span>
    <span class="tt-charts"><i class="tt-chart">${ICON_SPARK}</i><i class="tt-chart is-alt">${ICON_SPARK}</i></span>
    <span class="tt-nav"><i class="is-active"></i><i></i><i></i></span>
  </span>`
}

// —— 主题色彩：色板（跟随系统 / 预设 / 自定义 / 「＋」）——
/** 长按刚弹过菜单：松手那一下不算「选中颜色」 */
let accentLongPressed = false
/** 自定义颜色面板的打开函数（bindTheme 里赋值；色板长按菜单的「编辑」要用） */
let openCustomPanelFn: ((hex: string, from: string) => void) | null = null

function swatchGridHtml(): string {
  const swatch = (hex: string, name: string): string =>
    `<button class="swatch" type="button" data-accent-pick="${hex}" aria-label="${name}" aria-pressed="false" title="${name}" style="--sw:${hex}"></button>`
  // 用户自己加进来的颜色：长按可编辑 / 删除
  const owned = (hex: string): string =>
    `<button class="swatch is-owned" type="button" data-accent-pick="${hex}" data-accent-owned="${hex}" aria-label="自定义颜色 ${hex}" aria-pressed="false" title="${hex}（长按可编辑或删除）" style="--sw:${hex}"></button>`
  return `
      <button class="swatch is-system" type="button" data-accent-system aria-label="跟随系统" aria-pressed="false" title="跟随系统（取系统强调色）"><span class="swatch-eye">${ICON_EYEDROPPER_16}</span></button>
      ${ACCENT_PRESETS.map((p) => swatch(p.hex, p.name)).join('')}
      ${readCustomAccents().map(owned).join('')}
      <button class="swatch is-custom" type="button" data-accent-custom aria-label="自定义颜色" title="自定义颜色">${ICON_PLUS_20}</button>`
}

/** 色板事件：点色圆 / 跟随系统 / 长按自定义色 / 「＋」 */
function bindSwatches(body: HTMLElement): void {
  // 点色圆直接换主色（点具体颜色会退出「跟随系统」）
  body.querySelectorAll<HTMLElement>('[data-accent-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      if (accentLongPressed) {
        accentLongPressed = false
        return
      }
      writeStr(ACCENT_SYSTEM_KEY, '')
      writeStr(ACCENT_KEY, b.getAttribute('data-accent-pick') || '')
      applyAppearance()
      syncThemePageState()
    })
  })
  // 第一格「跟随系统」：主色取系统强调色（Android 12+ 才有；拿不到就回落默认色）
  body.querySelector<HTMLElement>('[data-accent-system]')?.addEventListener('click', () => {
    writeStr(ACCENT_SYSTEM_KEY, '1')
    applyAppearance()
    syncThemePageState()
    // 缓存可能还是空的：拉一次真值再刷新
    void fetchSystemAccent().then((hex) => {
      if (!hex) return
      writeStr(ACCENT_SYSTEM_VALUE_KEY, hex)
      if (!readAccentSystem()) return
      applyAppearance()
      syncThemePageState()
    })
  })
  // 自定义色长按：弹出「编辑 / 删除」
  body.querySelectorAll<HTMLElement>('[data-accent-owned]').forEach((b) => {
    let timer = 0
    const cancel = (): void => window.clearTimeout(timer)
    b.addEventListener('pointerdown', () => {
      cancel()
      timer = window.setTimeout(() => {
        const hex = b.getAttribute('data-accent-owned') || ''
        if (!hex) return
        accentLongPressed = true
        hapticLight()
        openAccentMenu(hex, b)
      }, 480)
    })
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      b.addEventListener(ev, cancel)
    }
    b.addEventListener('contextmenu', (ev) => ev.preventDefault())
  })
  // 「＋」自定义颜色：展开页内面板
  body.querySelector<HTMLElement>('[data-accent-custom]')?.addEventListener('click', () => {
    if (!openCustomPanelFn) return
    const panel = body.querySelector<HTMLElement>('#custom-color')
    if (panel && !panel.hidden) {
      panel.hidden = true
      return
    }
    openCustomPanelFn(currentAccent(), '')
  })
}

/** 自定义色增删改后只重画色板这一块，不动整页（滚动位置与面板状态都保住） */
function refreshSwatches(): void {
  const body = byId('themeBody')
  const grid = body?.querySelector<HTMLElement>('.swatch-grid')
  if (!body || !grid) return
  grid.innerHTML = swatchGridHtml()
  bindSwatches(body)
  syncThemePageState()
}

function renderThemePage(): void {
  const body = byId('themeBody')
  if (!body) return
  const accent = currentAccent()
  const scale = readTextScale()
  // 选中态与缩略图类名都由 syncThemePageState() 增量同步，这里只搭骨架
  const row = (kind: string, value: string, label: string, thumb: string): string =>
    `<button class="theme-row" type="button" role="radio" aria-checked="false" data-theme-pick="${kind}:${value}">
      <span class="theme-thumb">${thumb}</span>
      <span class="theme-row-label">${label}</span>
      <span class="theme-check is-off">${ICON_CHECK_20}</span>
    </button>`
  // 分组标题；给了 resetAttr 就在右侧挂一个「重置」按钮（只在偏离默认时显示）
  const title = (icon: string, text: string, resetAttr?: string): string =>
    `<div class="group-title theme-group-title">${icon}<span>${text}</span>${
      resetAttr ? `<button class="theme-reset" type="button" ${resetAttr} hidden>${ICON_RESET_16}<span>重置</span></button>` : ''
    }</div>`
  body.innerHTML = `
  <div class="theme-preview">
    <div class="tp-phone">
      <div class="tp-statusbar"><i class="tp-time"></i><i class="tp-dots"><b></b><b></b><b></b></i></div>
      <div class="tp-head"><span class="tp-title">签到助手</span><span class="tp-pill"><i class="tp-dot"></i>监听中</span></div>
      <div class="tp-card"><span class="tp-icon">${ICON_CHECK_20}</span><span class="tp-lines"><i></i><i class="is-short"></i></span><span class="tp-chip"></span></div>
      <div class="tp-tiles"><span class="tp-tile">${ICON_PIN}</span><span class="tp-tile is-primary">${ICON_SCAN}</span></div>
      <div class="tp-seg"><i></i><i class="is-active"></i><i></i></div>
      <div class="tp-switch"><i></i><b></b></div>
      <div class="tp-rows"><i></i><i></i></div>
      <div class="tp-nav"><i class="is-active"></i><i></i><i></i></div>
    </div>
  </div>

  ${title(ICON_THEME_MODE, '主题模式')}
  <div class="group">
    ${row('mode', 'system', '自动', `<span class="tt-split">${miniScreenHtml({ mode: 'light' })}${miniScreenHtml({ mode: 'dark' })}</span>`)}
    ${row('mode', 'light', '浅色', miniScreenHtml({ mode: 'light' }))}
    ${row('mode', 'dark', '深色', miniScreenHtml({ mode: 'dark' }))}
  </div>

  ${title(ICON_THEME_BLACK, '纯黑模式')}
  <div class="group">
    ${row('black', 'standard', '标准', miniScreenHtml({ mode: 'dark', black: 'standard' }))}
    ${row('black', 'pure', '纯黑', miniScreenHtml({ mode: 'dark', black: 'pure' }))}
  </div>

  ${title(ICON_SET_THEME, '主题色彩', 'data-accent-reset')}
  <div class="group">
    <div class="swatch-grid">${swatchGridHtml()}
    </div>
    <div class="custom-color" id="custom-color" hidden>
      <div class="cc-previews" id="custom-color-previews">
        <span class="cc-screen">${miniScreenHtml({ mode: 'light' })}</span>
        <span class="cc-screen">${miniScreenHtml({ mode: 'dark' })}</span>
      </div>
      <div class="cc-row">
        <input type="color" id="custom-color-picker" value="${accent}" aria-label="取色器" />
        <input type="text" id="custom-color-hex" maxlength="7" placeholder="#RRGGBB" value="${accent}" autocapitalize="off" autocorrect="off" spellcheck="false" />
        <button class="btn btn-soft" type="button" id="custom-color-apply">应用</button>
      </div>
    </div>
    <button class="theme-row theme-row-menu" type="button" data-theme-menu="scheme">
      <span class="theme-row-label">配色风格</span>
      <span class="set-value"></span>
      <span class="chev">${ICON_CHEV_DOWN}</span>
    </button>
  </div>

  ${title(ICON_THEME_LAYERS, '底栏')}
  <div class="group">
    ${row('nav', 'floating', '悬浮', miniScreenHtml({ nav: 'floating' }))}
    ${row('nav', 'docked', '固定', miniScreenHtml({ nav: 'docked' }))}
  </div>

  ${title(ICON_THEME_TAB, '选项卡动画')}
  <div class="group">
    ${row('anim', 'slide', '滑动', miniScreenHtml({ anim: 'slide' }))}
    ${row('anim', 'fade', '淡入', miniScreenHtml({ anim: 'fade' }))}
  </div>

  ${title(ICON_THEME_GLASS, '液态玻璃')}
  <div class="group">
    ${row('glass', 'none', '无', miniScreenHtml({ glass: 'none', nav: 'floating' }))}
    ${row('glass', 'standard', '标准', miniScreenHtml({ glass: 'standard', nav: 'floating' }))}
    ${row('glass', 'ultra', '极致', miniScreenHtml({ glass: 'ultra', nav: 'floating' }))}
  </div>

  ${title(ICON_THEME_FONT, '字体')}
  <div class="group">
    <button class="theme-row theme-row-menu" type="button" data-theme-menu="font">
      <span class="theme-row-icon">Aa</span>
      <span class="theme-row-label"></span>
      <span class="chev">${ICON_CHEV_16}</span>
    </button>
  </div>

  ${title(ICON_THEME_SCALE, '文本缩放', 'data-scale-reset')}
  <div class="group">
    <div class="seg" role="radiogroup" aria-label="文本缩放">
      <button class="seg-item" type="button" role="radio" aria-checked="false" data-scale-mode="system">跟随系统</button>
      <button class="seg-item" type="button" role="radio" aria-checked="false" data-scale-mode="custom">自定义</button>
    </div>
    <div class="scale-card" hidden>
      <div class="scale-head"><span class="scale-aa">Aa</span><span class="scale-badge" id="scale-badge">${scale}%</span></div>
      <div class="scale-desc">应用内的文字将以这个大小显示</div>
      <div class="scale-slider">
        <span class="scale-a is-small">A</span>
        <input type="range" min="85" max="130" step="5" value="${scale}" data-text-scale aria-label="文本缩放百分比" />
        <span class="scale-a is-large">A</span>
      </div>
    </div>
  </div>`
  // 骨架搭好后立刻同步一次选中态与缩略图类名（同一任务内完成，不会闪）
  syncThemePageState()
}

/**
 * 主题页状态同步：只改类名 / aria / 文案，不重建 DOM。
 * 以前每点一个选项就整页 innerHTML 重建——预览小手机被销毁重建、CSS 过渡来不及播，
 * 视觉上就是硬闪一下，按钮的回弹动画也被掐断。
 */
function syncThemePageState(): void {
  const body = byId('themeBody')
  if (!body) return
  const mode = readThemeMode()
  const resolved = resolveTheme(mode)
  const black = readBlackMode()
  const nav = readNavStyle()
  const anim = readTabAnim()
  const glass = readGlass()
  const scheme = readColorScheme()
  const font = readFont()
  const scaleMode = readTextScaleMode()
  const scale = readTextScale()
  const systemAccent = readAccentSystem()
  const accent = currentAccent().toLowerCase()

  // 1) 缩略图：data-tt-* 里写死的值优先，其余跟随当前设置
  body.querySelectorAll<HTMLElement>('.tt-screen').forEach((el) => {
    const pick = (k: string, cur: string): string => {
      const v = el.getAttribute(`data-tt-${k}`)
      return !v || v === 'current' ? cur : v
    }
    const m = pick('mode', resolved)
    const b = pick('black', black)
    const n = pick('nav', nav)
    const a = pick('anim', anim)
    const g = pick('glass', glass)
    el.className = `tt-screen is-${m}${b === 'pure' && m !== 'light' ? ' is-pure' : ''}`
    // 玻璃档位不挂类名：只写 data-tt-glass，由 CSS 在缩略图作用域里覆盖玻璃变量（见 theme-page.css）
    el.setAttribute('data-tt-glass', g)
    const navEl = el.querySelector<HTMLElement>('.tt-nav')
    if (navEl) navEl.className = `tt-nav is-${n} is-${a}`
  })

  // 2) 顶部大预览（底栏直接读真机那组玻璃变量，切档立刻变）
  const phone = body.querySelector<HTMLElement>('.tp-phone')
  if (phone) phone.classList.toggle('is-pure', black === 'pure' && resolved === 'dark')
  const tpNav = body.querySelector<HTMLElement>('.tp-nav')
  if (tpNav) tpNav.className = `tp-nav is-${nav}`

  // 3) 选中态：aria + 对勾
  const current: Record<string, string> = { mode, black, nav, anim, glass }
  body.querySelectorAll<HTMLElement>('[data-theme-pick]').forEach((b) => {
    const [kind, value] = (b.getAttribute('data-theme-pick') || '').split(':')
    const selected = current[kind] === value
    b.setAttribute('aria-checked', String(selected))
    b.querySelector('.theme-check')?.classList.toggle('is-off', !selected)
  })

  // 4) 色板：第一格「跟随系统」+ 各个色圆（选了跟随系统时其余都不选中）
  const sysSwatch = body.querySelector<HTMLElement>('[data-accent-system]')
  if (sysSwatch) {
    sysSwatch.classList.toggle('is-selected', systemAccent)
    sysSwatch.setAttribute('aria-pressed', String(systemAccent))
    sysSwatch.style.setProperty('--sw', readSystemAccentValue() || DEFAULT_ACCENT)
  }
  body.querySelectorAll<HTMLElement>('[data-accent-pick]').forEach((b) => {
    const selected = !systemAccent && (b.getAttribute('data-accent-pick') || '').toLowerCase() === accent
    b.classList.toggle('is-selected', selected)
    b.setAttribute('aria-pressed', String(selected))
    b.innerHTML = selected ? ICON_CHECK_20 : ''
  })

  // 4b) 「重置」按钮：偏离默认才出现
  const accentReset = body.querySelector<HTMLElement>('[data-accent-reset]')
  if (accentReset) accentReset.hidden = isAccentDefault()
  const scaleReset = body.querySelector<HTMLElement>('[data-scale-reset]')
  if (scaleReset) scaleReset.hidden = !(scaleMode === 'custom' && scale !== 100)

  // 5) 配色风格 / 字体文案
  const schemeValue = body.querySelector<HTMLElement>('[data-theme-menu="scheme"] .set-value')
  if (schemeValue) schemeValue.textContent = scheme === 'soft' ? '柔和' : '鲜明'
  const fontLabel = body.querySelector<HTMLElement>('[data-theme-menu="font"] .theme-row-label')
  if (fontLabel) fontLabel.textContent = FONT_LABEL[font]

  // 6) 文本缩放：分段选中 + 滑块卡片显隐
  body.querySelectorAll<HTMLElement>('[data-scale-mode]').forEach((b) => {
    const on = b.getAttribute('data-scale-mode') === scaleMode
    b.classList.toggle('is-active', on)
    b.setAttribute('aria-checked', String(on))
  })
  const card = body.querySelector<HTMLElement>('.scale-card')
  if (card) card.hidden = scaleMode !== 'custom'
  const badge = body.querySelector<HTMLElement>('#scale-badge')
  if (badge) badge.textContent = `${scale}%`
  const slider = body.querySelector<HTMLInputElement>('[data-text-scale]')
  if (slider && Number(slider.value) !== scale) slider.value = String(scale)
}

/**
 * 在主题页里切主题模式。主题页里不需要重建底层页面（颜色全靠 CSS 变量），标记为脏即可。
 * 外观切换不做整屏淡入淡出：点一下只改该改的地方（2026-12-13 用户要求不要闪）。
 */
function switchThemeSmooth(mode: ThemeMode): void {
  applyTheme(mode)
  syncThemePageState()
  dirtyTabs.checkin = true
  dirtyTabs.courses = true
  dirtyTabs.mine = true
}

function bindTheme(): void {
  const body = byId('themeBody')
  if (!body) return
  body.querySelectorAll<HTMLElement>('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      const [kind, value] = (b.getAttribute('data-theme-pick') || '').split(':')
      if (kind === 'mode') {
        // 主题页里不重建底层页面（颜色全靠 CSS 变量）
        switchThemeSmooth(value as ThemeMode)
        return
      }
      if (kind === 'nav') {
        writeNavStyle(value as NavStyle)
      } else if (kind === 'anim') {
        writeTabAnim(value as TabAnim)
      } else if (kind === 'black') {
        writeStr(BLACK_KEY, value)
        // 纯黑只在深色档生效：当前是浅色 / 自动（浅色）时直接切到深色，
        // 否则点了「纯黑」屏幕上什么都不会变（2026-12-11 用户反馈「纯黑和标准没区别」）
        if (value === 'pure' && resolveTheme(readThemeMode()) !== 'dark') {
          applyTheme('dark')
          toast('纯黑模式只在深色下生效，已切到深色')
        }
      } else if (kind === 'glass') {
        writeStr(GLASS_KEY, value)
      }
      applyAppearance()
      // 纯黑要连系统状态栏 / 导航栏一起刷成 #000000
      if (kind === 'black') syncSystemBars()
      syncThemePageState()
      // 选项卡动画：在大预览上重放一次，滑动 / 淡入的差别直接看得见
      if (kind === 'anim') {
        const phone = body.querySelector<HTMLElement>('.tp-phone')
        if (phone) {
          phone.classList.remove('is-anim-slide', 'is-anim-fade')
          void phone.offsetWidth
          phone.classList.add(value === 'fade' ? 'is-anim-fade' : 'is-anim-slide')
        }
      }
    })
  })
  // 主题色彩：色板（跟随系统 / 色圆 / 长按 / 「＋」）统一在 bindSwatches 里绑
  bindSwatches(body)
  // 自定义颜色面板（浅色 / 深色两个小屏预览 + 取色器 + Hex 输入 + 应用）。
  // 不用「往 body 塞隐藏 input 再 click」那套：部分 WebView 上取消取色不会触发 change，
  // 隐藏 input 会永远留在 body 里。
  const customPanel = body.querySelector<HTMLElement>('#custom-color')
  const picker = body.querySelector<HTMLInputElement>('#custom-color-picker')
  const hexInput = body.querySelector<HTMLInputElement>('#custom-color-hex')
  /** 编辑已有自定义色时记下原色值；新增时为空 */
  let editingFrom = ''
  const openCustomPanel = (hex: string, from: string): void => {
    if (!customPanel) return
    editingFrom = from
    customPanel.hidden = false
    if (picker) picker.value = hex
    if (hexInput) hexInput.value = hex
  }
  openCustomPanelFn = openCustomPanel
  const applyCustom = (hex: string): void => {
    const v = String(hex || '').trim().toUpperCase()
    if (!/^#[0-9A-F]{6}$/.test(v)) {
      toast('颜色格式不对，请填 #RRGGBB', 'error')
      return
    }
    // 自定义色要落进色板：编辑就地替换（换成已有的色就删掉被替换的那个），新增追加
    const list = readCustomAccents()
    if (editingFrom) {
      const i = list.indexOf(editingFrom)
      if (i >= 0) {
        if (list.includes(v)) list.splice(i, 1)
        else list[i] = v
      }
      editingFrom = ''
    } else if (!list.includes(v) && !ACCENT_PRESETS.some((p) => p.hex.toUpperCase() === v)) {
      list.push(v)
    }
    writeCustomAccents(list)
    writeStr(ACCENT_SYSTEM_KEY, '')
    writeStr(ACCENT_KEY, v)
    applyAppearance()
    // 色板要跟着多一个 / 少一个色：只重画色板这一块
    refreshSwatches()
    if (customPanel) customPanel.hidden = true
  }
  picker?.addEventListener('input', () => {
    // 拖动取色时实时预览（跟着整屏一起变色，松手 / 应用时才落盘）
    const v = picker.value
    if (hexInput) hexInput.value = v.toUpperCase()
    writeStr(ACCENT_SYSTEM_KEY, '')
    writeStr(ACCENT_KEY, v.toUpperCase())
    applyAppearance()
  })
  picker?.addEventListener('change', () => applyCustom(picker.value))
  body.querySelector<HTMLElement>('#custom-color-apply')?.addEventListener('click', () => applyCustom(hexInput?.value || ''))
  hexInput?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') applyCustom(hexInput.value)
  })
  // 「重置」：主题色彩回到默认（跟随系统关、清空自选色与自定义色、配色风格回鲜明）
  body.querySelector<HTMLElement>('[data-accent-reset]')?.addEventListener('click', () => {
    openConfirm({
      title: '重置主题色彩',
      msg: '会把主题色、自定义颜色和配色风格恢复成默认。',
      confirmLabel: '重置',
      danger: true,
      onConfirm: () => {
        writeStr(ACCENT_SYSTEM_KEY, '')
        writeStr(ACCENT_KEY, '')
        writeCustomAccents([])
        writeStr(SCHEME_KEY, 'vivid')
        applyAppearance()
        refreshSwatches()
      },
    })
  })
  body.querySelector<HTMLElement>('[data-scale-reset]')?.addEventListener('click', () => {
    writeStr(TEXT_SCALE_KEY, '100')
    applyAppearance()
    syncThemePageState()
  })
  // 配色风格 / 字体：点行弹下拉
  body.querySelectorAll<HTMLElement>('[data-theme-menu]').forEach((b) => {
    b.addEventListener('click', () => {
      const kind = b.getAttribute('data-theme-menu')
      if (kind === 'scheme' || kind === 'font') openThemeMenu(kind, b)
    })
  })
  // 文本缩放：跟随系统 / 自定义
  body.querySelectorAll<HTMLElement>('[data-scale-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      writeStr(TEXT_SCALE_MODE_KEY, b.getAttribute('data-scale-mode') || 'system')
      applyAppearance()
      syncThemePageState()
    })
  })
  // 滑块：拖动时实时生效，只改徽标文案与「重置」显隐（不重绘，避免滑块被打断）
  const slider = body.querySelector<HTMLInputElement>('[data-text-scale]')
  if (slider) {
    const badge = body.querySelector<HTMLElement>('#scale-badge')
    const scaleReset = body.querySelector<HTMLElement>('[data-scale-reset]')
    slider.addEventListener('input', () => {
      const v = Math.max(85, Math.min(130, Math.round(Number(slider.value) || 100)))
      writeStr(TEXT_SCALE_KEY, String(v))
      applyAppearance()
      if (badge) badge.textContent = `${v}%`
      if (scaleReset) scaleReset.hidden = !(readTextScaleMode() === 'custom' && v !== 100)
    })
  }
}

let themeFocusReturn: HTMLElement | null = null
function openTheme(): void {
  closePopupMenu()
  themeFocusReturn = (document.activeElement as HTMLElement | null) || null
  themeOpen = true
  const page = byId('themePage')
  if (page) {
    slidePage(page, true)
  }
  renderThemePage()
  bindTheme()
  focusPageControl('btnThemeBack')
}
function closeTheme(): void {
  themeOpen = false
  const page = byId('themePage')
  if (page) {
    slidePage(page, false)
  }
  if (settingsOpen) {
    renderSettingsPage()
    bindPanels()
  }
  const back = themeFocusReturn
  themeFocusReturn = null
  restoreFocus(back)
}

/** 免责声明正文（自拟通用版：引言卡片 + 编号章节；独立整页展示） */
const ICON_GAVEL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3l7 7-3 3-7-7z"/><path d="M11.5 6.5L3 15l3 3 8.5-8.5"/><path d="M2 21h12"/></svg>'
const DISCLAIMER_HTML = `
  <div class="disclaimer-intro">
    ${ICON_GAVEL}
    <p>本软件是运行在你手机上的本地辅助工具。继续使用即表示你已阅读并接受以下条款，并自行承担使用带来的全部风险与后果。</p>
  </div>
  <h4>一、功能边界</h4>
  <p>1. 本软件提供学习通课程与签到活动的本地辅助：位置签到可按课程预设位置自动提交，二维码签到需你扫码确认后提交；普通 / 拍照 / 手势等暂不支持的签到不代签，需你在官方学习通客户端完成。</p>
  <p>2. 本软件是运行在你手机上的本地工具，不提供任何学习通账号、课程数据或签到服务，也不代替你到场、不伪造出勤；请自行确认所在学校与任课教师的要求。</p>
  <p>3. 本软件免费、开源，仅限本人使用，不得转售、出租、出借或用于任何商业用途。</p>
  <h4>二、账号风控与校规责任</h4>
  <p>1. 使用自动化工具访问平台接口，存在被平台风控识别、限流或账号受限的可能，该风险由你自行评估并承担。</p>
  <p>2. 你所在学校、学院可能对课堂考勤与签到有明确规定。使用前请自行了解并遵守学校、学院及任课教师的要求。</p>
  <p>3. 因使用或无法使用本软件导致的考勤记录异常、课程成绩影响、纪律处分、学业处理、账号受限等任何后果，<b>均由你本人承担，本软件作者不承担任何责任</b>。</p>
  <h4>三、遵守法律法规</h4>
  <p>1. 你须自行遵守所在国家或地区的法律法规，以及学习通平台的用户协议与隐私政策。</p>
  <p>2. 不得利用本软件从事账号共享、批量注册、恶意刷课等违反平台规则或法律法规的行为。</p>
  <h4>四、数据与隐私</h4>
  <p>1. 配置、账号与签到记录均保存在你的设备本地，默认不会上传到任何第三方服务器；除你主动配置的通知通道外，本软件不向外部发送数据。</p>
  <p>2. 请妥善保管自己的学习通账号与密码；因保管不善或泄露造成的损失由你自行承担。</p>
  <h4>五、服务可用性与责任限制</h4>
  <p>1. 本软件依赖学习通平台的公开接口与网络环境，接口变更、网络波动、登录状态失效等都可能导致功能异常；<b>本软件不保证签到成功，也不保证任何成功率</b>。</p>
  <p>2. 发现签到失败或漏签时，请及时在官方学习通 App 内手动处理。<b>本软件不承担漏签导致的任何后果。</b></p>
  <p>3. 本软件按"现状"提供，不提供任何明示或默示的担保；在适用法律允许的最大范围内，作者对因本软件产生的任何索赔或损害概不负责。</p>
  <p>4. 如你不同意以上任何条款，请停止使用并卸载本软件。</p>
`

let disclaimerOpen = false
let disclaimerFocusReturn: HTMLElement | null = null

function openDisclaimer(): void {
  disclaimerFocusReturn = (document.activeElement as HTMLElement | null) || null
  disclaimerOpen = true
  const page = byId('disclaimerPage')
  const body = byId('disclaimerBody')
  if (body && !body.innerHTML.trim()) body.innerHTML = `<div class="disclaimer-doc">${DISCLAIMER_HTML}</div>`
  if (page) {
    slidePage(page, true)
  }
  focusPageControl('btnDisclaimerBack')
}

function closeDisclaimer(): void {
  disclaimerOpen = false
  const page = byId('disclaimerPage')
  if (page) {
    slidePage(page, false)
  }
  const back = disclaimerFocusReturn
  disclaimerFocusReturn = null
  restoreFocus(back)
}

let settingsFocusReturn: HTMLElement | null = null
function openSettings(): void {
  if (!settingsOpen) settingsFocusReturn = (document.activeElement as HTMLElement | null) || null
  settingsOpen = true
  const page = byId('settingsPage')
  if (page) {
    slidePage(page, true)
  }
  renderSettingsPage()
  bindPanels()
  focusPageControl('btnSettingsBack')
}

function closeSettings(): void {
  closePopupMenu()
  closeSection()
  if (disclaimerOpen) {
    disclaimerOpen = false
    slidePage(byId('disclaimerPage'), false)
  }
  if (aboutOpen) {
    aboutOpen = false
    slidePage(byId('aboutPage'), false)
  }
  if (themeOpen) {
    themeOpen = false
    slidePage(byId('themePage'), false)
  }
  settingsOpen = false
  settingsSection = null
  const page = byId('settingsPage')
  if (page) {
    slidePage(page, false)
  }
  const back = settingsFocusReturn
  settingsFocusReturn = null
  restoreFocus(back)
}

// —— 底部弹层 / 确认弹窗（独立于面板重绘） ——
type SheetState =
  | { kind: 'course'; courseId: string; courseName: string; edit: boolean }
  | { kind: 'addAccount'; prefill?: string; relogin?: boolean }
  | { kind: 'account'; username: string }
  | { kind: 'locations' }
  | { kind: 'history' }
  | { kind: 'historyDetail'; index: number; record?: any }
  | { kind: 'pendingDetail'; aid: string }
/** 全部签到记录弹层打开时的列表快照：防止后台新签到插入索引 0 导致加载更多重复或点错/删错行 */
let historySheetSnapshot: any[] = []
type ModalState = {
  title: string
  msg: string
  confirmLabel: string
  onConfirm: () => void | Promise<void>
  /** false = 确认按钮用主色（更新这类「推荐动作」），缺省用危险色 */
  danger?: boolean
  /** true = 确认按钮禁用（更新弹窗测速 / 下载期间用） */
  confirmDisabled?: boolean
  /** true = 点确认后不关弹窗（更新弹窗要原地显示下载进度与安装引导） */
  keepOpen?: boolean
  /** 给了就走富文本正文（更新内容按条列出来）；不给就按纯文本 msg 渲染 */
  html?: string
  /** 正文额外类名（分享弹窗要放开 .modal-body 默认的 420px 限高） */
  bodyClass?: string
  /** 整张卡片额外类名（分享弹窗在窄屏上要按普通对话框的宽度铺满） */
  cardClass?: string
  /** 取消按钮文案（缺省「取消」） */
  cancelLabel?: string
  /** 弹窗可读名称（title 为空时必须给，例如分享弹窗） */
  ariaLabel?: string
  /** 点取消 / 点遮罩关闭后追加的动作（「查看完整更新内容」这类） */
  onCancel?: () => void
} | null
let sheetState: SheetState | null = null
let modalState: ModalState = null
let lastSheetKey = ''
let lastModalKey = ''
let sheetFocusReturn: HTMLElement | null = null
let modalFocusReturn: HTMLElement | null = null

function restoreFocus(el: HTMLElement | null): void {
  if (!el || !el.isConnected) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    /* 旧 WebView 不支持 focus options：忽略 */
  }
}

/** 弹层 / 弹窗打开时让背后的主界面与设置页不可聚焦、不可点击 */
function syncBackgroundInert(): void {
  const on = !!sheetState || !!modalState
  const app = byId('app')
  if (app) app.toggleAttribute('inert', on)
  document.querySelectorAll<HTMLElement>('.settings-page').forEach((p) => p.toggleAttribute('inert', on))
  const sheet = document.querySelector<HTMLElement>('#sheet-layer .sheet, #sheet-layer .dialog')
  if (sheet) sheet.toggleAttribute('inert', !!modalState)
}

function focusOverlay(root: HTMLElement | null): void {
  if (!root) return
  root.setAttribute('tabindex', '-1')
  try {
    root.focus({ preventScroll: true })
  } catch {
    root.focus()
  }
}

/** 焦点限制在当前弹层 / 弹窗内，Tab 不会跑到背景页面 */
function trapFocusIn(root: HTMLElement, ev: KeyboardEvent): void {
  const items = Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  })
  if (!items.length) {
    ev.preventDefault()
    focusOverlay(root)
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement as HTMLElement | null
  if (!active || !root.contains(active)) {
    ev.preventDefault()
    first.focus()
  } else if (ev.shiftKey && active === first) {
    ev.preventDefault()
    last.focus()
  } else if (!ev.shiftKey && active === last) {
    ev.preventDefault()
    first.focus()
  }
}

/**
 * 「全部签到记录」分页（2026-12-10）：以前一次性渲染最多 80 条，
 * 记录多了打开弹层要建 80 行的 DOM，卡一下。现在先渲染 30 条，
 * 点「加载更多」再往后追加（追加而不是整层重绘，滚动位置不会跳）。
 */
const HISTORY_PAGE = 30
let historyShown = HISTORY_PAGE

function sheetKey(s: SheetState | null): string {
  if (!s) return ''
  if (s.kind === 'course') return `course:${s.courseId}:${s.edit ? 'edit' : 'view'}`
  if (s.kind === 'account') return `account:${s.username}`
  if (s.kind === 'historyDetail') return `historyDetail:${s.index}`
  if (s.kind === 'pendingDetail') return `pendingDetail:${s.aid}`
  return s.kind
}
/** 从「全部签到记录」点进详情时记住来路，详情里可以返回列表 */
let sheetReturn: SheetState | null = null
/** 弹层淡出计时：每次开关都 +1，过期的清空定时器靠它作废（见 renderSheet） */
let sheetCloseToken = 0
function openSheet(s: SheetState): void {
  closePopupMenu()
  closePicker()
  if (!sheetState) sheetFocusReturn = (document.activeElement as HTMLElement | null) || null
  sheetReturn = sheetState?.kind === 'history' && s.kind === 'historyDetail' ? sheetState : null
  sheetState = s
  if (s.kind === 'history') historyShown = HISTORY_PAGE
  // openSheet 是显式的「打开 / 刷新」动作，必须重绘：
  // 同 kind 的弹层 key 不变（如保存常用位置后再开 locations），
  // 不重置就会保留旧 DOM，新增的数据看不到。
  lastSheetKey = ''
  renderSheet()
}
/** 关浮层前先让里面的输入框失焦：输入框被直接移除时输入法会慢半拍才收 */
function blurOverlayInput(): void {
  const el = document.activeElement as HTMLElement | null
  if (el && el !== document.body && el.closest('.sheet, .dialog, .modal-card')) el.blur()
}
function closeSheet(): void {
  blurOverlayInput()
  closePicker()
  sheetState = null
  presetEdit = null
  const back = sheetFocusReturn
  sheetFocusReturn = null
  renderSheet()
  restoreFocus(back)
}
function openConfirm(m: NonNullable<ModalState>): void {
  if (!modalState) modalFocusReturn = (document.activeElement as HTMLElement | null) || null
  modalState = m
  renderSheet()
}
function closeModal(): void {
  blurOverlayInput()
  modalState = null
  const back = modalFocusReturn
  modalFocusReturn = null
  renderSheet()
  restoreFocus(back)
}
/** 打开「添加账号」对话框（首屏没账号时也走这里） */
function openAddAccount(): void {
  openSheet({ kind: 'addAccount' })
}

// —— 分享给朋友（顶栏右上角的分享按钮）——
const DOWNLOAD_PAGE_URL = 'https://lxlrwxs.top/checkin/'




/** 安卓正式版默认下载地址（兜底固定直链，始终指向 GitHub 最新正式版） */
const ANDROID_STABLE_URL = `${REPO_URL}/releases/latest/download/SuperstarCheckin-stable-android.apk`
/** 预览版（自带 Chromium 内核）的下载地址：GitHub 预发布，发新版时一起改 */
const PREVIEW_APK_URL = `${REPO_URL}/releases/download/v3.21.19-preview.3/SuperstarCheckin-3.21.19-preview.3-openwebview.apk`
/** 实时同步到的最新正式版安卓包信息（每次点右上角分享都会刷新） */
let latestStableShare: { version: string; url: string } = {
  version: '',
  url: ANDROID_STABLE_URL,
}
let shareFetchGen = 0
let shareRefreshPromise: Promise<void> | null = null

/** 复制出去发给朋友的一段话：始终带入最新安卓正式版链接 + 预览版 + 下载页 */
function buildShareText(stableUrl: string, stableVersion?: string): string {
  const verSuffix = stableVersion ? ` v${stableVersion}` : ''
  return [
    '学习通签到助手｜自动监听课程签到（位置 / 二维码）',
    `安卓正式版${verSuffix}（最推荐，体积最小）：${stableUrl}`,
    `安卓预览版（自带 Chromium 内核）：${PREVIEW_APK_URL}`,
    `下载页：${DOWNLOAD_PAGE_URL}`,
  ].join('\n')
}
/** 复制文本到剪贴板：优先 navigator.clipboard，失败退回 textarea + execCommand（WebView 兜底） */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 走下面的兜底 */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}
function getShareLinks() {
  const sub = latestStableShare.version
    ? `最新版 v${latestStableShare.version} · 点击复制下载链接`
    : '体积最小 · 点击复制最新下载链接'
  return [
    {
      name: '安卓正式版',
      sub,
      url: latestStableShare.url,
      icon: ICON_PHONE_24,
      /** 点卡片直接复制下载地址（不跳浏览器）：朋友收到链接点开就能下载 */
      copyOnly: true,
      isStable: true,
    },
    {
      name: '安卓预览版',
      sub: '自带 Chromium 内核 · 高刷',
      url: PREVIEW_APK_URL,
      icon: ICON_PHONE_24,
      isStable: false,
    },
    {
      name: '下载页',
      sub: 'lxlrwxs.top/checkin',
      url: DOWNLOAD_PAGE_URL,
      icon: ICON_GLOBE_24,
      isStable: false,
    },
  ]
}
/** 分享弹窗：每次打开实时拉取最新正式版安卓包链接；点卡片复制链接，主按钮复制完整分享文案 */
function openShare(): void {
  const gen = ++shareFetchGen
  const refreshPromise = fetchLatestStableApk()
    .then((info) => {
      if (!info || !info.url) return
      latestStableShare = info
      if (gen !== shareFetchGen) return
      const btn = document.querySelector<HTMLElement>('#modal-layer [data-share-stable="1"]')
      if (!btn) return
      btn.setAttribute('data-copy-url', info.url)
      const subEl = btn.querySelector<HTMLElement>('.share-meta small')
      if (subEl) {
        subEl.textContent = info.version
          ? `最新版 v${info.version} · 点击复制下载链接`
          : '体积最小 · 点击复制最新下载链接'
      }
    })
    .catch(() => {
      /* 离线或限流时保留兜底 latest 链接 */
    })
  shareRefreshPromise = refreshPromise

  const rows = getShareLinks()
    .map(
      (l) => `
    <button class="share-link" type="button" ${l.isStable ? 'data-share-stable="1" ' : ''}${l.copyOnly ? `data-copy-url="${esc(l.url)}"` : `data-rel-url="${esc(l.url)}"`}>
      <span class="share-ico" aria-hidden="true">${l.icon}</span>
      <span class="share-meta"><b>${esc(l.name)}</b><small>${esc(l.sub)}</small></span>
      <span class="share-arrow" aria-hidden="true">${ICON_CHEV_16}</span>
    </button>`,
    )
    .join('')
  openConfirm({
    title: '',
    msg: '',
    html: `<div class="share">
      <span class="share-badge" aria-hidden="true">${ICON_SHARE_24}</span>
      <h3 class="share-title">分享给朋友</h3>
      <p class="share-text">如果觉得这个软件好用，就分享给朋友吧。</p>
      <p class="share-hint">点「安卓正式版」复制最新下载链接即可</p>
      <div class="share-links">${rows}</div>
      <div class="share-star">
        <p class="share-star-text"><span class="share-star-ico" aria-hidden="true">${ICON_STAR_24}</span>觉得有用的话，去 GitHub 点个星吧</p>
        <button class="btn btn-tonal btn-block" type="button" data-rel-url="${REPO_URL}">${ICON_STAR_24}去 GitHub 点星</button>
      </div>
    </div>`,
    bodyClass: 'share-body',
    cardClass: 'share-card',
    ariaLabel: '分享给朋友',
    confirmLabel: '复制分享文案',
    cancelLabel: '关闭',
    danger: false,
    onConfirm: async () => {
      // 若本次打开刚触发的最新版查询仍在路上，最多等 800ms 拿到最新直链再复制
      await Promise.race([refreshPromise, new Promise((r) => setTimeout(r, 800))])
      const ok = await copyTextToClipboard(buildShareText(latestStableShare.url, latestStableShare.version))
      if (ok) toast('已复制，去发给朋友吧')
      else toast('复制失败：请长按链接手动复制', 'error')
    },
  })
}

/** 删除常用位置（设置 → 常用位置 外层列表里的「删除」） */
function confirmDeleteLocation(id: string): void {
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
}

/** 删除账号（账号行右侧的「删除」与账号信息弹层里的按钮共用） */
function confirmDeleteAccount(username: string): void {
  if (!username) return
  openConfirm({
    title: '删除账号？',
    msg: `将删除账号 ${username}（含本地保存的登录信息），已产生的签到记录不受影响。`,
    confirmLabel: '删除',
    onConfirm: async () => {
      await engine.removeAccount(username)
      toast('账号已删除')
      if (sheetState?.kind === 'account') closeSheet()
      render()
      if (settingsOpen) {
        renderSettingsPage()
        bindPanels()
      }
    },
  })
}

/** 启动后预取一次本机位置：点「地图选点」时直接落在当前位置，不用等定位 */
let cachedDevicePos: { lat: number; lon: number } | null = null
let devicePrefetched = false
function prefetchDevicePosition(): void {
  if (devicePrefetched) return
  devicePrefetched = true
  void engine
    .getDevicePosition()
    .then((p) => {
      if (p) cachedDevicePos = p
    })
    .catch(() => {
      /* 预取失败不影响选点：选点窗口里还有「定位」按钮 */
    })
}

/**
 * 后台保活：起前台服务（常驻通知），并在首次启动时引导用户关闭电池优化。
 * 用户诉求：后台被清理后也要能收到签到推送（像 QQ 那样）。
 */
const KEEPALIVE_ASKED_KEY = 'voyra-keepalive-asked'
let keepAliveStarted = false
/** 弹层开着（首次启动会先弹「添加账号」）时先不打扰，等用户处理完再问 */
let keepAliveAskTries = 0
function askKeepAlive(): void {
  if (sheetState || modalState || menuState) {
    if (keepAliveAskTries++ < 30) window.setTimeout(askKeepAlive, 2000)
    return
  }
  openConfirm({
    title: '允许后台运行',
    msg: '为了在后台被清理后仍能收到签到提醒，需要允许「学习通签到助手」在后台运行（关闭电池优化）。\n\n点「去设置」后，在打开的页面里选「允许」。',
    confirmLabel: '去设置',
    danger: false,
    onConfirm: () => {
      void requestIgnoreBatteryOptimizations()
    },
  })
}
function ensureKeepAlive(): void {
  if (keepAliveStarted) return
  keepAliveStarted = true
  void startKeepAlive()
  void isIgnoringBatteryOptimizations().then((ignoring) => {
    if (ignoring) return
    let asked = false
    try {
      asked = localStorage.getItem(KEEPALIVE_ASKED_KEY) === '1'
    } catch {
      /* 读不到就当没问过 */
    }
    if (asked) return
    try {
      localStorage.setItem(KEEPALIVE_ASKED_KEY, '1')
    } catch {
      /* 存不了就下次再问 */
    }
    askKeepAlive()
  })
}

/** 弹层内容：按 key 变化才重绘，输入中的焦点不会被引擎事件冲掉 */
/**
 * 把弹层里的正文节点包进独立滚动区：把手 / 标题固定在顶部、底部按钮固定在下方，只让中间内容滚。
 * 这样标题与关闭按钮直接用弹层本来的玻璃底，不会因为额外盖一块背景而显得错位。
 */
function prepareSheetScroll(root: HTMLElement): void {
  const sheet = root.querySelector<HTMLElement>('.sheet')
  if (!sheet) return
  const handle = sheet.querySelector<HTMLElement>('.sheet-handle')
  const title = sheet.querySelector<HTMLElement>('.sheet-title')
  const foot = sheet.querySelector<HTMLElement>('.sheet-foot')
  const keep = new Set<Node>()
  if (handle) keep.add(handle)
  if (title) keep.add(title)
  if (foot) keep.add(foot)
  const body = document.createElement('div')
  body.className = 'sheet-scroll'
  for (const node of Array.from(sheet.childNodes)) {
    if (keep.has(node)) continue
    body.appendChild(node)
  }
  if (title) sheet.insertBefore(body, title.nextSibling)
  else if (handle) sheet.insertBefore(body, handle.nextSibling)
  else sheet.insertBefore(body, sheet.firstChild)
  if (foot && foot.parentNode === sheet) sheet.appendChild(foot)
  const label = (title?.textContent || '').trim()
  if (label) sheet.setAttribute('aria-label', label)
  sheet.setAttribute('tabindex', '-1')
}

function renderSheet(): void {
  ensureRuntimeLayers()
  const root = byId('sheet-root')
  if (!root) return
  // 保证 #sheet-layer 始终在 #modal-layer 之前，避免先弹更新/分享弹窗后再开对话框时层叠错乱
  let sheetLayer = byId('sheet-layer')
  if (!sheetLayer) {
    sheetLayer = document.createElement('div')
    sheetLayer.id = 'sheet-layer'
    const existingModal = byId('modal-layer')
    if (existingModal) root.insertBefore(sheetLayer, existingModal)
    else root.appendChild(sheetLayer)
  }
  const sKey = sheetKey(sheetState)
  if (sKey !== lastSheetKey) {
    lastSheetKey = sKey
    const layer = sheetLayer
    const oldSheet = layer.querySelector<HTMLElement>('.sheet')
    const token = ++sheetCloseToken
    if (!sheetState && oldSheet && !oldSheet.classList.contains('is-closing')) {
      // 关闭：整层原地淡出，240ms 后再清空 DOM（原来是直接 innerHTML = ''，弹层瞬间消失）
      oldSheet.classList.add('is-closing')
      layer.querySelector('.sheet-backdrop')?.classList.add('is-closing')
      window.setTimeout(() => {
        // 这 240ms 里又开了新弹层（token 变了）就别动
        if (token !== sheetCloseToken || sheetState) return
        layer.innerHTML = ''
      }, 240)
    } else {
      const html = sheetState ? sheetHtml(sheetState) : ''
      if (sheetState && !html) {
        // 目标记录已被删/已过期导致空弹层：必须立刻清空 sheetState，防止 syncBackgroundInert 锁死整个界面
        sheetState = null
        lastSheetKey = ''
        layer.innerHTML = ''
        const back = sheetFocusReturn
        sheetFocusReturn = null
        restoreFocus(back)
      } else {
        layer.innerHTML = html
        if (sheetState) prepareSheetScroll(layer)
        bindSheet()
        if (sheetState) focusOverlay(layer.querySelector<HTMLElement>('.sheet, .dialog'))
        // 账号信息弹层里的头像也是 data-cover-src 占位：不给它补水就永远停在首字色块
        if (html) void hydrateCovers(layer)
      }
    }
  }
  const mKey = modalState ? modalKey(modalState) : ''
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
        <div class="modal-card${modalState.html !== undefined ? ' is-rich' : ''}${modalState.cardClass ? ` ${modalState.cardClass}` : ''}" role="dialog" aria-modal="true" aria-label="${esc(modalState.ariaLabel || modalState.title || '对话框')}" tabindex="-1">
          <h3>${esc(modalState.title)}</h3>
          ${
            modalState.html !== undefined
              ? `<div class="modal-body${modalState.bodyClass ? ` ${modalState.bodyClass}` : ''}">${modalState.html}</div>`
              : `<p>${esc(modalState.msg)}</p>`
          }
          <div class="row">
            <button class="btn btn-soft" style="flex:1" data-modal-cancel>${esc(modalState.cancelLabel || '取消')}</button>
            <button class="btn ${modalState.danger === false ? 'btn-solid' : 'btn-danger'}" style="flex:1" data-modal-confirm${modalState.confirmDisabled ? ' disabled' : ''}>${esc(modalState.confirmLabel)}</button>
          </div>
        </div>
      </div>`
      : ''
    bindModal()
    if (modalState) focusOverlay(layer.querySelector<HTMLElement>('.modal-card'))
  }
  syncBackgroundInert()
}

/** 签到记录行：点开看详情（成功、失败都能看）。bindOnce：列表没重建时不会再绑一遍 */
function bindHistoryRows(scope: ParentNode): void {
  const fromHistorySheet = scope instanceof HTMLElement && (scope.id === 'history-list' || !!scope.closest('#history-list'))
  scope.querySelectorAll<HTMLElement>('[data-history-idx]').forEach((row) => {
    const open = (): void => {
      const idx = Number(row.getAttribute('data-history-idx'))
      if (!Number.isInteger(idx)) return
      const rec = fromHistorySheet ? historySheetSnapshot[idx] : data.getHistory()[idx]
      openSheet({ kind: 'historyDetail', index: idx, record: rec })
    }
    bindOnce(row, 'history-row', 'click', open)
    bindOnce(row, 'history-row-key', 'keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        open()
      }
    })
  })
}

function sheetHtml(s: SheetState): string {
  if (s.kind === 'addAccount') {
    // 添加账号用居中对话框（不是底部弹层）：首屏就是它，视觉重心在屏幕正中
    return `
    <div class="modal-backdrop" data-sheet-backdrop>
      <div class="dialog" role="dialog" aria-modal="true" aria-label="${s.relogin ? '重新登录账号' : '添加账号'}" tabindex="-1">
        <h3>${s.relogin ? '重新登录账号' : '添加账号'}</h3>
        <p>${s.relogin ? '输入该账号的学习通密码，更新本地登录信息。' : '学习通账号密码，登录后自动开始监听签到'}</p>
        <p class="form-hint">账号密码仅保存在本机并加密，不会上传到任何服务器；纯开源、无广告。</p>
        <label for="acc-user">手机号 / 学号 / 账号</label>
        <input id="acc-user" placeholder="学习通账号" value="${esc(s.prefill || '')}" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="next" />
        <label for="acc-pass">密码</label>
        <div class="input-affix">
          <input id="acc-pass" type="password" placeholder="学习通密码" autocomplete="current-password" enterkeyhint="go" />
          <button type="button" class="input-affix-btn" id="btn-pass-toggle" aria-label="显示密码">${ICON_EYE_24}</button>
        </div>
        <div class="form-err" id="acc-err" role="alert" hidden></div>
        <div class="dialog-actions">
          <button class="btn btn-soft" data-sheet-close type="button">取消</button>
          <button class="btn btn-solid" id="btn-add-acc" type="button">登录</button>
        </div>
      </div>
    </div>`
  }
  if (s.kind === 'account') {
    // 账号信息：点头像行打开；这里只展示信息 + 删除账号
    const acc = (data.getConfig()?.accounts || []).find((a: any) => String(a.username) === String(s.username))
    const im = (data.getStatus().imAccounts || []).find((a: any) => String(a.username) === String(s.username))
    const state = im?.state === 'connected' ? '在线' : im?.state === 'connecting' ? '连接中' : '离线'
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">账号信息<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="acc-info">
        ${avatarHtml({ avatar: acc?.avatar, name: acc?.name, username: s.username }, 'mine-avatar acc-info-avatar')}
        <div class="acc-info-name">${esc(acc?.name || s.username)}</div>
        <div class="acc-info-phone">${esc(s.username)}</div>
      </div>
      <div class="kv"><span>学校</span><span>${esc(acc?.schoolname || '未获取')}</span></div>
      <div class="kv"><span>状态</span><span>${state}</span></div>
      <div class="sheet-foot">
        <button class="btn btn-solid btn-block" data-relogin-acc="${esc(s.username)}" type="button">重新登录该账号</button>
        <button class="btn btn-danger-soft btn-block" data-del-acc="${esc(s.username)}" type="button">删除账号</button>
      </div>
    </div>`
  }
  if (s.kind === 'locations') {
    // 只放「添加」表单：已保存的位置在外层（设置 → 常用位置）列表里看，删除也在那里
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">添加常用位置<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card" style="margin-top:8px">常用位置仅作选点参考，不会直接用于自动签到；自动签到请在「课程」页给对应课程点「设置位置」。</div>
      <label>名称</label><input id="loc-name" maxlength="32" placeholder="如：图书馆" />
      <label>位置</label>
      <button type="button" class="loc-entry" data-loc-pick="loc">
        <span class="loc-entry-pin">${ICON_PIN}</span>
        <span class="loc-entry-main">
          <span class="loc-entry-t">打开地图选点</span>
          <span class="loc-entry-s" id="loc-coords">点这里，拖动地图把图钉对准要签到的地方</span>
        </span>
        <span class="loc-entry-chev">${ICON_CHEV_16}</span>
      </button>
      <input type="hidden" id="loc-lat" />
      <input type="hidden" id="loc-lon" />
      <label>地址（选填，教师端可见）</label><input id="loc-addr" maxlength="200" placeholder="选填，教师端可见" />
      <div class="form-err" id="loc-add-err" role="alert" hidden></div>
      <button type="button" class="btn btn-solid btn-block" id="btn-add-loc" style="margin-top:8px">添加</button>
      <div class="sheet-foot">
        <button class="btn btn-solid btn-block" id="btn-goto-presets">去课程页设置各课位置</button>
      </div>
    </div>`
  }
  if (s.kind === 'history') {
    historySheetSnapshot = data.getHistory().slice()
    const total = historySheetSnapshot
    const shown = Math.min(historyShown, total.length)
    const rest = total.length - shown
    const all = total.slice(0, shown)
    const collapse = !!data.getConfig()?.ui?.collapseSigninDetails
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">全部签到记录<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="note-card" id="history-note" style="margin-top:12px">共 ${total.length} 条${rest > 0 ? `，已显示最新 ${shown} 条` : ''}</div>
      <div class="subpanel" id="history-list" style="margin-top:12px">
        ${all.map((r: any, i: number) => historyRowHtml(r, collapse, i)).join('') || '<div class="empty-state"><p>暂无签到记录</p></div>'}
      </div>
      ${rest > 0 ? `<button class="btn btn-soft btn-block" id="btn-history-more" style="margin-top:12px">加载更多（还有 ${rest} 条）</button>` : ''}
      <div class="sheet-foot"><button class="btn btn-soft btn-block" id="btn-copy-history">复制为文本</button></div>
    </div>`
  }
  if (s.kind === 'historyDetail') {
    // 签到详情：优先使用打开时锁定的记录快照，避免后台新签到插入导致索引偏移显示/删除错记录
    const r = s.record || data.getHistory()[s.index]
    if (!r) return ''
    const cfgAccounts: any[] = data.getConfig()?.accounts || []
    const acc = cfgAccounts.find((a: any) => String(a.username) === String(r.account))
    const name = String(r.accountName || acc?.name || r.account || '')
    const phone = String(r.account || acc?.username || '')
    const typeLabel = r.type === 'qr' ? '二维码签到' : r.type === 'location' ? '位置签到' : '普通签到'
    const t = r.timestamp ? new Date(r.timestamp) : null
    const pad = (n: number): string => String(n).padStart(2, '0')
    const timeText = t ? `${t.getFullYear()}/${t.getMonth() + 1}/${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}` : '—'
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">签到详情<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <div class="acc-info">
        ${avatarHtml({ avatar: acc?.avatar, name, username: phone }, 'mine-avatar acc-info-avatar')}
        <div class="acc-info-name">${esc(name || '未知账号')}</div>
        <div class="acc-info-phone">${esc(phone)}</div>
      </div>
      <div class="kv"><span>课程</span><span>${esc(r.courseName || '签到')}</span></div>
      <div class="kv"><span>结果</span><span><span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></span></div>
      <div class="kv"><span>时间</span><span>${timeText}</span></div>
      <div class="kv"><span>方式</span><span>${typeLabel}</span></div>
      <div class="kv"><span>说明</span><span>${esc(cleanResultMessage(r.message))}</span></div>
      ${r.aid ? `<div class="kv"><span>活动编号</span><span>${esc(String(r.aid))}</span></div>` : ''}
      ${r.duration ? `<div class="kv"><span>耗时</span><span>${(Number(r.duration) / 1000).toFixed(1)} 秒</span></div>` : ''}
      ${accountsSummaryHtml(String(r.aid || ''))}
      ${sheetReturn ? '<button class="btn btn-soft btn-block" id="btn-history-back" type="button" style="margin-top:14px">返回全部记录</button>' : ''}
      <div class="sheet-foot">
        <div class="row sheet-detail-actions">
          <button class="btn btn-soft" data-sheet-close type="button">关闭</button>
          <button class="btn btn-danger-soft" data-sheet-delete-card type="button">删除</button>
        </div>
      </div>
    </div>`
  }
  if (s.kind === 'pendingDetail') {
    // 收到签到的卡片点开：老师指定的地址、可签到范围、上次距离都放在这里（不占卡片外面）
    const p = pendingCards().find((x: any) => String(x.aid) === String(s.aid))
    if (!p) return ''
    const aid = String(p.aid)
    const isQr = p.kind === 'qr'
    const rec = p.record || latestRecordOf(aid)
    const signing = !isQr && !!p.signing
    const queued = !isQr && !signing && !!p.queued
    // 引擎标记的过期卡片：只显示「已过期」，不给任何操作按钮（和卡片上保持一致）
    const expired = !!p.expired
    const settled = !expired && !!rec && !signing && !queued && (!!p.settled || !!p.failed)
    const agg = settled ? summarizeAidHistory(aid) : null
    const accountsTotal = agg && agg.total > 1 ? agg.total : 1
    const okCount = agg && agg.total > 1 ? agg.ok : rec?.success ? 1 : 0
    const allOk = settled && okCount >= accountsTotal
    const cfgAccounts: any[] = data.getConfig()?.accounts || []
    const acc = rec ? cfgAccounts.find((a: any) => String(a.username) === String(rec.account)) : null
    const name = rec ? String(rec.accountName || acc?.name || rec.account || '') : ''
    const phone = rec ? String(rec.account || acc?.username || '') : ''
    const statusText = expired ? '已过期' : signing ? '正在签到' : queued ? '已排队' : settled ? (allOk ? '成功' : '失败') : '待处理'
    // 待处理用琥珀色：红色只留给「失败」
    const statusCls = expired ? 'pill-plain' : signing || queued ? 'pill-warn' : settled ? (allOk ? 'pill-ok' : 'pill-bad') : 'pill-warn'
    const t = rec?.timestamp ? new Date(rec.timestamp) : null
    const pad = (n: number): string => String(n).padStart(2, '0')
    const timeText = t ? `${t.getFullYear()}/${t.getMonth() + 1}/${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}` : ''
    // 签到成功的卡片不再给「重新选择位置」：已经签上了，没必要再引用户去重签
    const action =
      expired || allOk
        ? ''
        : isQr
          ? `<button class="btn btn-solid btn-block" data-pending-qr="${esc(aid)}" type="button">去扫码</button>`
          : `<button class="btn btn-solid btn-block" data-pending-loc="${esc(aid)}" type="button"${signing ? ' disabled' : ''}>${signing ? '正在签到' : settled ? '重新选择位置' : '选择位置'}</button>`
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">签到详情<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      ${
        settled
          ? `<div class="acc-info">
        ${avatarHtml({ avatar: acc?.avatar, name, username: phone }, 'mine-avatar acc-info-avatar')}
        <div class="acc-info-name">${esc(name || '未知账号')}</div>
        <div class="acc-info-phone">${esc(phone)}</div>
      </div>`
          : ''
      }
      <div class="kv"><span>课程</span><span>${esc(p.courseName || '签到')}</span></div>
      <div class="kv"><span>类型</span><span>${isQr ? '二维码签到' : '位置签到'}</span></div>
      <div class="kv"><span>状态</span><span><span class="pill ${statusCls}">${statusText}</span></span></div>
      ${(!isQr || p.requireLocation) && p.teacherAddress ? `<div class="kv"><span>老师指定</span><span>${esc(String(p.teacherAddress))}</span></div>` : ''}
      ${(!isQr || p.requireLocation) && p.teacherRange ? `<div class="kv"><span>可签到范围</span><span>${esc(String(p.teacherRange))} 米</span></div>` : ''}
      ${isQr && p.requireLocation ? `<div class="kv"><span>位置要求</span><span>提交时自动附带课程预设位置</span></div>` : ''}
      ${!isQr && p.lastDistance ? `<div class="kv"><span>上次距离</span><span>${Math.round(Number(p.lastDistance))} 米</span></div>` : ''}
      ${rec ? `<div class="kv"><span>说明</span><span>${esc(cleanResultMessage(rec.message))}</span></div>` : ''}
      ${timeText ? `<div class="kv"><span>时间</span><span>${timeText}</span></div>` : ''}
      ${rec?.aid ? `<div class="kv"><span>活动编号</span><span>${esc(String(rec.aid))}</span></div>` : ''}
      ${rec?.duration ? `<div class="kv"><span>耗时</span><span>${(Number(rec.duration) / 1000).toFixed(1)} 秒</span></div>` : ''}
      ${accountsSummaryHtml(aid)}
      ${action ? `<div class="sheet-detail-action">${action}</div>` : ''}
      <div class="sheet-foot">
        <div class="row sheet-detail-actions">
          <button class="btn btn-soft" data-sheet-close type="button">关闭</button>
          <button class="btn btn-danger-soft" data-sheet-delete-card type="button">删除</button>
        </div>
      </div>
    </div>`
  }
  // 课程详情
  const course = data.getCourses().find((c: any) => String(c.courseId) === String(s.courseId))
  const preset = data.getCourseLocation(s.courseId)
  const teacher = teacherLocationOf(s.courseId)
  const teacherRange = Number(teacher?.range)
  const w = (data.getWindowSummaryInfo() as any)[String(s.courseId)]
  const name = course?.courseName || s.courseName || s.courseId
  if (s.edit) {
    return `
    <div class="sheet-backdrop" data-sheet-backdrop></div>
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="sheet-handle"></div>
      <div class="sheet-title">${esc(name)}<button class="sheet-close" data-sheet-close aria-label="关闭">${ICON_CLOSE_24}</button></div>
      <label>签到位置</label>
      <button type="button" class="loc-entry" data-loc-pick="preset">
        <span class="loc-entry-pin">${ICON_PIN}</span>
        <span class="loc-entry-main">
          <span class="loc-entry-t">打开地图选点</span>
          <span class="loc-entry-s" id="preset-coords">点这里，拖动地图把图钉对准要签到的地方</span>
        </span>
        <span class="loc-entry-chev">${ICON_CHEV_16}</span>
      </button>
      <input type="hidden" id="preset-lat" value="${preset ? preset.lat : ''}" />
      <input type="hidden" id="preset-lon" value="${preset ? preset.lon : ''}" />
      ${
        teacher
          ? `<label>最近老师发布签到的位置</label>
      <div class="loc-entry">
        <span class="loc-entry-pin">${ICON_PIN}</span>
        <span class="loc-entry-main">
          <span class="loc-entry-t">${esc(teacher.address || '老师没填地址')}</span>
          <span class="loc-entry-s">${teacher.lat}, ${teacher.lon}${Number.isFinite(teacherRange) && teacherRange > 0 ? ` · 可签到范围 ${teacherRange} 米` : ''}${teacher.at ? ` · <span class="nowrap">${esc(fmtTime(teacher.at))}</span>` : ''}</span>
        </span>
        <button class="btn btn-soft" id="btn-preset-use-teacher" type="button">用这个位置</button>
      </div>`
          : ''
      }
      <label>地址文字（选填，教师端可见）</label><input id="preset-addr" placeholder="如：XX大学XX教学楼" value="${preset ? esc(preset.address || '') : ''}" />
      <div class="form-err" id="preset-save-err" role="alert" hidden></div>
      <div class="sheet-foot">
        <div class="row">
          <button class="btn btn-soft" style="flex:1" id="btn-preset-cancel">取消</button>
          <button class="btn btn-solid" style="flex:1" id="btn-preset-save">保存签到位置</button>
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
    <div class="kv"><span>上课时段</span><span>${esc(w?.text || '暂无记录')}</span></div>
    <div class="kv"><span>签到位置</span><span>${preset ? esc(preset.address || '已设位置') : '未设置'}</span></div>
    ${preset ? `<div class="kv"><span>坐标</span><span>${preset.lat}, ${preset.lon} <button class="btn-text" data-copy-coord="${preset.lat},${preset.lon}" type="button">复制</button></span></div>` : ''}
    <div class="sheet-foot">
      <button class="btn btn-solid btn-block" data-sheet-preset-edit>设置位置</button>
      ${preset ? `<button class="btn btn-danger-soft btn-block" data-sheet-preset-del type="button">删除预设位置</button>` : ''}
    </div>
  </div>`
}

/**
 * 底部弹层的下滑关闭：按住把手 / 标题栏往下拖，拖过 96px 或甩得够快（> 0.6 px/ms，且至少拖出 24px）就关掉，否则回弹。
 * 只从把手与标题栏起拖，列表自身的滚动不受影响。
 */
function bindSheetDrag(sheet: HTMLElement, backdrop: HTMLElement | null): void {
  let startY = 0
  let startAt = 0
  let dy = 0
  let dragging = false
  const onStart = (ev: TouchEvent): void => {
    if (ev.touches.length !== 1) return
    const t = ev.target as HTMLElement | null
    if (!t?.closest?.('.sheet-handle, .sheet-title')) return
    startY = ev.touches[0].clientY
    startAt = Date.now()
    dy = 0
    dragging = true
    sheet.classList.add('is-dragging')
  }
  const onMove = (ev: TouchEvent): void => {
    if (!dragging) return
    dy = Math.max(0, ev.touches[0].clientY - startY)
    sheet.style.transform = `translate(-50%, ${dy}px)`
    if (ev.cancelable) ev.preventDefault()
  }
  const onEnd = (): void => {
    if (!dragging) return
    dragging = false
    sheet.classList.remove('is-dragging')
    const velocity = dy / Math.max(1, Date.now() - startAt)
    // 拖过 96px 直接关；甩得够快（> 0.6 px/ms）也要先拖出 24px —— 不然手指在把手上轻轻一碰就关了
    if (dy > 96 || (dy > 24 && velocity > 0.6)) {
      // 松手后原地淡出（不再滑到底）：淡出完再真正关掉
      sheet.classList.add('is-closing')
      backdrop?.classList.add('is-closing')
      window.setTimeout(() => {
        // 这 220ms 里弹层可能被重绘 / 重新打开过：节点不在了就不再动状态
        if (sheet.isConnected) closeSheet()
      }, 220)
    } else {
      sheet.style.transform = ''
    }
  }
  sheet.addEventListener('touchstart', onStart, { passive: true })
  sheet.addEventListener('touchmove', onMove, { passive: false })
  sheet.addEventListener('touchend', onEnd)
  sheet.addEventListener('touchcancel', onEnd)
}

/** 弹层内控件绑定：弹层内容被整段替换时旧监听随旧节点一起消失，不会重复绑定 */
function bindSheet(): void {
  const root = byId('sheet-layer')
  if (!root) return
  closePicker()
  const sheetEl = root.querySelector<HTMLElement>('.sheet')
  if (sheetEl) bindSheetDrag(sheetEl, root.querySelector<HTMLElement>('.sheet-backdrop'))
  // 全部签到记录里的行：点开看详情；详情里可以返回列表
  bindHistoryRows(root)
  // 待处理卡片详情里的操作按钮：选位置 / 去扫码（先关弹层，再进选点器或扫码页）
  root.querySelectorAll<HTMLElement>('[data-pending-loc]').forEach((b) =>
    b.addEventListener('click', () => {
      const aid = b.getAttribute('data-pending-loc') || ''
      closeSheet()
      void pickLocationForPending(aid)
    }),
  )
  root.querySelectorAll<HTMLElement>('[data-pending-qr]').forEach((b) =>
    b.addEventListener('click', () => {
      closeSheet()
      void openScan()
    }),
  )
  $('#btn-history-back')?.addEventListener('click', () => {
    const back = sheetReturn
    sheetReturn = null
    if (back) openSheet(back)
  })
  // 位置预设：打开全屏选点器（课程预设编辑 / 常用位置表单），完成后写回经纬度与地址
  const PICK_FIELDS = {
    preset: { lat: 'preset-lat', lon: 'preset-lon', addr: 'preset-addr', coords: 'preset-coords' },
    loc: { lat: 'loc-lat', lon: 'loc-lon', addr: 'loc-addr', coords: 'loc-coords' },
  } as const
  type PickKey = keyof typeof PICK_FIELDS
  const PICK_KEYS: PickKey[] = ['preset', 'loc']

  const readPoint = (f: (typeof PICK_FIELDS)[PickKey]): { lat: number; lon: number } | null => {
    const lat = parseFloat((byId(f.lat) as HTMLInputElement | null)?.value || '')
    const lon = parseFloat((byId(f.lon) as HTMLInputElement | null)?.value || '')
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null
  }
  const showCoords = (key: PickKey): void => {
    const f = PICK_FIELDS[key]
    const el = byId(f.coords)
    if (!el) return
    const p = readPoint(f)
    el.textContent = p ? `已选：${p.lat}, ${p.lon}` : '点这里，拖动地图把图钉对准要签到的地方'
  }

  root.querySelectorAll('[data-loc-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-loc-pick') as PickKey
      const f = PICK_FIELDS[key]
      if (!f) return
      closePicker()
      // 有保存的坐标就用保存的；没有就用启动时预取的本机位置（转成高德坐标），这样点开选点窗口就直接落在当前位置。
      // 预取的位置可能已经过时（用户走动了）或压根没取到：前者由选点器打开后再定位一次并跟过去，后者由选点器先定位再开图。
      const saved = readPoint(f)
      const dev = cachedDevicePos ? wgs84ToGcj02(cachedDevicePos.lat, cachedDevicePos.lon) : null
      // 课程预设：地图上标出老师最近发布的签到位置；还没存过预设时直接以它为中心打开
      const ref = key === 'preset' && sheetState?.kind === 'course' ? teacherReference(sheetState.courseId) : null
      // 地图选点器按需加载：首屏用不到，点开才拉（带请求序号防连点叠开两层）
      const reqToken = ++pickerRequestToken
      void import('./location-picker').then(({ openLocationPicker }) => {
        if (reqToken !== pickerRequestToken) return
        activePicker?.close()
        activePicker = openLocationPicker({
          initial: saved || (ref ? { lat: ref.lat, lon: ref.lon } : dev),
          initialIsDeviceCache: !saved && !ref,
          device: cachedDevicePos,
          reference: ref,
          requestDevice: () => engine.locateDevice(),
          onDone: (r) => {
            const latEl = byId(f.lat) as HTMLInputElement | null
            const lonEl = byId(f.lon) as HTMLInputElement | null
            const addrEl = byId(f.addr) as HTMLInputElement | null
            if (latEl) latEl.value = String(r.lat)
            if (lonEl) lonEl.value = String(r.lon)
            // 地址文字只在用户没填过时自动补，不覆盖手输内容
            if (addrEl && !addrEl.value.trim()) addrEl.value = r.name || r.address
            showCoords(key)
            activePicker = null
          },
          onCancel: () => {
            activePicker = null
          },
        })
      })
    })
  })

  // 坐标写回（地图选点完成）后，入口上的坐标提示要跟着变
  for (const key of PICK_KEYS) {
    const f = PICK_FIELDS[key]
    showCoords(key)
    const onChange = () => showCoords(key)
    ;(byId(f.lat) as HTMLInputElement | null)?.addEventListener('change', onChange)
    ;(byId(f.lon) as HTMLInputElement | null)?.addEventListener('change', onChange)
  }
  // 常用位置表单：地图直接内嵌在表单里（不点开新页面）；内嵌不可用时退回全屏选点按钮
  const embedBox = byId('loc-map-embed')
  if (embedBox) {
    const p = readPoint(PICK_FIELDS.loc)
    // 地图选点器按需加载；加载或初始化失败都退回全屏选点按钮
    void import('./location-picker')
      .then(({ openLocationPicker }) => {
        embedPicker = openLocationPicker({
          container: embedBox,
          initial: p || undefined,
          requestDevice: () => engine.locateDevice(),
          onPick: (r: { lat: number; lon: number; address?: string }) => {
            const latEl = byId('loc-lat') as HTMLInputElement | null
            const lonEl = byId('loc-lon') as HTMLInputElement | null
            const addrEl = byId('loc-addr') as HTMLInputElement | null
            if (latEl) latEl.value = String(r.lat)
            if (lonEl) lonEl.value = String(r.lon)
            if (addrEl && r.address) addrEl.value = r.address
          },
        })
      })
      .catch(() => {
        embedPicker = null
      })
  }
  // 课程详情：复制预设坐标
  root.querySelectorAll('[data-copy-coord]').forEach((b) =>
    b.addEventListener('click', async () => {
      const text = (b as HTMLElement).getAttribute('data-copy-coord') || ''
      try {
        await navigator.clipboard.writeText(text)
        toast('坐标已复制')
      } catch {
        toast('复制失败：请长按坐标手动复制', 'error')
      }
    }),
  )
  root.querySelectorAll('[data-sheet-backdrop]').forEach((b) =>
    b.addEventListener('click', (ev) => {
      // 点遮罩关闭；点对话框本体不关（避免输入到一半误触）
      if (ev.target === b) closeSheet()
    }),
  )
  root.querySelectorAll('[data-sheet-close]').forEach((b) => b.addEventListener('click', () => closeSheet()))
  // 签到详情底部的「删除」：先弹确认框，确认后才删除（待处理卡片连待处理项一起撤掉）
  root.querySelectorAll('[data-sheet-delete-card]').forEach((b) =>
    b.addEventListener('click', () => {
      const s = sheetState
      if (!s) return
      if (s.kind === 'historyDetail') {
        const rec = s.record || data.getHistory()[s.index]
        if (!rec) return
        confirmDeleteCard({ record: rec, courseName: String(rec.courseName || '签到') })
      } else if (s.kind === 'pendingDetail') {
        const item = pendingCards().find((p: any) => String(p.aid) === String(s.aid))
        if (!item) return
        confirmDeleteCard({
          aid: String(item.aid),
          courseName: String(item.courseName || '签到'),
          kind: item.kind,
        })
      }
    }),
  )
  // 账号信息弹层里的「删除账号」与「重新登录」
  root.querySelectorAll('[data-del-acc]').forEach((b) =>
    b.addEventListener('click', () => confirmDeleteAccount(b.getAttribute('data-del-acc') || '')),
  )
  root.querySelectorAll('[data-relogin-acc]').forEach((b) =>
    b.addEventListener('click', () => {
      const username = b.getAttribute('data-relogin-acc') || ''
      if (!username) return
      closeSheet()
      openSheet({ kind: 'addAccount', prefill: username, relogin: true })
    }),
  )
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
      msg: `将删除「${name}」的预设位置，之后这门课的位置签到不再自动提交，需要重新设置位置。`,
      confirmLabel: '删除',
      onConfirm: () => {
        if (engine.removeCourseLocation(id)) toast('预设位置已删除')
        else toast('删除失败', 'error')
        closeSheet()
        render()
      },
    })
  })
  // 课程预设：把「最近老师发布签到的位置」一键填进预设（地址没手填过才自动补）
  $('#btn-preset-use-teacher')?.addEventListener('click', () => {
    const t = sheetState?.kind === 'course' ? teacherLocationOf(sheetState.courseId) : null
    if (!t) return
    const latEl = byId('preset-lat') as HTMLInputElement | null
    const lonEl = byId('preset-lon') as HTMLInputElement | null
    const addrEl = byId('preset-addr') as HTMLInputElement | null
    if (latEl) latEl.value = String(t.lat)
    if (lonEl) lonEl.value = String(t.lon)
    if (addrEl && !addrEl.value.trim()) addrEl.value = t.address || ''
    showCoords('preset')
    toast('已填入老师发布的签到位置')
  })
  $('#btn-preset-save')?.addEventListener('click', () => {
    if (!presetEdit) return
    const lat = parseFloat(($('#preset-lat') as HTMLInputElement).value)
    const lon = parseFloat(($('#preset-lon') as HTMLInputElement).value)
    const address = ($('#preset-addr') as HTMLInputElement).value.trim()
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      const err = $('#preset-save-err') as HTMLElement | null
      if (err) {
        err.textContent = '请先在地图上选一个位置'
        err.hidden = false
      } else {
        toast('请先在地图上选一个位置', 'error')
      }
      return
    }
    const r = engine.setCourseLocation(presetEdit.courseId, { lat, lon, address })
    toast(r.message, r.ok ? 'info' : 'error')
    if (r.ok) {
      closeSheet()
      render()
      // 用户刚选好位置：把「等用户选位置」的签到重放一遍
      void engine.retryPendingLocationSignins()
    }
  })
  $('#btn-preset-cancel')?.addEventListener('click', () => {
    closeSheet()
    render()
  })
  // 添加账号（对话框内表单；调的还是同一个 engine.addAccount）
  const accUser = $('#acc-user') as HTMLInputElement | null
  const accPass = $('#acc-pass') as HTMLInputElement | null
  const accErr = $('#acc-err') as HTMLElement | null
  const accBtn = $('#btn-add-acc') as HTMLButtonElement | null
  const showAccErr = (msg: string): void => {
    if (!accErr) {
      toast(msg, 'error')
      return
    }
    accErr.textContent = msg
    accErr.hidden = false
  }
  const submitAccount = async (): Promise<void> => {
    const u = (accUser?.value || '').trim()
    const p = accPass?.value || ''
    if (accErr) accErr.hidden = true
    if (!u || !p) {
      showAccErr('账号和密码都要填')
      return
    }
    if (accBtn) {
      accBtn.disabled = true
      accBtn.textContent = '登录中…'
    }
    try {
      const name = await engine.addAccount(u, p)
      closeSheet()
      // 登录完成后引擎在后台拉课程：列表还是空的时候先放骨架屏
      beginCoursesRefresh()
      toast(`已添加：${name}；位置签到需到课程页设置位置`)
    } catch (e: any) {
      // 引擎抛的错本身可能已带「登录失败：」前缀，去掉避免「登录失败：登录失败：…」
      showAccErr(humanizeLoginError(e))
    } finally {
      if (accBtn) {
        accBtn.disabled = false
        accBtn.textContent = '登录'
      }
      render()
    }
  }
  accBtn?.addEventListener('click', () => void submitAccount())
  // 密码框回车直接提交；账号框回车跳到密码框
  accUser?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      accPass?.focus()
    }
  })
  accPass?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      void submitAccount()
    }
  })
  // 密码显隐切换：只改 type 与图标，不重绘（避免输入焦点丢失）
  const passToggle = $('#btn-pass-toggle') as HTMLButtonElement | null
  passToggle?.addEventListener('click', () => {
    if (!accPass) return
    const show = accPass.type === 'password'
    accPass.type = show ? 'text' : 'password'
    passToggle.innerHTML = show ? ICON_EYE_OFF_24 : ICON_EYE_24
    passToggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码')
    accPass.focus()
  })
  // 不自动聚焦：对话框还在入场动画里就弹键盘会让布局跳一下，
  // 用户点输入框时再弹（那时动画已经结束，整个过程是连贯的）
  // 常用位置：添加 / 去课程页设预设（删除在外层列表里，见 confirmDeleteLocation）
  $('#btn-add-loc')?.addEventListener('click', () => {
    const name = ($('#loc-name') as HTMLInputElement).value.trim()
    const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
    const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
    const address = ($('#loc-addr') as HTMLInputElement).value.trim()
    const showErr = (msg: string) => {
      const err = $('#loc-add-err') as HTMLElement | null
      if (err) {
        err.textContent = msg
        err.hidden = false
      } else {
        toast(msg, 'error')
      }
    }
    if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
      showErr('请填写名称，并在地图上选一个位置')
      return
    }
    if (name.length > 32) {
      showErr('标签最多 32 个字')
      return
    }
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      showErr('纬度需在 -90~90，经度需在 -180~180')
      return
    }
    if (address.length > 200) {
      showErr('位置文字最多 200 个字')
      return
    }
    if (engine.getCommonLocations().length >= 50) {
      showErr('常用位置已达上限 50 条')
      return
    }
    if (engine.getCommonLocations().some((l: any) => String(l.name).trim() === name)) {
      showErr('标签已存在，不能重复')
      return
    }
    const r = engine.addCommonLocationInput({ name, address, lat, lon })
    if (!r.ok) {
      showErr(r.message || '保存失败')
      return
    }
    toast('常用位置已添加')
    closeSheet()
    render()
    // 同上：位置选好了就重放待签到的活动
    void engine.retryPendingLocationSignins()
  })
  $('#btn-goto-presets')?.addEventListener('click', () => {
    closeSheet()
    switchTab('courses')
  })
  // 全部签到记录：加载更多（基于打开时的快照往后追加 30 条，不整层重绘、不重复行、补水新头像）
  $('#btn-history-more')?.addEventListener('click', () => {
    const total = historySheetSnapshot.length ? historySheetSnapshot : data.getHistory()
    const from = Math.min(historyShown, total.length)
    const to = Math.min(from + HISTORY_PAGE, total.length)
    const list = byId('history-list')
    const btn = byId('btn-history-more')
    if (!list || to <= from) {
      btn?.remove()
      return
    }
    const collapse = !!data.getConfig()?.ui?.collapseSigninDetails
    list.insertAdjacentHTML(
      'beforeend',
      total
        .slice(from, to)
        .map((r: any, i: number) => historyRowHtml(r, collapse, from + i))
        .join(''),
    )
    bindHistoryRows(list)
    void hydrateCovers(list)
    historyShown = to
    const rest = total.length - to
    const note = byId('history-note')
    if (note) note.textContent = `共 ${total.length} 条${rest > 0 ? `，已显示最新 ${to} 条` : ''}`
    if (rest > 0) {
      if (btn) btn.textContent = `加载更多（还有 ${rest} 条）`
    } else {
      btn?.remove()
    }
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
      toast('复制失败：请长按记录手动复制', 'error')
    }
  })
}

function bindModal(): void {
  const root = byId('modal-layer')
  if (!root || !modalState) return
  const m = modalState
  root.querySelectorAll('[data-modal-backdrop]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      if (ev.target !== b) return
      closeModal()
      m.onCancel?.()
    })
  })
  root.querySelectorAll('[data-modal-cancel]').forEach((b) =>
    b.addEventListener('click', () => {
      closeModal()
      m.onCancel?.()
    }),
  )
  root.querySelectorAll('[data-modal-confirm]').forEach((b) => {
    b.addEventListener('click', () => {
      // keepOpen 的弹窗（更新）自己管关闭：下载进度、安装引导都要原地显示
      if (!m.keepOpen) closeModal()
      void m.onConfirm()
    })
  })
  // 更新后说明里每个版本的「详情」：跳到该版本的 Release 页
  root.querySelectorAll<HTMLElement>('[data-rel-url]').forEach((b) =>
    b.addEventListener('click', () => void openExternal(b.getAttribute('data-rel-url') || RELEASES_URL)),
  )
  // 分享弹窗里的「复制下载地址」卡片（安卓正式版）：点一下把最新直链复制走，不跳浏览器
  root.querySelectorAll<HTMLElement>('[data-copy-url]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.getAttribute('data-share-stable') === '1' && shareRefreshPromise) {
        await Promise.race([shareRefreshPromise, new Promise((r) => setTimeout(r, 800))])
      }
      const url =
        b.getAttribute('data-share-stable') === '1'
          ? latestStableShare.url
          : b.getAttribute('data-copy-url') || ''
      const ok = await copyTextToClipboard(url)
      toast(ok ? '下载链接已复制' : '复制失败，请长按链接手动复制', ok ? 'info' : 'error')
    }),
  )
}

// Esc 关闭弹层 / 确认弹窗 / 设置页；Tab 在打开的弹层 / 弹窗内循环（模块级监听，不动 boot()）
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Tab') {
    const top = modalState ? byId('modal-layer') : sheetState ? byId('sheet-layer') : null
    if (top) {
      trapFocusIn(top, ev)
      return
    }
  }
  if (ev.key !== 'Escape') return
  if (menuState) {
    closePopupMenu()
    return
  }
  if (modalState) {
    closeModal()
    return
  }
  if (sheetState) {
    closeSheet()
    return
  }
  if (themeOpen) {
    closeTheme()
    return
  }
  // 免责声明现在从「关于」里进，层级在关于之上：返回键要先关它
  if (disclaimerOpen) {
    closeDisclaimer()
    return
  }
  if (aboutOpen) {
    closeAbout()
    return
  }
  if (sectionOpen) {
    closeSection()
    return
  }
  if (settingsOpen) closeSettings()
})

// —— 渲染：只写壳里的容器，不重建壳 ——

/** 容器内容签名：数据没变就不重绘（避免每次引擎事件都整块 innerHTML 重建） */
const lastHtml = new Map<string, string>()
function setHtmlIfChanged(el: HTMLElement | null, key: string, html: string): boolean {
  if (!el) return false
  if (lastHtml.get(key) === html) return false
  lastHtml.set(key, html)
  el.innerHTML = html
  return true
}

/** 各 Tab 是否需要重绘（数据变了但还没画）；切 Tab 时只有脏的那个才重建 DOM */
const dirtyTabs: Record<Tab, boolean> = { checkin: true, courses: true, mine: true }
/** 本轮是否有容器被重建（重建了才需要重新绑事件，否则会重复绑定） */
let needBind = false

function renderTab(t: Tab): void {
  // 只有 DOM 真的被重建了才重新绑事件：以前每轮重绘都重绑一遍，
  // 容器没变时就是往同一批节点上重复 addEventListener（点一下触发多次，越用越卡）
  const changed = t === 'checkin' ? renderCheckin() : t === 'courses' ? renderCourses() : renderMine()
  dirtyTabs[t] = false
  if (changed) needBind = true
}

let renderDeferred = false
function isTypingNow(): boolean {
  const ae = document.activeElement
  return !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')
}
function render(): void {
  // 正在输入时不重绘，避免焦点丢失；标记待补渲染，失焦后立即补一次
  if (isTypingNow()) {
    renderDeferred = true
    return
  }
  renderDeferred = false
  ensureRuntimeLayers()
  renderStatus()
  noteHistoryForHaptics()
  endCoursesRefreshIfSettled()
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
  // 只重绘当前可见的 Tab；其余标记为脏，切过去时再画（后台不再重绘三页）
  dirtyTabs.checkin = true
  dirtyTabs.courses = true
  dirtyTabs.mine = true
  needBind = false
  renderTab(tab)
  preloadImages()
  if (settingsOpen) {
    renderSettingsPage()
    needBind = true
  }
  if (needBind) bindPanels()
  renderSheet()
}

// 输入期间被跳过的渲染，在输入框失焦后补一次（焦点移到下一个输入框时继续等）
document.addEventListener('focusout', () => {
  if (!renderDeferred) return
  window.setTimeout(() => {
    if (!renderDeferred || isTypingNow()) return
    render()
  }, 0)
})

/** 引擎事件可能一帧内连发多次：合并到下一帧统一重绘 */
let renderQueued = false
function scheduleRender(): void {
  if (renderQueued) return
  renderQueued = true
  window.requestAnimationFrame(() => {
    renderQueued = false
    render()
  })
}

/**
 * q() 取到的节点，同一类事件 + 同一个选择器只绑一次（见 bind-once.ts）。
 * bindPanels 会被反复调用（打开设置、引擎事件、返回分组页），而容器是「内容变了才重建」的：
 * 不加这道闸，同一批节点上就会越挂越多 —— 开关点一下翻两次、重新连接跑好几遍、去扫码多次申请相机。
 *
 * bindSel 必须是模块级：守卫装在节点上之后会一直用它的闭包，声明在 bindPanels 里的话
 * 第二次调用时守卫读到的还是第一次调用留下的选择器，同一个选择器就认不出来了。
 */
let bindSel = ''
function guardBind(el: HTMLElement): HTMLElement {
  const anyEl = el as any
  if (anyEl.__bindGuarded) return el
  anyEl.__bindGuarded = true
  const orig = el.addEventListener.bind(el)
  anyEl.addEventListener = (type: string, fn: (ev: any) => void): void => {
    bindOnce(el, bindSel, type, fn, { addEventListener: orig })
  }
  return el
}

/** 面板内动态内容的绑定（每次重绘后重新绑；旧节点随 innerHTML 一起消失，不会重复） */
function bindPanels(): void {
  const coursesBox = byId('coursesContainer')
  const mineBox = byId('mineContainer')
  const settingsBox = byId('settingsBody')
  // 悬浮下拉菜单里的控件（账号删除、开关、按钮等）也要绑，所以把弹窗根节点一起纳入作用域
  const popupRoot = byId('popup-menu')
  const sectionBox = byId('sectionBody')
  // 分组页底部的主按钮栏（#sectionFoot）在滚动区外面，也要纳入绑定范围
  const sectionFoot = byId('sectionFoot')
  const activityBox = byId('checkinActivityList')
  const scope = [coursesBox, mineBox, settingsBox, sectionBox, sectionFoot, popupRoot, byId('pendingList'), activityBox].filter(Boolean) as HTMLElement[]
  // q() 取到的节点会过一道守卫：同一类事件 + 同一个选择器只绑一次（见文件上方的 guardBind）
  const q = (sel: string): HTMLElement[] => {
    bindSel = sel
    return scope.flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(sel))).map(guardBind)
  }

  // 签到页「最近签到」的每一行：点开看详情（成功、失败都能看）
  if (activityBox) bindHistoryRows(activityBox)

  // 待处理签到：二维码 → 打开扫码页；位置（无预设）→ 地图选位置后立刻签
  q('[data-pending-qr]').forEach((b) => b.addEventListener('click', () => void openScan()))
  q('[data-pending-loc]').forEach((b) =>
    b.addEventListener('click', () => void pickLocationForPending(b.getAttribute('data-pending-loc') || '')),
  )
  // 位置签到失败：拿这门课保存的预设位置直接再签一次（手动点击才触发，不自动重试）
  q('[data-pending-retry]').forEach((b) =>
    b.addEventListener('click', () => void retryWithSavedLocation(b.getAttribute('data-pending-retry') || '')),
  )
  // 点卡片本体（不是按钮）打开详情：老师指定的地址、可签到范围、签到结果都在里面
  q('[data-pending-open]').forEach((card) => {
    const open = (): void => {
      const aid = card.getAttribute('data-pending-open') || ''
      if (aid) openSheet({ kind: 'pendingDetail', aid })
    }
    card.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return
      open()
    })
    card.addEventListener('keydown', (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement).closest('button')) return
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        open()
      }
    })
  })
  q('.js-goto').forEach((b) => {
    b.addEventListener('click', () => {
      const g = b.getAttribute('data-goto')
      if (g === 'checkin' || g === 'courses' || g === 'mine') switchTab(g)
      // 课程页「去添加账号」：没有账号时唯一能做的就是打开添加账号对话框
      else if (g === 'settings') openAddAccount()
    })
  })
  q('#btn-refresh-courses').forEach((b) => {
    b.addEventListener('click', async () => {
      beginCoursesRefresh()
      render()
      try {
        await engine.refreshCourses()
        toast('课程已刷新')
      } catch (e: any) {
        toast(`刷新失败：${engine.getStatus().lastScanError || humanizeLoginError(e)}`, 'error')
      } finally {
        endCoursesRefresh()
      }
      render()
    })
  })
  q('[data-course-detail]').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.getAttribute('data-course-detail')!
      const name = card.querySelector('.course-name')?.textContent || id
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

  // 签到页：安全模式提示条 → 先回到「我的」再打开设置页的诊断分组
  bindOnce(byId('checkinNotice')?.querySelector<HTMLElement>('#btn-safe-diag') || null, '#btn-safe-diag', 'click', () => {
    switchTab('mine')
    openSettings()
    // 诊断现在是独立整页：打开设置后直接进诊断页
    openSection('diag')
  })

  // 我的 / 设置页：账号
  q('#btn-open-add-account, #btn-set-add-account').forEach((b) =>
    b.addEventListener('click', () => openAddAccount()),
  )
  // 设置页：点分组行进入独立整页（和「主题」一样，不再向下展开 / 弹下拉）
  q('[data-set-section]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.getAttribute('data-set-section') as SettingsSection
      openSection(id)
    })
  })
  // 更新渠道：点行弹出下拉（只有「正式版」）
  q('[data-update-channel]').forEach((b) => b.addEventListener('click', () => openChannelMenu(b)))
  // 主题：独立整页
  q('#btn-open-theme').forEach((b) => b.addEventListener('click', () => openTheme()))
  q('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      confirmDeleteAccount(b.getAttribute('data-del-acc') || '')
    })
  })
  // 账号行：点开看账号信息（头像 / 姓名 / 手机号 / 学校 / 状态）
  q('[data-acc-info]').forEach((b) => {
    const open = (): void => {
      const username = b.getAttribute('data-acc-info') || ''
      if (username) openSheet({ kind: 'account', username })
    }
    b.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return
      open()
    })
    b.addEventListener('keydown', (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement).closest('button')) return
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        open()
      }
    })
  })
  // 设置页「打赏作者」分组里的收款码：长按保存到相册 + 加载失败占位
  bindDonateQrs(document)
  q('#btn-open-locations').forEach((b) => b.addEventListener('click', () => openSheet({ kind: 'locations' })))
  // 常用位置外层列表的「删除」（添加表单里不再出现删除）
  q('[data-del-loc]').forEach((b) =>
    b.addEventListener('click', () => confirmDeleteLocation(b.getAttribute('data-del-loc') || '')),
  )
  // 我的 / 设置页：重新连接 IM
  q('#btn-im-reconnect, #btn-set-reconnect').forEach((b) =>
    b.addEventListener('click', async () => {
    toast('正在重新连接…')
      try {
        await engine.reconnectIm()
      } catch (e: any) {
        toast(`重连失败：${e.message}`, 'error')
      }
      render()
      if (settingsOpen) {
        renderSettingsPage()
        bindPanels()
      }
    }),
  )
  // 设置页「更新」分组：自动检查更新开关 / 手动检查
  q('#btn-check-update').forEach((b) => b.addEventListener('click', () => void runUpdateCheck(true)))
  // 设置页「其他」：关于（独立整页；更新 / 项目 / 免责声明都在里面）
  q('#btn-open-about').forEach((b) => b.addEventListener('click', () => openAbout()))
  // 通用设置：连续扫码、触感反馈（localStorage）/ 折叠签到信息、签到通知（写 config）
  // —— 全部就地切换，不重绘整页，开关动画才连贯
  q('[data-continuous-scan]').forEach((b) =>
    b.addEventListener('click', () => {
      const on = !readContinuousScan()
      writeContinuousScan(on)
      setSwitch(b, on)
    }),
  )
  q('[data-haptics]').forEach((b) =>
    b.addEventListener('click', () => {
      const on = !hapticsEnabled()
      setHapticsEnabled(on)
      setSwitch(b, on)
    }),
  )
  q('[data-collapse-details]').forEach((b) =>
    b.addEventListener('click', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const ui = (cfg.ui = cfg.ui || ({} as any))
      ui.collapseSigninDetails = !ui.collapseSigninDetails
      engine.saveConfig()
      setSwitch(b, !!ui.collapseSigninDetails)
    }),
  )
  q('[data-notify]').forEach((b) =>
    b.addEventListener('click', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const notify = (cfg.notify = cfg.notify || ({} as any))
      notify.desktop = notify.desktop === false
      engine.saveConfig()
      setSwitch(b, notify.desktop)
    }),
  )
  q('[data-notify-alerts]').forEach((b) =>
    b.addEventListener('click', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const notify = (cfg.notify = cfg.notify || ({} as any))
      notify.alerts = notify.alerts === false
      engine.saveConfig()
      setSwitch(b, notify.alerts)
    }),
  )
  q('#btn-notify-perm').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        const ok = await engine.requestNotificationPermission()
        toast(ok ? '系统通知已开启' : '仍未获得通知权限，请到系统设置中开启', ok ? 'info' : 'error')
      } catch {
        toast('请在系统设置中允许学习通签到助手发送通知', 'error')
      }
      if (settingsOpen) {
        renderSettingsPage()
        bindPanels()
      }
    }),
  )
  q('#btn-keepalive-open').forEach((b) =>
    b.addEventListener('click', async () => {
      await requestIgnoreBatteryOptimizations()
      toast('请在打开的设置里允许后台运行')
      window.setTimeout(() => void refreshKeepAliveStatus(), 800)
    }),
  )
  // 位置签到自动完成：关 = 每次都手动选位置；开 = 只自动签提前预设好位置的课程
  q('[data-geo-auto]').forEach((b) =>
    b.addEventListener('click', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const geo = (cfg.geo = cfg.geo || ({} as any))
      geo.autoSign = geo.autoSign === false
      engine.saveConfig()
      const on = geo.autoSign !== false
      setSwitch(b, on)
      toast(on ? '已开启：预设好位置的课程会自动签到' : '已关闭：每次位置签到都要手动选位置')
      // 刚开启：已有预设位置的待处理签到补签一次（失败的不会自动重试，留在卡片上等用户重选位置）
      if (on) void engine.retryPendingLocationSignins()
    }),
  )
  // 诊断：帧率浮层开关（就地切换，不整页重绘）
  q('[data-fps-meter]').forEach((b) =>
    b.addEventListener('click', () => {
      const on = !readFpsMeter()
      writeFpsMeter(on)
      setSwitch(b, on)
      setFpsMeter(on)
    }),
  )
  // 我的：诊断（复制诊断信息；剪贴板不可用时退化为选中原文手动复制）
  q('#btn-copy-diag').forEach((b) =>
    b.addEventListener('click', async () => {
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
        toast('复制失败：请展开“查看诊断原文”手动复制', 'error')
      }
    }
    }),
  )
}

/**
 * 全局按压反馈：手指按下的瞬间就缩一点、松手回弹。
 * 只靠 :active 在 WebView 里不够跟手（按下到生效有延迟，页面重绘还会把它打断），
 * 所以用事件委托统一加 .is-pressed —— 无论元素是不是刚被重绘出来的都有效。
 */
let pressedEl: HTMLElement | null = null
let pressStart: { x: number; y: number } | null = null
function bindPressFeedback(): void {
  const selector =
    'button, .set-line, .grow, .theme-row, .acct-row, .swatch, .seg-item, .course-card, .list-item, .check, .action-tile, .menu-item, .loc-entry'
  const clear = (): void => {
    if (!pressedEl) return
    pressedEl.classList.remove('is-pressed')
    pressedEl = null
    pressStart = null
  }
  document.addEventListener(
    'pointerdown',
    (ev) => {
      const t = (ev.target as HTMLElement | null)?.closest?.(selector) as HTMLElement | null
      clear()
      if (!t || (t as HTMLButtonElement).disabled) return
      pressedEl = t
      pressStart = { x: ev.clientX, y: ev.clientY }
      t.classList.add('is-pressed')
    },
    true,
  )
  // 手指一动就撤：用户是在滑动列表，不是在点按（否则卡片先缩再弹回来，手感发粘）
  document.addEventListener(
    'pointermove',
    (ev) => {
      if (!pressedEl || !pressStart) return
      if (Math.abs(ev.clientX - pressStart.x) > 6 || Math.abs(ev.clientY - pressStart.y) > 6) clear()
    },
    { capture: true, passive: true },
  )
  // 列表开始滚动同样撤掉（scroll 不冒泡，用捕获阶段接）
  document.addEventListener('scroll', clear, { capture: true, passive: true })
  document.addEventListener('pointerup', clear, true)
  document.addEventListener('pointercancel', clear, true)
  document.addEventListener('touchend', clear, { capture: true, passive: true })
  window.addEventListener('blur', clear)
}

/** 壳层静态按钮：只绑一次（index.html 里的按钮不会被重绘替换） */
function bindShell(): void {
  bindPressFeedback()
  bindNavScrub()
  bindMobileShellNavigation((next) => {
    // 底栏切页：只切类 + 脏了才在动画开始后重建当前 Tab（不再全量 render）
    switchTab(next)
  })
  // 首屏也要给当前 Tab 写上 aria-current / 顶栏控件显隐
  applyTabClasses(tab)
  byId('btnModeLocation')?.addEventListener('click', () => {
    switchTab('courses')
    toast('在课程卡片上点「设置位置」，收到位置签到时才会自动签到')
  })
  byId('btnModeQr')?.addEventListener('click', () => openScan())
  byId('btnClearHistory')?.addEventListener('click', () => openSheet({ kind: 'history' }))
  // 签退指引：本软件不能代签退，说清楚后可按需打开学习通网页版
  byId('btnSignOut')?.addEventListener('click', () => {
    openConfirm({
      title: '去学习通签退？',
      msg: '本软件不能代签退，签退请在官方学习通 App 内完成。也可以点「打开网页版」，用浏览器打开学习通网页版（我的课程）。',
      confirmLabel: '打开网页版',
      cancelLabel: '知道了',
      danger: false,
      onConfirm: () => void openExternal('https://mooc1.chaoxing.com/mycourse'),
    })
  })
  byId('btnOpenSettings')?.addEventListener('click', () => {
    openSettings()
  })
  byId('btnShare')?.addEventListener('click', () => openShare())
  // 顶栏状态胶囊：点开「签到推送 / 连接状态」页（胶囊有按压反馈，之前却没有任何点击入口）
  byId('engineStatusPill')?.addEventListener('click', () => {
    openSettings()
    openSection('push')
  })
  byId('btnSettingsBack')?.addEventListener('click', () => {
    closeSettings()
  })
  byId('btnDisclaimerBack')?.addEventListener('click', () => {
    closeDisclaimer()
  })
  byId('btnAboutBack')?.addEventListener('click', () => {
    closeAbout()
  })
  byId('btnSectionBack')?.addEventListener('click', () => {
    closeSection()
  })
  byId('btnThemeBack')?.addEventListener('click', () => {
    closeTheme()
  })
  // 开关拨动的触感反馈（事件委托：设置页整页重绘后不用重新绑定）
  document.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement | null
    if (t?.closest?.('.switch')) hapticSelection()
  })
  // 左右滑动手势切换主界面 Tab（与垂直滚动互不干扰）
  const mainEl = main()
  if (mainEl) {
    let sx = 0
    let sy = 0
    let tracking = false
    mainEl.addEventListener(
      'touchstart',
      (ev) => {
        if (settingsOpen || aboutOpen || disclaimerOpen || sheetState || modalState || ev.touches.length !== 1) return
        sx = ev.touches[0].clientX
        sy = ev.touches[0].clientY
        tracking = true
      },
      { passive: true },
    )
    mainEl.addEventListener(
      'touchend',
      (ev) => {
        if (!tracking || ev.changedTouches.length !== 1) return
        tracking = false
        const dx = ev.changedTouches[0].clientX - sx
        const dy = ev.changedTouches[0].clientY - sy
        if (Math.abs(dx) < 58 || Math.abs(dx) < Math.abs(dy) * 1.6) return
        const idx = navSlot(tab)
        const nextIdx = dx < 0 ? Math.min(TAB_LIST.length - 1, idx + 1) : Math.max(0, idx - 1)
        if (nextIdx !== idx) {
          hapticLight()
          switchTab(TAB_LIST[nextIdx])
        }
      },
      { passive: true },
    )
  }
  // Android 硬件返回键：按层级栈依次关闭（扫码层 → 地图选点 → 弹窗 → 弹层 → 关于 → 免责 → 设置 → 回签到页 → 退出）
  try {
    const capApp = (window as any).Capacitor?.Plugins?.App
    if (capApp && typeof capApp.addListener === 'function') {
      capApp.addListener('backButton', () => {
        const scanClose = document.querySelector<HTMLElement>('.scan-layer #scan-close')
        if (scanClose) {
          scanClose.click()
          return
        }
        const lpCancel = document.querySelector<HTMLElement>('.lp-cancel')
        if (lpCancel) {
          lpCancel.click()
          return
        }
        if (menuState) {
          closePopupMenu()
          return
        }
        if (modalState) {
          closeModal()
          return
        }
        if (sheetState) {
          closeSheet()
          return
        }
        if (sectionOpen) {
          closeSection()
          return
        }
        if (themeOpen) {
          closeTheme()
          return
        }
        // 免责声明从「关于」里进，层级在关于之上：返回键要先关它
        if (disclaimerOpen) {
          closeDisclaimer()
          return
        }
        if (aboutOpen) {
          closeAbout()
          return
        }
        if (settingsOpen) {
          closeSettings()
          return
        }
        if (tab !== 'checkin') {
          switchTab('checkin')
          return
        }
        if (typeof capApp.exitApp === 'function') capApp.exitApp()
      })
    }
  } catch {
    /* 无 App 插件（Web 预览）：忽略 */
  }
  byId('btnReconnect')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement
    if (btn.dataset['action'] === 'add') {
      openAddAccount()
      return
    }
    btn.disabled = true
    try {
      if (btn.dataset['action'] === 'start') {
        // 安全模式下手动起监听：走引擎的起监听入口（和启动流程同一个），起上之后不再按安全模式显示
        await engine.setMode('im', { persist: false })
        // 上次排队中、还没提交就被杀掉的自动签到：起监听后接着跑，别把活动吞掉
        void engine.retryPendingLocationSignins({ onlyQueued: true })
        safeMode = false
        toast('监听已启动')
      } else if (btn.dataset['action'] === 'refresh') {
        await engine.refreshCourses()
        toast('课程已刷新')
      } else {
        await engine.reconnectIm()
      }
    } catch (e: any) {
      const label = btn.dataset['action'] === 'start' ? '启动监听失败' : btn.dataset['action'] === 'refresh' ? '刷新课程失败' : '重连失败'
      toast(`${label}：${e.message}`)
    } finally {
      btn.disabled = false
      render()
    }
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
  bindKeyboardInset()
  engine.onEngineChange(() => scheduleRender())
  // 每次签到成功：顶部弹一次打赏提示（点击跳到设置 → 打赏作者）
  try {
    engine.onCheckinSuccess(() => showDonateTip())
  } catch {
    /* ignore */
  }
  // 日志只在打开「诊断与日志」子页时就地更新节点，不再重建 #sectionBody（否则每写一行日志都会把展开的 <details> 折叠并重置滚动/选区）
  let logRenderQueued = false
  engine.onLogChange(() => {
    if (!settingsOpen || sectionOpen !== 'diag' || logRenderQueued) return
    logRenderQueued = true
    window.requestAnimationFrame(() => {
      logRenderQueued = false
      if (!settingsOpen || sectionOpen !== 'diag') return
      const logs = data.getLogs()
      const logCount = byId('diag-log-count')
      const logList = byId('diag-log-list')
      const diagCount = byId('diag-entry-count')
      const diagText = byId('diag-text')
      if (logCount) logCount.textContent = `最近 ${logs.length} 条`
      if (logList) {
        const html = logs.map((l: any) => `<div><b class="nowrap">${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'
        setHtmlIfChanged(logList, 'diagLogList', html)
      }
      if (diagCount) diagCount.textContent = `${data.getDiagnostics().length} 条`
      if (diagText) diagText.textContent = data.getDiagnosticsText()
    })
  })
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
  // 2026-12-10：去掉了「核心状态最短保持 1500ms」的硬等待——本地段跑完内容就已就绪，
  // 再白等 1.5 秒只是把首屏推迟（骨架屏闪烁的顾虑在内容就绪后不存在）。
  render()
  // 首屏没有账号：直接把「添加账号」对话框弹在屏幕正中（这是唯一能做的事，不该让用户自己找入口）
  if (!fatalError && !demoVariant && engine.getStatus().booted && engine.getStatus().accounts === 0) {
    openAddAccount()
  }
  // 更新后第一次进来：先告诉用户这次更新改了什么（隔代更新把中间版本也列出来）
  const lastVersion = !fatalError && !demoVariant ? readLastVersion() : ''
  const nowVersion = buildMeta?.version || APP_VERSION
  const justUpdated = !!lastVersion && lastVersion !== nowVersion
  if (!fatalError && !demoVariant) writeLastVersion(nowVersion)
  // 自动检查更新：启动完成后静默查一次（开关关闭则不查；失败不打扰）
  if (!fatalError && !demoVariant) {
    if (justUpdated) {
      // 先把「这次更新改了什么」看完，再查有没有更新的版本
      void showWhatsNew(lastVersion, () => {
        if (readAutoUpdate()) void runUpdateCheck(false)
      })
    } else if (readAutoUpdate()) {
      void runUpdateCheck(false)
    }
    showEntryStarBanner()
  }
}

let started = false
function bootApp(): void {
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

function start(): void {
  if (started) return
  started = true
  ensureRuntimeLayers()
  if (platform() === 'android') {
    // 原生防护校验：不通过直接阻断，不加载引擎；通过后运行期继续周期复检
    void runGuardCheck().then((verdict) => {
      if (!verdict.ok) {
        showGuardBlock()
        return
      }
      bootApp()
      startGuardWatch(() => showGuardBlock())
    })
    return
  }
  bootApp()
}

// 入口：始终注册 DOMContentLoaded（浏览器沙箱回归测试依赖这个监听器存在）；
// 脚本是 module（deferred）时 readyState 可能已是 interactive，再直接起一次，start 幂等。
document.addEventListener('DOMContentLoaded', start)
if (document.readyState && document.readyState !== 'loading') start()
