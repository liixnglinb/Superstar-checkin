/**
 * beta.4 黑屏修复回归测试（D1–D5）。
 *
 * 覆盖：
 *  1. BootGuard 卡住检测：30 秒看门狗记 stuck 死亡；starting 记录超过
 *     10 分钟没心跳算一次死亡；连续 2 次死亡/卡住进安全模式；心跳只刷新
 *     时间戳不改计数；看门狗记过的同一场卡住 10 分钟内不再重复计。
 *  2. 打包产物断言：APP_VERSION 是 3.17.0；8 秒横幅、30 秒错误卡
 *     双按钮、安全模式备份文案、版本水印与诊断信息入口都在 bundle 里；
 *     build-meta.json 的版本/构建时间/app.js 哈希（前 8 位）与真实产物对得上；
 *     www 三件套齐全；versionCode 与 version.json 一致且 set-android-version.mjs 能正确
 *     写进 build.gradle。
 *
 * 办法与 mobile-beta3-polish.test.js 一致：先跑 build-web.mjs 打出真实的
 * www/ 产物，再断言发出去的包里确实有这些东西。
 */
'use strict'

const assert = require('node:assert')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileRoot = path.join(repoRoot, 'mobile')

function loadBootGuard() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-guard-test-'))
  const out = path.join(tmp, 'boot-guard.cjs')
  // 跨平台：不要 spawn mobile/node_modules/.bin/esbuild——Windows 上 .bin 里
  // 扩展名缺失的 shim 是 POSIX shell 脚本，CreateProcess 执行不了，会 ENOENT
  // （Linux 上它是 ELF 直链所以一直能跑；Windows CI 第一次跑这批测试就挂）。
  // 改用 esbuild JS API 在进程内打包（根 node_modules 自带 esbuild）。
  require('esbuild').buildSync({
    entryPoints: [path.join(mobileRoot, 'src', 'boot-guard.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'silent',
  })
  const mod = require(out)
  fs.rmSync(tmp, { recursive: true, force: true })
  return mod
}

function fakeStorage(initial) {
  const data = { ...(initial || {}) }
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v) },
    removeItem: (k) => { delete data[k] },
    _data: data,
  }
}

const bg = loadBootGuard()

test('D4：30 秒看门狗记一次 stuck 死亡，下次启动计数还在', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000) // 第 1 次启动，死在 starting
  const deaths = bg.recordStuckDeath(store, 31000)
  assert.equal(deaths, 2)
  const rec = JSON.parse(store.getItem('bootguard'))
  assert.equal(rec.state, 'starting')
  assert.equal(rec.deaths, 2)
  // 下次启动（10 分钟内）：同一场卡住不再重复计，直接触发安全模式
  const next = bg.beginBoot(store, 40000)
  assert.equal(next.safeMode, true)
})

test('D4：看门狗对已活到首屏的启动不计数', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000)
  bg.markRunning(store, 2000)
  assert.equal(bg.recordStuckDeath(store, 31000), 0)
  const rec = JSON.parse(store.getItem('bootguard'))
  assert.equal(rec.state, 'running')
  assert.equal(rec.deaths, 0)
})

test('D4：starting 记录超过 10 分钟没心跳，算一次死亡', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000) // 第 1 次启动：deaths=1，at=1000
  // 11 分钟后重开：陈旧 starting 多计一次死亡（共 2 次），直接触发安全模式
  const second = bg.beginBoot(store, 1000 + 11 * 60 * 1000)
  assert.equal(second.safeMode, true)
  // 触发后计数清零：再来一次是正常启动
  assert.equal(bg.beginBoot(store, 1000 + 12 * 60 * 1000).safeMode, false)
})

test('D4：陈旧判定只在 deaths 不足时才补计，不会跳过安全模式', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000)
  bg.markRunning(store, 2000) // 活下来一次，计数清零
  bg.beginBoot(store, 3000) // 又死一次：deaths=1
  // 11 分钟后重开：陈旧 starting 补计一次（共 2 次）→ 安全模式
  assert.equal(bg.beginBoot(store, 3000 + 11 * 60 * 1000).safeMode, true)
})

test('D4：心跳刷新时间戳，慢但活着的启动不被误判陈旧', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000)
  bg.heartbeat(store, 1000 + 9 * 60 * 1000) // 9 分钟后还在跑
  const rec = JSON.parse(store.getItem('bootguard'))
  assert.equal(rec.deaths, 1) // 心跳不改计数
  // 11 分钟时重开：最后心跳是 9 分钟处，只过去 2 分钟，不算死亡
  const next = bg.beginBoot(store, 1000 + 11 * 60 * 1000)
  assert.equal(next.safeMode, false)
  assert.equal(next.deaths, 2)
})

test('D4：连续 2 次 stuck 死亡进安全模式（不用等陈旧判定）', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000)
  bg.recordStuckDeath(store, 31000) // 第 1 次卡住：deaths=2
  const second = bg.beginBoot(store, 40000) // 触发安全模式，计数清零
  assert.equal(second.safeMode, true)
  assert.equal(bg.beginBoot(store, 50000).safeMode, false)
})

function buildWebOnce() {
  const build = spawnSync(process.execPath, ['scripts/build-web.mjs'], {
    cwd: mobileRoot,
    encoding: 'utf-8',
  })
  assert.equal(build.status, 0, `build-web 失败：${build.stderr || build.stdout}`)
  const rawJs = fs.readFileSync(path.join(mobileRoot, 'www', 'app.js'), 'utf-8')
  // 2026-12-10 起产物是 ESM 分包：断言要覆盖入口 + 全部 chunk（rawJs 仍只取入口，算哈希用）
  const js = fs
    .readdirSync(path.join(mobileRoot, 'www'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(mobileRoot, 'www', f), 'utf-8'))
    .join('\n')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  return {
    js,
    rawJs,
    // 2026-12-10 起正式版开了 JS 压缩：函数名会被混淆，逻辑类断言改读源码
    appSrc: fs.readFileSync(path.join(mobileRoot, 'src', 'app.ts'), 'utf-8'),
  }
}

let out
test('D1/D5：bundle 里有 8 秒横幅、30 秒错误卡双按钮与诊断入口', () => {
  out = buildWebOnce()
  assert.ok(out.js.includes('3.21.14'), 'bundle 里版本号不是 3.21.14')
  assert.ok(!out.js.includes('3.15.1'), 'bundle 里还残留 3.15.1 版本号')
  // 注：'旧数据已备份' 不再断言——它只存在于安全模式的 transient Toast 里，
  // Kai 2026-12-07 13:41 决定删掉该 Toast（与常驻横幅重叠遮按钮）。
  for (const s of ['启动缓慢，仍在尝试', '进入安全模式', '重试启动', '诊断信息', '复制诊断信息']) {
    assert.ok(out.js.includes(s), `bundle 里缺少文案：${s}`)
  }
  // 看门狗分级：8 秒横幅与 30 秒判卡住各有自己的诊断事件名
  assert.ok(out.js.includes('watchdog-slow'), 'bundle 里没有 8 秒看门狗（watchdog-slow）')
  assert.ok(out.js.includes('watchdog-fatal'), 'bundle 里没有 30 秒看门狗（watchdog-fatal）')
  assert.ok(out.appSrc.includes('recordStuckDeath'), 'app.ts 里没有 stuck 死亡记录')
  // 启动步骤已拆成 4 个本地子步
  for (const id of ['local-fs', 'local-crypto', 'local-config', 'local-engine']) {
    assert.ok(out.js.includes(id), `bundle 里缺少本地子步 ${id}`)
  }
  assert.ok(!out.js.includes("id: 'local', label: '加载本地数据'"), '旧的单步 local 还在')
})

test('D5：build-meta.json 与真实产物对得上，www 三件套齐全', () => {
  if (!out) out = buildWebOnce()
  for (const f of ['index.html', 'styles.css', 'app.js']) {
    const p = path.join(mobileRoot, 'www', f)
    assert.ok(fs.existsSync(p), `www 缺少 ${f}`)
    assert.ok(fs.statSync(p).size > 0, `www/${f} 为空`)
  }
  const metaPath = path.join(mobileRoot, 'www', 'build-meta.json')
  assert.ok(fs.existsSync(metaPath), 'www 缺少 build-meta.json')
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
  assert.equal(meta.version, '3.21.14')
  assert.ok(!Number.isNaN(Date.parse(meta.builtAt)), `builtAt 不是合法时间：${meta.builtAt}`)
  const realHash = crypto.createHash('sha256').update(out.rawJs).digest('hex').slice(0, 8)
  assert.equal(meta.appJsHash, realHash, `appJsHash 与真实 app.js 哈希不符：${meta.appJsHash} vs ${realHash}`)
  assert.match(meta.appJsHash, /^[0-9a-f]{8}$/)
})

test('D5：versionCode 与 version.json 一致，set-android-version.mjs 能写进 build.gradle', () => {
  const versionJson = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'version.json'), 'utf-8'))
  const code = versionJson.versionCode
  // 不写死具体数字（每次发版 +1），只校验「是正整数」+「脚本写进 build.gradle 的就是这个值」
  assert.ok(Number.isInteger(code) && code > 0, `versionCode 必须是正整数，当前 ${code}`)
  // 在临时工程里验证，避免测试覆盖或删除开发者的原生工程。
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'checkin-android-version-'))
  const gradleDir = path.join(fixture, 'android', 'app')
  try {
    fs.mkdirSync(gradleDir, { recursive: true })
    fs.mkdirSync(path.join(fixture, 'src'))
    fs.mkdirSync(path.join(fixture, 'scripts'))
    for (const file of ['version.json', 'src/version.ts', 'scripts/set-android-version.mjs']) {
      fs.copyFileSync(path.join(mobileRoot, file), path.join(fixture, file))
    }
    const gradlePath = path.join(gradleDir, 'build.gradle')
    fs.writeFileSync(
      gradlePath,
      'android {\n    defaultConfig {\n        applicationId "com.liixnglinb.chaoxingcheckin"\n        versionCode 1\n        versionName "1.0"\n    }\n}\n',
    )
    const r = spawnSync(process.execPath, ['scripts/set-android-version.mjs'], {
      cwd: fixture,
      encoding: 'utf-8',
    })
    assert.equal(r.status, 0, `set-android-version 失败：${r.stderr || r.stdout}`)
    const patched = fs.readFileSync(gradlePath, 'utf-8')
    assert.ok(patched.includes('versionCode ' + code), `build.gradle 的 versionCode 没写成 ${code}`)
    assert.ok(patched.includes('versionName "3.21.14"'), 'build.gradle 的 versionName 没写成 3.21.14')
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
})
