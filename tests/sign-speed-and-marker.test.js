/**
 * 两个真机反馈的回归测试（2026-12-15）：
 * 1. 手动选位置签到太慢：处理层不能再等一遍防检测随机延迟（引擎自己控制延迟）。
 * 2. 「老师的位置」标记不固定在地图上：要每帧跟着地图重算，不能只靠 onViewChange
 *    （高德视图下拖动时容器收不到 pointer 事件）。
 *
 * 不联网：源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8').replace(/\r\n/g, '\n')

test('签到处理层支持跳过防检测随机延迟，手机端手动签到不再干等', () => {
  const handler = read('src', 'handlers', 'checkin-handler.ts')
  assert.ok(handler.includes('skipDelay?: boolean'), 'handle 没有 skipDelay 选项')
  assert.ok(
    handler.includes('if (!opts?.skipDelay && this.config.checkin.antiDetect.enabled'),
    'skipDelay 没有真正跳过随机延迟',
  )
  const engine = read('mobile', 'src', 'engine.ts')
  assert.ok(engine.includes('{ skipDelay: true }'), '手机端引擎没有让处理层跳过随机延迟')
})

test('地图浮层每帧跟随：老师位置标记与图钉都钉在地理坐标上', () => {
  const picker = read('mobile', 'src', 'location-picker.ts')
  // 窗口版：蓝点 + 老师位置标记
  assert.ok(picker.includes('function followOverlays(): void'), '窗口版没有每帧跟随')
  assert.ok(picker.includes('followRaf = requestAnimationFrame(followOverlays)'), '建图后没有启动跟随')
  assert.ok(picker.includes('if (followRaf) cancelAnimationFrame(followRaf)'), '关窗时没有停掉跟随')
  // 内嵌版：选点图钉
  assert.ok(picker.includes('function followPin(): void'), '内嵌版没有每帧跟随')
  assert.ok(picker.includes('pinRaf = requestAnimationFrame(followPin)'), '内嵌版建图后没有启动跟随')
  // 旧的「只靠 onViewChange + rAF 节流」写法不能残留
  assert.ok(!picker.includes('function syncPin(): void'), '内嵌版还在用旧的 syncPin')
  assert.ok(!picker.includes('function syncDeviceDot(): void'), '窗口版还在用旧的 syncDeviceDot')
})

test('待处理卡片不再 30 分钟就过期；定位失败时提醒地图停在旧位置', () => {
  const state = read('src', 'providers', 'sign-state.ts')
  assert.ok(state.includes('const PENDING_LOCATION_TTL = 6 * 60 * 60 * 1000'), '位置待处理项应保留 6 小时')
  assert.ok(
    state.includes('sweepPending(pendingLocation, PENDING_LOCATION_TTL)'),
    '位置待处理项要用自己的过期时间（否则卡片半小时就消失，活动被当成已处理吞掉）',
  )
  const picker = read('mobile', 'src', 'location-picker.ts')
  assert.ok(
    picker.includes("staleNotice = '没能获取当前位置：地图停在上次的位置"),
    '重新定位失败时要提醒用户确认图钉位置',
  )
  assert.ok(picker.includes('const staleHtml = staleNotice ?'), '提醒要显示在列表里')
  assert.ok(picker.includes("staleNotice = ''"), '用户自己动过地图后清掉提醒')
})
