/**
 * 演示数据（桌面 UI_DEMO=1 与移动 ?demo=1 共用）。
 *
 * 用途：没有真实学习通账号时验证前端（截图、验收自查）。
 * 诚实性：所有演示数据在页面上都标「演示数据」；演示模式不写真实配置与课表。
 * 日期说明：演示课表按真实日历排（周一至周五 × 8 节）；演示记录的时间戳
 * 以「今天」为锚点动态生成（demoTodayOffsets），截图当天总有内容。
 */
import { SLOTS, WEEKDAYS } from './providers/timetable'
import type { AttendanceRecord } from './types'

/** 演示数据统一标记：页面上凡是演示内容都挂这个字样 */
export const DEMO_LABEL = '演示数据'

export const DEMO_SEMESTER_START = '2026-09-07'

export interface DemoCourse {
  courseId: number
  classId: number
  courseName: string
  teacherName: string
  watching: boolean
  isRetired: boolean
  success: number
  fail: number
  healthFail: number
}

export const DEMO_COURSES: DemoCourse[] = [
  { courseId: 1001, classId: 2001, courseName: '高等数学（上）', teacherName: '李老师', watching: true, isRetired: false, success: 12, fail: 1, healthFail: 0 },
  { courseId: 1002, classId: 2002, courseName: '大学物理实验（上）——力学、热学与电磁学综合实验课程', teacherName: '王老师', watching: true, isRetired: false, success: 8, fail: 0, healthFail: 0 },
  { courseId: 1003, classId: 2003, courseName: '程序设计基础（Python）', teacherName: '陈老师', watching: true, isRetired: false, success: 10, fail: 2, healthFail: 0 },
  { courseId: 1004, classId: 2004, courseName: '大学英语（四级强化）', teacherName: '刘老师', watching: true, isRetired: false, success: 9, fail: 0, healthFail: 0 },
  { courseId: 1005, classId: 2005, courseName: '马克思主义基本原理', teacherName: '张老师', watching: false, isRetired: false, success: 5, fail: 1, healthFail: 0 },
  { courseId: 1006, classId: 2006, courseName: '体育（羽毛球）', teacherName: '赵老师', watching: true, isRetired: false, success: 6, fail: 0, healthFail: 0 },
  { courseId: 1007, classId: 2007, courseName: '线性代数', teacherName: '周老师', watching: true, isRetired: true, success: 14, fail: 0, healthFail: 0 },
]

/** 演示课表：周一至周五 × 8 节（courseId 字符串，未填为 null） */
export const DEMO_TIMETABLE: Record<string, (string | null)[]> = {
  '1': ['1001', '1001', '1004', '1004', '1003', '1003', '1005', '1005'],
  '2': ['1002', '1002', '1002', '1001', '1001', '1005', '1005', '1006'],
  '3': ['1003', '1003', '1004', '1004', '1001', '1001', '1006', '1006'],
  '4': ['1001', '1004', '1005', '1005', '1002', '1002', '1003', '1003'],
  '5': ['1004', '1004', '1003', '1003', '1006', '1006', '1001', '1001'],
}

/** 演示记录：以「今天」为锚点的相对偏移（毫秒），截图当天总有内容 */
export interface DemoHistoryRecord {
  courseName: string
  type: 'normal' | 'location' | 'qr'
  result: string
  message: string
  accountName: string
  account: string
  /** 相对今天 0 点的偏移毫秒（负数 = 今天之内，-86400000 起 = 昨天） */
  offsetMs: number
  success: boolean
}

export const DEMO_HISTORY: DemoHistoryRecord[] = [
  { courseName: '高等数学（上）', type: 'normal', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -2 * 3600000, success: true },
  { courseName: '大学英语（四级强化）', type: 'location', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -5 * 3600000, success: true },
  { courseName: '程序设计基础（Python）', type: 'qr', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -86400000 - 3 * 3600000, success: true },
  { courseName: '马克思主义基本原理', type: 'normal', result: '签到失败：活动已结束', message: '签到失败：活动已结束', accountName: '演示账号', account: '13800000000', offsetMs: -2 * 86400000 - 2 * 3600000, success: false },
  { courseName: '大学物理实验（上）——力学、热学与电磁学综合实验课程', type: 'location', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -3 * 86400000 - 4 * 3600000, success: true },
  { courseName: '高等数学（上）', type: 'normal', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -4 * 86400000 - 1 * 3600000, success: true },
  { courseName: '程序设计基础（Python）', type: 'normal', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -5 * 86400000 - 2 * 3600000, success: true },
  { courseName: '体育（羽毛球）', type: 'location', result: 'success', message: '签到成功', accountName: '演示账号', account: '13800000000', offsetMs: -6 * 86400000 - 5 * 3600000, success: true },
]

export const DEMO_ACCOUNTS = [{ username: '13800000000', name: '演示账号', schoolname: '演示大学', alias: '本人' }]

/**
 * 演示出勤记录（AttendanceRecord 口径，三种状态各 3 条）。
 *
 * 诚实性：全部 source 都是「本人记录」——演示数据里永远不出现「官方确认」，
 * 绝不冒充官方回执；status 为「待核对」的记录就是等用户去学习通官方 App 核对。
 * 时间戳以「今天」为锚点动态生成，截图当天总有内容。
 */
export interface DemoAttendanceSeed {
  id: string
  courseId: string
  courseName: string
  type: 'normal' | 'location' | 'qr'
  accountName: string
  /** 相对今天 0 点的偏移毫秒（负数 = 今天之内，-86400000 起 = 昨天） */
  offsetMs: number
  status: AttendanceRecord['status']
  note?: string
}

export const DEMO_ATTENDANCE_SEEDS: DemoAttendanceSeed[] = [
  // 已提醒 ×3：正在监听、已进提醒窗口（不是「已签到」）
  { id: 'demo-r1', courseId: '1001', courseName: '高等数学（上）', type: 'normal', accountName: '演示账号', offsetMs: -1 * 3600000, status: '已提醒', note: '上课前 30 分钟已提醒' },
  { id: 'demo-r2', courseId: '1003', courseName: '程序设计基础（Python）', type: 'qr', accountName: '演示账号', offsetMs: -3 * 3600000, status: '已提醒' },
  { id: 'demo-r3', courseId: '1004', courseName: '大学英语（四级强化）', type: 'normal', accountName: '演示账号', offsetMs: -86400000 - 2 * 3600000, status: '已提醒' },
  // 我已记录 ×3：本地已有签到结果，来源一律本人记录
  { id: 'demo-r4', courseId: '1001', courseName: '高等数学（上）', type: 'normal', accountName: '演示账号', offsetMs: -2 * 3600000, status: '我已记录', note: '签到成功（本地记录）' },
  { id: 'demo-r5', courseId: '1002', courseName: '大学物理实验（上）——力学、热学与电磁学综合实验课程', type: 'location', accountName: '演示账号', offsetMs: -5 * 3600000, status: '我已记录', note: '签到成功（本地记录）' },
  { id: 'demo-r6', courseId: '1006', courseName: '体育（羽毛球）', type: 'location', accountName: '演示账号', offsetMs: -2 * 86400000 - 4 * 3600000, status: '我已记录', note: '签到成功（本地记录）' },
  // 待核对 ×3：本地记录尚未与官方回执核对
  { id: 'demo-r7', courseId: '1003', courseName: '程序设计基础（Python）', type: 'qr', accountName: '演示账号', offsetMs: -4 * 3600000, status: '待核对', note: '请到学习通官方 App 核对' },
  { id: 'demo-r8', courseId: '1005', courseName: '马克思主义基本原理', type: 'normal', accountName: '演示账号', offsetMs: -3 * 86400000 - 1 * 3600000, status: '待核对', note: '签到失败：活动已结束，请核对' },
  { id: 'demo-r9', courseId: '1002', courseName: '大学物理实验（上）——力学、热学与电磁学综合实验课程', type: 'location', accountName: '演示账号', offsetMs: -6 * 86400000 - 5 * 3600000, status: '待核对', note: '请到学习通官方 App 核对' },
]

/** 把演示记录种子换算成带绝对时间戳的 AttendanceRecord（以调用当天的 0 点为锚） */
export function demoAttendanceRecords(now = new Date()): AttendanceRecord[] {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return DEMO_ATTENDANCE_SEEDS.map((s) => {
    const ts = dayStart + s.offsetMs
    const d = new Date(ts)
    const time = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    return {
      id: s.id,
      courseId: s.courseId,
      courseName: s.courseName,
      type: s.type,
      timestamp: ts,
      time,
      accountName: s.accountName,
      status: s.status,
      source: '本人记录' as const,
      note: s.note,
    }
  })
}

/**
 * 过去 7 天（含今天）待核对数量：回答记录页「过去一周多少条待核对」。
 * 返回总数与按日拆分（date 为 MM-DD），供数字回答，不画趋势图。
 */
export function demoPendingLast7Days(now = new Date()): { total: number; byDay: Array<{ date: string; count: number }> } {
  const records = demoAttendanceRecords(now)
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const byDay: Array<{ date: string; count: number }> = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(dayStart - i * 86400000)
    const key = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const count = records.filter((r) => {
      if (r.status !== '待核对') return false
      const rd = new Date(r.timestamp)
      return rd.getFullYear() === d.getFullYear() && rd.getMonth() === d.getMonth() && rd.getDate() === d.getDate()
    }).length
    byDay.push({ date: key, count })
  }
  return { total: byDay.reduce((a, b) => a + b.count, 0), byDay }
}

/** 把相对偏移换算成绝对时间戳（以调用当天的 0 点为锚） */
export function demoHistoryWithTimestamps(now = new Date()): Array<DemoHistoryRecord & { timestamp: number; time: string }> {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return DEMO_HISTORY.map((r) => {
    const ts = dayStart + r.offsetMs
    const d = new Date(ts)
    const time = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    return { ...r, timestamp: ts, time }
  })
}

/** 演示课表 payload（与 GET /api/timetable 返回结构一致） */
export function getDemoTimetablePayload(): {
  table: Record<string, (string | null)[]>
  slots: typeof SLOTS
  weekdays: Array<{ value: number; name: string }>
  courses: Array<{ courseId: string; courseName: string; teacherName: string }>
  status: { total: number; filled: number; complete: boolean; emptySlots: Array<unknown> }
} {
  const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  let filled = 0
  const emptySlots: Array<{ weekday: number; weekdayName: string; slot: number; label: string; time: string }> = []
  for (const d of WEEKDAYS) {
    const arr = DEMO_TIMETABLE[String(d)] || []
    for (let i = 0; i < SLOTS.length; i++) {
      if (arr[i]) filled++
      else emptySlots.push({ weekday: d, weekdayName: WEEKDAY_NAMES[d], slot: i, label: SLOTS[i].label, time: `${SLOTS[i].startText}-${SLOTS[i].endText}` })
    }
  }
  return {
    table: JSON.parse(JSON.stringify(DEMO_TIMETABLE)),
    slots: SLOTS,
    weekdays: WEEKDAYS.map((d) => ({ value: d, name: WEEKDAY_NAMES[d] })),
    courses: DEMO_COURSES.filter((c) => !c.isRetired).map((c) => ({ courseId: String(c.courseId), courseName: c.courseName, teacherName: c.teacherName })),
    status: { total: 40, filled, complete: filled === 40, emptySlots },
  }
}

/** 演示状态（与 getConsoleStatus 返回结构一致，供 UI_DEMO=1 时使用） */
export function getDemoStatus(base: Record<string, unknown>): Record<string, unknown> {
  const history = demoHistoryWithTimestamps()
  const successCount = history.filter((r) => r.success).length
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const todayRecords = history.filter((r) => r.timestamp >= dayStart.getTime())
  const todaySuccess = todayRecords.filter((r) => r.success).length
  // 近 14 天趋势（演示：按记录日期汇总）
  const trend: Array<{ date: string; success: number; fail: number }> = []
  const dayMap = new Map<string, { success: number; fail: number }>()
  for (const r of history) {
    const d = new Date(r.timestamp)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const e = dayMap.get(key) || { success: 0, fail: 0 }
    if (r.success) e.success++
    else e.fail++
    dayMap.set(key, e)
  }
  for (let i = 13; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const e = dayMap.get(key) || { success: 0, fail: 0 }
    trend.push({ date: key.slice(5), success: e.success, fail: e.fail })
  }
  const recent = history.slice(0, 10).map((r) => ({
    time: r.time,
    courseName: r.courseName,
    type: r.type,
    result: r.message,
    accountName: r.accountName,
    timestamp: r.timestamp,
  }))
  return {
    ...base,
    demo: true,
    demoLabel: DEMO_LABEL,
    semesterStart: DEMO_SEMESTER_START,
    attendanceRecords: demoAttendanceRecords(),
    pendingLast7Days: demoPendingLast7Days(),
    accounts: DEMO_ACCOUNTS,
    courses: DEMO_COURSES.map((c) => ({ courseName: c.courseName, courseId: c.courseId, classId: c.classId, teacherName: c.teacherName, isRetired: c.isRetired })),
    watchCourses: [],
    listening: true,
    disabledCourses: ['1005'],
    listeningCount: 5,
    signinWindows: {
      '1001': { known: true, text: '常在 07:35–07:50 签到', samples: 12 },
      '1003': { known: true, text: '常在 14:05–14:20 签到', samples: 10 },
    },
    courseHealth: { '1005': 2 },
    courseStats: DEMO_COURSES.filter((c) => !c.isRetired).map((c) => ({ course: c.courseName, success: c.success, fail: c.fail })),
    accountStats: [{ username: '13800000000', name: '演示账号', success: successCount, fail: history.length - successCount, lastTime: history[0]?.timestamp || 0 }],
    trend,
    recent,
    recordCount: history.length,
    successCount,
    failCount: history.length - successCount,
    todayStats: { total: todayRecords.length, success: todaySuccess, fail: todayRecords.length - todaySuccess },
    cookieValid: true,
    imConnected: false,
    imPlatformDown: true,
    pollWorstDelaySec: 45,
    qrPending: false,
    // P1-3：演示状态里的桌面通知开关按内存配置的真实值返回（base 已带上），
    // 保存后关闭再刷新不再“回滚”到开启；其余演示固定值（quiet/report/preCheck 等）不变。
    notifyDesktop: base.notifyDesktop !== false,
    quiet: { enabled: true, start: '23:00', end: '07:00' },
    report: { enabled: true, hour: 22, weekly: true },
    preCheck: { enabled: true, hour: 7 },
    smartPoll: { enabled: true, dayStart: 8, dayEnd: 22, nightMultiplier: 3 },
    humanDelay: { enabled: false, minSeconds: 30, maxSeconds: 300 },
    confirmBefore: { enabled: false, waitSeconds: 10 },
    collapseSigninDetails: false,
    ringOnNewSignin: false,
  }
}
