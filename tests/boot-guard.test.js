/**
 * BootGuard（beta.3 打磨项 5）单元测试。
 *
 * 覆盖：首屏成功才标 running、连续两次死在 starting 后第三次进安全模式、
 * 安全模式后计数清零、损坏的记录不崩、核心状态最短保持 1500ms。
 *
 * boot-guard.ts 是纯 TS 模块：先用 mobile 自带的 esbuild 打包成 CJS
 * 再 require，保证测的是仓库里真实的源码，不是复制粘贴的副本。
 */
'use strict'

const assert = require('node:assert')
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
  const build = spawnSync(
    path.join(mobileRoot, 'node_modules', '.bin', 'esbuild'),
    [
      path.join(mobileRoot, 'src', 'boot-guard.ts'),
      '--bundle',
      '--platform=node',
      '--format=cjs',
      `--outfile=${out}`,
    ],
    { encoding: 'utf-8' },
  )
  assert.equal(build.status, 0, `esbuild 打包 boot-guard 失败：${build.stderr || build.stdout}`)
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

test('核心状态最短保持 1500ms：刚启动要补够，超时了就返回 0', () => {
  assert.equal(bg.remainingHold(1000, 1000), 1500)
  assert.equal(bg.remainingHold(1000, 2000), 500)
  assert.equal(bg.remainingHold(1000, 2500), 0)
  assert.equal(bg.remainingHold(1000, 9000), 0)
  assert.equal(bg.MIN_HOLD_MS, 1500)
  assert.equal(bg.SAFE_MODE_AFTER_DEATHS, 2)
})
