/**
 * esbuild alias 共享定义：把引擎的 Node 专属依赖换成 mobile/src/shims/ 的
 * 浏览器实现（build-web.mjs 与 smoke-test.mjs 共用）。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

export function getAliases(mobileRoot) {
  const shims = path.join(mobileRoot, 'src', 'shims')
  const need = (pkg, entry) => {
    const p = path.join(mobileRoot, 'node_modules', pkg, entry)
    if (!fs.existsSync(p)) {
      throw new Error(`缺少依赖 ${pkg}，请先在 mobile/ 执行 npm install（期望 ${p}）`)
    }
    return p
  }
  const bufferEntry = need('buffer', 'index.js')
  const utilEntry = need('util', 'util.js')
  const streamEntry = need('stream-browserify', 'index.js')
  const zlibEntry = need('browserify-zlib', 'lib/index.js')
  const eventsEntry = need('events', 'events.js')
  const assertEntry = need('assert', 'build/assert.js')

  return {
    // —— HTTP：axios 走原生 CapacitorHttp（绕 CORS）——
    axios: path.join(shims, 'axios.ts'),
    'axios-cookiejar-support': path.join(shims, 'axios-cookiejar-support.ts'),
    'tough-cookie': path.join(shims, 'tough-cookie.ts'),
    // —— Node 内置 ——
    fs: path.join(shims, 'fs.ts'),
    path: path.join(shims, 'path.ts'),
    'node:fs': path.join(shims, 'fs.ts'),
    'node:path': path.join(shims, 'path.ts'),
    'node:crypto': path.join(shims, 'crypto.ts'),
    crypto: path.join(shims, 'crypto.ts'),
    child_process: path.join(shims, 'child_process.ts'),
    'node:child_process': path.join(shims, 'child_process.ts'),
    querystring: path.join(shims, 'querystring.ts'),
    'node:querystring': path.join(shims, 'querystring.ts'),
    process: path.join(shims, 'process.ts'),
    'node:process': path.join(shims, 'process.ts'),
    jsdom: path.join(shims, 'jsdom.ts'),
    os: path.join(shims, 'os.ts'),
    'node:os': path.join(shims, 'os.ts'),
    tty: path.join(shims, 'tty.ts'),
    'node:tty': path.join(shims, 'tty.ts'),
    buffer: bufferEntry,
    // pngjs 依赖的 Node 内置模块 → 浏览器 polyfill
    util: utilEntry,
    'node:util': utilEntry,
    stream: streamEntry,
    'node:stream': streamEntry,
    zlib: zlibEntry,
    'node:zlib': zlibEntry,
    events: eventsEntry,
    'node:events': eventsEntry,
    assert: assertEntry,
    'node:assert': assertEntry,
  }
}
