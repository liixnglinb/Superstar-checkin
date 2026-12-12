/**
 * 系统栏跟随主题（状态栏 + 导航栏）。
 *
 * Android 上 Capacitor 把 WebView 用 margin 挤在系统栏之间，系统栏后面露的是窗口背景，
 * 而窗口背景跟着「系统」深浅色走——用户在设置里手动选了深色、系统还是浅色时，
 * 顶栏和底栏就会各有一条白边（2026-12-08 用户截图反馈）。
 * 这里在每次主题变化时把两个系统栏与窗口背景刷成当前主题的画布色。
 *
 * iOS 没有 SystemBars 插件：状态栏风格交给官方 StatusBar 插件（内容压在状态栏下面），
 * 安全区由 CSS 的 env(safe-area-inset-*) 提供（见 styles/tokens.css），
 * 所以这里只设风格，**不写** --safe-top / --safe-bottom。
 *
 * 插件实现见 android/.../SystemBarsPlugin.java；非原生环境（浏览器预览）静默跳过。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { isIOS } from './platform'

interface SystemBarsPlugin {
  setStyle(options: { background: string; darkIcons: boolean }): Promise<{ top?: number; bottom?: number; left?: number; right?: number }>
}

const SystemBars = registerPlugin<SystemBarsPlugin>('SystemBars')

/** 与 styles.css 的 --bg-canvas 保持一致 */
export const CANVAS_LIGHT = '#FFFFFF'
export const CANVAS_DARK = '#131314'
/** 纯黑模式：画布与系统栏都是纯黑（OLED 友好） */
export const CANVAS_BLACK = '#000000'

/**
 * @param pure 深色档下的「纯黑模式」（系统栏也要跟着变 #000000，
 *             否则画布是纯黑、状态栏还是 #131314 的灰黑条）
 */
export function applySystemBars(theme: 'light' | 'dark', pure = false): void {
  if (!Capacitor.isNativePlatform()) return
  const background = theme === 'dark' ? (pure ? CANVAS_BLACK : CANVAS_DARK) : CANVAS_LIGHT

  if (isIOS()) {
    // StatusBar 插件的 style：DARK = 深色内容（配浅色背景），LIGHT = 浅色内容（配深色背景）
    const sb = (window as any).Capacitor?.Plugins?.StatusBar
    try {
      void sb?.setOverlaysWebView?.({ overlay: true })?.catch?.(() => {})
      void sb?.setStyle?.({ style: theme === 'light' ? 'DARK' : 'LIGHT' })?.catch?.(() => {})
    } catch {
      /* 插件不可用：只是外观，不影响功能 */
    }
    return
  }

  // 浅色画布配深色图标；深色画布配浅色图标
  void SystemBars.setStyle({ background, darkIcons: theme === 'light' })
    .then((r) => {
      // 全面屏后内容画到系统栏下面：把真实系统栏高度写进 CSS 变量，
      // 顶栏 / 底部导航 / 设置页据此留出内边距（WebView 的 env() 在安卓上量不到状态栏）。
      // ⚠️ 插件返回的是安卓物理像素，CSS 里用的是 CSS 像素，必须除以 devicePixelRatio，
      // 否则高密度屏上内边距会被放大好几倍（2026-12-08 用户截图：上下各一大条空白）。
      const dpr = window.devicePixelRatio || 1
      const clamp = (v: number, max: number) => Math.min(Math.max(0, Math.round(v / dpr)), max)
      const top = clamp(Number(r?.top || 0), 64)
      const bottom = clamp(Number(r?.bottom || 0), 48)
      // 横屏时挖孔 / 导航栏在左右两侧：同样要留出内边距，否则内容会被刘海盖住
      const left = clamp(Number(r?.left || 0), 64)
      const right = clamp(Number(r?.right || 0), 64)
      const el = document.documentElement
      if (top > 0) el.style.setProperty('--safe-top', `${top}px`)
      if (bottom > 0) el.style.setProperty('--safe-bottom', `${bottom}px`)
      if (left > 0) el.style.setProperty('--safe-left', `${left}px`)
      if (right > 0) el.style.setProperty('--safe-right', `${right}px`)
    })
    .catch(() => {
      /* 插件不可用（旧包）时静默跳过：系统栏颜色只是外观，不影响功能 */
    })
}
