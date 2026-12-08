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

/** 加载官方 Loader 并初始化 AMap（带 Geocoder 插件）；失败返回 null，不抛错 */
export function loadAmap(): Promise<any | null> {
  if (!hasAmap()) return Promise.resolve(null)
  if (loading) return loading
  loading = new Promise((resolve) => {
    const fail = (why: string) => {
      console.warn(`[amap] 加载失败，回落免 key 地图：${why}`)
      resolve(null)
    }
    try {
      const w = window as any
      // 2021-12-02 之后申请的 key 必须配安全密钥，否则报 INVALID_USER_SCODE、地图白屏
      if (SECURITY_CODE) w._AMapSecurityConfig = { securityJsCode: SECURITY_CODE }
      const boot = () => {
        try {
          w.AMapLoader.load({ key: KEY, version: '2.0', plugins: ['AMap.Geocoder'] })
            .then((AMap: any) => resolve(AMap))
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

/** 逆地理编码：经纬度 → 中文地址（失败返回空串，调用方保留用户手填内容） */
export function reverseGeocode(AMap: any, lat: number, lon: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      const geocoder = new AMap.Geocoder()
      geocoder.getAddress([lon, lat], (status: string, result: any) => {
        if (status === 'complete' && result?.regeocode?.formattedAddress) {
          resolve(String(result.regeocode.formattedAddress))
        } else {
          resolve('')
        }
      })
    } catch {
      resolve('')
    }
  })
}
