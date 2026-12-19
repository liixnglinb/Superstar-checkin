/**
 * WGS-84 ↔ GCJ-02 坐标转换。
 *
 * 手机 GPS 给出的是 WGS-84；高德地图（以及学习通教师端发布的坐标）用的是
 * GCJ-02（国测局加密坐标），两者在国内相差 300~600 米。
 *
 * 本项目自 v3.18.0 起统一用 GCJ-02 存位置：
 *   · 地图选点走高德，取到的就是 GCJ-02；
 *   · 本机 GPS 填坐标前先转成 GCJ-02；
 *   · 签到时直接提交，和教师端坐标同一套口径。
 */

const PI = Math.PI
/** 克拉索夫斯基椭球长半轴（米） */
const A = 6378245.0
/** 第一偏心率平方 */
const EE = 0.00669342162296594323

export interface LatLon {
  lat: number
  lon: number
}

/** 粗略判断是否在中国境外（境外不做偏移，直接原样返回） */
export function outOfChina(lat: number, lon: number): boolean {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret =
    -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLon(x: number, y: number): number {
  let ret =
    300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

/** 保留 6 位小数（约 0.1 米），和选点、存储精度一致 */
function round(p: LatLon): LatLon {
  return { lat: Number(p.lat.toFixed(6)), lon: Number(p.lon.toFixed(6)) }
}

/** WGS-84（GPS 原始坐标）→ GCJ-02（高德 / 学习通） */
export function wgs84ToGcj02(lat: number, lon: number): LatLon {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || outOfChina(lat, lon)) return { lat, lon }
  let dLat = transformLat(lon - 105.0, lat - 35.0)
  let dLon = transformLon(lon - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)
  return round({ lat: lat + dLat, lon: lon + dLon })
}

/**
 * GCJ-02 → WGS-84。
 * 偏移量没有闭式反解，这里用不动点迭代逼近（5 次足够到亚米级）。
 */
export function gcj02ToWgs84(lat: number, lon: number): LatLon {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || outOfChina(lat, lon)) return { lat, lon }
  let wLat = lat
  let wLon = lon
  for (let i = 0; i < 5; i++) {
    const g = wgs84ToGcj02(wLat, wLon)
    wLat += lat - g.lat
    wLon += lon - g.lon
  }
  return round({ lat: wLat, lon: wLon })
}

/** 百度地图在 GCJ-02 之上的二次加密常数 */
const X_PI = (PI * 3000.0) / 180.0

/**
 * GCJ-02（高德）→ BD-09（百度）。
 *
 * 2026-12-15 实测：学习通位置签到的服务端按**百度口径**比对距离——同一个位置
 * 按高德口径提交报「距教师指定签到地点 1215 米」，转成百度口径后直接落在范围内。
 * 我们的地图用高德瓦片（GCJ-02），所以提交前必须换算，否则永远差几百米。
 */
export function gcj02ToBd09(lat: number, lon: number): LatLon {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { lat, lon }
  const z = Math.sqrt(lon * lon + lat * lat) + 0.00002 * Math.sin(lat * X_PI)
  const theta = Math.atan2(lat, lon) + 0.000003 * Math.cos(lon * X_PI)
  return round({ lat: z * Math.sin(theta) + 0.006, lon: z * Math.cos(theta) + 0.0065 })
}

/** BD-09（百度）→ GCJ-02（高德）：把服务端下发的老师坐标摆到高德地图上用 */
export function bd09ToGcj02(lat: number, lon: number): LatLon {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { lat, lon }
  const x = lon - 0.0065
  const y = lat - 0.006
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI)
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI)
  return round({ lat: z * Math.sin(theta), lon: z * Math.cos(theta) })
}
