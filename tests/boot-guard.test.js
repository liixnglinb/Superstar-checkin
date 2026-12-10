/**
 * BootGuard（beta.3 打磨项 5）单元测试。
 *
 * 覆盖：首屏成功才标 running、连续两次死在 starting 后第三次进安全模式、
 * 安全模式后计数清零、损坏的记录不崩、不再有 1.5 秒最短保持的硬等待。
 *
 * boot-guard.ts 是纯 TS 模块：先用 mobile 自带的 esbuild 打包成 CJS
 * 再 require，保证测的是仓库里真实的源码，不是复制粘贴的副本。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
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

test('首次启动：不进安全模式，记一条 starting', () => {
  const store = fakeStorage()
  const r = bg.beginBoot(store, 1000)
  assert.equal(r.safeMode, false)
  assert.equal(r.deaths, 1)
  const rec = JSON.parse(store.getItem('bootguard'))
  assert.equal(rec.state, 'starting')
  assert.equal(rec.deaths, 1)
})

test('首屏成功后标 running：下次启动计数清零', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000)
  bg.markRunning(store, 2000)
  const rec = JSON.parse(store.getItem('bootguard'))
  assert.equal(rec.state, 'running')
  assert.equal(rec.deaths, 0)
  const r = bg.beginBoot(store, 3000)
  assert.equal(r.safeMode, false)
  assert.equal(r.deaths, 1)
})

test('连续两次死在 starting：第三次启动进安全模式，且计数清零', () => {
  const store = fakeStorage()
  // 第 1 次启动：死在 starting（没调 markRunning）
  assert.equal(bg.beginBoot(store, 1000).safeMode, false)
  // 第 2 次启动：上一次是 starting，死亡计数 2，还没触发
  const second = bg.beginBoot(store, 2000)
  assert.equal(second.safeMode, false)
  assert.equal(second.deaths, 2)
  // 第 3 次启动：连续死了 2 次，触发安全模式
  const third = bg.beginBoot(store, 3000)
  assert.equal(third.safeMode, true)
  // 触发后计数清零：再来一次是正常启动
  assert.equal(bg.beginBoot(store, 4000).safeMode, false)
})

test('两次死亡之间有一次成功：不触发安全模式', () => {
  const store = fakeStorage()
  bg.beginBoot(store, 1000) // 死
  bg.beginBoot(store, 2000) // 第 2 次起步（会死），但先标一次成功
  bg.markRunning(store, 2500) // 活下来了
  assert.equal(bg.beginBoot(store, 3000).safeMode, false)
  assert.equal(bg.beginBoot(store, 4000).safeMode, false)
})

test('损坏的 boot 记录：不崩，当作首次启动', () => {
  const store = fakeStorage({ bootguard: '{not json' })
  assert.doesNotThrow(() => {
    const r = bg.beginBoot(store, 1000)
    assert.equal(r.safeMode, false)
    assert.equal(r.deaths, 1)
  })
  const weird = fakeStorage({ bootguard: JSON.stringify({ state: 'weird', deaths: 99 }) })
  assert.equal(bg.beginBoot(weird, 1000).safeMode, false)
})

test('不再有「核心状态最短保持 1500ms」的硬等待：本地段跑完就该出首屏', () => {
  // 2026-12-10 起去掉了 MIN_HOLD_MS / remainingHold：内容就绪后再白等 1.5 秒
  // 只会把首屏推迟。启动流程里也不该再出现这个等待。
  assert.equal(bg.MIN_HOLD_MS, undefined)
  assert.equal(bg.remainingHold, undefined)
  assert.equal(bg.SAFE_MODE_AFTER_DEATHS, 2)
  const src = fs.readFileSync(path.join(repoRoot, 'mobile', 'src', 'app.ts'), 'utf-8')
  assert.ok(!src.includes('remainingHold('), 'app.ts 里还在等 remainingHold')
})
