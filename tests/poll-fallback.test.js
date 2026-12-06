/**
 * IM 兜底（fix/im-channel-fallback）的回归测试。
 *
 * 背景：学习通服务端关闭了 /webim/me（返回「系统维护中」页），IM 实时通道
 * 不可用，签到检测只能靠轮询。本文件守住兜底逻辑的三条底线：
 *   1. 上课时段轮询加密（基础间隔/3），其余时段沿用白天/夜间智能轮询，
 *      最长延迟可算出来并展示给用户；
 *   2. 课表过滤：已填满只查当前这一节；未填满但今天已填满只查今天的课；
 *      其余情况不限制（宁可多查，不可漏查）；
 *   3. 维护页能被显式识别（而不是当成普通失败反复重连），且 mock 的签到
 *      活动能走到签到引擎入口（handler），已结束的活动不触发。
 *
 * 全部测试都不依赖真实账号与网络。
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  initTimetable,
  saveTimetable,
  SLOTS,
  WEEKDAYS,
} = require('../build/providers/timetable.js')
const {
  effectivePollPlan,
  worstDetectionDelaySec,
  shouldScanCourse,
  coursesToday,
} = require('../build/providers/poll-schedule.js')
const { detectPlatformDownPage } = require('../build/listeners/im-listener.js')
const { PollListener } = require('../build/listeners/poll-listener.js')
const { initSignState } = require('../build/providers/sign-state.js')
const { initWindowStore } = require('../build/providers/signin-window.js')

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poll-fallback-'))
  initTimetable(dir)
  return dir
}

/** 构造本周内某个星期 hh:mm 的 Date（与 timetable.test.js 同款算法） */
function dateOn(dow, hh, mm) {
  const d = new Date()
  const offset = ((dow - d.getDay()) + 7) % 7
  d.setDate(d.getDate() + offset)
  d.setHours(hh, mm, 0, 0)
  return d
}

/** 生成一份填满的课表，指定星期/节次放指定课程 */
function fullTable(assign = {}) {
  const t = {}
  for (const d of WEEKDAYS) t[String(d)] = SLOTS.map(() => 'default-course')
  for (const [k, v] of Object.entries(assign)) {
    const [dow, slot] = k.split('-').map(Number)
    t[String(dow)][slot] = v
  }
  return t
}

// ===================== 轮询排期 =====================

test('上课时段加密：周一 08:00 间隔 10s + 抖动 5s，最长延迟 25 秒', () => {
  const plan = effectivePollPlan(dateOn(1, 8, 0), 30000, 15000, { enabled: true, dayStart: 8, dayEnd: 22, nightMultiplier: 3 })
  assert.equal(plan.mode, 'class')
  assert.equal(plan.intervalMs, 10000)
  assert.equal(plan.jitterMs, 5000)
  assert.equal(plan.worstDelaySec, 25)
})

test('午休时段不加密：周一 13:00 走白天基础间隔，最长延迟 55 秒', () => {
  const plan = effectivePollPlan(dateOn(1, 13, 0), 30000, 15000, { enabled: true, dayStart: 8, dayEnd: 22, nightMultiplier: 3 })
  assert.equal(plan.mode, 'day')
  assert.equal(plan.intervalMs, 30000)
  assert.equal(plan.jitterMs, 15000)
  assert.equal(plan.worstDelaySec, 55)
})

test('夜间放宽：周一 23:00 间隔 ×3，最长延迟 115 秒', () => {
  const plan = effectivePollPlan(dateOn(1, 23, 0), 30000, 15000, { enabled: true, dayStart: 8, dayEnd: 22, nightMultiplier: 3 })
  assert.equal(plan.mode, 'night')
  assert.equal(plan.intervalMs, 90000)
  assert.equal(plan.worstDelaySec, 115)
})

test('smartPoll 关闭时不加密：周一 08:00 也用基础间隔', () => {
  const plan = effectivePollPlan(dateOn(1, 8, 0), 30000, 15000, { enabled: false })
  assert.equal(plan.mode, 'day')
  assert.equal(plan.intervalMs, 30000)
})

test('加密由基础间隔推导：基础 60s 时上课间隔 20s，下限 5s', () => {
  assert.equal(effectivePollPlan(dateOn(1, 8, 0), 60000, 15000).intervalMs, 20000)
  assert.equal(effectivePollPlan(dateOn(1, 8, 0), 9000, 0).intervalMs, 5000)
})

test('最长延迟 = 间隔 + 抖动 + 10 秒处理余量', () => {
  assert.equal(worstDetectionDelaySec(10000, 5000), 25)
  assert.equal(worstDetectionDelaySec(30000, 15000), 55)
  assert.equal(worstDetectionDelaySec(90000, 15000), 115)
})

// ===================== 今天有课的课 =====================

test('coursesToday：今天这一列填满时返回今天的 8 门课', () => {
  freshStore()
  saveTimetable(fullTable({ '1-0': 'math', '1-1': 'english' }))
  const today = coursesToday(dateOn(1, 8, 0))
  assert.ok(Array.isArray(today))
  assert.equal(today.length, 8)
  assert.equal(today[0], 'math')
  assert.equal(today[1], 'english')
})

test('coursesToday：今天这一列没填满时返回 null（不按不可靠的课表过滤）', () => {
  const dir = freshStore()
  const partial = fullTable()
  partial['1'] = ['math', null, 'english', null, null, null, null, null]
  fs.writeFileSync(path.join(dir, 'timetable.json'), JSON.stringify(partial))
  initTimetable(dir)
  assert.equal(coursesToday(dateOn(1, 8, 0)), null)
})

test('coursesToday：周末返回 null', () => {
  freshStore()
  saveTimetable(fullTable())
  assert.equal(coursesToday(dateOn(6, 10, 0)), null)
})

// ===================== 扫描判定 =====================

function scanInput(overrides = {}) {
  return {
    listening: true,
    disabledCourseIds: new Set(),
    course: { courseId: '101', classId: '202' },
    knownCourseIds: ['101', '102'],
    scan: { allowed: true, configured: false, courseIds: [] },
    todayCourseIds: null,
    ...overrides,
  }
}

test('shouldScanCourse：总开关/已结课/手动关闭/时段外一律不扫', () => {
  assert.equal(shouldScanCourse(scanInput({ listening: false })), false)
  assert.equal(shouldScanCourse(scanInput({ course: { courseId: '101', isRetired: true } })), false)
  assert.equal(shouldScanCourse(scanInput({ disabledCourseIds: new Set(['101']) })), false)
  assert.equal(shouldScanCourse(scanInput({ scan: { allowed: false, configured: false, courseIds: [] } })), false)
})

test('shouldScanCourse：课表已填满时只扫当前这一节的课', () => {
  const scan = { allowed: true, configured: true, courseIds: ['101'] }
  assert.equal(shouldScanCourse(scanInput({ scan })), true)
  assert.equal(shouldScanCourse(scanInput({ scan, course: { courseId: '102' } })), false)
})

test('shouldScanCourse：课表已填满但当前这一节的 ID 没有任何真实课程时不过滤', () => {
  const scan = { allowed: true, configured: true, courseIds: ['999'] }
  assert.equal(shouldScanCourse(scanInput({ scan })), true)
  assert.equal(shouldScanCourse(scanInput({ scan, course: { courseId: '102' } })), true)
})

test('shouldScanCourse：课表未填满、今天已填满时只扫今天列出的课', () => {
  assert.equal(shouldScanCourse(scanInput({ todayCourseIds: ['101', '103'] })), true)
  assert.equal(shouldScanCourse(scanInput({ todayCourseIds: ['102', '103'] })), false)
  assert.equal(shouldScanCourse(scanInput({ todayCourseIds: null })), true)
})

// ===================== 维护页识别 =====================

test('detectPlatformDownPage：同时含「系统维护中」与「功能暂时无法使用」才算平台未开放', () => {
  assert.equal(detectPlatformDownPage('<html>系统维护中，功能暂时无法使用</html>'), true)
  assert.equal(detectPlatformDownPage('<html><div id="myToken">abc123</div></html>'), false)
  assert.equal(detectPlatformDownPage('系统维护中'), false)
  assert.equal(detectPlatformDownPage(''), false)
  assert.equal(detectPlatformDownPage(null), false)
})

// ===================== 轮询 mock 自测 =====================

test('PollListener 注入 mock 活动：未结束的签到走到 handler，已结束的不触发', async () => {
  const dir = freshStore()
  initSignState(dir)
  initWindowStore(dir)
  const now = Date.now()
  const acts = [
    { activeId: 'a1', activeType: 2, name: '签到', startTime: now - 1000, endTime: now + 60000, status: 1 },
    { activeId: 'a2', activeType: 2, name: '签到', startTime: now - 3600000, endTime: now - 1000, status: 2 },
  ]
  const seen = []
  let fetchCalls = 0
  const pl = new PollListener(100, 0, async (cookie, courseId, classId) => {
    fetchCalls++
    assert.equal(cookie, 'fake-cookie')
    assert.equal(String(courseId), '101')
    assert.equal(String(classId), '202')
    return acts
  })
  pl.onActivity((aid, courseId, classId, courseName) => {
    seen.push({ aid, courseId, classId, courseName })
  })
  pl.start(() => 'fake-cookie', [{ courseId: '101', classId: '202', courseName: '高数' }], () => true)
  await new Promise(r => setTimeout(r, 450))
  pl.stop()
  assert.ok(fetchCalls >= 1, '至少跑了一轮轮询')
  assert.ok(seen.length >= 1, '未结束的签到应触发 handler')
  assert.ok(seen.every(s => s.aid === 'a1'), '已结束的签到（a2）不应触发 handler')
  assert.equal(seen[0].courseId, 101)
  assert.equal(seen[0].classId, 202)
  assert.equal(seen[0].courseName, '高数')
})
