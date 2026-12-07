#!/usr/bin/env node
/**
 * 打包移动端 Web 产物（www/）：引擎 bundle + UI。
 *
 * 关键：用 esbuild alias 把引擎的 Node 专属依赖换成 mobile/src/shims/ 里的
 * 浏览器实现，src/ 本身一个字不用改。详见 mobile/ENGINE-AUDIT.md。
 */
import * as esbuild from 'esbuild'
import * as fs from 'node:fs'
import * as crypto from 'node:crypto'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { parseEnv } from 'node:util'
import { getAliases } from './aliases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(root, '..')

const outdir = path.join(root, 'www')
const envFile = path.join(root, '.env')
const localEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf-8')) : {}
const aiDefaults = {}
for (const name of ['AI_PROVIDER', 'AI_OPENAI_BASE_URL', 'AI_OPENAI_MODEL', 'AI_GEMINI_BASE_URL', 'AI_GEMINI_MODEL']) {
  const value = process.env[name] ?? localEnv[name]
  if (value) aiDefaults[name] = value
}
fs.mkdirSync(outdir, { recursive: true })

// 并发防呆：node --test 并行跑多个测试文件时，mobile-web-boot /
// mobile-beta3-polish / mobile-beta4-boot 三个文件会同时 spawn 本脚本，
// 同时写同一份 www/app.js + build-meta.json；读到一半的产物会让 appJsHash
// 断言挂掉，Windows 上还可能因文件锁定直接写失败（本地 30 次循环复现 2 次）。
// 拿一个目录锁把并发的构建串行化（mkdir 是原子的）。
const lockDir = path.join(root, 'www.lock')
function releaseLock() {
  try {
    fs.rmSync(lockDir, { recursive: true, force: true })
  } catch {}
}
function acquireLock() {
  const started = Date.now()
  for (;;) {
    try {
      fs.mkdirSync(lockDir)
      fs.writeFileSync(path.join(lockDir, 'owner.txt'), `${process.pid} ${new Date().toISOString()}\n`)
      process.on('exit', releaseLock)
      return
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      // 旧锁超过 120 秒没释放，认为是上次崩掉残留的，拆掉重拿
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > 120000) {
          fs.rmSync(lockDir, { recursive: true, force: true })
          continue
        }
      } catch {}
      if (Date.now() - started > 180000) throw new Error('build-web 等 www 锁超时（超过 180 秒未拿到）')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}
acquireLock()

// index.html / 样式拷贝进 www/
for (const f of ['index.html', 'styles.css', 'theme-init.js']) {
  fs.copyFileSync(path.join(root, 'src', f), path.join(outdir, f))
}
// 桌面图标作启动占位（原生启动图由 cap add 生成的平台工程管理）
const iconSrc = path.join(repoRoot, 'assets', 'app-icon.png')
if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, path.join(outdir, 'icon.png'))

const result = await esbuild.build({
  entryPoints: [path.join(root, 'src', 'app.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2020',
  format: 'iife',
  outfile: path.join(outdir, 'app.js'),
  sourcemap: false,
  jsx: 'automatic',
  loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  minify: false,
  logLevel: 'silent',
  metafile: true,
  alias: getAliases(root),
  // 浏览器没有全局 process：裸引用 process 的 Node 兼容包（如 util）
  // 会在模块顶层崩掉，见 shims/process-inject.ts
  inject: [path.join(root, 'src', 'shims', 'process-inject.ts')],
  define: {
    __WORKSPACE_AI_DEFAULTS__: JSON.stringify(aiDefaults),
    __dirname: '"/app-data"',
    'process.env.NODE_ENV': '"production"',
  },
})

// Preserve the existing vendored SDK without changing its code. Its two
// precedence warnings are upstream; report every other warning normally.
const knownVendorWarning = warning =>
  warning.id === 'suspicious-boolean-not' &&
  /(?:^|[\\/])Easemob-chat-3\.6\.3\.js$/.test(warning.location?.file ?? '')
const warnings = result.warnings.filter(warning => !knownVendorWarning(warning))
for (const warning of await esbuild.formatMessages(warnings, { kind: 'warning' })) console.warn(warning)

const tailwind = spawnSync(process.execPath, [
  path.join(root, 'node_modules/@tailwindcss/cli/dist/index.mjs'),
  '-i', path.join(root, 'src/chat/tailwind.css'), '-o', path.join(outdir, 'chat-utilities.css'), '--minify',
], { cwd: root, stdio: 'inherit' })
if (tailwind.status !== 0) throw tailwind.error ?? new Error('Tailwind 构建失败')

const meta = result.metafile
const bytes = Object.values(meta.outputs).reduce((n, o) => n + o.bytes, 0)
console.log(`[mobile] bundle: ${(bytes / 1024).toFixed(0)} KiB -> ${path.join('www', 'app.js')}`)

// 自检：bundle 里不能残留 Node 原生 require / 未解析的内置模块引用
const js = fs.readFileSync(path.join(outdir, 'app.js'), 'utf-8')
const banned = ['require("fs")', "require('fs')", 'require("child_process")', 'require("sharp")']
for (const b of banned) {
  if (js.includes(b)) throw new Error(`bundle 残留 Node 引用: ${b}`)
}
console.log('[mobile] bundle 自检通过（无残留 Node 内置引用）')

// D5 防呆：www 三件套必须齐全（缺一个就是半成品包，绝不能进 CI 打包）
for (const f of ['index.html', 'styles.css', 'app.js']) {
  const p = path.join(outdir, f)
  if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
    throw new Error(`www 缺失或为空: ${f}`)
  }
}

// D5 可观测性：写构建信息（「我的」页版本水印读它）。
// 版本唯一来源是 mobile/src/version.ts 的 APP_VERSION；app.js 哈希取
// 打包后产物的 sha256 前 8 位，装机后在「我的」页能对上号。
const versionSrc = fs.readFileSync(path.join(root, 'src', 'version.ts'), 'utf-8')
const versionMatch = versionSrc.match(/APP_VERSION\s*=\s*'([^']+)'/)
if (!versionMatch) throw new Error('version.ts 里找不到 APP_VERSION')
const appJsHash = crypto.createHash('sha256').update(js).digest('hex').slice(0, 8)
const buildMeta = {
  version: versionMatch[1],
  builtAt: new Date().toISOString(),
  appJsHash,
  bundleBytes: Buffer.byteLength(js),
}
fs.writeFileSync(path.join(outdir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n')
console.log(`[mobile] build-meta: ${buildMeta.version} builtAt=${buildMeta.builtAt} appJsHash=${appJsHash}`)
releaseLock()
