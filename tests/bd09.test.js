/**
 * 位置签到坐标口径回归测试（2026-12-15 实测出来的根因）：
 *
 * 学习通位置签到的服务端按**百度口径（BD-09）**比对距离，而我们的地图用高德瓦片（GCJ-02）。
 * 同一个位置按高德口径提交报「距教师指定签到地点 1215 米」，转成百度口径后直接落在范围内。
 * 所以：提交前必须 GCJ-02 → BD-09；服务端下发的老师坐标要 BD-09 → GCJ-02 才能摆到高德地图上。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const build = (...p) => path.join(repoRoot, 'build', ...p)
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

const { gcj02ToBd09, bd09ToGcj02 } = require(build('utils', 'gcj.js'))

test('百度口径换算：与实测值一致，且能往返回高德口径', () => {
  const g = { lat: 27.712516, lon: 112.000255 }
  const b = gcj02ToBd09(g.lat, g.lon)
  // 实测：这一组换算后是 (27.718342, 112.006790)，服务端判定「在范围内」
  assert.ok(Math.abs(b.lat - 27.718342) < 1e-5, `纬度 ${b.lat}`)
  assert.ok(Math.abs(b.lon - 112.00679) < 1e-5, `经度 ${b.lon}`)
  const back = bd09ToGcj02(b.lat, b.lon)
  assert.ok(Math.abs(back.lat - g.lat) < 2e-5 && Math.abs(back.lon - g.lon) < 2e-5, '往返应回到原值')
  // 两种口径在这里差几百米（实测约 900 米）
  const dLat = (b.lat - g.lat) * 111320
  const dLon = (b.lon - g.lon) * 111320 * Math.cos((g.lat * Math.PI) / 180)
  assert.ok(Math.hypot(dLat, dLon) > 300, '两种口径应相差几百米')
})

test('提交前转百度口径；老师坐标记到地图前转回高德口径', () => {
  const core = readSource(path.join(repoRoot, 'src', 'core', 'checkin-engine.ts'))
  assert.ok(core.includes("import { gcj02ToBd09 } from '../utils/gcj'"), '引擎没有引入换算')
  assert.ok(core.includes('const bd = gcj02ToBd09(presetLat, presetLon)'), '提交前没有换算成百度口径')
  assert.ok(core.includes('latitude: drifted.lat, longitude: drifted.lon'), '漂移后提交')
  const mobile = readSource(path.join(repoRoot, 'mobile', 'src', 'engine.ts'))
  assert.ok(mobile.includes('const g = t ? bd09ToGcj02(t.lat, t.lon) : null'), '老师坐标没有换算回高德口径')
})
