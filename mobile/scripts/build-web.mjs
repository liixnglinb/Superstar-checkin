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

// 样式：src/styles/ 下的模块按 @import 顺序拼成一份 www/styles.css。
// 这里只需要「按顺序拼接」，自己解析 @import 还能原样保留注释（esbuild 打包 CSS 会把注释丢掉）。
function bundleCss(entry) {
  const seen = new Set()
  const walk = (file) => {
    const abs = path.resolve(file)
    if (seen.has(abs)) return ''
    seen.add(abs)
    const css = fs.readFileSync(abs, 'utf-8')
    return css.replace(/^[ \t]*@import\s+["']([^"']+)["'];?[ \t]*\r?\n?/gm, (_, rel) => walk(path.resolve(path.dirname(abs), rel)))
  }
  return walk(entry)
}

// index.html / theme-init.js 拷贝进 www/，样式现拼
for (const f of ['index.html', 'theme-init.js']) {
  writeAtomic(path.join(outdir, f), fs.readFileSync(path.join(root, 'src', f)))
}
writeAtomic(path.join(outdir, 'styles.css'), bundleCss(path.join(root, 'src', 'styles', 'index.css')))
// 「关于」页的应用图标：页面里显示 88px（xxxhdpi 约 264 物理像素），
// 256px 足够清晰；以前塞的是 512px 原图（81 KB），白占安装包体积。
const iconCandidates = [
  path.join(repoRoot, 'assets', 'app-icon-256.png'),
  path.join(repoRoot, 'assets', 'app-icon-192.png'),
  path.join(repoRoot, 'assets', 'app-icon.png'),
]
const iconSrc = iconCandidates.find((p) => fs.existsSync(p))
if (iconSrc) fs.copyFileSync(iconSrc, path.join(outdir, 'icon.png'))

// 同一份依赖在仓库根与 mobile/ 下各装了一份（jsqr / yaml / crypto-js），
// 两边都打进 bundle 等于白带一份。统一指到仓库根那一份（版本一致或只差补丁号）。
const dedupeAliases = {
  jsqr: path.join(repoRoot, 'node_modules', 'jsqr'),
  yaml: path.join(repoRoot, 'node_modules', 'yaml'),
  'crypto-js': path.join(repoRoot, 'node_modules', 'crypto-js'),
}

const baseOptions = {
  entryPoints: [path.join(root, 'src', 'app.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2020',
  sourcemap: false,
  jsx: 'automatic',
  loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  minify: true,
  logLevel: 'silent',
  metafile: true,
  alias: { ...getAliases(root), ...dedupeAliases },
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
}

// —— 测试用：--iife=<路径> 出一份单文件 IIFE 包（ESM 分包产物没法直接在 vm 里跑）——
const iifeArg = process.argv.find((a) => a.startsWith('--iife='))
if (iifeArg) {
  const outFile = iifeArg.slice('--iife='.length)
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  await esbuild.build({ ...baseOptions, format: 'iife', splitting: false, outfile: outFile })
  console.log(`[mobile] iife 测试包：${outFile}`)
  releaseLock()
  process.exit(0)
}

// —— 正式产物：ESM + 分包，非首屏模块（环信 SDK / 扫码 / 地图）按需 import() ——
const buildDir = path.join(outdir, `__build-${process.pid}`)
fs.rmSync(buildDir, { recursive: true, force: true })

const result = await esbuild.build({
  ...baseOptions,
  format: 'esm',
  splitting: true,
  outdir: buildDir,
  entryNames: 'app',
  chunkNames: 'chunk-[hash]',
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

// 自检：所有产物里都不能残留 Node 原生 require / 未解析的内置模块引用
const builtFiles = fs.readdirSync(buildDir).filter((f) => f.endsWith('.js'))
const banned = ['require("fs")', "require('fs')", 'require("child_process")', 'require("sharp")']
for (const f of builtFiles) {
  const code = fs.readFileSync(path.join(buildDir, f), 'utf-8')
  for (const b of banned) {
    if (code.includes(b)) throw new Error(`bundle 残留 Node 引用（${f}）: ${b}`)
  }
}
console.log('[mobile] bundle 自检通过（无残留 Node 内置引用）')

// 自检通过后才原子搬运进 www：并发读者要么看到旧包、要么看到完整新包
for (const f of fs.readdirSync(buildDir)) {
  const data = fs.readFileSync(path.join(buildDir, f))
  writeAtomic(path.join(outdir, f), data)
}
fs.rmSync(buildDir, { recursive: true, force: true })
// 清掉上一版遗留的分包（哈希变了文件名就变，不清会越攒越多、白占安装包体积）
const keep = new Set(fs.readdirSync(outdir))
for (const f of fs.readdirSync(outdir)) {
  if (/^chunk-.*\.js$/.test(f) && !builtFiles.includes(f)) {
    try {
      fs.rmSync(path.join(outdir, f), { force: true })
    } catch {
      /* 删不掉不影响本次产物 */
    }
  }
}
void keep

// 字体资源同理：本次构建没产出的 fonts/* 一律删掉。
// 现在的包根本不引用 KaTeX 字体，www/fonts 里那 60 个文件（约 1 MB）是历史构建留下的，
// cap copy 会原样打进 APK —— 2026-12-10 实测本地 debug 包因此多背了 1 MB。
const fontsDir = path.join(outdir, 'fonts')
if (fs.existsSync(fontsDir)) {
  const produced = new Set(Object.keys(meta.outputs).map((o) => path.basename(o)))
  for (const f of fs.readdirSync(fontsDir)) {
    if (produced.has(f)) continue
    try {
      fs.rmSync(path.join(fontsDir, f), { force: true })
    } catch {
      /* 删不掉只影响体积 */
    }
  }
  if (!fs.readdirSync(fontsDir).length) {
    try {
      fs.rmSync(fontsDir, { recursive: true, force: true })
    } catch {
      /* 留着空目录不影响运行 */
    }
  }
}
// 并发测试留下的 *.tmp-<pid> 垃圾（writeAtomic 的临时文件）：cap copy 会一起打进 APK
for (const f of fs.readdirSync(outdir)) {
  if (/\.tmp-\d+$/.test(f)) {
    try {
      fs.rmSync(path.join(outdir, f), { force: true })
    } catch {
      /* 删不掉只影响体积 */
    }
  }
}

const entryBytes = fs.statSync(path.join(outdir, 'app.js')).size
console.log(
  `[mobile] bundle: 总 ${(bytes / 1024).toFixed(0)} KiB（${builtFiles.length} 个文件），首屏入口 app.js ${(entryBytes / 1024).toFixed(0)} KiB`,
)
const js = fs.readFileSync(path.join(outdir, 'app.js'), 'utf-8')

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
  // 分包后总字节数不等于入口大小：这里记总量，入口大小看构建日志
  bundleBytes: bytes,
}
writeAtomic(path.join(outdir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n')
console.log(`[mobile] build-meta: ${buildMeta.version} builtAt=${buildMeta.builtAt} appJsHash=${appJsHash}`)
releaseLock()
