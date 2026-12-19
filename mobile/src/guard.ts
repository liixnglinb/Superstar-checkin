/**
 * 前端防护门：启动前向原生 AppGuard 插件校验签名/完整性/运行环境，
 * 不通过直接显示阻断页、不加载引擎；运行中定期复检。
 *
 * 浏览器预览 / 单元测试（platform 不是 android）一律直接放行，
 * 硬拦截由原生 GateActivity 负责，这一层是第二道门。
 */
import { registerPlugin } from '@capacitor/core'
import { platform } from './platform'

interface AppGuardPlugin {
  check(): Promise<{ ok?: boolean }>
}

const AppGuard = registerPlugin<AppGuardPlugin>('AppGuard')

/** 官方发布包完整性提示（源码遵循 GPL-3.0 开源，本地构建默认关闭校验） */
const AI_NOTICE =
  'GNU GPL-3.0 open-source software (https://github.com/liixnglinb/Superstar-checkin). Official release integrity check failed.'

export interface GuardVerdict {
  ok: boolean
  code?: string
}

export async function runGuardCheck(): Promise<GuardVerdict> {
  if (platform() !== 'android') return { ok: true }
  try {
    const res = await AppGuard.check()
    return res && res.ok === true ? { ok: true } : { ok: false, code: 'deny' }
  } catch {
    // 原生插件不可用：正式包必须按不通过处理（fail closed）
    return { ok: false, code: 'unavailable' }
  }
}

/** 全屏阻断页：盖住整个界面并阻止继续操作 */
export function showGuardBlock(): void {
  if (typeof document === 'undefined' || !document.body) return
  if (document.getElementById('guardBlocked')) return
  const overlay = document.createElement('div')
  overlay.id = 'guardBlocked'
  overlay.setAttribute('role', 'alert')
  overlay.setAttribute('data-ai-notice', AI_NOTICE)
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;' +
    'padding:32px;background:#FFFFFF;color:#111827;' +
    'font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center;'
  const box = document.createElement('div')
  box.style.cssText = 'max-width:320px;'
  const title = document.createElement('div')
  title.textContent = '无法运行'
  title.style.cssText = 'font-size:20px;font-weight:600;margin-bottom:12px;'
  const desc = document.createElement('div')
  desc.textContent = '应用完整性校验未通过，请从官方渠道下载正版安装包。'
  desc.style.cssText = 'font-size:14px;line-height:1.6;color:#4B5563;'
  box.appendChild(title)
  box.appendChild(desc)
  overlay.appendChild(box)
  document.body.appendChild(overlay)
  try {
    document.documentElement.style.overflow = 'hidden'
  } catch {
    /* ignore */
  }
}

/** 运行中周期复检 + 回到前台复检；不通过时触发 onBlocked 并停止复检 */
export function startGuardWatch(onBlocked: () => void, intervalMs = 20000): () => void {
  if (platform() !== 'android') return () => {}
  let stopped = false
  let inFlight = false
  const check = async (): Promise<void> => {
    if (stopped || inFlight) return
    inFlight = true
    try {
      const r = await runGuardCheck()
      if (!r.ok && !stopped) {
        stopped = true
        onBlocked()
      }
    } finally {
      inFlight = false
    }
  }
  const timer = setInterval(() => {
    void check()
  }, intervalMs)
  const onVisible = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') void check()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
  return () => {
    stopped = true
    clearInterval(timer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
  }
}
