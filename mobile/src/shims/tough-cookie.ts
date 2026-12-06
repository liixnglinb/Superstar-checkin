/**
 * tough-cookie 最小替代（移动端）：内存 CookieJar。
 *
 * 引擎只用到：new CookieJar()、jar.toJSON().cookies（login.ts 取 UID/fid）、
 * jar.getCookieStringSync(url)（checkin-engine 取登录态 Cookie 串）。
 * 域名/路径匹配 + expires 按 tough-cookie 的常用语义实现；不支持 Public Suffix、
 * secure/httpOnly 校验——签到请求都走 https 且只与 chaoxing 域名交互，影响可忽略。
 */

export interface StoredCookie {
  key: string
  value: string
  domain: string
  path: string
  expires?: number
  secure?: boolean
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname || '/'
  } catch {
    return '/'
  }
}

/** 拆分可能被逗号拼在一起的多条 Set-Cookie（按 `name=` 开头切分） */
function splitSetCookie(value: string): string[] {
  if (!value.includes(',')) return [value]
  const parts = value.split(/,\s*(?=[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/)
  return parts.filter(Boolean)
}

export class CookieJar {
  private cookies: StoredCookie[] = []

  constructor(_store?: unknown, _options?: unknown) {}

  /** 从响应头存入 Cookie（axios shim 在每次请求后调用） */
  storeFromHeaders(headers: Record<string, unknown>, url: string): void {
    if (!headers) return
    let raw: string[] = []
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() !== 'set-cookie') continue
      const v: any = (headers as any)[k]
      if (Array.isArray(v)) raw = raw.concat(v.map(String))
      else if (typeof v === 'string') raw = raw.concat(splitSetCookie(v))
    }
    for (const line of raw) this.storeOne(line, url)
  }

  storeOne(setCookieLine: string, url: string): void {
    const segments = setCookieLine.split(';').map((s) => s.trim()).filter(Boolean)
    if (!segments.length) return
    const eq = segments[0].indexOf('=')
    if (eq <= 0) return
    const key = segments[0].slice(0, eq).trim()
    const value = segments[0].slice(eq + 1).trim()
    const host = hostOf(url)
    let domain = host
    let cpath = '/'
    let expires: number | undefined
    let secure = false
    for (const seg of segments.slice(1)) {
      const [k, ...rest] = seg.split('=')
      const lk = k.trim().toLowerCase()
      const v = rest.join('=').trim()
      if (lk === 'domain' && v) domain = v.replace(/^\./, '').toLowerCase()
      else if (lk === 'path' && v) cpath = v
      else if (lk === 'expires' && v) {
        const t = Date.parse(v)
        if (!Number.isNaN(t)) expires = t
      } else if (lk === 'max-age' && v) {
        const s = Number(v)
        if (!Number.isNaN(s)) expires = Date.now() + s * 1000
      } else if (lk === 'secure') secure = true
    }
    if (expires !== undefined && expires <= Date.now()) {
      this.cookies = this.cookies.filter(
        (c) => !(c.key === key && c.domain === domain && c.path === cpath),
      )
      return
    }
    const idx = this.cookies.findIndex(
      (c) => c.key === key && c.domain === domain && c.path === cpath,
    )
    const rec: StoredCookie = { key, value, domain, path: cpath, expires, secure }
    if (idx >= 0) this.cookies[idx] = rec
    else this.cookies.push(rec)
  }

  /** 发请求时拼 Cookie 头 */
  getCookieString(url: string): string {
    const host = hostOf(url)
    const reqPath = pathOf(url)
    const now = Date.now()
    const matched = this.cookies.filter((c) => {
      if (c.expires !== undefined && c.expires <= now) return false
      const domainOk = host === c.domain || host.endsWith(`.${c.domain}`)
      const pathOk = reqPath.startsWith(c.path)
      return domainOk && pathOk
    })
    return matched.map((c) => `${c.key}=${c.value}`).join('; ')
  }

  getCookieStringSync(url: string): string {
    return this.getCookieString(url)
  }

  setCookieSync(cookieStr: string, url: string): void {
    this.storeOne(cookieStr, url)
  }

  /** login.ts 靠它取 UID / fid：{ cookies: [{ key, value, ... }] } */
  toJSON(): { cookies: StoredCookie[] } {
    return { cookies: this.cookies.map((c) => ({ ...c })) }
  }
}

export default CookieJar
