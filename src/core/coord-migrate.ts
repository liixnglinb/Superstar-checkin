/**
 * 已保存位置的坐标口径迁移：WGS-84 → GCJ-02（高德）。
 *
 * 背景：v3.18.0 起地图选点改用高德地图，学习通教师端发布的坐标也是高德口径，
 * 所以本项目统一用 GCJ-02 存位置。升级前存下来的位置都是 WGS-84，
 * 首次启动时整体转换一次，并把 config.geo.coordSystem 写成 'gcj02'，
 * 之后不再重复转换（避免二次偏移）。
 */

import { logger } from '../utils/logger'
import { wgs84ToGcj02 } from '../utils/gcj'
import { listCommonLocations, saveCommonLocations } from '../providers/common-locations'
import type { AppConfig } from '../types'

export interface CoordMigrateResult {
  /** 是否执行了迁移（已迁移过则为 false） */
  changed: boolean
  /** 转换了多少条课程预设位置 */
  configCount: number
  /** 转换了多少条常用位置 */
  commonCount: number
}

const DONE: CoordMigrateResult = { changed: false, configCount: 0, commonCount: 0 }

export function migrateLocationsToGcj02(config: AppConfig, dataDir: string): CoordMigrateResult {
  const geo: any = config?.geo
  if (!geo) return DONE
  if (geo.coordSystem === 'gcj02') return DONE

  let configCount = 0
  const locations: any[] = Array.isArray(geo.locations) ? geo.locations : []
  for (const loc of locations) {
    if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) continue
    const g = wgs84ToGcj02(loc.lat, loc.lon)
    loc.lat = g.lat
    loc.lon = g.lon
    configCount++
  }

  let commonCount = 0
  try {
    const list = listCommonLocations(dataDir)
    if (list.length) {
      for (const item of list) {
        const g = wgs84ToGcj02(item.lat, item.lon)
        item.lat = g.lat
        item.lon = g.lon
      }
      if (saveCommonLocations(dataDir, list)) commonCount = list.length
    }
  } catch (e: any) {
    logger.warn(`常用位置坐标迁移失败（保持原样）: ${e.message}`)
  }

  geo.coordSystem = 'gcj02'
  logger.info(`位置坐标已迁移到高德口径（GCJ-02）：课程预设 ${configCount} 条，常用位置 ${commonCount} 条`)
  return { changed: true, configCount, commonCount }
}
