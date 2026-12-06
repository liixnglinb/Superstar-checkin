/**
 * 每课预设位置（纯函数，可单元测试）。
 *
 * 复用桌面已有的 config.geo.locations 机制：checkin-engine 的
 * findConfigLocation 会按 courseId 匹配（支持 '*' 通配），手机端在这里
 * 增改删，签到引擎不需要任何改动。优先级：教师发布坐标 > 地址地理编码 >
 * 本预设 > 通配 '*' > 降级普通签到。
 *
 * 本模块只做数组变换，不碰 config、不碰文件：移动端 engine.ts 负责
 * 读写 config 并落盘，桌面控制台也可以直接用同一套函数。
 */
import type { GeoLocation } from '../types'

export interface CourseLocationInput {
  lat: number
  lon: number
  address: string
}

/** 找到某门课的预设位置（精确匹配 courseId，不含通配 '*'）。 */
export function findCourseLocation(
  locations: GeoLocation[] | undefined | null,
  courseId: number | string,
): GeoLocation | null {
  if (!Array.isArray(locations)) return null
  return locations.find((e) => String(e.courseId) === String(courseId)) || null
}

/**
 * 设置某门课的预设位置：替换该课原有的全部配置坐标（含按星期分的），
 * 通配 '*' 条目不受影响。返回新数组 + 结果（不改原数组）。
 */
export function upsertCourseLocation(
  locations: GeoLocation[] | undefined | null,
  courseId: number | string,
  input: CourseLocationInput,
): { locations: GeoLocation[]; ok: boolean; message: string } {
  const lat = Number(input?.lat)
  const lon = Number(input?.lon)
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { locations: Array.isArray(locations) ? [...locations] : [], ok: false, message: '纬度需在 -90 ~ 90 之间' }
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return { locations: Array.isArray(locations) ? [...locations] : [], ok: false, message: '经度需在 -180 ~ 180 之间' }
  }
  const address = String(input?.address || '').trim()
  const base = (Array.isArray(locations) ? locations : []).filter(
    (e) => String(e.courseId) !== String(courseId),
  )
  const courseIdNum = Number(courseId)
  base.push({
    courseId: Number.isFinite(courseIdNum) ? courseIdNum : String(courseId),
    lat,
    lon,
    address,
  })
  return { locations: base, ok: true, message: '预设位置已保存' }
}

/** 删除某门课的预设位置；不存在返回 removed:false。 */
export function deleteCourseLocation(
  locations: GeoLocation[] | undefined | null,
  courseId: number | string,
): { locations: GeoLocation[]; removed: boolean } {
  const base = Array.isArray(locations) ? locations : []
  const next = base.filter((e) => String(e.courseId) !== String(courseId))
  return { locations: next, removed: next.length !== base.length }
}

/**
 * 位置签到漂移半径（米）：教师坐标周围随机取点的范围。
 * 限制在 5~30 米——教师设置的签到范围通常只有几十米，半径过大
 * 会直接判“不在可签到范围内”，还会触发三角定位多点试探（服务端日志里
 * 很显眼）。默认 10 米。
 */
export function clampLocationRadius(meters: number): number {
  return Math.min(30, Math.max(5, Math.round(Number(meters) || 10)))
}
