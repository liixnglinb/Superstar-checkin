/**
 * 常用位置（Misaka 竞品功能对齐 · UI 缺口）
 *
 * 对标 Misaka 小程序「常用信息配置 → 常用位置」：用户把常去的教室/教学楼
 * 存成快捷位置，手机上传页点一个就填入坐标显示区，控制台可新增/删除。
 *
 * 开源免费、无广告、无会员 —— 本模块只存用户自己的位置，不做任何付费墙。
 *
 * 设计：
 *   · 以 dataDir 为根读写 `common-locations.json`，对外仍是纯函数（服务端无需在
 *     index.ts 里接初始化，也方便测试用临时目录直接验证）；读路径带模块级缓存
 *     （写时失效，见 loadList）。
 *   · 损坏文件：备份为 `.corrupt-<时间戳>` 后从空列表开始，绝不丢原文件。
 *   · 上限 50 条：够一个学期的教室用，也防文件无限膨胀。
 */

import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { logger } from '../utils/logger'
import { writeFileAtomic } from '../utils/fs'

export interface CommonLocation {
  /** 稳定 id（新增时生成，删除时凭它定位） */
  id: string
  /** 名称，如「主教 301」 */
  name: string
  /** 纬度 -90 ~ 90 */
  lat: number
  /** 经度 -180 ~ 180 */
  lon: number
  /** 地址文字（可选，如「湖南省娄底市娄星区长青街道学院路」） */
  address: string
}

/** 最多保存的常用位置数 */
export const MAX_COMMON_LOCATIONS = 50

const FILE_NAME = 'common-locations.json'

function filePath(dataDir: string): string {
  return path.join(dataDir || './data', FILE_NAME)
}

function isValidLocation(v: any): v is CommonLocation {
  return !!v && typeof v === 'object' &&
    typeof v.id === 'string' && v.id.length > 0 &&
    typeof v.name === 'string' && v.name.trim().length > 0 &&
    typeof v.lat === 'number' && Number.isFinite(v.lat) && v.lat >= -90 && v.lat <= 90 &&
    typeof v.lon === 'number' && Number.isFinite(v.lon) && v.lon >= -180 && v.lon <= 180 &&
    typeof v.address === 'string'
}

/** 读出全部常用位置；文件不存在/损坏时返回 []（损坏文件先备份）。 */
export function listCommonLocations(dataDir: string): CommonLocation[] {
  // 调用方会改返回的对象（坐标口径迁移就是原地改完再 saveCommonLocations），所以给一份浅拷贝
  return loadList(filePath(dataDir)).map((l) => ({ ...l }))
}

/**
 * 模块级缓存（按文件路径）：界面一次重绘会调 5~6 次，每次整文件读盘 + 解析太浪费；
 * 写路径（persist）负责让缓存失效。
 * 只有「干净」的读取才进缓存：文件损坏 / 混入无效记录时保持原行为（每次重读 + 备份原件）。
 */
const listCache = new Map<string, CommonLocation[]>()

function loadList(file: string): CommonLocation[] {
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
    if (valid.length !== raw.length) {
      fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
      logger.warn('常用位置数据包含无效记录，已保留原件并跳过无效记录')
      return valid
    }
    listCache.set(file, valid)
    return valid
  } catch (e: any) {
    logger.warn(`常用位置数据读取失败（将从空列表开始）: ${e.message}`)
    if (fs.existsSync(file)) {
      try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`) } catch (_) { /* 备份失败也不阻塞读取 */ }
    }
    return []
  }
}

function persist(dataDir: string, list: CommonLocation[]): void {
  const file = filePath(dataDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(list, null, 2))
  // 写成功：缓存里的旧列表作废
  listCache.delete(file)
}

export interface AddLocationInput {
  name: string
  lat: number
  lon: number
  address?: string
}

export type AddLocationResult =
  | { ok: true; location: CommonLocation }
  | { ok: false; message: string }

/** 新增一个常用位置（校验失败返回 ok:false + 原因，不抛错）。 */
export function addCommonLocation(dataDir: string, input: AddLocationInput): AddLocationResult {
  const name = String(input?.name ?? '').trim()
  if (!name) return { ok: false, message: '请填写位置名称' }
  if (name.length > 32) return { ok: false, message: '位置名称不能超过 32 个字符' }
  const lat = Number(input?.lat)
  const lon = Number(input?.lon)
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return { ok: false, message: '纬度需在 -90 ~ 90 之间' }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) return { ok: false, message: '经度需在 -180 ~ 180 之间' }
  const address = String(input?.address ?? '').trim()
  if (address.length > 200) return { ok: false, message: '地址文字不能超过 200 个字符' }

  const list = listCommonLocations(dataDir)
  if (list.length >= MAX_COMMON_LOCATIONS) return { ok: false, message: `常用位置最多保存 ${MAX_COMMON_LOCATIONS} 条，请先删除不用的` }
  const location: CommonLocation = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
    name,
    lat,
    lon,
    address,
  }
  list.push(location)
  try {
    persist(dataDir, list)
  } catch (e: any) {
    return { ok: false, message: `保存失败: ${e.message}` }
  }
  return { ok: true, location }
}

/**
 * 整表覆盖写回（坐标口径迁移这类批量改写用）。
 * 无效记录直接丢掉；写盘失败返回 false，原文件保持不动。
 */
export function saveCommonLocations(dataDir: string, list: CommonLocation[]): boolean {
  const valid = (Array.isArray(list) ? list : []).filter(isValidLocation)
  try {
    persist(dataDir, valid)
    return true
  } catch (e: any) {
    logger.warn(`常用位置写回失败: ${e.message}`)
    return false
  }
}

/** 按 id 删除一个常用位置；不存在返回 false（调用方回 404）。 */
export function deleteCommonLocation(dataDir: string, id: string): boolean {
  const list = listCommonLocations(dataDir)
  const next = list.filter(l => l.id !== String(id))
  if (next.length === list.length) return false
  persist(dataDir, next)
  return true
}
