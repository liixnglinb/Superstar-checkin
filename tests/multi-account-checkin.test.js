/**
 * 多账号签到：只给「选了这门课」的账号签（2026-12-08）。
 *
 * 背景：学习通 App 同一台设备只能登一个账号，但本应用要同时给多个账号签到。
 * 一条 IM 推送过来时，引擎会逐账号读活动详情——读得到的才签，读不到的跳过。
 * 以前是「谁先读到就用谁的信息，然后给所有账号都提交一遍」，没选这门课的账号
 * 会白提交失败并各弹一条通知。
 *
 * 这里只验证 CheckinHandler.handle 的账号过滤语义（不联网、不碰真实账号）。
 */
'use strict'

const assert = require('node:assert')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const { CheckinHandler } = require(path.join(repoRoot, 'build', 'handlers', 'checkin-handler.js'))
const { AccountManager } = require(path.join(repoRoot, 'build', 'providers', 'account-manager.js'))

function makeConfig() {
  return {
    checkin: {
      antiDetect: { enabled: false, randomDelay: false, useragentRotation: false, gpsDrift: false },
      delay: { min: 0, max: 0 },
      retry: { maxAttempts: 1, delayMs: 0 },
      verify: { enabled: false },
    },
    geo: { locations: [], providers: {}, locationRadius: 10 },
    storage: { dataDir: path.join(repoRoot, 'data') },
    notify: { channels: [], desktop: false },
  }
}

test('handle：只给 usernames 里的账号签，其余账号不提交', async () => {
  const accounts = [
    { username: '13800000001', password: 'pw1' },
    { username: '13800000002', password: 'pw2' },
    { username: '13800000003', password: 'pw3' },
  ]
  const am = new AccountManager(accounts)
  const handler = new CheckinHandler(makeConfig(), am)

  const submitted = []
  handler.executeCheckin = async (meta, aid) => {
    submitted.push(meta.name)
    return '签到成功'
  }

  const results = await handler.handle('aid-1', 1, 2, '高等数学', { type: 'location', location: null }, [
    '13800000001',
    '13800000003',
  ])

  assert.equal(results.length, 2, '只应有两条结果')
  assert.deepEqual(
    submitted.sort(),
    ['13800000001', '13800000003'].sort(),
    '只应给选中的两个账号提交',
  )
  assert.ok(results.every((r) => r.success), '两条都应成功')
})

test('handle：不传 usernames = 全部账号（桌面端原有行为不变）', async () => {
  const accounts = [
    { username: '13900000001', password: 'pw1' },
    { username: '13900000002', password: 'pw2' },
  ]
  const am = new AccountManager(accounts)
  const handler = new CheckinHandler(makeConfig(), am)
  handler.executeCheckin = async () => '签到成功'

  const results = await handler.handle('aid-2', 1, 2, '大学英语', { type: 'location', location: null })
  assert.equal(results.length, 2, '不传 usernames 时应给全部账号签')
})
