/**
 * 系统强调色（Material You）：主题页色板第一格「跟随系统」用。
 *
 * Android 12+ 才有（插件实现见 android/.../SystemAccentPlugin.java）；
 * 低版本、非原生环境（浏览器预览）或读取失败都返回空串，前端回落默认主色。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

interface SystemAccentPlugin {
  get(): Promise<{ hex?: string; supported?: boolean }>
}

const SystemAccent = registerPlugin<SystemAccentPlugin>('SystemAccent')

/** @returns 形如 #RRGGBB（大写）；拿不到就返回空串 */
export async function fetchSystemAccent(): Promise<string> {
  if (!Capacitor.isNativePlatform()) return ''
  try {
    const r = await SystemAccent.get()
    const hex = String(r?.hex || '').trim().toUpperCase()
    return /^#[0-9A-F]{6}$/.test(hex) ? hex : ''
  } catch {
    return ''
  }
}
