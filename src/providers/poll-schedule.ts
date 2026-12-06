/**
 * 轮询排期（纯函数，可单元测试）
 *
 * 背景：IM 实时通道被学习通服务端关闭（/webim/me 返回「系统维护中」，见
 * listeners/im-listener.ts），签到检测目前只能靠轮询。轮询的延迟直接决定
 * 会不会漏签，所以排期规则要做到两点：
 *
 * 1. 上课时段加密：落在某一节课内时用更短的间隔（由基础间隔推导，不引入
 *    新配置项），其余时段沿用原有的白天/夜间智能轮询；
 * 2. 只查当天有课的课：课表已填满时只查当前这一节的课（原有行为）；课表
 *    未填满、但「今天」这一列已填满时，只查今天列出的课；其余情况不限制
 *    （宁可多查，不可漏查）。
 *
 * 最长延迟 = 间隔 + 抖动 + 一轮扫描的处理余量。界面和日志里向用户展示的
 * 「最长延迟约 X 秒」就是这个数。
 */
import { slotAt, getTimetable, SLOTS } from './timetable'

/** 上课时段的轮询间隔下限（毫秒）：基础间隔 / 3，但不低于 5 秒 */
export const CLASS_BOOST_MIN_INTERVAL_MS = 5000
/** 上课时段的轮询抖动下限（毫秒）：基础抖动 / 3 */
export const CLASS_BOOST_MIN_JITTER_MS = 0
/** 一轮扫描的处理余量（秒）：多门课串行请求 + 处理耗时，计入最长延迟 */
export const POLL_PROCESSING_MARGIN_SEC = 10

export interface SmartPollConfig {
  enabled?: boolean
  dayStart?: number
  dayEnd?: number
  nightMultiplier?: number
}

export type PollMode = 'class' | 'day' | 'night'

export interface PollPlan {
  intervalMs: number
  jitterMs: number
  mode: PollMode
  /** 最长检测延迟（秒）：interval + jitter + 处理余量，向上取整 */
  worstDelaySec: number
}

export function worstDetectionDelaySec(intervalMs: number, jitterMs: number): number {
  return Math.ceil((intervalMs + jitterMs) / 1000) + POLL_PROCESSING_MARGIN_SEC
}

/**
 * 按当前时刻算出本轮应使用的轮询间隔。
 *
 * - 落在某一节课内（周一~周五、节次时间窗内）：上课时段加密，间隔取
 *   基础间隔 / 3（下限 5 秒），抖动取基础抖动 / 3；
 * - 白天（dayStart~dayEnd）：基础间隔；
 * - 夜间：基础间隔 × nightMultiplier。
 * smartPoll 关闭时一律返回基础间隔。
 */
export function effectivePollPlan(
  now: Date,
  baseIntervalMs: number,
  baseJitterMs: number,
  smartPoll?: SmartPollConfig,
): PollPlan {
  const base = Math.max(5000, baseIntervalMs)
  const jitter = Math.max(0, baseJitterMs)
  const plan = (intervalMs: number, jitterMs: number, mode: PollMode): PollPlan => ({
    intervalMs,
    jitterMs,
    mode,
    worstDelaySec: worstDetectionDelaySec(intervalMs, jitterMs),
  })

  if (smartPoll?.enabled === false) return plan(base, jitter, 'day')

  // 上课时段加密：只看是否落在节次内（周末 slotAt 恒为 -1，不会误判）
  if (slotAt(now) >= 0) {
    const intervalMs = Math.max(CLASS_BOOST_MIN_INTERVAL_MS, Math.floor(base / 3))
    const jitterMs = Math.max(CLASS_BOOST_MIN_JITTER_MS, Math.floor(jitter / 3))
    return plan(intervalMs, jitterMs, 'class')
  }

  const h = now.getHours()
  const dayStart = smartPoll?.dayStart ?? 8
  const dayEnd = smartPoll?.dayEnd ?? 22
  const mult = smartPoll?.nightMultiplier ?? 3
  if (h >= dayStart && h < dayEnd) return plan(base, jitter, 'day')
  return plan(base * mult, jitter, 'night')
}

/**
 * 今天列出的课程（courseId 列表）。
 *
 * 只有「今天」这一列 8 节全部填满时才返回列表；否则返回 null，表示
 * 「今天的课表不可靠，不要按它过滤」（宁可多查，不可漏查）。
 */
export function coursesToday(now: Date = new Date()): string[] | null {
  const dow = now.getDay()
  if (dow < 1 || dow > 5) return null
  const col = getTimetable()[String(dow)] || []
  if (col.length < SLOTS.length) return null
  for (let i = 0; i < SLOTS.length; i++) {
    if (!col[i]) return null
  }
  return col.map(String)
}

export interface ScanWindow {
  allowed: boolean
  configured: boolean
  courseIds: string[]
}

export interface ShouldScanInput {
  listening: boolean
  disabledCourseIds: Set<string>
  course: { courseId: string | number; classId?: string | number; isRetired?: boolean }
  /** 已知课程的 courseId 列表（用于判断课表里的 ID 是否真实存在） */
  knownCourseIds: string[]
  /** coursesToScanNow(now) 的返回值 */
  scan: ScanWindow
  /** coursesToday(now) 的返回值；null 表示今天的课表不可靠 */
  todayCourseIds: string[] | null
}

/**
 * 某门课这一轮轮询要不要发请求（所有过滤条件集中在这里，便于审查与测试）。
 *
 * 顺序：总开关 → 已结课 → 手动关闭 → 时段 → 课表（已填满：只查当前这一节
 * 的课；未填满但今天已填满：只查今天列出的课；其余：不限制）。
 */
export function shouldScanCourse(input: ShouldScanInput): boolean {
  const { listening, disabledCourseIds, course, knownCourseIds, scan, todayCourseIds } = input
  if (!listening) return false
  if (course.isRetired) return false
  if (disabledCourseIds.has(String(course.courseId))) return false
  if (!scan.allowed) return false

  if (scan.configured) {
    // 已填满：只查当前这一节的课。课表里的 ID 若没有任何一门真实存在
    // （如已删除的课程残留），则不过滤，避免把所有课都静默排除。
    const slotKnown = scan.courseIds.filter(id => knownCourseIds.includes(String(id)))
    if (slotKnown.length > 0 && !slotKnown.includes(String(course.courseId))) return false
    return true
  }

  // 未填满：今天这一列已填满时，只查今天列出的课；否则不限制。
  if (todayCourseIds && todayCourseIds.length > 0 && !todayCourseIds.includes(String(course.courseId))) {
    return false
  }
  return true
}
