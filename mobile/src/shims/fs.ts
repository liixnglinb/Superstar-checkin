/**
 * fs 最小替代（移动端）：内存镜像文件系统，提供同步 API。
 *
 * 引擎（storage / config / sign-state / timetable / common-locations /
 * signin-window / location / utils/fs）全是同步 fs 调用，WebView 里没有 fs，
 * 但这些模块的读写量都很小（JSON/YAML 配置与状态），所以用内存 Map 镜像：
 * - 启动时 mobile-fs.ts 从 Preferences 一次性把快照读进来（__setInitialFiles）；
 * - 每次写操作后通知 mobile-fs.ts 防抖回存（__onWrite）。
 * 路径统一归一化为 / 开头的 posix 绝对路径；引擎传进来的相对路径
 * （如 './data'、'config.yaml'）都挂到 /app-data 下。
 */
import { Buffer } from 'buffer'

const files = new Map<string, Buffer>()
const dirs = new Set<string>(['/', '/app-data'])
let onWrite: (() => void) | null = null

export function __setInitialFiles(snapshot: Record<string, string>): void {
  files.clear()
  for (const [p, b64] of Object.entries(snapshot)) {
    files.set(norm(p), Buffer.from(b64, 'base64'))
  }
}

export function __snapshotFiles(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [p, buf] of files) out[p] = buf.toString('base64')
  return out
}

export function __onWrite(cb: () => void): void {
  onWrite = cb
}

function touch(): void {
  if (onWrite) onWrite()
}

export function norm(p: string): string {
  let s = String(p || '').replace(/\\/g, '/')
  // 相对路径挂到 /app-data 下（引擎默认 dataDir './data'、config 'config.yaml'）
  if (!s.startsWith('/')) s = '/app-data/' + s.replace(/^\.\//, '')
  const parts: string[] = []
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return '/' + parts.join('/')
}

function parentDir(p: string): string {
  const n = norm(p)
  const i = n.lastIndexOf('/')
  return i <= 0 ? '/' : n.slice(0, i)
}

function ensureParent(p: string): void {
  const d = parentDir(p)
  const chain: string[] = []
  let cur = d
  while (cur !== '/' && !dirs.has(cur)) {
    chain.push(cur)
    cur = parentDir(cur)
  }
  for (const c of chain.reverse()) dirs.add(c)
  dirs.add(d)
}

export function existsSync(p: string): boolean {
  const n = norm(p)
  return files.has(n) || dirs.has(n)
}

export function readFileSync(p: string, encoding?: string): any {
  const n = norm(p)
  const buf = files.get(n)
  if (!buf) {
    const err: any = new Error(`ENOENT: no such file or directory, open '${p}'`)
    err.code = 'ENOENT'
    throw err
  }
  if (encoding) return buf.toString(encoding as BufferEncoding)
  return Buffer.from(buf)
}

export function writeFileSync(p: string, data: string | Buffer | Uint8Array): void {
  const n = norm(p)
  ensureParent(n)
  files.set(
    n,
    typeof data === 'string' ? Buffer.from(data, 'utf-8') : Buffer.from(data as any),
  )
  touch()
}

export function mkdirSync(p: string, _options?: any): void {
  const n = norm(p)
  const chain: string[] = []
  let cur = n
  while (cur !== '/' && !dirs.has(cur)) {
    chain.push(cur)
    cur = parentDir(cur)
  }
  for (const c of chain.reverse()) dirs.add(c)
  dirs.add(n)
}

export function copyFileSync(src: string, dest: string): void {
  const buf = files.get(norm(src))
  if (!buf) throw new Error(`ENOENT: no such file, copy '${src}'`)
  writeFileSync(dest, Buffer.from(buf))
}

export function renameSync(oldPath: string, newPath: string): void {
  const o = norm(oldPath)
  const buf = files.get(o)
  if (!buf) throw new Error(`ENOENT: no such file, rename '${oldPath}'`)
  files.delete(o)
  writeFileSync(newPath, buf)
}

export function unlinkSync(p: string): void {
  const n = norm(p)
  if (!files.delete(n)) {
    const err: any = new Error(`ENOENT: no such file, unlink '${p}'`)
    err.code = 'ENOENT'
    throw err
  }
  touch()
}

/** checkin-handler.ts 清理旧截图目录用；recursive 时删整个前缀 */
export function rmSync(p: string, options?: { recursive?: boolean; force?: boolean }): void {
  const n = norm(p)
  if (options?.recursive) {
    for (const f of [...files.keys()]) {
      if (f === n || f.startsWith(n + '/')) files.delete(f)
    }
    for (const d of [...dirs]) {
      if (d === n || d.startsWith(n + '/')) dirs.delete(d)
    }
    touch()
    return
  }
  if (files.delete(n)) {
    touch()
    return
  }
  if (dirs.delete(n)) {
    touch()
    return
  }
  if (!options?.force) {
    const err: any = new Error(`ENOENT: no such file or directory, rm '${p}'`)
    err.code = 'ENOENT'
    throw err
  }
}

export function statSync(p: string): any {
  const n = norm(p)
  if (dirs.has(n)) {
    return {
      size: 0,
      isDirectory: () => true,
      isFile: () => false,
      mtimeMs: Date.now(),
    }
  }
  const buf = files.get(n)
  if (!buf) {
    const err: any = new Error(`ENOENT: no such file or directory, stat '${p}'`)
    err.code = 'ENOENT'
    throw err
  }
  return {
    size: buf.length,
    isDirectory: () => false,
    isFile: () => true,
    mtimeMs: Date.now(),
  }
}

export function readdirSync(p: string): string[] {
  const n = norm(p)
  const prefix = n === '/' ? '/' : n + '/'
  const out = new Set<string>()
  for (const f of files.keys()) {
    if (f.startsWith(prefix)) {
      const rest = f.slice(prefix.length)
      if (rest && !rest.includes('/')) out.add(rest)
    }
  }
  for (const d of dirs) {
    if (d.startsWith(prefix)) {
      const rest = d.slice(prefix.length)
      if (rest && !rest.includes('/')) out.add(rest)
    }
  }
  return [...out]
}

/** logger.configure(logFile) 用；移动端不配 logFile，这里只是兜底不断链 */
export function createWriteStream(p: string, _options?: any): any {
  const chunks: Buffer[] = []
  const stream: any = {
    write: (chunk: any) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    },
    end: () => {
      writeFileSync(p, Buffer.concat(chunks))
    },
    on: () => stream,
    once: () => stream,
    close: () => {},
  }
  return stream
}

export default {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  renameSync,
  unlinkSync,
  rmSync,
  statSync,
  readdirSync,
  createWriteStream,
}
