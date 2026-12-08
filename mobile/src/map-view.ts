/**
 * 统一地图视图：优先高德（AMap JS API 2.0），没配 key / 加载失败时回落到免 key 瓦片地图。
 *
 * 对外坐标一律是 GCJ-02（高德口径，与学习通教师坐标一致）：
 *   · 高德视图本身就是 GCJ-02，直接用；
 *   · 瓦片视图内部是 WGS-84 投影，这里在边界上做一次转换，调用方不用关心。
 *
 * 事件约定：
 *   · onCenterChange 只在「用户拖动 / 缩放」后触发；setCenter / setZoom 是程序化移动，不触发
 *     —— 调用方自己在程序化移动后决定要不要重新反查地址；
 *   · onTap 是用户点了一下地图（没拖动），用来「点哪选哪」；
 *   · onViewChange 在任何视图变化后触发（含拖动中），用来刷新图钉 / 蓝点这些浮层。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { createTileMap, type GeoPoint, type TileMapHandle } from './tile-map'
import { loadAmap } from './amap'
import { gcj02ToWgs84, wgs84ToGcj02 } from '../../src/utils/gcj'

export type { GeoPoint }

export interface MapViewOptions {
  /** 初始中心（GCJ-02） */
  center: GeoPoint
  zoom?: number
  /** 底图加载失败（瓦片视图离线时用；高德视图不会触发） */
  onTileError?: () => void
  /** 用户拖动 / 缩放结束 */
  onCenterChange?: (p: GeoPoint) => void
  /** 用户点了一下地图 */
  onTap?: (p: GeoPoint) => void
  /** 任何视图变化（含拖动过程中、程序化移动） */
  onViewChange?: () => void
}

export interface MapView {
  /** 实际用的底图来源 */
  readonly provider: 'amap' | 'tile'
  getCenter(): GeoPoint
  setCenter(p: GeoPoint): void
  getZoom(): number
  setZoom(z: number): void
  /** 经纬度 → 容器内像素 */
  project(p: GeoPoint): { x: number; y: number }
  /** 容器内像素 → 经纬度 */
  unproject(x: number, y: number): GeoPoint
  /** 容器尺寸变了之后重画 */
  render(): void
  destroy(): void
}

const DEFAULT_ZOOM = 16
/** 点选判定：按下到抬起移动不超过 8px、且不超过 600ms 才算「点了一下」 */
const TAP_SLOP = 8
const TAP_MS = 600

function round6(n: number): number {
  return Number(Number(n).toFixed(6))
}

function readLngLat(ll: any): GeoPoint | null {
  if (!ll) return null
  const lat = typeof ll.getLat === 'function' ? ll.getLat() : ll.lat
  const lon = typeof ll.getLng === 'function' ? ll.getLng() : ll.lng
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return null
  return { lat: round6(Number(lat)), lon: round6(Number(lon)) }
}

function samePoint(a: GeoPoint, b: GeoPoint): boolean {
  return Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6
}

/** 建地图视图：先试高德，不可用就回落瓦片地图，绝不抛错、绝不白屏 */
export async function createMapView(container: HTMLElement, opts: MapViewOptions): Promise<MapView> {
  const AMap = await loadAmap()
  if (AMap) {
    try {
      return createAmapView(AMap, container, opts)
    } catch (e: any) {
      console.warn(`[map] 高德地图初始化失败，回落瓦片地图：${e?.message || e}`)
    }
  }
  return createTileView(container, opts)
}

// —————————————————————————— 高德 ——————————————————————————

function createAmapView(AMap: any, container: HTMLElement, opts: MapViewOptions): MapView {
  container.innerHTML = ''
  const map = new AMap.Map(container, {
    center: [opts.center.lon, opts.center.lat],
    zoom: opts.zoom ?? DEFAULT_ZOOM,
    viewMode: '2D',
    resizeEnable: true,
  })

  let destroyed = false
  /** 最近一次程序化设置的中心：事件回来时中心没变就不算用户操作 */
  let programmatic: GeoPoint | null = null

  const center = (): GeoPoint => readLngLat(map.getCenter()) || { ...opts.center }

  const onMoveEnd = (): void => {
    if (destroyed) return
    opts.onViewChange?.()
    const c = center()
    if (programmatic) {
      if (samePoint(c, programmatic)) return
      programmatic = null
    }
    opts.onCenterChange?.(c)
  }

  const onClick = (e: any): void => {
    if (destroyed) return
    const p = readLngLat(e?.lnglat)
    if (p) opts.onTap?.(p)
  }

  map.on('moveend', onMoveEnd)
  map.on('zoomend', onMoveEnd)
  map.on('click', onClick)

  /** 拖动过程中也要让浮层跟着走：DOM 事件比地图事件更稳 */
  const onDomMove = (): void => {
    if (!destroyed) opts.onViewChange?.()
  }
  container.addEventListener('pointermove', onDomMove)
  container.addEventListener('pointerup', onDomMove)

  return {
    provider: 'amap',
    getCenter: center,
    setCenter(p: GeoPoint) {
      programmatic = { lat: p.lat, lon: p.lon }
      map.setCenter([p.lon, p.lat])
      opts.onViewChange?.()
    },
    getZoom: () => Number(map.getZoom()) || DEFAULT_ZOOM,
    setZoom(z: number) {
      map.setZoom(z)
      opts.onViewChange?.()
    },
    project(p: GeoPoint) {
      const px = map.lngLatToContainer([p.lon, p.lat])
      return { x: Number(px?.x ?? 0), y: Number(px?.y ?? 0) }
    },
    unproject(x: number, y: number) {
      return readLngLat(map.containerToLngLat([x, y])) || center()
    },
    render() {
      opts.onViewChange?.()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      container.removeEventListener('pointermove', onDomMove)
      container.removeEventListener('pointerup', onDomMove)
      try {
        map.off('moveend', onMoveEnd)
        map.off('zoomend', onMoveEnd)
        map.off('click', onClick)
        map.destroy()
      } catch {
        /* 高德实例销毁失败不影响节点移除 */
      }
      container.innerHTML = ''
    },
  }
}

// —————————————————————————— 免 key 瓦片（兜底） ——————————————————————————

function createTileView(container: HTMLElement, opts: MapViewOptions): MapView {
  const toWgs = (p: GeoPoint): GeoPoint => gcj02ToWgs84(p.lat, p.lon)
  const toGcj = (p: GeoPoint): GeoPoint => wgs84ToGcj02(p.lat, p.lon)

  const map: TileMapHandle = createTileMap(container, {
    center: toWgs(opts.center),
    zoom: opts.zoom ?? DEFAULT_ZOOM,
    onTileError: opts.onTileError,
    onCenterChange: (p) => opts.onCenterChange?.(toGcj(p)),
  })

  let destroyed = false
  let downId = -1
  let downX = 0
  let downY = 0
  let downAt = 0

  const onDown = (ev: PointerEvent): void => {
    // 定位按钮上的按下不算点选
    if ((ev.target as HTMLElement)?.closest?.('button')) {
      downId = -1
      return
    }
    downId = ev.pointerId
    downX = ev.clientX
    downY = ev.clientY
    downAt = performance.now()
  }

  const onUp = (ev: PointerEvent): void => {
    if (destroyed || ev.pointerId !== downId) return
    downId = -1
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > TAP_SLOP) return
    if (performance.now() - downAt > TAP_MS) return
    const rect = container.getBoundingClientRect()
    opts.onTap?.(toGcj(map.unproject(ev.clientX - rect.left, ev.clientY - rect.top)))
  }

  const onDomMove = (): void => {
    if (!destroyed) opts.onViewChange?.()
  }

  container.addEventListener('pointerdown', onDown)
  container.addEventListener('pointerup', onUp)
  container.addEventListener('pointermove', onDomMove)

  return {
    provider: 'tile',
    getCenter: () => toGcj(map.getCenter()),
    setCenter(p: GeoPoint) {
      map.setCenter(toWgs(p))
      opts.onViewChange?.()
    },
    getZoom: () => map.getZoom(),
    setZoom(z: number) {
      map.setZoom(z)
      opts.onViewChange?.()
    },
    project: (p: GeoPoint) => map.project(toWgs(p)),
    unproject: (x: number, y: number) => toGcj(map.unproject(x, y)),
    render() {
      map.render()
      opts.onViewChange?.()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      container.removeEventListener('pointerdown', onDown)
      container.removeEventListener('pointerup', onUp)
      container.removeEventListener('pointermove', onDomMove)
      map.destroy()
    },
  }
}
