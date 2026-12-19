/**
 * fs 镜像持久化（移动端）。
 *
 * shims/fs.ts 是内存 Map；这里负责在启动时把快照从 Preferences 读进来、
 * 写操作后防抖回存。单键存整个快照（base64 JSON）：引擎文件都很小
 * （config.yaml、superstar-data.json、课表/状态 JSON，合计通常 < 100KB），
 * Preferences（iOS UserDefaults / Android SharedPreferences）完全装得下，
 * 且避免了在 WebView 里为每个文件调一次异步 Filesystem。
 *
 * beta.4（黑屏修复）：
 * - initMobileFs 带超时：Preferences.get 卡住超过 timeoutMs 就按内存模式
 *   启动，不让启动流程无限等下去；超时后不挂 __onWrite 回存钩子——
 *   盘上快照还没读出来就回存，会把旧数据覆盖掉。
 * - backupFsSnapshot：安全模式清理时把旧快照改名备份（mobile-fs-v1.bak.<时间戳>），
 *   而不是删除；用户数据不丢，只是本次不用它冷启动。
 */
import { Preferences } from '@capacitor/preferences'
import { __setInitialFiles, __snapshotFiles, __onWrite } from './shims/fs'

export const MANIFEST_KEY = 'mobile-fs-v1'
const FLUSH_DELAY_MS = 800

let flushTimer: any = null
let ready = false
let flushInFlight: Promise<void> | null = null
let flushDirty = false
let lifecycleBound = false

function bindLifecycleFlush(): void {
  if (lifecycleBound || typeof document === 'undefined') return
  lifecycleBound = true
  const flushIfPending = (): void => {
    if (!ready) return
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
      void flushNow()
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushIfPending()
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushIfPending)
  }
}

function scheduleFlush(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushNow()
  }, FLUSH_DELAY_MS)
}

export async function flushNow(): Promise<void> {
  if (flushInFlight) {
    flushDirty = true
    return flushInFlight
  }
  flushInFlight = (async () => {
    do {
      flushDirty = false
      try {
        const snapshot = __snapshotFiles()
        await Preferences.set({ key: MANIFEST_KEY, value: JSON.stringify(snapshot) })
      } catch (e) {
        console.warn('[mobile-fs] 回存失败（内存数据不受影响）:', e)
      }
    } while (flushDirty)
  })()
  try {
    await flushInFlight
  } finally {
    flushInFlight = null
  }
}

export interface MobileFsResult {
  /** 快照是否成功载入（false = 内存模式启动） */
  loaded: boolean
  files: number
  timedOut: boolean
  reason?: string
}

/**
 * 启动时调用一次，必须在任何引擎读写之前完成。
 * 返回载入结果而不是抛错：超时/失败都降级为内存模式，由调用方打横幅，
 * 启动流程本身不因此中断。
 */
export async function initMobileFs(opts?: { timeoutMs?: number }): Promise<MobileFsResult> {
  if (ready) return { loaded: true, files: 0, timedOut: false }
  const timeoutMs = opts?.timeoutMs ?? 5000
  let timedOut = false
  let timer: any = null
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      resolve(null)
    }, timeoutMs)
  })
  try {
    const { value } = (await Promise.race([
      Preferences.get({ key: MANIFEST_KEY }),
      timeout.then(() => ({ value: undefined as string | null | undefined, __timedOut: true as const })),
    ])) as { value?: string | null; __timedOut?: boolean }
    if (timer) clearTimeout(timer)
    if (timedOut || (value as any) === undefined) {
      // 读快照超时：内存模式启动，且不挂回存钩子（盘上旧快照还没读出来，
      // 此时回存会把它覆盖掉）。旧快照原样留在 Preferences 里，下次启动
      // 读出来就能恢复。
      console.warn('[mobile-fs] 读取快照超时，已用内存模式启动（旧快照未动）')
      return { loaded: false, files: 0, timedOut: true, reason: '读取本地快照超时' }
    }
    if (value) {
      const snapshot = JSON.parse(value) as Record<string, string>
      __setInitialFiles(snapshot)
      console.log(`[mobile-fs] 已载入 ${Object.keys(snapshot).length} 个文件`)
      __onWrite(scheduleFlush)
      ready = true
      bindLifecycleFlush()
      return { loaded: true, files: Object.keys(snapshot).length, timedOut: false }
    }
    console.log('[mobile-fs] 首次启动，无快照')
    __onWrite(scheduleFlush)
    ready = true
    bindLifecycleFlush()
    return { loaded: true, files: 0, timedOut: false }
  } catch (e: any) {
    if (timer) clearTimeout(timer)
    // 读取或解析失败：降级为只读内存模式，且不挂 __onWrite 回存钩子，
    // 防止瞬时 IPC/解析异常把盘上已有的账号、历史与位置快照覆盖成空数据。
    console.warn('[mobile-fs] Preferences 读取失败，已降级为内存模式（旧快照未动）:', e)
    return { loaded: false, files: 0, timedOut: false, reason: `Preferences 读取失败：${e?.message || e}` }
  }
}

/**
 * 安全模式清理用：把旧快照改名备份，而不是删除。
 * 返回备份键名（无快照时返回 null）。任何一步失败都静默返回 null，
 * 绝不因为备份失败就中断启动。
 */
export async function backupFsSnapshot(): Promise<string | null> {
  try {
    const { value } = await Preferences.get({ key: MANIFEST_KEY })
    if (!value) return null
    const bakKey = `${MANIFEST_KEY}.bak.${Date.now()}`
    await Preferences.set({ key: bakKey, value })
    await Preferences.remove({ key: MANIFEST_KEY })
    console.log(`[mobile-fs] 旧快照已备份到 ${bakKey}，本次用默认配置冷启动`)
    return bakKey
  } catch (e) {
    console.warn('[mobile-fs] 备份快照失败（旧快照未动）:', e)
    return null
  }
}
