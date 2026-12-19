/**
 * bind-once 行为测试（2026-12-11，v3.21.8）。
 *
 * 背景：设置页 / 分组页的控件曾被重复绑定（同一节点多次进出后挂了 16 个监听），
 * 开关点一下翻两次、重新连接跑好几遍。这里用假节点直接验行为，不靠字符串断言。
 * bind-once.ts 是 TS：测试里用 esbuild 现场打成 ESM 再 import。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const esbuildDir = fs.existsSync(path.join(repoRoot, 'node_modules', 'esbuild'))
  ? path.join(repoRoot, 'node_modules', 'esbuild')
  : path.join(repoRoot, 'mobile', 'node_modules', 'esbuild')
const esbuild = require(esbuildDir)

async function load() {
  const out = path.join(os.tmpdir(), `bind-once-${process.pid}.mjs`)
  await esbuild.build({
    entryPoints: [path.join(repoRoot, 'mobile', 'src', 'bind-once.ts')],
    bundle: true,
    format: 'esm',
    outfile: out,
    logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}

/** 假节点：记下每次 addEventListener */
function fakeEl() {
  const calls = []
  return {
    calls,
    addEventListener(type, fn) {
      calls.push({ type, fn })
    },
  }
}

test('同一个节点 + 同一个 key + 同一类事件只绑一次', async () => {
  const { bindOnce } = await load()
  const el = fakeEl()
  let n = 0
  assert.equal(bindOnce(el, 'sel', 'click', () => n++), true)
  // 再绑两次（哪怕换了函数）都不再挂
  assert.equal(bindOnce(el, 'sel', 'click', () => n++), false)
  assert.equal(bindOnce(el, 'sel', 'click', () => n++), false)
  assert.equal(el.calls.length, 1)
  el.calls[0].fn()
  assert.equal(n, 1, '挂上的应是第一次给的监听器')
})

test('不同 key / 不同事件类型各绑各的', async () => {
  const { bindOnce } = await load()
  const el = fakeEl()
  bindOnce(el, 'a', 'click', () => {})
  bindOnce(el, 'b', 'click', () => {})
  bindOnce(el, 'a', 'change', () => {})
  assert.deepEqual(
    el.calls.map((c) => c.type),
    ['click', 'click', 'change'],
  )
})

test('节点换了（DOM 重建）就重新绑', async () => {
  const { bindOnce } = await load()
  const first = fakeEl()
  const second = fakeEl()
  bindOnce(first, 'sel', 'click', () => {})
  bindOnce(second, 'sel', 'click', () => {})
  assert.equal(first.calls.length, 1)
  assert.equal(second.calls.length, 1)
})

test('target 参数：记在 el 上、真正挂在 target 上', async () => {
  const { bindOnce } = await load()
  const el = fakeEl()
  const target = fakeEl()
  assert.equal(bindOnce(el, 'sel', 'click', () => {}, target), true)
  assert.equal(bindOnce(el, 'sel', 'click', () => {}, target), false)
  assert.equal(el.calls.length, 0, 'el 自己不该被挂')
  assert.equal(target.calls.length, 1)
})

test('节点不存在时什么都不做（不抛错）', async () => {
  const { bindOnce } = await load()
  assert.equal(bindOnce(null, 'sel', 'click', () => {}), false)
  assert.equal(bindOnce(undefined, 'sel', 'click', () => {}), false)
})
