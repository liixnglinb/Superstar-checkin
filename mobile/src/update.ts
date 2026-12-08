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

// —— 下载线路实测：GitHub 直连 vs 国内镜像，谁快用谁 ——
// 镜像只是在完整 GitHub 下载地址前加一段前缀（与桌面端 electron/main.js 的候选保持一致）。
const MIRRORS: { label: string; prefix: string }[] = [
  { label: '镜像 gh-proxy', prefix: 'https://gh-proxy.com/' },
  { label: '镜像 ghfast', prefix: 'https://ghfast.top/' },
]

/** 测速取样字节数：够算出稳定吞吐，又不至于为测速白下几 MB 流量 */
const SPEED_CHUNK = 512 * 1024
const SPEED_TIMEOUT = 7000

export interface UpdateSource {
  label: string
  url: string
}

export interface SourceProbe extends UpdateSource {
  ok: boolean
  /** 实测吞吐（字节/秒）；失败为 0 */
  bps: number
  /** 失败原因（面向用户的一句话） */
  reason?: string
  /** true = 只测到「首包时间」，不是真实吞吐（跨域读不到响应体时的降级） */
  weak?: boolean
}

/** 候选线路：直连排第一，镜像在后（实测后按吞吐重排） */
export function buildSources(assetUrl: string): UpdateSource[] {
  const url = String(assetUrl || '').trim()
  if (!url) return []
  return [{ label: 'GitHub 直连', url }, ...MIRRORS.map((m) => ({ label: m.label, url: m.prefix + url }))]
}

/** 吞吐 → 人读的字符串 */
export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return '—'
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`
}

/** 选出最快线路：可用优先，真实吞吐优先于弱信号，再按吞吐降序 */
export function pickFastest(probes: SourceProbe[]): SourceProbe | null {
  const ok = (probes || []).filter((p) => p && p.ok && p.bps > 0)
  if (!ok.length) return null
  ok.sort((a, b) => {
    if (!!a.weak !== !!b.weak) return a.weak ? 1 : -1
    return b.bps - a.bps
  })
  return ok[0]
}

/** 原生 HTTP（CapacitorHttp 插件）：绕过 WebView 跨域限制，能真正读到字节数 */
async function probeNative(url: string, chunk: number, timeoutMs: number): Promise<{ bytes: number; elapsed: number } | null> {
  const cap = (window as any).Capacitor?.Plugins?.CapacitorHttp
  if (!cap || typeof cap.request !== 'function') return null
  const started = Date.now()
  try {
    // 插件自身可能不认超时参数：外面再套一层，保证测速不会把弹窗卡住
    const res = await Promise.race([
      cap.request({
        url,
        method: 'GET',
        headers: { Range: `bytes=0-${chunk - 1}` },
        responseType: 'arraybuffer',
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ])
    if (!res) return null
    const status = Number((res as any)?.status || 0)
    if (status < 200 || status >= 400) return null
    // arraybuffer 响应体是 base64 字符串
    const data = (res as any)?.data
    const bytes = typeof data === 'string' ? Math.floor((data.length * 3) / 4) : 0
    if (!bytes) return null
    return { bytes: Math.min(bytes, chunk), elapsed: Date.now() - started }
  } catch {
    return null
  }
}

/** fetch 路径：能读流就按真实吞吐算；被跨域挡住就退化成「首包时间」 */
async function probeFetch(url: string, chunk: number, timeoutMs: number): Promise<{ bytes: number; elapsed: number; weak: boolean } | null> {
  const started = Date.now()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=0-${chunk - 1}` },
      cache: 'no-store',
      signal: ctl.signal,
    })
    if (!res.ok && res.status !== 206) return null
    let bytes = 0
    if (res.body) {
      const reader = res.body.getReader()
      while (bytes < chunk) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value?.length || 0
      }
      try {
        await reader.cancel()
      } catch {
        /* 已中断 */
      }
    } else {
      const buf = await res.arrayBuffer()
      bytes = Math.min(buf.byteLength, chunk)
    }
    if (!bytes) return null
    return { bytes, elapsed: Date.now() - started, weak: false }
  } catch {
    // 跨域被挡：只测首包时间（拿不到响应体），标记为弱信号
    try {
      const ctl2 = new AbortController()
      const t2 = setTimeout(() => ctl2.abort(), timeoutMs)
      const started2 = Date.now()
      await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctl2.signal })
      clearTimeout(t2)
      const elapsed = Date.now() - started2
      // 用「1 秒内拿到首包」折算成一个可比较的伪吞吐，只用于同批排序
      return { bytes: chunk, elapsed: Math.max(1, elapsed), weak: true }
    } catch {
      return null
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 实测单条线路 */
export async function probeSource(src: UpdateSource, opts?: { chunk?: number; timeoutMs?: number }): Promise<SourceProbe> {
  const chunk = opts?.chunk ?? SPEED_CHUNK
  const timeoutMs = opts?.timeoutMs ?? SPEED_TIMEOUT
  const native = await probeNative(src.url, chunk, timeoutMs)
  const r = native ? { ...native, weak: false } : await probeFetch(src.url, chunk, timeoutMs)
  if (!r) return { ...src, ok: false, bps: 0, reason: '不可达或超时' }
  const secs = Math.max(0.08, r.elapsed / 1000)
  return { ...src, ok: true, bps: r.bytes / secs, weak: r.weak }
}

/** 并行实测全部候选线路，按「可用 → 吞吐」排序返回（调用方取第一个即可） */
export async function rankSources(assetUrl: string, opts?: { chunk?: number; timeoutMs?: number }): Promise<SourceProbe[]> {
  const sources = buildSources(assetUrl)
  if (!sources.length) return []
  const probes = await Promise.all(sources.map((s) => probeSource(s, opts)))
  const ok = probes.filter((p) => p.ok).sort((a, b) => (!!a.weak !== !!b.weak ? (a.weak ? 1 : -1) : b.bps - a.bps))
  const bad = probes.filter((p) => !p.ok)
  return [...ok, ...bad]
}

