/**
 * 平台判断（唯一入口，仅安卓原生壳与浏览器预览）。
 */
import { Capacitor } from '@capacitor/core'

export type Platform = 'android' | 'web'

/** 当前运行平台；拿不到（浏览器预览 / 插件异常）一律算 web */
export function platform(): Platform {
  try {
    return Capacitor.getPlatform() === 'android' ? 'android' : 'web'
  } catch {
    return 'web'
  }
}

export function isAndroid(): boolean {
  return platform() === 'android'
}
