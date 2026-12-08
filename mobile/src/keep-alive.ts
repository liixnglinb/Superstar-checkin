/**
 * 后台保活（原生插件 KeepAlive）。
 *
 * 目标：后台被清理后仍能收到签到推送（像 QQ 那样）。安卓上需要三层：
 *   ① 前台服务（常驻通知）—— 这里 start()
 *   ② 关闭电池优化 —— isIgnoring() / requestIgnore()，由界面在首次启动时引导用户开
 *   ③ 各厂商的自启动 / 后台活动白名单 —— 只能提示用户手动开
 *
 * 插件不可用（浏览器预览 / 旧包）时全部静默跳过，不影响签到主流程。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

interface KeepAlivePlugin {
  start(): Promise<{ started?: boolean; reason?: string }>
  stop(): Promise<void>
  isIgnoring(): Promise<{ ignoring?: boolean }>
  requestIgnore(): Promise<void>
}

const KeepAlive = registerPlugin<KeepAlivePlugin>('KeepAlive')

/** 启动前台服务；返回是否真的起来了 */
export async function startKeepAlive(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const r = await KeepAlive.start()
    return !!r?.started
  } catch {
    return false
  }
}

export async function stopKeepAlive(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await KeepAlive.stop()
  } catch {
    /* 停不掉也不影响 */
  }
}

/** 是否已关闭电池优化（true = 后台不会被系统冻结） */
export async function isIgnoringBatteryOptimizations(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true
  try {
    const r = await KeepAlive.isIgnoring()
    return !!r?.ignoring
  } catch {
    return false
  }
}

/** 拉起系统「忽略电池优化」授权页 */
export async function requestIgnoreBatteryOptimizations(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await KeepAlive.requestIgnore()
  } catch {
    /* 打不开设置页就只能靠用户自己去设置里找 */
  }
}
