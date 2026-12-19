/**
 * 移动端 Web 产物浏览器加载回归测试。
 *
 * 背景（2026-12-06 实测）：安卓 App 打开后只剩标题栏“启动中…”、内容区全黑。
 * 原因是 www/app.js 在浏览器求值阶段就抛错，boot() 从未执行：
 *   1. src/listeners/im-listener.ts 模块顶层引用裸 `global`
 *      （浏览器里没有 global；Node 冒烟测不出来，因为 Node 自带 global）
 *   2. npm `util` 包模块顶层直接读 `process.env.NODE_DEBUG`
 *      （WebView 里没有 process；靠 build-web.mjs 的 inject 补）
 *
 * 本测试在“浏览器-like”的 vm 沙箱里加载真实打包产物：
 * 有 window/document/navigator/localStorage/WebSocket，
 * 但没有 global、没有 process——断言 bundle 能完成加载、
 * 且注册了 DOMContentLoaded 监听器（即 App 入口能跑起来）。
 *
 * 注意：本测试会先跑 mobile/scripts/build-web.mjs 打包（esbuild，约 1 秒）。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileRoot = path.join(repoRoot, 'mobile')

test('移动端 bundle 能在无 global、无 process 的浏览器沙箱里加载', () => {
  // 2026-12-10 起正式产物是 ESM 分包（入口 + chunk），ESM 不能直接在 vm 里求值；
  // 这里让 build-web 额外出一份单文件 IIFE 包用于沙箱加载，回归护栏不变。
  // 放到系统临时目录：如果写在 www/ 里，并行跑的其他测试遍历 www/*.js 时
  // 会撞上这份临时包被本测试删掉的瞬间（ENOENT，2026-12-17 实测）。
  const iifePath = path.join(os.tmpdir(), `superstar-sandbox-${process.pid}-${Date.now()}.iife.js`)
  const build = spawnSync(process.execPath, ['scripts/build-web.mjs', `--iife=${iifePath}`], {
    cwd: mobileRoot,
    encoding: 'utf-8',
  })
  assert.equal(build.status, 0, `build-web 失败：${build.stderr || build.stdout}`)

  const code = fs.readFileSync(iifePath, 'utf-8')
  try {
    fs.rmSync(iifePath, { force: true })
  } catch {
    /* 删不掉不影响断言 */
  }
  // 回归护栏：bundle 里不允许再出现裸 global 引用导致的加载崩溃
  assert.ok(
    !code.includes('Object.defineProperty(global,'),
    'bundle 仍包含 Object.defineProperty(global, …)：浏览器加载会直接崩掉',
  )

  const listeners = {}
  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => {
      listeners[ev] = fn
    },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
  }
  const sandbox = {
    window: null,
    document: fakeDoc,
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120' },
    location: { href: 'https://localhost/', origin: 'https://localhost' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    WebSocket: class {
      constructor() {}
    },
    // 关键：浏览器里没有这两个全局
    global: undefined,
  }
  sandbox.window = {
    document: fakeDoc,
    navigator: sandbox.navigator,
    location: sandbox.location,
    WebSocket: sandbox.WebSocket,
    addEventListener() {},
    localStorage: sandbox.localStorage,
  }
  sandbox.self = sandbox.window
  vm.createContext(sandbox)

  assert.doesNotThrow(
    () => vm.runInContext(code, sandbox, { filename: 'app.js' }),
    'bundle 在浏览器沙箱里加载即崩溃（见错误信息）',
  )
  assert.equal(
    typeof listeners['DOMContentLoaded'],
    'function',
    'bundle 加载后未注册 DOMContentLoaded：App 入口不会启动',
  )
})
