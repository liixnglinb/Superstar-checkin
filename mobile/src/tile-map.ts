/**
 * 瓦片地图引擎（Web Mercator），给「全屏选点器」和「内嵌小地图」共用。
 *
 * 为什么不引第三方地图库：Capacitor WebView 里只要能加载瓦片图片就能用，
 * 不必为它改打包配置（Leaflet 的 CSS / 标记图片要额外 loader）。
 *
 * 坐标系是 GCJ-02，与高德口径、学习通教师坐标一致；引擎不做坐标转换，
 * 所以这里选出来的坐标和「用本机 GPS 填充」（进来前已转成 GCJ-02）是同一套，不会互相偏移。
 *
 * 底图只有一个来源：高德公开的 web 瓦片端点（webrd0x.is.autonavi.com，免 key）。
 *   · Esri World Dark Gray —— 之前用的，国内访问慢（实测单张瓦片是高德的 2 倍以上）
 *   · CARTO dark_all —— 返回 200 但内容是 "API KEY REQUIRED" 占位图，不可用
 *   · OpenStreetMap 官方瓦片 —— 已按使用政策封禁直连请求（418 Access blocked）
 * 高德瓦片走国内 CDN、中文地名最全，坐标本身就是 GCJ-02（正好是本引擎的口径）。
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

/** 高德标准地图瓦片（GCJ-02，中文地名）。四个子域名轮着用，浏览器能并行拉更多瓦片 */
function tileUrl(z: number, x: number, y: number): string {
  const sub = 1 + (((x + y) % 4) + 4) % 4
  return `https://webrd0${sub}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`
}

export interface TileMapOptions {
  center: GeoPoint
  zoom?: number
  /** 瓦片首次加载失败时回调（离线 / 被墙），界面应提示改用 GPS 或手动输入 */
  onTileError?: () => void
  /** 用户拖拽 / 缩放结束后的中心点；拖拽过程中不触发，避免抖动。setCenter / setZoom 是程序化移动，不触发 */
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
  // 整层用 transform 平移（合成线程上做，不触发布局）：拖动时不再给每张瓦片写 left/top
  tiles.style.willChange = 'transform'
  container.append(tiles)

  const size = () => ({ w: container.clientWidth || 320, h: container.clientHeight || 220 })

  function viewLeftTop(c: GeoPoint, z: number, w: number, h: number) {
    return {
      left: lonToX(c.lon, z) * TILE - w / 2,
      top: latToY(c.lat, z) * TILE - h / 2,
    }
  }

  /** 已挂上的瓦片：key = `${z}/${x}/${y}`，值是节点与它在瓦片层里的格子坐标。
   *  拖动时只改层的位置、复用节点，不再每帧重建 <img>（旧写法在 WebView 里拖一下就重下整屏瓦片，非常卡） */
  const tileEls = new Map<string, { img: HTMLImageElement; x: number; y: number }>()
  const live = new Set<string>()

  function render(): void {
    const { w, h } = size()
    const { left, top } = viewLeftTop(center, zoom, w, h)
    const max = 2 ** zoom - 1
    const x0 = Math.floor(left / TILE)
    const x1 = Math.floor((left + w) / TILE)
    const y0 = Math.max(0, Math.floor(top / TILE))
    const y1 = Math.min(max, Math.floor((top + h) / TILE))
    live.clear()
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const wx = ((x % 2 ** zoom) + 2 ** zoom) % 2 ** zoom
        const key = `${zoom}/${wx}/${y}`
        live.add(key)
        let tile = tileEls.get(key)
        if (!tile) {
          const img = document.createElement('img')
          img.src = tileUrl(zoom, wx, y)
          img.alt = ''
          img.draggable = false
          // 解码放到后台线程：瓦片一张张进来时别卡住主线程的拖动
          img.decoding = 'async'
          img.addEventListener('error', () => {
            if (tileErrorNotified) return
            tileErrorNotified = true
            opts.onTileError?.()
          })
          tile = { img, x: NaN, y: NaN }
          tileEls.set(key, tile)
          tiles.appendChild(img)
        }
        // 瓦片在层里的位置只跟「缩放级别 + 跨世界的那一圈」有关，平移时不改它（只改下面的层 transform）
        if (tile.x !== x || tile.y !== y) {
          tile.x = x
          tile.y = y
          tile.img.style.left = `${x * TILE}px`
          tile.img.style.top = `${y * TILE}px`
        }
      }
    }
    for (const [key, tile] of tileEls) {
      if (live.has(key)) continue
      tile.img.remove()
      tileEls.delete(key)
    }
    // 整层平移：屏幕上瓦片的位置仍是「格子坐标 × 256 − 视口左上角」，与逐张写 left/top 完全一致
    tiles.style.transform = `translate3d(${-left}px, ${-top}px, 0)`
  }

  function project(p: GeoPoint): { x: number; y: number } {
    const { w, h } = size()
    const { left, top } = viewLeftTop(center, zoom, w, h)
    return {
      x: lonToX(p.lon, zoom) * TILE - left,
      y: latToY(p.lat, zoom) * TILE - top,
    }
  }

  /** 按像素偏移平移地图：中心点跟着手指反向移动（每像素对应多少瓦片由 zoom 决定） */
  function panBy(dx: number, dy: number): void {
    // 注意：必须从「中心点的瓦片坐标」出发。旧实现拿的是视口左上角（center - 宽高一半），
    // 每来一个 move 事件就多减半个容器尺寸，一次轻滑能把地图甩出去十几张瓦片（2026-12-13 真机实测）。
    const x = lonToX(center.lon, zoom) - dx / TILE
    const y = latToY(center.lat, zoom) - dy / TILE
    // 取 6 位小数（约 0.1 米）：再高没有意义，还会让表单里出现 14 位小数
    center = {
      lat: Number(Math.max(-85, Math.min(85, yToLat(y, zoom))).toFixed(6)),
      lon: Number(xToLon(x, zoom).toFixed(6)),
    }
  }

  /** 一帧只画一次：pointermove 一秒能来几十次，每次都重画整屏瓦片纯属浪费 */
  let renderRaf = 0
  function scheduleRender(): void {
    if (renderRaf) return
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0
      render()
    })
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
          scheduleRender()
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
    scheduleRender()
  }

  const onUp = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId)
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
    try {
      if (container.hasPointerCapture?.(ev.pointerId)) {
        container.releasePointerCapture?.(ev.pointerId)
      }
    } catch {
      /* pointercancel 时浏览器可能已隐式释放捕获，忽略 NotFoundError */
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
    },
    getZoom: () => zoom,
    setZoom(z: number) {
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z)))
      if (next === zoom) return
      zoom = next
      render()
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
      if (renderRaf) cancelAnimationFrame(renderRaf)
      renderRaf = 0
      tileEls.clear()
      live.clear()
      container.innerHTML = ''
      container.classList.remove('tile-map')
    },
  }
}
