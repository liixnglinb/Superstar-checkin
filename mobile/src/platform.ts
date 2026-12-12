/**
 * 平台判断（唯一入口）。
 *
 * 安卓与 iOS 的原生外壳不一样：安卓有 SystemBars / KeepAlive / AppUpdater / SystemAccent 四个自定义插件，
 * iOS 一个都没有（只有系统 WebView + StatusBar 等官方插件）。所有「按平台分支」的地方都从这里取，
 * 不要在各处散写 Capacitor.getPlatform()。
 *
 * 引擎层面两边完全共用（同一份 src/ 打包产物），差别只在外壳能力与系统行为。
 */
import { Capacitor } from '@capacitor/core'

export type Platform = 'ios' | 'android' | 'web'

/** 当前运行平台；拿不到（浏览器预览 / 插件异常）一律算 web */
export function platform(): Platform {
  try {
    const p = Capacitor.getPlatform()
    if (p === 'ios' || p === 'android') return p
    return 'web'
  } catch {
    return 'web'
  }
}

export function isIOS(): boolean {
  return platform() === 'ios'
}

export function isAndroid(): boolean {
  return platform() === 'android'
}
