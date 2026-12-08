/**
 * 地点搜索 / 反查（OpenStreetMap Nominatim）。
 *
 * 为什么用 Nominatim：全屏选点需要「搜索地点」和「当前位置是什么」两件事，
 * 腾讯 / 高德都要申请 key，本 App 不内置任何第三方密钥；Nominatim 免 key、
 * 支持中文（accept-language=zh-CN）、CORS 放开（实测 access-control-allow-origin: *），
 * 可直接在 WebView 里 fetch。
 *
 * 使用政策（https://operations.osmfoundation.org/policies/nominatim/）：
 *   · 绝对上限 1 请求/秒 —— 这里用串行队列 + 1.1 秒间隔硬性限速
 *   · 结果要缓存，同一查询不重复打
 *   · 必须能识别调用方 —— WebView 会带浏览器 UA，不再额外伪造
 *
 * 已知边界：OSM 在国内的楼栋级 POI 覆盖很弱（校园里的教学楼、宿舍基本没有），
 * 所以「附近地点」常常是空的。这不是请求写错了，是数据源本身没有。
 * 调用方必须处理空数组，不要假设一定有结果。
 */

export interface GeoPoint {
  lat: number
  lon: number
}

export interface GeoPlace extends GeoPoint {
  /** 唯一 id（Nominatim 的 osm_type + osm_id） */
  id: string
  /** 地点名，如「娄底职业技术学院」 */
  name: string
  /** 详细地址（display_name，已去掉开头的 name 部分，避免和 name 重复） */
  address: string
  /** 相对参考点的直线距离（米）；没有参考点时为 undefined */
  distance?: number
}

const ENDPOINT = 'https://nominatim.openstreetmap.org'
/** Nominatim 政策要求 ≤1 请求/秒，留 100ms 余量 */
const MIN_INTERVAL_MS = 1100
const TIMEOUT_MS = 9000
const CACHE_MAX = 60

/** 串行队列：保证任意两次请求之间至少间隔 MIN_INTERVAL_MS */
let chain: Promise<unknown> = Promise.resolve()
let lastAt = 0

const cache = new Map<string, unknown>()

function cacheGet<T>(key: string): T | undefined {
  return cache.get(key) as T | undefined
}

function cacheSet(key: string, value: unknown): void {
  if (cache.size >= CACHE_MAX) {
    // 简单淘汰：删最早插入的一条（Map 保持插入序）
    const first = cache.keys().next()
    if (!first.done) cache.delete(first.value)
  }
  cache.set(key, value)
}

/** 把请求排进串行队列，并在返回后保证间隔 */
function schedule<T>(run: () => Promise<T>): Promise<T> {
  const task = chain.then(async () => {
    const wait = lastAt + MIN_INTERVAL_MS - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    try {
      return await run()
    } finally {
      lastAt = Date.now()
    }
  })
  // 队列本身不能因为某次失败而断掉
  chain = task.catch(() => undefined)
  return task
}

async function fetchJson(url: string): Promise<any> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null
  try {
    const res = await fetch(url, {
      signal: ctrl ? ctrl.signal : undefined,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 两点间球面距离（米），Haversine */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const la1 = toRad(a.lat)
  const la2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** 距离文案：<1km 显示米，否则显示公里（对齐参考图「147m」「1.2km」） */
export function formatDistance(m: number | undefined): string {
  if (m === undefined || !Number.isFinite(m)) return ''
  if (m < 1000) return `${Math.round(m)}m`
  return `${(m / 1000).toFixed(1)}km`
}

function toPlace(raw: any, near?: GeoPoint): GeoPlace | null {
  const lat = Number(raw?.lat)
  const lon = Number(raw?.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const display = String(raw?.display_name || '').trim()
  const rawName = String(raw?.name || '').trim()
  // display_name 常以 name 开头，重复时去掉，避免「XX学校, XX学校, ...」
  let address = display
  if (rawName && display.startsWith(rawName)) {
    address = display.slice(rawName.length).replace(/^[,，\s]+/, '')
  }
  const name = rawName || address.split(',')[0]?.trim() || '未命名地点'
  const place: GeoPlace = {
    id: `${raw?.osm_type || 'x'}${raw?.osm_id || raw?.place_id || ''}`,
    name,
    address,
    // 统一 6 位（约 0.1 米），和地图拖拽取点保持同一精度
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
  }
  if (near) place.distance = distanceMeters(near, place)
  return place
}

/**
 * 按关键词搜索地点。near 给定时按距离排序并填 distance。
 * 失败返回 []（不抛错）—— 选点界面不该因为搜不到就崩。
 *
 * 距离过滤：Nominatim 的中文模糊匹配很弱，查「娄底学院」会返回齐齐哈尔的
 * 「书香府第 10 号楼」（因为它匹配到了「工程学院天桥」）。这类跨省结果对选点
 * 毫无用处，还会让用户以为选对了地方，所以超过 nearDistanceKm 的一律丢掉。
 */
export async function searchPlaces(
  query: string,
  opts: { near?: GeoPoint; limit?: number; nearDistanceKm?: number } = {},
): Promise<GeoPlace[]> {
  const q = query.trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(20, opts.limit ?? 8))
  const maxKm = opts.nearDistanceKm ?? 100
  const nearKey = opts.near ? `${opts.near.lat.toFixed(3)},${opts.near.lon.toFixed(3)}` : '-'
  const key = `s:${q}:${limit}:${nearKey}:${maxKm}`
  const hit = cacheGet<GeoPlace[]>(key)
  if (hit) return hit

  // 有参考点时把视野偏向它，提高「搜附近地名」的命中率
  let url =
    `${ENDPOINT}/search?format=jsonv2&addressdetails=1&accept-language=zh-CN` +
    `&q=${encodeURIComponent(q)}&limit=${limit}`
  if (opts.near) {
    const d = 0.35
    const box = [
      opts.near.lon - d,
      opts.near.lat + d,
      opts.near.lon + d,
      opts.near.lat - d,
    ].join(',')
    url += `&viewbox=${box}`
  }

  try {
    const raw = await schedule(() => fetchJson(url))
    const list = Array.isArray(raw) ? raw : []
    let places = list
      .map((r) => toPlace(r, opts.near))
      .filter((p): p is GeoPlace => !!p)
    if (opts.near) {
      places = places.filter((p) => (p.distance ?? 0) <= maxKm * 1000)
      places.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))
    }
    cacheSet(key, places)
    return places
  } catch {
    return []
  }
}

/**
 * 反查某坐标对应的地点（「当前位置」那一行用）。
 * 失败返回 null。
 */
export async function reversePlace(p: GeoPoint): Promise<GeoPlace | null> {
  const key = `r:${p.lat.toFixed(5)},${p.lon.toFixed(5)}`
  const hit = cacheGet<GeoPlace | null>(key)
  if (hit !== undefined) return hit

  const url =
    `${ENDPOINT}/reverse?format=jsonv2&addressdetails=1&accept-language=zh-CN` +
    `&lat=${p.lat}&lon=${p.lon}&zoom=18`
  try {
    const raw = await schedule(() => fetchJson(url))
    if (!raw || raw.error) {
      cacheSet(key, null)
      return null
    }
    const place = toPlace(raw, p)
    cacheSet(key, place)
    return place
  } catch {
    return null
  }
}
