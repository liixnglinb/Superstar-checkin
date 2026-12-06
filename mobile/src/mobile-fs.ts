/**
 * fs 镜像持久化（移动端）。
 *
 * shims/fs.ts 是内存 Map；这里负责在启动时把快照从 Preferences 读进来、
 * 写操作后防抖回存。单键存整个快照（base64 JSON）：引擎文件都很小
 * （config.yaml、superstar-data.json、课表/状态 JSON，合计通常 < 100KB），
 * Preferences（iOS UserDefaults / Android SharedPreferences）完全装得下，
 * 且避免了在 WebView 里为每个文件调一次异步 Filesystem。
 */
import { Preferences } from '@capacitor/preferences'
import { __setInitialFiles, __snapshotFiles, __onWrite } from './shims/fs'

const MANIFEST_KEY = 'mobile-fs-v1'
const FLUSH_DELAY_MS = 800

let flushTimer: any = null
let ready = false

function scheduleFlush(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushNow()
  }, FLUSH_DELAY_MS)
}

export async function flushNow(): Promise<void> {
  try {
    const snapshot = __snapshotFiles()
    await Preferences.set({ key: MANIFEST_KEY, value: JSON.stringify(snapshot) })
  } catch (e) {
    console.warn('[mobile-fs] 回存失败（内存数据不受影响）:', e)
  }
}

/** 启动时调用一次，必须在任何引擎读写之前完成 */
export async function initMobileFs(): Promise<void> {
  if (ready) return
  try {
    const { value } = await Preferences.get({ key: MANIFEST_KEY })
    if (value) {
      const snapshot = JSON.parse(value) as Record<string, string>
      __setInitialFiles(snapshot)
      console.log(`[mobile-fs] 已载入 ${Object.keys(snapshot).length} 个文件`)
    } else {
      console.log('[mobile-fs] 首次启动，无快照')
    }
  } catch (e) {
    // 非原生环境（本地冒烟）Preferences 不可用：只用内存镜像，不抛错
    console.warn('[mobile-fs] Preferences 不可用，仅内存模式:', e)
  }
  __onWrite(scheduleFlush)
  ready = true
}
