/**
 * querystring 最小替代（移动端）：login.ts 只用 stringify 做
 * application/x-www-form-urlencoded 登录体。
 */

export function stringify(obj: Record<string, any>): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue
    qs.append(k, String(v))
  }
  return qs.toString()
}

export function parse(str: string): Record<string, string> {
  const out: Record<string, string> = {}
  new URLSearchParams(str).forEach((v, k) => {
    out[k] = v
  })
  return out
}

export function escape(s: string): string {
  return encodeURIComponent(s)
}

export function unescape(s: string): string {
  return decodeURIComponent(s)
}

export default { stringify, parse, escape, unescape }
