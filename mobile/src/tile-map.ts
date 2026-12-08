/**
 * 瓦片地图引擎（Web Mercator），给「全屏选点器」和旧的「内嵌小地图」共用。
 *
 * 为什么不引第三方地图库：Capacitor WebView 里只要能加载瓦片图片就能用，
 * 不必为它改打包配置（Leaflet 的 CSS / 标记图片要额外 loader）。
 *
 * 坐标系是 WGS-84，与本机 GPS（Geolocation）一致；引擎不做坐标转换，
 * 所以这里选出来的坐标和「用本机 GPS 填充」是同一套，不会互相偏移。
 *
 * 底图只有一个来源：Esri World Dark Gray。
 *   · CARTO dark_all —— 现在返回 200 但内容是 "API KEY REQUIRED" 占位图，不可用
 *   · OpenStreetMap 官方瓦片 —— 已按使用政策封禁直连请求（418 Access blocked），
 *     仅浏览器带正常 Referer 时偶尔可用，不能作为 App 底图依赖
 * Esri 免 key、深灰底、带中文地名，实测国内可达。
 */

const TILE = 256

export const MIN_ZOOM = 3
export const MAX_ZOOM = 19

export interface GeoPoint {
  lat: number
  lon: number
}

export function lonToX(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z
}

export function latToY(lat: number, z: number): number {
  const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z
}

export function xToLon(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180
}

export function yToLat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
}

/** 深色底图瓦片地址。注意 Esri 的路径顺序是 /{z}/{y}/{x}，和 OSM 的 /{z}/{x}/{y} 相反。 */
function tileUrl(z: number, x: number, y: number): string {
  return `https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`
}

export interface TileMapOptions {
  center: GeoPoint
  zoom?: number
  /** 瓦片首次加载失败时回调（离线 / 被墙），界面应提示改用 GPS 或手动输入 */
  onTileError?: () => void
  /** 中心点变化（拖拽结束、飞点完成）；拖拽过程中不触发，避免抖动 */
  onCenterChange?: (p: GeoPoint) => void
}

export interface TileMapHandle {
  getCenter(): GeoPoint
  /** 直接把中心移到该点（不带动画） */
  setCenter(p: GeoPoint): void
  getZoom(): number
  setZoom(z: number): void
  /** 经纬度 → 容器内像素坐标（画设备蓝点用） */
  project(p: GeoPoint): { x: number; y: number }
  /** 容器内像素坐标 → 经纬度（点选 / 命中测试用） */
  unproject(x: number, y: number): GeoPoint
  /** 拖拽 / 缩放后重画 */
  render(): void
  destroy(): void
}

/** 建一个瓦片地图并挂到 container（container 需有宽高） */
export function createTileMap(container: HTMLElement, opts: TileMapOptions): TileMapHandle {
  let zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, opts.zoom ?? 16))
  let center: GeoPoint = { ...opts.center }
  let tileErrorNotified = false
  /** 拖拽期间的临时偏移（像素），避免每帧改 center 造成累积误差 */
  let pendingDx = 0
  let pendingDy = 0

  container.classList.add('tile-map')
  container.innerHTML = ''

  const tiles = document.createElement('div')
  tiles.className = 'tile-map-tiles'
  container.append(tiles)

  const size = () => ({ w: container.clientWidth || 320, h: container.clientHeight || 220 })

  function viewLeftTop(c: GeoPoint, z: number, w: number, h: number) {
    return {
      left: lonToX(c.lon, z) * TILE - w / 2,
      top: latToY(c.lat, z) * TILE - h / 2,
    }
  }

  function render(): void {
    const { w, h } = size()
    const { left, top } = viewLeftTop(center, zoom, w, h)
    const max = 2 ** zoom - 1
    const x0 = Math.floor(left / TILE)
    const x1 = Math.floor((left + w) / TILE)
    const y0 = Math.max(0, Math.floor(top / TILE))
    const y1 = Math.min(max, Math.floor((top + h) / TILE))
    tiles.innerHTML = ''
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const img = document.createElement('img')
        const wx = ((x % 2 ** zoom) + 2 ** zoom) % 2 ** zoom
        img.src = tileUrl(zoom, wx, y)
        img.alt = ''
        img.draggable = false
        img.style.left = `${x * TILE - left}px`
        img.style.top = `${y * TILE - top}px`
        img.addEventListener('error', () => {
          if (tileErrorNotified) return
          tileErrorNotified = true
          opts.onTileError?.()
        })
        tiles.appendChild(img)
      }
    }
  }

  function project(p: GeoPoint): { x: number; y: number } {
    const { w, h } = size()
    const { left, top } = viewLeftTop(center, zoom, w, h)
    return {
      x: lonToX(p.lon, zoom) * TILE - left,
      y: latToY(p.lat, zoom) * TILE - top,
    }
  }

  /** 按像素偏移平移地图 */
  function panBy(dx: number, dy: number): void {
    const { w, h } = size()
    const { left, top } = viewLeftTop(center, zoom, w, h)
    // 取 6 位小数（约 0.1 米）：再高没有意义，还会让表单里出现 14 位小数
    center = {
      lat: Number(Math.max(-85, Math.min(85, yToLat((top - dy) / TILE, zoom))).toFixed(6)),
      lon: Number(xToLon((left - dx) / TILE, zoom).toFixed(6)),
    }
  }

  // —— 指针：单指拖拽 + 双指缩放 ——
  const pointers = new Map<number, { x: number; y: number }>()
  let dragging = false
  let lastX = 0
  let lastY = 0
  let pinchStartDist = 0
  let pinchStartZoom = zoom
  let moved = false

  const dist = () => {
    const pts = [...pointers.values()]
    if (pts.length < 2) return 0
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
  }

  const onDown = (ev: PointerEvent) => {
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
    if (pointers.size === 1) {
      dragging = true
      moved = false
      lastX = ev.clientX
      lastY = ev.clientY
    } else if (pointers.size === 2) {
      pinchStartDist = dist()
      pinchStartZoom = zoom
    }
    container.setPointerCapture?.(ev.pointerId)
  }

  const onMove = (ev: PointerEvent) => {
    if (!pointers.has(ev.pointerId)) return
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })

    if (pointers.size >= 2) {
      // 双指缩放：按两指距离比例换 zoom（离散到整数级别）
      const d = dist()
      if (pinchStartDist > 0 && d > 0) {
        const next = Math.round(pinchStartZoom + Math.log2(d / pinchStartDist))
        const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next))
        if (clamped !== zoom) {
          zoom = clamped
          render()
          moved = true
        }
      }
      return
    }

    if (!dragging) return
    const dx = ev.clientX - lastX
    const dy = ev.clientY - lastY
    lastX = ev.clientX
    lastY = ev.clientY
    if (dx || dy) moved = true
    pendingDx += dx
    pendingDy += dy
    panBy(dx, dy)
    render()
  }

  const onUp = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId)
    container.releasePointerCapture?.(ev.pointerId)
    if (pointers.size === 0) {
      dragging = false
      pendingDx = 0
      pendingDy = 0
      if (moved) opts.onCenterChange?.({ ...center })
    } else if (pointers.size === 1) {
      // 从双指回到单指：重置拖拽基准，避免跳一下
      const rest = [...pointers.values()][0]
      lastX = rest.x
      lastY = rest.y
      pinchStartDist = 0
    }
  }

  container.addEventListener('pointerdown', onDown)
  container.addEventListener('pointermove', onMove)
  container.addEventListener('pointerup', onUp)
  container.addEventListener('pointercancel', onUp)

  render()

  return {
    getCenter: () => ({ ...center }),
    setCenter(p: GeoPoint) {
      center = {
        lat: Number(Math.max(-85, Math.min(85, p.lat)).toFixed(6)),
        lon: Number(p.lon.toFixed(6)),
      }
      render()
      opts.onCenterChange?.({ ...center })
    },
    getZoom: () => zoom,
    setZoom(z: number) {
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z)))
      if (next === zoom) return
      zoom = next
      render()
      opts.onCenterChange?.({ ...center })
    },
    project,
    unproject(x: number, y: number): GeoPoint {
      const { w, h } = size()
      const { left, top } = viewLeftTop(center, zoom, w, h)
      return {
        lat: Number(yToLat((top + y) / TILE, zoom).toFixed(6)),
        lon: Number(xToLon((left + x) / TILE, zoom).toFixed(6)),
      }
    },
    render,
    destroy() {
      container.removeEventListener('pointerdown', onDown)
      container.removeEventListener('pointermove', onMove)
      container.removeEventListener('pointerup', onUp)
      container.removeEventListener('pointercancel', onUp)
      container.innerHTML = ''
      container.classList.remove('tile-map')
    },
  }
}
