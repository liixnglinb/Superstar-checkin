/**
 * 教学周计算（桌面 + 移动共用，纯函数，不依赖 Node）。
 *
 * 规则：周一为周首；学期开始日期所在的周为第 1 周；
 * 教学周 = 目标日期所在周一与学期开始周周一相差的整周数 + 1。
 * 学期开始前返回 null（调用方显示「教学周未设置」或「学期未开始」，不编周数）。
 */
export function mondayOf(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const dow = out.getDay() // 0=周日
  const delta = dow === 0 ? -6 : 1 - dow
  out.setDate(out.getDate() + delta)
  return out
}

/** 学期开始日期（'YYYY-MM-DD'）→ 目标日期的教学周；无效输入或学期未开始返回 null */
export function teachingWeekNumber(semesterStart: string | null | undefined, at: Date): number | null {
  if (!semesterStart) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(semesterStart.trim())
  if (!m) return null
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(start.getTime())) return null
  const startMonday = mondayOf(start)
  const atMonday = mondayOf(at)
  const diffDays = Math.round((atMonday.getTime() - startMonday.getTime()) / 86400000)
  if (diffDays < 0) return null
  return Math.floor(diffDays / 7) + 1
}

/** 教学周展示文案：有周数显示「第 N 周」，否则返回 null（调用方自行决定提示） */
export function teachingWeekLabel(semesterStart: string | null | undefined, at: Date): string | null {
  const n = teachingWeekNumber(semesterStart, at)
  return n === null ? null : `第 ${n} 周`
}

export interface TeachingWeekDates {
  week: number
  /** 本周周一 0 点 */
  monday: Date
  /** 本周周日 0 点 */
  sunday: Date
  /** 周一至周日的 7 个日期（均为当天 0 点） */
  days: Date[]
}

/**
 * 第 N 周的日期范围（周一为周首）。week < 1、日期无效或学期开始日期
 * 无效时返回 null。由同一份学期开始日期算出，桌面与移动共用。
 */
export function teachingWeekDates(semesterStart: string | null | undefined, week: number): TeachingWeekDates | null {
  if (!semesterStart || !Number.isInteger(week) || week < 1) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(semesterStart.trim())
  if (!m) return null
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(start.getTime())) return null
  const monday = mondayOf(start)
  monday.setDate(monday.getDate() + (week - 1) * 7)
  const days: Date[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)
    days.push(d)
  }
  return { week, monday: days[0], sunday: days[6], days }
}

/** 第 N 周、星期 weekday（1=周一 … 7=周日）的日期；无效输入返回 null */
export function teachingWeekDayDate(semesterStart: string | null | undefined, week: number, weekday: number): Date | null {
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return null
  const range = teachingWeekDates(semesterStart, week)
  return range ? range.days[weekday - 1] : null
}
