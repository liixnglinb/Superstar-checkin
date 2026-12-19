/**
 * 签到页「最近签到」卡片回归测试：
 * 1. 每条记录一张独立小卡，卡片之间留空隙（不连成一片）；
 * 2. 同一个签到活动（aid）只显示一张卡片，内容取最新一次结果（实时状态，不刷重复卡片）。
 *
 * 不联网：界面与样式用源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileSrc = (...p) => path.join(repoRoot, 'mobile', 'src', ...p)
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

test('mobile/src/app.ts：同一个签到活动只显示一张卡片，内容取最新一次结果', () => {
  const source = readSource(mobileSrc('app.ts'))
  const start = source.indexOf('function activityHtml(): string {')
  assert.ok(start >= 0, '找不到 activityHtml')
  const fn = source.slice(start, source.indexOf('\n}\n', start))

  assert.ok(fn.includes("const key = r.aid ? `aid:${r.aid}` : `rec:${idx}`"), '应按 aid 合并同一个签到活动')
  assert.ok(fn.includes('latestIdx'), '应记住最新一次结果在历史里的位置（点开看详情要用）')
  // 2026-12-16 用户要求：新收到 / 新完成的签到默认排在最上面（不再 reverse 成旧的在上）
  assert.ok(!fn.includes('.reverse()'), '记录不应再 reverse 成旧的在上')
  assert.ok(fn.includes('.sort((a, b) => a.latestIdx - b.latestIdx)'), '应按最新在前排序')
  assert.ok(
    fn.includes('historyRowHtml(g.latest, collapse, g.latestIdx, results.length, ok, results.length - ok)'),
    '卡片只渲染最新一次结果，并带上参与账号数与成功/失败汇总',
  )
  assert.ok(source.includes('function summarizeAidHistory('), '多账号结果要按活动汇总')
  // 历史本身逐次保留：全部签到记录页不合并
  assert.ok(source.includes('.map((r: any, i: number) => historyRowHtml(r, collapse, from + i))'))
})

test('mobile/src/styles/components/cards.css：最近签到的每条记录各自成卡', () => {
  const css = readSource(mobileSrc('styles', 'components', 'cards.css'))
  const listAt = css.indexOf('.activity-list {')
  assert.ok(listAt >= 0, '找不到 .activity-list')
  const listBlock = css.slice(listAt, css.indexOf('}', listAt))
  assert.ok(/gap:\s*10px/.test(listBlock), '卡片之间要有空隙')
  assert.ok(!listBlock.includes('background: var(--bg-surface)'), '容器本身不能再是一整块底板')

  const cardAt = css.indexOf('.activity-list .list-item {')
  assert.ok(cardAt > listAt, '记录行要各自成卡')
  const cardBlock = css.slice(cardAt, css.indexOf('}', cardAt))
  assert.ok(cardBlock.includes('border-radius'), '卡片要有圆角')
  assert.ok(cardBlock.includes('border: 1px solid var(--border-subtle)'), '卡片要有描边')
  assert.ok(cardBlock.includes('background:'), '卡片要有自己的表面')
})
