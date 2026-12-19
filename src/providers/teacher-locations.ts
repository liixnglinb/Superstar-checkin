/**
 * 老师最近发布的位置签到坐标（每门课只记最近一次）。
 *
 * 用途：
 *   · 收到位置签到后，在「最近签到」卡片上点「选择位置」时，地图上直接标出老师发布的位置；
 *   · 在课程里设置预设位置时，把这门课最近一次老师发布的位置显示出来，可以一键填入。
 *
 * 设计：以 dataDir 为根读写 `teacher-locations.json`，对外仍是纯函数（测试用临时目录就能验证）；
 * 读路径带模块级缓存（写时失效，见 loadList），文件损坏 / 混入无效记录时先备份原件再从有效记录开始，
 * 绝不丢原文件。
 */

import * as fs from 'fs'
import * as path from 'path'
import { logger } from '../utils/logger'
import { writeFileAtomic } from '../utils/fs'

export interface TeacherLocation {
  /** 课程编号（统一按字符串存，数字与字符串互通） */
  courseId: string
  courseName: string
  /** 纬度（GCJ-02，与学习通教师坐标同口径）；活动没带坐标时没有这个字段 */
  lat?: number
  /** 经度（GCJ-02）；活动没带坐标时没有这个字段 */
  lon?: number
  /** 老师填的地址文字（可能为空） */
  address: string
  /** 老师设置的可签到范围（米，原样保存活动下发的字符串） */
  range: string
  /** 来自哪个签到活动 */
  aid: string
  /** 记录时间戳 */
  at: number
}

const FILE_NAME = 'teacher-locations.json'
/** 最多保留多少门课（超出时丢掉最久没更新的） */
const MAX_COURSES = 200

function filePath(dataDir: string): string {
  return path.join(dataDir || './data', FILE_NAME)
}

function isValidLocation(v: any): v is TeacherLocation {
  if (!v || typeof v !== 'object') return false
  if (typeof v.courseId !== 'string' || !v.courseId) return false
  // 坐标要么都没有（老师没选点，只留地址），要么两个都是合法数
  const hasLat = v.lat !== undefined && v.lat !== null
  const hasLon = v.lon !== undefined && v.lon !== null
  if (hasLat !== hasLon) return false
  if (!hasLat) return true
  return (
    typeof v.lat === 'number' &&
    Number.isFinite(v.lat) &&
    v.lat >= -90 &&
    v.lat <= 90 &&
    typeof v.lon === 'number' &&
    Number.isFinite(v.lon) &&
    v.lon >= -180 &&
    v.lon <= 180
  )
}

/** 读出全部记录（新的在前）；文件不存在 / 损坏时返回 []（损坏文件先备份）。 */
export function listTeacherLocations(dataDir: string): TeacherLocation[] {
  // 调用方会改返回的数组 / 对象（recordTeacherLocation 里 unshift），所以给一份浅拷贝
  return loadList(filePath(dataDir)).map((t) => ({ ...t }))
}

/**
 * 模块级缓存（按文件路径）：一次界面重绘会调 5~6 次（每个待处理项一次），
 * 每次都整文件读盘 + 解析 + 排序太浪费；写路径（recordTeacherLocation）负责让缓存失效。
 * 只有「干净」的读取才进缓存：文件损坏 / 混入无效记录时保持原行为（每次重读 + 备份原件）。
 */
const listCache = new Map<string, TeacherLocation[]>()

function loadList(file: string): TeacherLocation[] {
  const cached = listCache.get(file)
  if (cached) return cached
  try {
    if (!fs.existsSync(file)) {
      listCache.set(file, [])
      return []
    }
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!Array.isArray(raw)) throw new Error('数据不是数组')
    const valid = raw.filter(isValidLocation)
    const sorted = valid.sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
    if (valid.length !== raw.length) {
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        /* 备份失败也不阻塞读取 */
      }
      logger.warn('老师位置数据包含无效记录，已保留原件并跳过无效记录')
      return sorted
    }
    listCache.set(file, sorted)
    return sorted
  } catch (e: any) {
    logger.warn(`老师位置数据读取失败（将从空记录开始）: ${e.message}`)
    if (fs.existsSync(file)) {
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        /* 备份失败也不阻塞读取 */
      }
    }
    return []
  }
}

/** 这门课最近一次老师发布的位置；没有记录返回 null。 */
export function getTeacherLocation(dataDir: string, courseId: number | string): TeacherLocation | null {
  const id = String(courseId ?? '').trim()
  if (!id) return null
  const found = loadList(filePath(dataDir)).find((t) => t.courseId === id)
  // 缓存里的对象不能直接给出去：调用方拿到的是一份拷贝
  return found ? { ...found } : null
}

export interface RecordTeacherLocationInput {
  courseId: number | string
  courseName?: string
  /** 坐标（高德口径）；活动没带教师坐标时可以不传，只记地址与范围 */
  lat?: number
  lon?: number
  address?: string
  range?: string
  aid?: number | string
}

/**
 * 记下这门课老师刚发布的签到位置（同一门课只留最近一次）。
 * 坐标非法 / 写盘失败返回 false，不抛错 —— 记录失败绝不能影响签到本身。
 */
export function recordTeacherLocation(dataDir: string, input: RecordTeacherLocationInput): boolean {
  const courseId = String(input?.courseId ?? '').trim()
  if (!courseId) return false
  const hasCoords = input?.lat !== undefined && input?.lat !== null && input?.lon !== undefined && input?.lon !== null
  let lat: number | undefined
  let lon: number | undefined
  if (hasCoords) {
    lat = Number(input.lat)
    lon = Number(input.lon)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return false
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) return false
  }

  const list = listTeacherLocations(dataDir).filter((t) => t.courseId !== courseId)
  list.unshift({
    courseId,
    courseName: String(input.courseName ?? ''),
    ...(lat !== undefined && lon !== undefined ? { lat, lon } : {}),
    address: String(input.address ?? ''),
    range: String(input.range ?? ''),
    aid: String(input.aid ?? ''),
    at: Date.now(),
  })
  const next = list.slice(0, MAX_COURSES)
  const file = filePath(dataDir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writeFileAtomic(file, JSON.stringify(next, null, 2))
    // 写成功：缓存里的旧列表作废（写失败时文件没变，缓存仍然有效）
    listCache.delete(file)
    return true
  } catch (e: any) {
    logger.warn(`老师位置记录写入失败: ${e.message}`)
    return false
  }
}
