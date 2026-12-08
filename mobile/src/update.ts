/**
 * 移动端更新检查（设置页「更新」分组）。
 *
 * 只做一件事：拿 GitHub Releases 的 latest 正式版与本机 APP_VERSION 比对，
 * 有新版就把下载地址交给界面（跳转浏览器下载，不做应用内静默安装）。
 * 更新渠道只有「正式版」，因此只读 latest（预发布不会出现在这里）。
 */
import { APP_VERSION } from './version'

const REPO = 'liixnglinb/Superstar-checkin'
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`
export const REPO_URL = `https://github.com/${REPO}`

const AUTO_KEY = 'voyra-auto-update'

export function readAutoUpdate(): boolean {
  try {
    const v = localStorage.getItem(AUTO_KEY)
    return v === null ? true : v === '1'
  } catch {
    return true
  }
}

export function writeAutoUpdate(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只影响本次会话 */
  }
}

export interface UpdateCheckResult {
  status: 'latest' | 'new' | 'failed'
  /** 远端最新正式版版本号（不含 v 前缀） */
  latest?: string
  /** Release 页面地址 */
  releaseUrl?: string
  /** Release 里的 APK 直链（没有 APK 资产时为空） */
  apkUrl?: string
  /** 失败原因（面向用户的一句话） */
  message?: string
}

/** 语义化版本比较：a > b 返回 1，a < b 返回 -1，相等返回 0（只比数字段） */
export function compareVersion(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

/** 向 GitHub 查最新正式版；网络异常统一归为 failed，不抛错 */
export async function checkForUpdate(current: string = APP_VERSION): Promise<UpdateCheckResult> {
  try {
    const res = await fetch(LATEST_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    })
    if (!res.ok) return { status: 'failed', message: `查询失败（HTTP ${res.status}）` }
    const data: any = await res.json()
    const latest = String(data?.tag_name || '').replace(/^v/i, '')
    if (!latest) return { status: 'failed', message: '未获取到最新版本号' }
    const assets: any[] = Array.isArray(data?.assets) ? data.assets : []
    const apk = assets.find((a) => typeof a?.name === 'string' && a.name.endsWith('.apk'))
    const releaseUrl = typeof data?.html_url === 'string' ? data.html_url : REPO_URL
    if (compareVersion(latest, current) > 0) {
      return { status: 'new', latest, releaseUrl, apkUrl: apk?.browser_download_url }
    }
    return { status: 'latest', latest, releaseUrl, apkUrl: apk?.browser_download_url }
  } catch (e: any) {
    return { status: 'failed', message: e?.message || '网络异常' }
  }
}
