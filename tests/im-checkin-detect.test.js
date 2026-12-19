/**
 * IM 签到判定（atype）的回归测试。
 *
 * 背景：2026-12-08 反编译核对确认 atype 74 也是签到类型（见 docs/IM-PROTOCOL.md §5.1）。
 * 此前判定只处理 atype 2（+ atype 0 启发式），74 会被漏掉。本测试锁定判定规则。
 * 全部为纯函数测试，不依赖真实账号与网络。
 */
const test = require('node:test')
const assert = require('node:assert')
const { isImCheckinActivity } = require('../build/listeners/im-listener.js')

const base = (overrides = {}) => ({
  aid: 123456,
  atype: 2,
  atypeName: '签到',
  courseInfo: { bbsid: '1', classid: 100, courseid: '200', coursename: '高等数学' },
  logo: '',
  pcUrl: '',
  title: '签到',
  url: '',
  ...overrides,
})

test('atype 2 是签到', () => {
  assert.strictEqual(isImCheckinActivity(base({ atype: 2 })), true)
})

test('atype 74 是签到', () => {
  assert.strictEqual(isImCheckinActivity(base({ atype: 74 })), true)
})

test('atype 74：即使 title/url 无签到标记仍是签到', () => {
  assert.strictEqual(
    isImCheckinActivity(base({ atype: 74, title: '课堂活动', url: 'https://example.com/x' })),
    true
  )
})

test('atype 0 + url 含 sign 是签到', () => {
  assert.strictEqual(
    isImCheckinActivity(base({ atype: 0, title: '活动', url: 'https://x/sign' })),
    true
  )
})

test('atype 0 + pcUrl 含 sign 是签到', () => {
  assert.strictEqual(
    isImCheckinActivity(base({ atype: 0, title: '活动', pcUrl: 'https://x/SignPage' })),
    true
  )
})

test('atype 0 + logo 含 qd3.png 是签到', () => {
  assert.strictEqual(
    isImCheckinActivity(base({ atype: 0, title: '活动', logo: 'https://x/qd3.png' })),
    true
  )
})

test('atype 0 + title 含“签到”是签到', () => {
  assert.strictEqual(isImCheckinActivity(base({ atype: 0, title: '课堂签到' })), true)
})

test('atype 0 无任何签到标记不是签到', () => {
  assert.strictEqual(
    isImCheckinActivity(base({ atype: 0, title: '投票', url: 'https://x/vote' })),
    false
  )
})

test('atype 1 不是签到', () => {
  assert.strictEqual(isImCheckinActivity(base({ atype: 1 })), false)
})

test('atype 3 不是签到', () => {
  assert.strictEqual(isImCheckinActivity(base({ atype: 3 })), false)
})
