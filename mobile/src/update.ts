/**
 * 移动端更新检查（设置页「更新」分组）。
 *
 * 只做一件事：拿 GitHub Releases 的 latest 正式版与本机 APP_VERSION 比对，
 * 有新版就把下载地址交给界面（跳转浏览器下载，不做应用内静默安装）。
 * 更新渠道只有「正式版」，因此只读 latest（预发布不会出现在这里）。
 */
import { APP_VERSION } from './version'

const REPO = 'liixnglinb/Superstar-checkin'
/** 发版时额外上传的固定名安卓包（与带版本号的包内容相同） */
const FIXED_APK_NAME = 'SuperstarCheckin-stable-android.apk'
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
  /** Release 说明原文（Markdown，可能只有 Changelog 链接） */
  body?: string
  /** 失败原因（面向用户的一句话） */
  message?: string
}

/** Release body（Markdown）→ 纯文本：去掉标题井号、链接语法、代码块、HTML 注释等 */
export function releaseNotesToText(body: any): string {
  const raw = String(body || '')
  if (!raw.trim()) return ''
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 更新内容：优先用 Release 说明；说明里只有 Changelog 链接时，
 * 退而取「当前版本 → 最新版本」之间的提交标题（最多 6 条）。
 */
export async function fetchUpdateNotes(current: string, latest: string, body?: string): Promise<string> {
  const fromBody = releaseNotesToText(body)
    .replace(/^\s*(?:\*\*)?Full Changelog(?:\*\*)?:.*$/gim, '')
    .trim()
  if (fromBody.length > 12) return fromBody
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/compare/v${current}...v${latest}`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    })
    if (!res.ok) return fromBody
    const data: any = await res.json()
    const commits: any[] = Array.isArray(data?.commits) ? data.commits : []
    const lines = commits
      .map((c) => String(c?.commit?.message || '').split('\n')[0].trim())
      .filter((m) => m && !/^merge\b/i.test(m))
      .slice(-6)
    if (lines.length) return lines.map((m) => `· ${m}`).join('\n')
  } catch {
    /* 拿不到就只显示版本信息 */
  }
  return fromBody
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

// —— 更新内容条目（按条展示，每条带一个标签）——
// 解析规则统一用 src/utils/release-notes.ts（安卓与 iOS 共用同一份）
import { parseNoteItems, type NoteItem, type NoteTag } from '../../src/utils/release-notes'
export { parseNoteItems }
export type { NoteItem, NoteTag }

export interface ReleaseNote {
  version: string
  url: string
  items: NoteItem[]
}

// 更新内容按版本缓存：更新弹窗里拉过一次，装完新版再进来直接用，不再联网
const NOTES_KEY = 'voyra-release-notes'

export function readNotesCache(): Record<string, NoteItem[]> {
  try {
    const raw = localStorage.getItem(NOTES_KEY)
    const obj = raw ? JSON.parse(raw) : {}
    return obj && typeof obj === 'object' ? obj : {}
  } catch {
    return {}
  }
}

function saveNotesCache(version: string, items: NoteItem[]): void {
  try {
    const all = readNotesCache()
    all[version] = items
    // 只留最近 12 个版本，别让缓存无限长
    const keep = Object.keys(all)
      .sort((a, b) => compareVersion(b, a))
      .slice(0, 12)
    const next: Record<string, NoteItem[]> = {}
    for (const k of keep) next[k] = all[k]
    localStorage.setItem(NOTES_KEY, JSON.stringify(next))
  } catch {
    /* 存不了就只影响本次会话 */
  }
}

/**
 * 当前版本之后各正式版的更新条目（新的在前）。
 * 每个版本优先用缓存；没有就取 Release 说明，说明里只有 Changelog 链接时
 * 退而取「上一版 → 这一版」之间的提交标题（fetchUpdateNotes 已实现）。
 */
export async function fetchReleaseNotesSince(current: string, limit = 6): Promise<ReleaseNote[]> {
  const cache = readNotesCache()
  let raw: any[] = []
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    })
    if (res.ok) {
      const j: any = await res.json()
      if (Array.isArray(j)) raw = j
    }
  } catch {
    /* 离线：只用缓存 */
  }
  const releases = raw
    .filter((r) => !r?.draft && !r?.prerelease)
    .map((r) => ({
      version: String(r?.tag_name || '').replace(/^v/i, ''),
      url: typeof r?.html_url === 'string' ? r.html_url : `${REPO_URL}/releases`,
      body: typeof r?.body === 'string' ? r.body : '',
    }))
    .filter((r) => !!r.version && compareVersion(r.version, current) > 0)
    .sort((a, b) => compareVersion(b.version, a.version))
    .slice(0, limit)

  if (!releases.length) {
    // 拉不到列表（离线 / 接口被限流）：缓存里比当前新的版本照样能用
    return Object.keys(cache)
      .filter((v) => compareVersion(v, current) > 0)
      .sort((a, b) => compareVersion(b, a))
      .slice(0, limit)
      .map((v) => ({ version: v, url: `${REPO_URL}/releases/tag/v${v}`, items: cache[v] || [] }))
      .filter((r) => r.items.length > 0)
  }

  const out: ReleaseNote[] = []
  for (let i = 0; i < releases.length; i++) {
    const r = releases[i]
    const hit = cache[r.version]
    if (hit && hit.length) {
      out.push({ version: r.version, url: r.url, items: hit })
      continue
    }
    const prev = i + 1 < releases.length ? releases[i + 1].version : current
    const text = await fetchUpdateNotes(prev, r.version, r.body)
    const items = parseNoteItems(text).slice(0, 8)
    if (items.length) saveNotesCache(r.version, items)
    out.push({ version: r.version, url: r.url, items })
  }
  return out.filter((r) => r.items.length > 0)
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
    const apks = assets.filter((a) => typeof a?.name === 'string' && a.name.endsWith('.apk'))
    // 固定名优先：发版时带版本号的包与固定名包内容相同，固定名的下载地址不随版本变
    const apk = apks.find((a) => a.name === FIXED_APK_NAME) || apks[0]
    const releaseUrl = typeof data?.html_url === 'string' ? data.html_url : REPO_URL
    const body = typeof data?.body === 'string' ? data.body : ''
    if (compareVersion(latest, current) > 0) {
      return { status: 'new', latest, releaseUrl, apkUrl: apk?.browser_download_url, body }
    }
    return { status: 'latest', latest, releaseUrl, apkUrl: apk?.browser_download_url, body }
  } catch (e: any) {
    return { status: 'failed', message: e?.message || '网络异常' }
  }
}

const VERSION_JSON_URL = `https://raw.githubusercontent.com/${REPO}/main/version.json`

/** 带超时的 JSON 拉取，避免分享弹窗长时间等待 */
async function fetchJsonWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 5000): Promise<any | null> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
  try {
    const res = await fetch(url, {
      headers,
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 拉取最新正式版安卓包直链（给右上角分享面板实时同步用）：
 * 优先查 GitHub Releases latest 拿带版本号的正式包直链；接口限流/失败时回退读仓库 version.json。
 */
export async function fetchLatestStableApk(): Promise<{ version: string; url: string } | null> {
  const data = await fetchJsonWithTimeout(LATEST_API, { Accept: 'application/vnd.github+json' })
  if (data) {
    const version = String(data?.tag_name || '').replace(/^v/i, '').trim()
    const assets: any[] = Array.isArray(data?.assets) ? data.assets : []
    const apks = assets.filter((a) => typeof a?.name === 'string' && a.name.endsWith('.apk'))
    const versioned = version
      ? apks.find((a) => a.name === `SuperstarCheckin-${version}-stable-android.apk`)
      : null
    const fixed = apks.find((a) => a.name === FIXED_APK_NAME)
    const picked = versioned || fixed || apks[0]
    const url = typeof picked?.browser_download_url === 'string' ? picked.browser_download_url.trim() : ''
    if (url) return { version, url }
  }
  const meta = await fetchJsonWithTimeout(VERSION_JSON_URL, {})
  if (meta && typeof meta === 'object') {
    const version = String(meta.versionName || '').replace(/^v/i, '').trim()
    const apkFile = typeof meta.apkFile === 'string' ? meta.apkFile.trim() : ''
    if (version && apkFile && apkFile.endsWith('.apk')) {
      return {
        version,
        url: `${REPO_URL}/releases/download/v${version}/${apkFile}`,
      }
    }
    const dl = typeof meta.downloadUrl === 'string' ? meta.downloadUrl.trim() : ''
    if (dl) return { version, url: dl }
  }
  return null
}

/**
 * 预览版（自带 Chromium 内核）的更新通道：只认带 -preview.N 的预发布和预览包，绝不下载正式版。
 * currentTag 形如 3.21.17-preview.1（打包时注入 window.__VOYRA_PREVIEW__）。
 */
export async function checkPreviewUpdate(currentTag: string): Promise<UpdateCheckResult> {
  const cur = /^v?([\d.]+)-preview\.(\d+)$/.exec(String(currentTag || '').trim())
  if (!cur) return { status: 'failed', message: '读不到预览版版本号' }
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    })
    if (!res.ok) return { status: 'failed', message: `查询失败（HTTP ${res.status}）` }
    const list: any[] = await res.json()
    // 取「基线版本最高、同基线里构建号最大」的那个预发布
    let best: { base: string; build: number; apk?: string; url: string; body: string } | null = null
    for (const r of Array.isArray(list) ? list : []) {
      if (!r?.prerelease) continue
      const m = /^v?([\d.]+)-preview\.(\d+)$/.exec(String(r?.tag_name || ''))
      if (!m) continue
      const base = m[1]
      const build = Number(m[2])
      const better =
        !best ||
        compareVersion(base, best.base) > 0 ||
        (compareVersion(base, best.base) === 0 && build > best.build)
      if (!better) continue
      const assets: any[] = Array.isArray(r?.assets) ? r.assets : []
      const apk = assets.find((a) => a?.name === `SuperstarCheckin-${base}-preview.${build}-openwebview.apk`)
      best = {
        base,
        build,
        apk: typeof apk?.browser_download_url === 'string' ? apk.browser_download_url : undefined,
        url: typeof r?.html_url === 'string' ? r.html_url : REPO_URL,
        body: typeof r?.body === 'string' ? r.body : '',
      }
    }
    if (!best) return { status: 'failed', message: '没有找到预览版' }
    const latest = `${best.base}-preview.${best.build}`
    const cmp = compareVersion(best.base, cur[1])
    const newer = cmp > 0 || (cmp === 0 && best.build > Number(cur[2]))
    return { status: newer ? 'new' : 'latest', latest, releaseUrl: best.url, apkUrl: best.apk, body: best.body }
  } catch (e: any) {
    return { status: 'failed', message: e?.message || '网络异常' }
  }
}

// —— 下载线路实测：GitHub 直连 vs 国内镜像，谁快用谁 ——
// 镜像只是在完整 GitHub 下载地址前加一段前缀。
// 2026-12-15：去掉 ghfast.top —— 手机浏览器会把它标成危险网站，测速时弹风险提示。
const MIRRORS: { label: string; prefix: string }[] = [
  { label: '镜像 gh-proxy', prefix: 'https://gh-proxy.com/' },
]

/** 测速取样字节数：够算出稳定吞吐，又不至于为测速白下几 MB 流量 */
const SPEED_CHUNK = 192 * 1024
/** 单条线路的测速超时（毫秒）。各线路并行测，所以整体测速时长上限就是它 */
export const SPEED_TIMEOUT = 3200
/** 已经有一条可用线路时，最多再等这么久就收工（不等慢线路把弹窗拖住） */
const EARLY_FINISH_MS = 1500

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
    const ctl2 = new AbortController()
    const t2 = setTimeout(() => ctl2.abort(), timeoutMs)
    try {
      const started2 = Date.now()
      await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctl2.signal })
      try {
        ctl2.abort()
      } catch {
        /* ignore */
      }
      const elapsed = Date.now() - started2
      // 用「1 秒内拿到首包」折算成一个可比较的伪吞吐，只用于同批排序
      return { bytes: chunk, elapsed: Math.max(1, elapsed), weak: true }
    } catch {
      return null
    } finally {
      clearTimeout(t2)
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 实测单条线路 */
export async function probeSource(src: UpdateSource, opts?: { chunk?: number; timeoutMs?: number }): Promise<SourceProbe> {
  const chunk = opts?.chunk ?? SPEED_CHUNK
  const timeoutMs = opts?.timeoutMs ?? SPEED_TIMEOUT
  const hasNative = typeof (window as any)?.Capacitor?.Plugins?.CapacitorHttp?.request === 'function'
  const r = hasNative
    ? await probeNative(src.url, chunk, timeoutMs).then((n) => (n ? { ...n, weak: false } : null))
    : await probeFetch(src.url, chunk, timeoutMs)
  if (!r) return { ...src, ok: false, bps: 0, reason: '不可达或超时' }
  const secs = Math.max(0.08, r.elapsed / 1000)
  return { ...src, ok: true, bps: r.bytes / secs, weak: r.weak }
}

/** 并行实测全部候选线路，按「可用 → 吞吐」排序返回（调用方取第一个即可） */
export async function rankSources(assetUrl: string, opts?: { chunk?: number; timeoutMs?: number }): Promise<SourceProbe[]> {
  const sources = buildSources(assetUrl)
  if (!sources.length) return []
  // 并行测；只要已经有一条可用线路，过 EARLY_FINISH_MS 就收工——
  // 慢线路让它自己慢慢跑完（结果丢弃），不让它把「正在测速」拖成好几秒。
  const settled: SourceProbe[] = []
  await new Promise<void>((resolve) => {
    let left = sources.length
    let finished = false
    const finish = (): void => {
      if (finished) return
      finished = true
      resolve()
    }
    const early = setTimeout(() => {
      if (settled.some((p) => p.ok && p.bps > 0)) finish()
    }, EARLY_FINISH_MS)
    sources.forEach((s) => {
      void probeSource(s, opts).then((r) => {
        settled.push(r)
        left -= 1
        if (left === 0) {
          clearTimeout(early)
          finish()
        }
      })
    })
  })
  const probes = settled
  const ok = probes.filter((p) => p.ok).sort((a, b) => (!!a.weak !== !!b.weak ? (a.weak ? 1 : -1) : b.bps - a.bps))
  const bad = probes.filter((p) => !p.ok)
  return [...ok, ...bad]
}

// —— 应用内下载 + 安装（原生 AppUpdater 插件）——
// WebView 里既不能写文件也不能发起安装 Intent，所以这两步必须走原生插件；
// 插件缺失（浏览器预览 / 旧包）时上层回退到「系统浏览器下载」。

export interface InAppDownload {
  id: number
  path: string
}

export interface DownloadProgress {
  status: 'pending' | 'running' | 'paused' | 'success' | 'failed'
  downloaded: number
  total: number
  reason?: number
}

function updaterPlugin(): any {
  return (window as any).Capacitor?.Plugins?.AppUpdater
}

/** 当前包是否具备应用内更新能力 */
export function hasInAppUpdater(): boolean {
  const p = updaterPlugin()
  return !!(p && typeof p.download === 'function' && typeof p.progress === 'function' && typeof p.install === 'function')
}

/** 交给系统下载器后台下载（带通知栏进度），返回下载 id 与落盘路径 */
export async function startInAppDownload(url: string, fileName: string): Promise<InAppDownload> {
  const r = await updaterPlugin().download({ url, fileName })
  return { id: Number(r?.id), path: String(r?.path || '') }
}

export async function getDownloadProgress(id: number): Promise<DownloadProgress> {
  const r = await updaterPlugin().progress({ id })
  return {
    status: (r?.status || 'failed') as DownloadProgress['status'],
    downloaded: Number(r?.downloaded || 0),
    total: Number(r?.total || 0),
    reason: r?.reason == null ? undefined : Number(r.reason),
  }
}

/** 拉起系统安装器；Android 8+ 没给「安装未知应用」权限时 needPermission=true */
export async function installDownloaded(path: string, id?: number): Promise<{ needPermission: boolean }> {
  const payload: any = { path }
  if (id != null) payload.id = id
  const r = await updaterPlugin().install(payload)
  return { needPermission: !!r?.needPermission }
}

/** 打开「安装未知应用」授权页 */
export async function openInstallPermissionSettings(): Promise<void> {
  const p = updaterPlugin()
  if (p && typeof p.openInstallSettings === 'function') await p.openInstallSettings()
}

/** 从下载地址取 APK 文件名（去掉查询串；取不到就给固定名） */
export function fileNameFromUrl(url: string): string {
  try {
    const clean = String(url || '').split('?')[0].split('#')[0]
    const name = decodeURIComponent(clean.substring(clean.lastIndexOf('/') + 1))
    if (name && /\.apk$/i.test(name)) return name
  } catch {
    /* 非法地址：走兜底名 */
  }
  return 'SuperstarCheckin-update.apk'
}

/** 字节数 → 人读字符串 */
export function formatBytes(n: number): string {
  if (!n || n <= 0) return '0 B'
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

