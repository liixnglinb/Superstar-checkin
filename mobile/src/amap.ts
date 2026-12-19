/**
 * 高德地图 JS API 2.0 加载器。
 *
 * key 与安全密钥由 `mobile/scripts/build-web.mjs` 在打包时从环境变量
 * `AMAP_KEY` / `AMAP_SECURITY_CODE` 注入（`define` 成全局常量），**仓库里不留明文**；
 * CI 用 GitHub Secrets 传参。没配到时 `hasAmap()` 为 false，调用方应回落到
 * 免 key 的瓦片地图（tile-map.ts + geo-search.ts），不要报错、不要白屏。
 *
 * 只用「点地图取经纬度」+「逆地理编码填位置名」两项，不接 PlaceSearch 搜索
 * （搜索额度最小，见高德配额表；以控制台「配额管理」页显示为准）。
 *
 * 坐标系：高德用 GCJ-02。调用方负责在边界上把 WGS-84（手机 GPS / 教师端）转成
 * GCJ-02 再存，本文件不做坐标转换。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

declare const __AMAP_KEY__: string
declare const __AMAP_SECURITY_CODE__: string

const KEY = typeof __AMAP_KEY__ === 'string' ? __AMAP_KEY__ : ''
const SECURITY_CODE = typeof __AMAP_SECURITY_CODE__ === 'string' ? __AMAP_SECURITY_CODE__ : ''

/** 是否配置了高德 key（没配就走免 key 方案） */
export function hasAmap(): boolean {
  return KEY.length > 0
}

let loading: Promise<any | null> | null = null

/** 加载高德的最长等待：超时就回落免 key 瓦片地图，绝不让选点界面一直卡在「正在加载地图」 */
const LOAD_TIMEOUT = 8000

/** 加载官方 Loader 并初始化 AMap（带 Geocoder 插件）；失败 / 超时返回 null，不抛错 */
export function loadAmap(): Promise<any | null> {
  if (!hasAmap()) return Promise.resolve(null)
  if (loading) return loading
  loading = new Promise((resolve) => {
    let settled = false
    const done = (v: any | null) => {
      if (settled) return
      settled = true
      resolve(v)
    }
    const fail = (why: string) => {
      clearTimeout(timer)
      console.warn(`[amap] 加载失败，回落免 key 地图：${why}`)
      done(null)
    }
    const timer = setTimeout(() => fail(`${LOAD_TIMEOUT / 1000} 秒内没加载完`), LOAD_TIMEOUT)
    const finish = (v: any | null) => {
      clearTimeout(timer)
      done(v)
    }
    try {
      const w = window as any
      // 2021-12-02 之后申请的 key 必须配安全密钥，否则报 INVALID_USER_SCODE、地图白屏
      if (SECURITY_CODE) w._AMapSecurityConfig = { securityJsCode: SECURITY_CODE }
      const boot = () => {
        try {
          w.AMapLoader.load({ key: KEY, version: '2.0', plugins: ['AMap.Geocoder'] })
            .then((AMap: any) => finish(AMap))
            .catch((e: any) => fail(e?.message || 'AMapLoader.load 失败'))
        } catch (e: any) {
          fail(e?.message || 'AMapLoader 不可用')
        }
      }
      if (w.AMapLoader) {
        boot()
        return
      }
      const s = document.createElement('script')
      s.src = 'https://webapi.amap.com/loader.js'
      s.async = true
      s.onload = boot
      s.onerror = () => fail('loader.js 网络不可达')
      document.head.appendChild(s)
    } catch (e: any) {
      fail(e?.message || '未知异常')
    }
  })
  return loading
}

export interface AmapPlace {
  /** 地点名（楼栋 / 街道；取不到就用完整地址） */
  name: string
  /** 完整地址 */
  address: string
}

/** 逆地理编码：GCJ-02 经纬度 → 中文地点（失败返回 null，调用方保留用户手填内容） */
export function reverseGeocodePlace(AMap: any, lat: number, lon: number): Promise<AmapPlace | null> {
  return new Promise((resolve) => {
    try {
      const geocoder = new AMap.Geocoder()
      geocoder.getAddress([lon, lat], (status: string, result: any) => {
        const re = result?.regeocode
        const address = String(re?.formattedAddress || '').trim()
        if (status !== 'complete' || !address) {
          resolve(null)
          return
        }
        const ac = re?.addressComponent || {}
        const name =
          String(ac?.building?.name || ac?.streetNumber?.street || ac?.township || '').trim() || address
        resolve({ name, address })
      })
    } catch {
      resolve(null)
    }
  })
}
