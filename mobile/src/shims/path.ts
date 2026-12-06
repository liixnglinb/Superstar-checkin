/**
 * path 最小替代（移动端）：posix 子集。引擎只用到 join/dirname/basename/
 * extname/resolve/normalize；分隔符固定 '/'。
 */

function normalize(p: string): string {
  let s = String(p || '').replace(/\\/g, '/')
  const absolute = s.startsWith('/')
  const parts: string[] = []
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length) parts.pop()
    } else parts.push(seg)
  }
  const out = (absolute ? '/' : '') + parts.join('/')
  return out || (absolute ? '/' : '.')
}

export function join(...parts: string[]): string {
  return normalize(parts.filter((p) => p !== '').join('/'))
}

export function resolve(...parts: string[]): string {
  let out = ''
  for (const p of parts) {
    if (p.startsWith('/')) out = p
    else out = out ? out + '/' + p : p
  }
  if (!out.startsWith('/')) out = '/app-data/' + out
  return normalize(out)
}

export function dirname(p: string): string {
  const n = normalize(p)
  const i = n.lastIndexOf('/')
  if (i <= 0) return '/'
  return n.slice(0, i)
}

export function basename(p: string, ext?: string): string {
  const n = normalize(p)
  const i = n.lastIndexOf('/')
  let base = i >= 0 ? n.slice(i + 1) : n
  if (ext && base.endsWith(ext)) base = base.slice(0, base.length - ext.length)
  return base
}

export function extname(p: string): string {
  const base = basename(p)
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i) : ''
}

export function isAbsolute(p: string): boolean {
  return String(p || '').startsWith('/')
}

export const sep = '/'
export const delimiter = ':'

export default { join, resolve, dirname, basename, extname, normalize, isAbsolute, sep, delimiter }
