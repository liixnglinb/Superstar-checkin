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

// 正式包加固开关：--harden 或环境变量 GUARD_BUILD=1。
// 开启后对 esbuild 产物做混淆，并生成 guard-manifest.json（全部前端资源的 SHA-256，
// 原生 GuardCore 启动时逐个校验）。本地构建 / 测试默认关闭，保持产物与断言不变。
const HARDEN = process.argv.includes('--harden') || process.env.GUARD_BUILD === '1'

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

// —— 正式包加固：JS 混淆 + 完整性清单 ——
// 取舍：混淆强度 vs 包体 / 启动解析耗时。整套全开会让 1.3 MB 变成 ~10 MB，
// 中低端机首屏解析明显变慢；这里保留高强度核心（标识符重命名 + 字符串数组 base64 +
// 数组轮转/乱序 + 自保护 + 轻量控制流平坦化），关掉收益低、体积膨胀大的项。
const HARDEN_OPTIONS = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.25,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: false,
  renameGlobals: false,
  selfDefending: true,
  simplify: true,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 0.5,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: false,
  stringArrayWrappersParametersMaxCount: 2,
  stringArrayWrappersType: 'variable',
  stringArrayThreshold: 0.85,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  target: 'browser',
  sourceMap: false,
}

async function obfuscateBuiltFiles(dir, files) {
  const mod = await import('javascript-obfuscator')
  const JavaScriptObfuscator = mod.default || mod
  let totalIn = 0
  let totalOut = 0
  for (const f of files) {
    const p = path.join(dir, f)
    const code = fs.readFileSync(p, 'utf-8')
    const t0 = Date.now()
    const out = JavaScriptObfuscator.obfuscate(code, HARDEN_OPTIONS).getObfuscatedCode()
    if (typeof out !== 'string' || out.length < code.length * 0.2) {
      throw new Error(`混淆产物异常（${f}）`)
    }
    fs.writeFileSync(p, out)
    totalIn += code.length
    totalOut += out.length
    console.log(`[mobile] harden ${f}: ${(code.length / 1024).toFixed(0)} → ${(out.length / 1024).toFixed(0)} KiB（${Date.now() - t0}ms）`)
  }
  console.log(`[mobile] harden 完成：${(totalIn / 1024).toFixed(0)} → ${(totalOut / 1024).toFixed(0)} KiB`)
}

/** 生成 guard-manifest.json：www 下全部前端资源的 SHA-256（原生 GuardCore 启动时逐项比对） */
function writeGuardManifest(dir) {
  const files = {}
  let count = 0
  const walk = (absDir, relPrefix) => {
    const entries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (ent.name === 'guard-manifest.json' || ent.name === '__sandbox-app.iife.js' || /\.tmp-\d+$/.test(ent.name)) {
        continue
      }
      const abs = path.join(absDir, ent.name)
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        walk(abs, rel)
        continue
      }
      if (!ent.isFile()) continue
      const data = fs.readFileSync(abs)
      files[rel] = crypto.createHash('sha256').update(data).digest('hex')
      count++
    }
  }
  walk(dir, '')
  writeAtomic(path.join(dir, 'guard-manifest.json'), JSON.stringify({ version: 1, files }, null, 0) + '\n')
  console.log(`[mobile] guard-manifest: ${count} 个文件已登记哈希`)
}

// 样式：src/styles/ 下的模块按 @import 顺序拼成一份 www/styles.css。
// 这里自己解析 @import，不走 esbuild 的 CSS 管线：esbuild 无论开不开 minify 都会重排 / 改写输出
// （属性选择器去引号、色值缩写、冒号后空格全没了），而 tests/mobile-beta3-polish、
// tests/mobile-theme-native、tests/mobile-redesign 三个文件是按「产物里的原文」断言的
// （如 `--bg-canvas: #FFFFFF`、`.nav-item.is-active { color: var(--accent-ink); }`、`[data-nav="docked"] {`），
// 实测 minify:true 会让其中 14 条断言挂掉（2026-12-16 实测）。
// 所以只做零风险压缩：去注释 + 去行尾空白 + 去空行，选择器与声明一个字符不动（实测 117 KB → 90 KB）。
function bundleCss(entry) {
  const seen = new Set()
  const walk = (file) => {
    const abs = path.resolve(file)
    if (seen.has(abs)) return ''
    seen.add(abs)
    const css = fs.readFileSync(abs, 'utf-8')
    return css.replace(/^[ \t]*@import\s+["']([^"']+)["'];?[ \t]*\r?\n?/gm, (_, rel) => walk(path.resolve(path.dirname(abs), rel)))
  }
  return squeezeCss(stripCssComments(walk(entry)))
}

/** 去 CSS 注释：引号里的内容不碰；注释两侧都是实词时留一个空格，避免把两个 token 粘在一起 */
function stripCssComments(css) {
  let out = ''
  let i = 0
  let quote = ''
  const blank = (c) => !c || /\s/.test(c)
  const punct = (c) => '{}(),;:'.includes(c)
  while (i < css.length) {
    const c = css[i]
    if (quote) {
      if (c === '\\') {
        out += c + (css[i + 1] ?? '')
        i += 2
        continue
      }
      if (c === quote) quote = ''
      out += c
      i++
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      out += c
      i++
      continue
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const next = css[end === -1 ? css.length : end + 2]
      const prev = out[out.length - 1]
      if (!(blank(prev) || punct(prev) || blank(next) || punct(next))) out += ' '
      i = end === -1 ? css.length : end + 2
      continue
    }
    out += c
    i++
  }
  return out
}

/** 行尾空白与连续空行压掉（声明内部一个字符不动） */
function squeezeCss(css) {
  return css
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
}

// index.html / theme-init.js / ai-notice.txt 拷贝进 www/，样式现拼
for (const f of ['index.html', 'theme-init.js', 'ai-notice.txt']) {
  writeAtomic(path.join(outdir, f), fs.readFileSync(path.join(root, 'src', f)))
}
writeAtomic(path.join(outdir, 'styles.css'), bundleCss(path.join(root, 'src', 'styles', 'index.css')))
// 历史遗留：早期版本产出过 www/app.css，index.html 只引 styles.css，这份 47 KB 没有任何引用，
// 却被 cap copy 原样打进 APK（2026-12-16 实测）。本脚本早就不产出它了，页面没引用就顺手清掉旧文件。
if (!fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf-8').includes('app.css')) {
  const staleCss = path.join(outdir, 'app.css')
  if (fs.existsSync(staleCss)) {
    try {
      fs.rmSync(staleCss, { force: true })
      console.log('[mobile] 清掉无引用的 www/app.css')
    } catch {
      /* 删不掉只影响安装包体积 */
    }
  }
}
// 「关于」页的应用图标：页面里显示 88px（xxxhdpi 约 264 物理像素），
// 256px 足够清晰；以前塞的是 512px 原图（81 KB），白占安装包体积。
const iconCandidates = [
  path.join(repoRoot, 'assets', 'app-icon-256.png'),
  path.join(repoRoot, 'assets', 'app-icon-192.png'),
  path.join(repoRoot, 'assets', 'app-icon.png'),
]
const iconSrc = iconCandidates.find((p) => fs.existsSync(p))
if (iconSrc) fs.copyFileSync(iconSrc, path.join(outdir, 'icon.png'))

// 打赏收款码：直接打进安装包（www 本地文件），离线也能秒开，不再依赖网络加载
for (const f of ['donate-alipay.jpg', 'donate-wechat.jpg']) {
  const src = path.join(repoRoot, 'assets', f)
  if (!fs.existsSync(src)) throw new Error(`找不到打赏收款码：assets/${f}`)
  writeAtomic(path.join(outdir, f), fs.readFileSync(src))
}

// 打赏收款码：直接打进安装包（离线可用），不再依赖网络加载
for (const f of ['donate-alipay.jpg', 'donate-wechat.jpg']) {
  const src = path.join(repoRoot, 'assets', f)
  if (!fs.existsSync(src)) throw new Error(`找不到打赏收款码：assets/${f}`)
  writeAtomic(path.join(outdir, f), fs.readFileSync(src))
}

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

// 正式包：混淆全部 JS 产物（app.js + 分包），文件名不变（modulepreload / manifest 仍按原名）
if (HARDEN) {
  console.log(`[mobile] GUARD_BUILD：开始混淆 ${builtFiles.length} 个 JS 产物…`)
  await obfuscateBuiltFiles(buildDir, builtFiles)
}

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

// 引擎包是 app.ts 启动时 import('./engine') 动态拉的分包：浏览器要等 app.js 下载并执行到 start()
// 才知道要去拿它。构建时把它的文件名（带 hash，每次构建都变）写进 www/index.html 的 <head>，
// 让它和 app.js 并行下载。
// 2026-12-16：引擎入口只是个 1.5 KB 的转发壳，真正的引擎代码在它静态 import 的下一个分包里（约 200 KB），
// 只预加载壳等于白预加载 —— 顺着静态 import 一并写进去。动态 import 的扫码 / 地图 / 环信 SDK 仍然按需加载。
const engineEntry = path.join(root, 'src', 'engine.ts')
const engineOut = Object.entries(meta.outputs).find(([, o]) => {
  if (!o.entryPoint) return false
  const abs = path.resolve(o.entryPoint)
  return abs === engineEntry || abs.toLowerCase() === engineEntry.toLowerCase()
})
const outputsByName = new Map(Object.entries(meta.outputs).map(([k, v]) => [path.basename(k), v]))
const preloadChunks = []
const seenChunks = new Set()
const collectStatic = (name) => {
  if (seenChunks.has(name) || !builtFiles.includes(name)) return
  seenChunks.add(name)
  preloadChunks.push(name)
  for (const imp of outputsByName.get(name)?.imports || []) {
    if (imp.kind === 'import-statement') collectStatic(path.basename(imp.path))
  }
}
if (engineOut) collectStatic(path.basename(engineOut[0]))
if (preloadChunks.length) {
  const htmlPath = path.join(outdir, 'index.html')
  const html = fs.readFileSync(htmlPath, 'utf-8')
  const links = preloadChunks
    .filter((name) => !html.includes(`./${name}`))
    .map((name) => `  <link rel="modulepreload" href="./${name}" />`)
    .join('\n')
  if (html.includes('</head>') && links) {
    writeAtomic(htmlPath, html.replace('</head>', `${links}\n</head>`))
  }
  console.log(`[mobile] modulepreload: ${preloadChunks.join(', ')}`)
} else {
  console.log('[mobile] 没找到引擎分包，跳过 modulepreload 注入')
}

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

if (HARDEN) {
  // 自检：混淆后的 ESM 模块图必须能被重新解析（语法 / 导出名 / 分包引用都正确）
  await esbuild.build({
    entryPoints: [path.join(outdir, 'app.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    write: false,
    logLevel: 'silent',
  })
  console.log('[mobile] 混淆产物链接自检通过（esbuild 解析全部入口与分包）')
  writeGuardManifest(outdir)
} else {
  // 未加固构建不留下旧清单，避免和当前产物不一致
  const stale = path.join(outdir, 'guard-manifest.json')
  if (fs.existsSync(stale)) {
    try {
      fs.rmSync(stale, { force: true })
    } catch {
      /* 删不掉不影响本地构建 */
    }
  }
}
releaseLock()
