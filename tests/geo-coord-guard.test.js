/**
 * 位置签到坐标防呆回归测试（2026-12-15 实测出来的坑）：
 *
 * 老师没选点时，活动详情接口的 `latitude` / `longitude` 会下发 **-1** 当占位值（其余字段是空串）。
 * 旧代码只挡 0 和 NaN，把 -1 当成有效教师坐标，于是：
 *   · 用户在卡片上选的位置（课程预设）被完全顶掉；
 *   · 实际提交的是 (-1, -1)，服务端回「距教师指定签到地点 1.2303898E7 米」。
 *
 * 不联网：纯函数实测 + 源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const build = (...p) => path.join(repoRoot, 'build', ...p)
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

const { pickCoordinate, isUsableCoord } = require(build('core', 'checkin-engine.js'))

test('pickCoordinate：占位值 -1 视为无效，空串 / 0 / 非数字照旧无效', () => {
  assert.equal(pickCoordinate(''), null)
  assert.equal(pickCoordinate('', '0', '-1'), null)
  assert.equal(pickCoordinate('-1'), null)
  assert.equal(pickCoordinate(undefined, null, 'abc'), null)
  // 后面还有真坐标时照样能挑出来
  assert.equal(pickCoordinate('', '-1', '27.7'), 27.7)
  assert.equal(pickCoordinate('112.0'), 112)
})

test('isUsableCoord：-1 / 0 / 越界 / 非数字都不能拿去签到', () => {
  assert.equal(isUsableCoord(-1, -1), false)
  assert.equal(isUsableCoord(-1, 112), false)
  assert.equal(isUsableCoord(27.7, -1), false)
  assert.equal(isUsableCoord(0, 112), false)
  assert.equal(isUsableCoord(27.7, 0), false)
  assert.equal(isUsableCoord(91, 112), false)
  assert.equal(isUsableCoord(27.7, 181), false)
  assert.equal(isUsableCoord(NaN, 112), false)
  assert.equal(isUsableCoord(27.7, 112), true)
})

test('src/core/checkin-engine.ts：位置签到只用预设位置，提交前用 isUsableCoord 把关', () => {
  const source = readSource(path.join(repoRoot, 'src', 'core', 'checkin-engine.ts'))
  // 详情：有坐标但不可用（-1 / 越界）时不能当成教师坐标
  assert.ok(
    source.includes('if (lat !== null && lon !== null && isUsableCoord(lat, lon))'),
    '详情解析要成对校验坐标可用性',
  )
  const start = source.indexOf('static async geoCheckin(')
  assert.ok(start >= 0, '找不到 geoCheckin')
  const fn = source.slice(start, source.indexOf('\n  }\n', start))
  assert.ok(fn.includes('this.findConfigLocation(configLocations, courseId)'), '坐标只认课程预设 / 通配')
  assert.ok(fn.includes('if (!isUsableCoord(presetLat, presetLon))'), '预设坐标不可用时不能提交')
  assert.ok(fn.includes('addGpsDrift(lat, lon, radiusM)'), '预设位置加漂移后只提交一次')
  // 2026-12-15 用户要求：选哪就签哪——不用教师坐标顶替、不做三角定位、不用已学坐标
  assert.ok(!fn.includes('geocodeAddress'), '不应再用教师地址做地理编码')
  assert.ok(!source.includes('triangulate'), '不应再有三角定位')
  assert.ok(!source.includes('getLearnedLocation'), '不应再用已学坐标')
})
