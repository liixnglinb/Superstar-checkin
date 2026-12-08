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
