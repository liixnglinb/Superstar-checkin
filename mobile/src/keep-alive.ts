/**
 * 后台保活（安卓原生插件 KeepAlive）+ iOS 的前台常驻。
 *
 * 安卓上需要三层：
 *   ① 前台服务（常驻通知）—— 这里 start()
 *   ② 关闭电池优化 —— isIgnoring() / requestIgnore()，由界面在首次启动时引导用户开
 *   ③ 各厂商的自启动 / 后台活动白名单 —— 只能提示用户手动开
 *
 * iOS 没有这些：App 切到后台后系统会挂起进程，IM 长连接必然断（免费签名也没有 APNs 推送）。
 * 所以 iOS 走「前台常驻」：保持屏幕常亮（Screen Wake Lock，iOS 16.4+ 才有），
 * 回到前台由 engine 自动重连 IM。
 *
 * 插件不可用（浏览器预览 / 旧包）时全部静默跳过，不影响签到主流程。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { isIOS } from './platform'

interface KeepAlivePlugin {
  start(): Promise<{ started?: boolean; reason?: string }>
  stop(): Promise<void>
  isIgnoring(): Promise<{ ignoring?: boolean }>
  requestIgnore(): Promise<void>
}

const KeepAlive = registerPlugin<KeepAlivePlugin>('KeepAlive')

/** 启动前台服务；返回是否真的起来了（iOS 没有前台服务：恒为 false） */
export async function startKeepAlive(): Promise<boolean> {
  if (!Capacitor.isNativePlatform() || isIOS()) return false
  try {
    const r = await KeepAlive.start()
    return !!r?.started
  } catch {
    return false
  }
}

export async function stopKeepAlive(): Promise<void> {
  if (!Capacitor.isNativePlatform() || isIOS()) return
  try {
    await KeepAlive.stop()
  } catch {
    /* 停不掉也不影响 */
  }
}

/** 是否已关闭电池优化（true = 后台不会被系统冻结）；iOS 没有这个开关，视为不需要 */
export async function isIgnoringBatteryOptimizations(): Promise<boolean> {
  if (isIOS() || !Capacitor.isNativePlatform()) return true
  try {
    const r = await KeepAlive.isIgnoring()
    return !!r?.ignoring
  } catch {
    return false
  }
}

/** 拉起系统「忽略电池优化」授权页（iOS 上什么都不做） */
export async function requestIgnoreBatteryOptimizations(): Promise<void> {
  if (!Capacitor.isNativePlatform() || isIOS()) return
  try {
    await KeepAlive.requestIgnore()
  } catch {
    /* 打不开设置页就只能靠用户自己去设置里找 */
  }
}

// —— iOS：屏幕常亮（Screen Wake Lock）——

let wakeLockSentinel: any = null
let wakeLockBound = false

/**
 * 申请屏幕常亮；成功返回 true。
 * 页面切到后台时系统会自动收回，回到可见时这里再申请一次。
 */
export async function requestScreenWakeLock(): Promise<boolean> {
  const wl = (navigator as any)?.wakeLock
  if (!wl || typeof wl.request !== 'function') return false
  try {
    wakeLockSentinel = await wl.request('screen')
    if (!wakeLockBound) {
      wakeLockBound = true
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void requestScreenWakeLock()
      })
    }
    return true
  } catch {
    return false
  }
}

/** 当前是否持有屏幕常亮 */
export function hasScreenWakeLock(): boolean {
  return !!wakeLockSentinel
}
