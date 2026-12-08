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
import { getAliases } from './aliases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(root, '..')

const outdir = path.join(root, 'www')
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

// 原子落盘：先写临时文件再 rename。
// 并发的测试进程会直接读 www/（不走 www.lock），copyFileSync / 逐字节写盘时
// 正好被读到就会拿到 0 字节或半截文件——Windows 上实测会让「产物里有没有」
// 这类断言整片失败（2026-12-07 全量测试复现 4 个）。rename 是原子的。
function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, data)
  // Windows 上即便持有 www.lock，并发测试进程仍可能正打开目标文件，
  // rename 会抛 EPERM / EBUSY / EACCES。短暂退避后重试（累计约 3 秒）。
  let lastErr
  for (let i = 0; i < 30; i++) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (e) {
      lastErr = e
      if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
  try {
    fs.rmSync(tmp, { force: true })
  } catch {}
  throw lastErr
}

// index.html / 样式拷贝进 www/
for (const f of ['index.html', 'styles.css', 'theme-init.js']) {
  writeAtomic(path.join(outdir, f), fs.readFileSync(path.join(root, 'src', f)))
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
  outfile: path.join(outdir, `app.js.tmp-${process.pid}`),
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
    __dirname: '"/app-data"',
    'process.env.NODE_ENV': '"production"',
    // 高德地图 key / 安全密钥：只在打包时从环境变量注入，仓库里不留明文。
    // 没配到就注入空串，界面自动回落到免 key 瓦片地图（见 mobile/src/amap.ts）。
    __AMAP_KEY__: JSON.stringify(process.env.AMAP_KEY || ''),
    __AMAP_SECURITY_CODE__: JSON.stringify(process.env.AMAP_SECURITY_CODE || ''),
  },
})

// Preserve the existing vendored SDK without changing its code. Its two
// precedence warnings are upstream; report every other warning normally.
const knownVendorWarning = warning =>
  warning.id === 'suspicious-boolean-not' &&
  /(?:^|[\\/])Easemob-chat-3\.6\.3\.js$/.test(warning.location?.file ?? '')
const warnings = result.warnings.filter(warning => !knownVendorWarning(warning))
for (const warning of await esbuild.formatMessages(warnings, { kind: 'warning' })) console.warn(warning)

const meta = result.metafile
const bytes = Object.values(meta.outputs).reduce((n, o) => n + o.bytes, 0)
console.log(`[mobile] bundle: ${(bytes / 1024).toFixed(0)} KiB -> ${path.join('www', 'app.js')}`)

// 自检：bundle 里不能残留 Node 原生 require / 未解析的内置模块引用
const tmpAppJs = path.join(outdir, `app.js.tmp-${process.pid}`)
const js = fs.readFileSync(tmpAppJs, 'utf-8')
const banned = ['require("fs")', "require('fs')", 'require("child_process")', 'require("sharp")']
for (const b of banned) {
  if (js.includes(b)) throw new Error(`bundle 残留 Node 引用: ${b}`)
}
// 自检通过后才原子 rename 成正式产物：并发读者要么看到旧包、要么看到完整新包
fs.renameSync(tmpAppJs, path.join(outdir, 'app.js'))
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
// 只报「有没有配到」，绝不打印 key 本身
console.log(
  `[mobile] 高德地图 key：${process.env.AMAP_KEY ? '已注入' : '未配置（回落免 key 瓦片地图）'}`,
)
const buildMeta = {
  version: versionMatch[1],
  builtAt: new Date().toISOString(),
  appJsHash,
  bundleBytes: Buffer.byteLength(js),
}
writeAtomic(path.join(outdir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n')
console.log(`[mobile] build-meta: ${buildMeta.version} builtAt=${buildMeta.builtAt} appJsHash=${appJsHash}`)
releaseLock()
