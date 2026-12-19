/**
 * 每课预设位置（src/providers/course-locations.ts）的单元测试。
 *
 * 背景：手机 App 课程页可以给每门课提前设一个预设位置；位置签到时，
 * 活动本身没带教师坐标就用这个位置（教师发了坐标就用教师的）。
 * 实现复用桌面已有的 config.geo.locations 机制，本文件只测纯函数部分
 * （数组变换与校验），不碰 config、不碰文件、不需要 Capacitor。
 */
const test = require('node:test')
const assert = require('node:assert')

const {
  findCourseLocation,
  upsertCourseLocation,
  deleteCourseLocation,
  clampLocationRadius,
} = require('../build/providers/course-locations.js')

const loc = (courseId, lat = 30.1, lon = 120.1, address = 'XX教学楼') => ({
  courseId,
  lat,
  lon,
  address,
})

test('findCourseLocation：按 courseId 精确匹配，数字与字符串互通', () => {
  const list = [loc(111), loc(222), loc('*')]
  assert.strictEqual(findCourseLocation(list, 111).lat, 30.1)
  assert.strictEqual(findCourseLocation(list, '222').lon, 120.1)
  assert.strictEqual(findCourseLocation(list, 333), null)
  assert.strictEqual(findCourseLocation(list, '*').courseId, '*')
  assert.strictEqual(findCourseLocation(null, 111), null)
})

test('upsertCourseLocation：新增一门课的预设位置', () => {
  const r = upsertCourseLocation([loc(111)], 222, { lat: 31.2, lon: 121.2, address: '实验楼' })
  assert.equal(r.ok, true)
  assert.equal(r.locations.length, 2)
  const got = findCourseLocation(r.locations, 222)
  assert.equal(got.lat, 31.2)
  assert.equal(got.address, '实验楼')
})

test('upsertCourseLocation：替换同一门课的旧预设（含按星期分的），通配不受影响', () => {
  const list = [
    loc(111, 30.1, 120.1),
    { ...loc(111, 30.2, 120.2), onlyOnWeekdays: [1, 3] },
    loc('*', 30.9, 120.9),
  ]
  const r = upsertCourseLocation(list, 111, { lat: 31.5, lon: 121.5, address: '新教学楼' })
  assert.equal(r.ok, true)
  // 该课的两条旧记录都被替换，只剩一条新记录；通配还在
  assert.equal(r.locations.filter((e) => String(e.courseId) === '111').length, 1)
  assert.equal(findCourseLocation(r.locations, 111).lat, 31.5)
  assert.equal(findCourseLocation(r.locations, '*').lat, 30.9)
  assert.equal(r.locations.length, 2)
})

test('upsertCourseLocation：不改原数组', () => {
  const list = [loc(111)]
  const r = upsertCourseLocation(list, 222, { lat: 31, lon: 121, address: 'B' })
  assert.equal(list.length, 1)
  assert.equal(r.locations.length, 2)
})

test('upsertCourseLocation：非法经纬度拒绝写入并说明原因', () => {
  const bad1 = upsertCourseLocation([loc(111)], 222, { lat: 100, lon: 121, address: 'B' })
  assert.equal(bad1.ok, false)
  assert.match(bad1.message, /纬度/)
  assert.equal(bad1.locations.length, 1)
  const bad2 = upsertCourseLocation([loc(111)], 222, { lat: 31, lon: 200, address: 'B' })
  assert.equal(bad2.ok, false)
  assert.match(bad2.message, /经度/)
  const bad3 = upsertCourseLocation([loc(111)], 222, { lat: NaN, lon: 121, address: 'B' })
  assert.equal(bad3.ok, false)
})

test('deleteCourseLocation：删除存在与不存在的预设', () => {
  const list = [loc(111), loc(222)]
  const r1 = deleteCourseLocation(list, 111)
  assert.equal(r1.removed, true)
  assert.equal(r1.locations.length, 1)
  assert.equal(findCourseLocation(r1.locations, 111), null)
  const r2 = deleteCourseLocation(list, 333)
  assert.equal(r2.removed, false)
  assert.equal(r2.locations.length, 2)
})

test('clampLocationRadius：漂移半径限制在 5~30 米，默认 10', () => {
  assert.equal(clampLocationRadius(10), 10)
  assert.equal(clampLocationRadius(1), 5)
  assert.equal(clampLocationRadius(500), 30)
  assert.equal(clampLocationRadius(NaN), 10)
  assert.equal(clampLocationRadius(0), 10)
})
