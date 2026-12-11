/**
 * 地图选点器（高德地图优先，免 key 瓦片地图兜底）。
 *
 * 两种形态：
 *   · 窗口版（openLocationPicker 不传 container）：屏幕正中弹出的窗口，地图 + 搜索 + 地点列表；
 *   · 内嵌版（传 container）：地图直接渲染进表单里的一格，点哪选哪。
 *
 * 坐标口径：对外一律是 GCJ-02（高德口径，和学习通教师坐标一致）。
 * 本机 GPS 给的是 WGS-84，进来之前先转成 GCJ-02（见 toGcj）。
 *
 * 选点方式（两种都支持）：
 *   · 拖动地图，让中心图钉对准目标；
 *   · 直接点一下地图，中心图钉落到点击处。
 */

import { createMapView, type GeoPoint, type MapView } from './map-view'
import { loadAmap, reverseGeocodePlace } from './amap'
import { reversePlace, searchPlaces, formatDistance, type GeoPlace } from './geo-search'
import { gcj02ToWgs84, wgs84ToGcj02 } from '../../src/utils/gcj'

export interface LocationPickerResult {
  lat: number
  lon: number
  /** 地点名（搜索命中或反查得到的名称），可能为空串 */
  name: string
  /** 详细地址 */
  address: string
}

export interface LocationPickerOptions {
  /** 打开时的初始中心（GCJ-02）；没有就先用设备位置，再没有就先定位，定位失败才用北京天安门 */
  initial?: GeoPoint | null
  /**
   * initial 只是启动时缓存的本机位置（不是用户存过的点）：打开后再定位一次，
   * 位置变了（用户走动了）就跟着移过去；用户已经自己动过地图就不打扰。
   */
  initialIsDeviceCache?: boolean
  /** 已知的设备位置（WGS-84，用于画蓝点） */
  device?: GeoPoint | null
  /** 点「定位」按钮 / 打开时向外部要当前 GPS（WGS-84）；返回 null 表示失败 */
  requestDevice?: () => Promise<GeoPoint | null>
  onDone: (r: LocationPickerResult) => void
  onCancel: () => void
}

export interface LocationPickerHandle {
  close(): void
}

/**
 * 内嵌模式：地图直接渲染进表单容器，不开窗口、没有关闭按钮。
 * 点一下地图取经纬度并回调 onPick；地址用高德逆地理编码补（没 key 时回落 Nominatim），
 * 反查失败 / 断网时 address 留空（不抛错、不卡表单）。
 */
export interface InlineLocationPickerOptions {
  /** 地图直接渲染进这个容器 */
  container: HTMLElement
  /** 初始中心（GCJ-02）；没有就用北京天安门兜底 */
  initial?: { lat: number; lon: number }
  onPick: (p: { lat: number; lon: number; address?: string }) => void
  /** 可选：给了才渲染「定位」按钮；返回 null / 抛错都只是没定位上，不影响选点 */
  requestDevice?: () => Promise<GeoPoint | null>
}

const FALLBACK: GeoPoint = { lat: 39.9087, lon: 116.3975 }
/** 默认缩放 16：国内城市街道级够用 */
const ZOOM = 16
/** 拖动结束后多久去反查地址 */
const REVERSE_DEBOUNCE = 450
/** 搜索输入防抖 */
const SEARCH_DEBOUNCE = 650
/** 内嵌地图高度：固定值，容器再窄也不把地图压没 */
const INLINE_MAP_HEIGHT = 220
/** 内嵌模式点选防抖：连点时只认最后一击 */
const INLINE_PICK_DEBOUNCE = 200
/** 内嵌模式最多等反查多久；超时就 address 留空先回调，绝不卡住表单 */
const INLINE_REVERSE_TIMEOUT = 3500
/** 没有初始点时开图前最多等定位多久；超时就先用兜底坐标开图，并把原因写进列表 */
const LOCATE_TIMEOUT = 3000

const ICON_SEARCH = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>`
const ICON_LOCATE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.4"/><path d="M12 2.6v3.2M12 18.2v3.2M2.6 12h3.2M18.2 12h3.2"/></svg>`
const ICON_CHECK = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5 9.5 17.5 19.5 6.5"/></svg>`
const PIN_SVG = `<svg viewBox="0 0 34 46" width="34" height="46" aria-hidden="true">
  <path d="M17 1.5C8.44 1.5 1.5 8.44 1.5 17c0 11.6 15.5 27.5 15.5 27.5S32.5 28.6 32.5 17C32.5 8.44 25.56 1.5 17 1.5z" fill="currentColor" stroke="rgba(0,0,0,0.35)" stroke-width="1.5"/>
  <circle cx="17" cy="17" r="6.2" fill="#0B0F16" fill-opacity="0.55"/>
  <circle cx="17" cy="17" r="2.6" fill="#FFFFFF"/>
</svg>`

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

/** 两点间球面距离（米），Haversine（局部实现，避免为它再引 geo-search 的导出） */
function distanceOf(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** WGS-84（本机 GPS）→ GCJ-02（地图与存储口径） */
function toGcj(p: GeoPoint): GeoPoint {
  return wgs84ToGcj02(p.lat, p.lon)
}

/** 地点列表的一行（窗口版与内嵌版共用） */
function itemHtml(p: GeoPlace, isSel: boolean, dist: string): string {
  return `
      <button type="button" class="lp-item${isSel ? ' is-sel' : ''}" data-place-id="${esc(p.id)}">
        <div class="lp-item-main">
          <div class="lp-item-name">${esc(p.name)}</div>
          <div class="lp-item-sub">${dist ? `${esc(dist)} | ` : ''}${esc(p.address || ' ')}</div>
        </div>
        ${isSel ? `<span class="lp-item-check">${ICON_CHECK}</span>` : ''}
      </button>`
}

/**
 * 搜索地点（Nominatim 返回 WGS-84，这里转成 GCJ-02 再给界面）。
 * 失败返回 []，不抛错。
 */
async function searchPlacesGcj(query: string, near: GeoPoint | null, limit: number): Promise<GeoPlace[]> {
  const list = await searchPlaces(query, {
    near: near ? gcj02ToWgs84(near.lat, near.lon) : undefined,
    limit,
  })
  return list.map((p) => {
    const g = toGcj(p)
    return { ...p, lat: g.lat, lon: g.lon }
  })
}

/**
 * 反查坐标对应的地点：优先高德逆地理编码（GCJ-02 直出，中文最准），
 * 没 key / 失败时回落 Nominatim（先转回 WGS-84 再查）。都失败返回 null。
 */
async function reversePlaceGcj(p: GeoPoint, AMap: any | null): Promise<GeoPlace | null> {
  if (AMap) {
    const hit = await reverseGeocodePlace(AMap, p.lat, p.lon)
    if (hit) {
      return {
        id: `amap:${p.lat.toFixed(6)},${p.lon.toFixed(6)}`,
        name: hit.name,
        address: hit.address,
        lat: p.lat,
        lon: p.lon,
      }
    }
  }
  const place = await reversePlace(gcj02ToWgs84(p.lat, p.lon))
  if (!place) return null
  return { ...place, lat: p.lat, lon: p.lon }
}

/** 窗口版选点器（内部实现；对外入口是文件末尾带重载的 openLocationPicker） */
function openWindowLocationPicker(opts: LocationPickerOptions): LocationPickerHandle {
  let start: GeoPoint = opts.initial
    ? { lat: opts.initial.lat, lon: opts.initial.lon }
    : opts.device
      ? toGcj(opts.device)
      : { ...FALLBACK }

  const root = document.createElement('div')
  root.className = 'lp'
  root.innerHTML = `
    <div class="lp-window" role="dialog" aria-modal="true" aria-label="选择位置">
      <div class="lp-top">
        <button type="button" class="lp-cancel">取消</button>
        <span class="lp-title">选择位置</span>
        <button type="button" class="lp-done">完成</button>
      </div>
      <div class="lp-map-wrap">
        <div class="lp-map" id="lp-map"><div class="lp-loading">正在加载地图…</div></div>
        <div class="lp-overlays" id="lp-overlays"></div>
      </div>
      <div class="lp-sheet">
        <div class="lp-search">
          ${ICON_SEARCH}
          <input id="lp-q" type="search" placeholder="搜索地点" autocomplete="off" enterkeyhint="search" />
        </div>
        <div class="lp-list" id="lp-list" role="listbox" aria-label="地点列表"></div>
      </div>
    </div>`

  document.body.appendChild(root)
  document.body.classList.add('lp-open')

  const mapEl = root.querySelector('#lp-map') as HTMLElement
  const overlaysEl = root.querySelector('#lp-overlays') as HTMLElement
  const listEl = root.querySelector('#lp-list') as HTMLElement
  const qEl = root.querySelector('#lp-q') as HTMLInputElement
  const doneEl = root.querySelector('.lp-done') as HTMLButtonElement
  // 地图加载完成前不能提交：这时还没有真实中心点，交上去的是兜底坐标
  doneEl.disabled = true
  /** 用户自己动过地图（拖 / 点）之后，就不再替他移动中心 */
  let userTouched = false
  mapEl.addEventListener('pointerdown', () => (userTouched = true), { passive: true })

  let map: MapView | null = null
  let AMap: any | null = null
  let device: GeoPoint | null = opts.device ? toGcj(opts.device) : null
  let centerPlace: GeoPlace | null = null
  let searchResults: GeoPlace[] | null = null
  let selected: GeoPlace | null = null
  let reversing = false
  let searching = false
  let closed = false
  /** 一次性提示（定位失败之类），列表没别的内容时显示 */
  let notice = ''

  let reverseTimer: ReturnType<typeof setTimeout> | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  // —— 地图浮层：中心图钉 / 设备蓝点 / 定位按钮 / 版权 ——
  const pin = document.createElement('div')
  pin.className = 'lp-pin'
  pin.setAttribute('aria-hidden', 'true')
  pin.innerHTML = PIN_SVG

  const dot = document.createElement('div')
  dot.className = 'lp-device-dot'
  dot.hidden = true

  const locateBtn = document.createElement('button')
  locateBtn.type = 'button'
  locateBtn.className = 'lp-locate'
  locateBtn.setAttribute('aria-label', '定位到当前位置')
  locateBtn.innerHTML = ICON_LOCATE

  const attrib = document.createElement('div')
  attrib.className = 'lp-attrib'
  attrib.textContent = '© 高德地图'

  /** 蓝点位置刷新走 rAF 节流：拖动时每帧都来，直接读 clientWidth 会触发同步 layout */
  let dotRaf = 0
  function syncDeviceDot(): void {
    if (dotRaf) return
    dotRaf = requestAnimationFrame(() => {
      dotRaf = 0
      paintDeviceDot()
    })
  }

  function paintDeviceDot(): void {
    if (!device || !map) {
      dot.hidden = true
      return
    }
    const { x, y } = map.project(device)
    // 超出可视区就藏起来，避免贴边误导
    if (x < -12 || y < -12 || x > mapEl.clientWidth + 12 || y > mapEl.clientHeight + 12) {
      dot.hidden = true
      return
    }
    dot.hidden = false
    dot.style.left = `${x}px`
    dot.style.top = `${y}px`
  }

  // —— 列表渲染 ——
  function renderList(): void {
    if (searching) {
      listEl.innerHTML = `<div class="lp-empty">搜索中…</div>`
      return
    }
    if (searchResults) {
      if (!searchResults.length) {
        listEl.innerHTML = `<div class="lp-empty">附近没搜到「${esc(qEl.value.trim())}」。试试更完整的名称（如「XX大学XX楼」），或直接拖动 / 点击地图选点。</div>`
        return
      }
      const center = map ? map.getCenter() : start
      listEl.innerHTML = searchResults
        .map((p) => {
          const d = p.distance ?? distanceOf(center, p)
          return itemHtml(p, selected?.id === p.id, formatDistance(d))
        })
        .join('')
      return
    }
    // 默认态：中心点反查结果
    if (reversing && !centerPlace) {
      listEl.innerHTML = `<div class="lp-empty">正在获取当前位置…</div>`
      return
    }
    if (centerPlace) {
      listEl.innerHTML = itemHtml(centerPlace, true, '')
      return
    }
    listEl.innerHTML = `<div class="lp-empty">${esc(notice || '拖动地图把图钉对准要签到的地方，或直接点一下地图。')}</div>`
  }

  // —— 反查中心点地址 ——
  function scheduleReverse(): void {
    if (reverseTimer) clearTimeout(reverseTimer)
    reversing = true
    renderList()
    reverseTimer = setTimeout(async () => {
      const at = map ? map.getCenter() : start
      const place = await reversePlaceGcj(at, AMap)
      if (closed) return
      // 结果回来时用户可能又拖走了，只接受仍接近中心的这次结果
      const now = map ? map.getCenter() : at
      const drifted = distanceOf(at, now) > 30
      reversing = false
      if (!drifted) {
        centerPlace = place
        notice = ''
      }
      renderList()
    }, REVERSE_DEBOUNCE)
  }

  /** 把中心移到某点（定位 / 点选 / 列表命中共用）：清选中、重新反查、刷新蓝点 */
  function moveTo(p: GeoPoint): void {
    if (!map) return
    selected = null
    map.setCenter(p)
    syncDeviceDot()
    scheduleReverse()
  }

  /** 向外部要一次本机 GPS（转成 GCJ-02）；失败返回 null */
  async function requestDeviceGcj(): Promise<GeoPoint | null> {
    if (!opts.requestDevice) return null
    try {
      const pos = await opts.requestDevice()
      return pos ? toGcj(pos) : null
    } catch {
      return null
    }
  }

  // —— 事件 ——
  function finish(): void {
    const center = map ? map.getCenter() : start
    // 选中了列表项就用它的坐标；否则用图钉所在的中心点
    const anchor = selected ? { lat: selected.lat, lon: selected.lon } : center
    const meta = selected || centerPlace
    opts.onDone({
      lat: anchor.lat,
      lon: anchor.lon,
      name: meta?.name || '',
      address: meta?.address || '',
    })
    close()
  }

  function close(): void {
    if (closed) return
    closed = true
    if (reverseTimer) clearTimeout(reverseTimer)
    if (searchTimer) clearTimeout(searchTimer)
    if (dotRaf) cancelAnimationFrame(dotRaf)
    map?.destroy()
    map = null
    root.remove()
    document.body.classList.remove('lp-open')
  }

  root.querySelector('.lp-cancel')?.addEventListener('click', () => {
    opts.onCancel()
    close()
  })
  doneEl.addEventListener('click', finish)

  locateBtn.addEventListener('click', async () => {
    locateBtn.classList.add('is-busy')
    const pos = await requestDeviceGcj()
    locateBtn.classList.remove('is-busy')
    if (closed) return
    if (!pos) {
      notice = '定位失败：请检查系统定位权限与定位开关，或直接拖动 / 点击地图选点。'
      centerPlace = null
      renderList()
      return
    }
    device = pos
    notice = ''
    moveTo(pos)
  })

  qEl.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer)
    const q = qEl.value.trim()
    if (!q) {
      searchResults = null
      searching = false
      selected = null
      renderList()
      return
    }
    searching = true
    renderList()
    searchTimer = setTimeout(async () => {
      const list = await searchPlacesGcj(q, map ? map.getCenter() : start, 8)
      if (closed) return
      searching = false
      searchResults = list
      renderList()
    }, SEARCH_DEBOUNCE)
  })

  listEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest('.lp-item') as HTMLElement | null
    if (!btn || !map) return
    const id = btn.getAttribute('data-place-id')
    const pool = searchResults || (centerPlace ? [centerPlace] : [])
    const place = pool.find((p) => p.id === id)
    if (!place) return
    selected = place
    map.setCenter({ lat: place.lat, lon: place.lon })
    syncDeviceDot()
    renderList()
  })

  renderList()

  // —— 异步建图：高德优先，失败回落免 key 瓦片 ——
  void (async () => {
    // 没有初始点：先定位再开图，直接落在当前位置，不让用户先看到兜底坐标（天安门）再跳一下。
    // 高精定位常要几秒：最多等 LOCATE_TIMEOUT，还不出来就先用兜底坐标开图，位置回来时再跟过去；
    // 彻底定位失败才把原因写进列表（不静默停在兜底坐标上）
    let lateDevice: Promise<GeoPoint | null> | null = null
    if (!opts.initial && opts.requestDevice) {
      reversing = true
      const loading = mapEl.querySelector('.lp-loading')
      if (loading) loading.textContent = '正在定位…'
      renderList()
      const pending = requestDeviceGcj()
      const pos = await Promise.race([
        pending,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), LOCATE_TIMEOUT)),
      ])
      if (closed) return
      reversing = false
      if (pos) {
        start = pos
        device = pos
      } else {
        lateDevice = pending
      }
      renderList()
    }
    const [view, amap] = await Promise.all([
      createMapView(mapEl, {
        center: start,
        zoom: ZOOM,
        onTileError: () => {
          if (listEl.querySelector('.lp-item') || listEl.querySelector('.lp-empty')) return
          notice = '底图加载失败（可能离线）。图钉坐标不受影响，可直接点「完成」提交。'
          renderList()
        },
        onCenterChange: () => {
          // 用户拖动 / 缩放：清掉选中态，地址重新反查
          selected = null
          scheduleReverse()
        },
        onTap: (p) => moveTo(p),
        onViewChange: () => syncDeviceDot(),
      }),
      loadAmap(),
    ])
    if (closed) {
      view.destroy()
      return
    }
    map = view
    AMap = amap
    attrib.textContent = view.provider === 'amap' ? '© 高德地图' : '© Esri · OSM'
    overlaysEl.append(pin, dot, locateBtn, attrib)
    doneEl.disabled = false
    syncDeviceDot()
    scheduleReverse()

    // 定位比开图慢：位置回来时用户还没动过地图就移过去；定位失败才说明原因
    if (lateDevice) {
      const pos = await lateDevice
      if (closed) return
      if (pos) {
        device = pos
        if (!userTouched) {
          notice = ''
          moveTo(pos)
        } else {
          syncDeviceDot()
        }
      } else {
        notice = '定位失败：请检查系统定位权限与定位开关，或直接拖动 / 点击地图选点。'
        renderList()
      }
    }

    // 初始点只是启动时缓存的本机位置：打开后再定位一次，位置变了（用户走动了）就跟着移过去；
    // 用户已经自己动过地图就不打扰
    if (opts.initialIsDeviceCache && opts.requestDevice && !userTouched) {
      const pos = await requestDeviceGcj()
      if (closed || !pos) return
      device = pos
      if (!userTouched && distanceOf(pos, map.getCenter()) > 60) moveTo(pos)
      else syncDeviceDot()
    }
  })()

  return { close }
}

/**
 * 内嵌选点器：地图直接渲染进 opts.container（表单里的一格），不开窗口、没有关闭按钮。
 *
 * 与窗口版的区别：
 *   · 窗口版是「中心图钉 + 拖地图 / 点一下落点」，内嵌是「点哪选哪」——容器小，拖动找点太费劲；
 *   · 反查地址只用来填 onPick 的 address，失败 / 断网 / 超时就留空，绝不抛错。
 * close() 会销毁地图、摘掉事件监听、移除注入的节点，不留泄漏。
 */
function openInlineLocationPicker(opts: InlineLocationPickerOptions): LocationPickerHandle {
  const start: GeoPoint = opts.initial ? { lat: opts.initial.lat, lon: opts.initial.lon } : { ...FALLBACK }

  let closed = false
  let map: MapView | null = null
  let AMap: any | null = null
  let picked: GeoPoint | null = null
  let searchResults: GeoPlace[] | null = null
  let searching = false
  /** 每次点选自增：只认最后一次点选的反查结果 */
  let pickToken = 0
  let pickTimer: ReturnType<typeof setTimeout> | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let pinRaf = 0

  const root = document.createElement('div')
  root.className = 'lp-inline'
  root.style.cssText = 'display:flex;flex-direction:column;gap:8px;min-width:0'
  root.innerHTML = `
    <div class="lp-search">
      ${ICON_SEARCH}
      <input id="lp-inline-q" type="search" placeholder="搜索地点" autocomplete="off" enterkeyhint="search" />
    </div>
    <div class="lp-map-wrap" style="flex:none;height:${INLINE_MAP_HEIGHT}px;border-radius:12px">
      <div class="lp-map lp-inline-map" id="lp-inline-map"><div class="lp-loading">正在加载地图…</div></div>
      <div class="lp-overlays" id="lp-inline-overlays"></div>
    </div>
    <div class="lp-list" id="lp-inline-list" role="listbox" aria-label="地点列表" style="flex:none;margin-top:0;max-height:148px"></div>`
  opts.container.appendChild(root)

  const mapEl = root.querySelector('#lp-inline-map') as HTMLElement
  const overlaysEl = root.querySelector('#lp-inline-overlays') as HTMLElement
  const listEl = root.querySelector('#lp-inline-list') as HTMLElement
  const qEl = root.querySelector('#lp-inline-q') as HTMLInputElement

  // —— 地图浮层：选点图钉 / 版权 / 定位按钮 ——
  const pin = document.createElement('div')
  pin.className = 'lp-pin'
  pin.setAttribute('aria-hidden', 'true')
  pin.innerHTML = PIN_SVG
  pin.hidden = true

  const attrib = document.createElement('div')
  attrib.className = 'lp-attrib'
  attrib.textContent = '© 高德地图'

  let locateBtn: HTMLButtonElement | null = null
  if (opts.requestDevice) {
    locateBtn = document.createElement('button')
    locateBtn.type = 'button'
    locateBtn.className = 'lp-locate'
    locateBtn.setAttribute('aria-label', '定位到当前位置')
    locateBtn.innerHTML = ICON_LOCATE
  }

  function paintPin(): void {
    if (!picked || !map) {
      pin.hidden = true
      return
    }
    const { x, y } = map.project(picked)
    pin.hidden = false
    pin.style.left = `${x}px`
    pin.style.top = `${y}px`
  }

  /** 图钉跟着地图走；拖动时每帧都来，rAF 节流一下 */
  function syncPin(): void {
    if (pinRaf) return
    pinRaf = requestAnimationFrame(() => {
      pinRaf = 0
      paintPin()
    })
  }

  function renderList(): void {
    if (searching) {
      listEl.innerHTML = `<div class="lp-empty">搜索中…</div>`
      return
    }
    if (!searchResults) {
      listEl.innerHTML = `<div class="lp-empty">点一下地图选位置，或搜索地点名称。</div>`
      return
    }
    if (!searchResults.length) {
      listEl.innerHTML = `<div class="lp-empty">附近没搜到「${esc(qEl.value.trim())}」。试试更完整的名称，或直接点地图选点。</div>`
      return
    }
    const center = map ? map.getCenter() : start
    listEl.innerHTML = searchResults
      .map((p) => {
        const isSel = !!picked && picked.lat === p.lat && picked.lon === p.lon
        return itemHtml(p, isSel, formatDistance(p.distance ?? distanceOf(center, p)))
      })
      .join('')
  }

  const emit = (p: GeoPoint, address: string): void => {
    if (closed) return
    opts.onPick({ lat: p.lat, lon: p.lon, address })
  }

  /**
   * 落一个点：address 已知（搜索结果）就直接回调；
   * 否则防抖后反查地址，反查失败 / 断网 / 超时都只是 address 留空。
   */
  const commitPick = (p: GeoPoint, knownAddress?: string): void => {
    picked = p
    syncPin()
    if (pickTimer) {
      clearTimeout(pickTimer)
      pickTimer = null
    }
    const token = ++pickToken
    if (knownAddress !== undefined) {
      emit(p, knownAddress)
      return
    }
    pickTimer = setTimeout(async () => {
      pickTimer = null
      let address = ''
      try {
        const place = await Promise.race([
          reversePlaceGcj(p, AMap),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), INLINE_REVERSE_TIMEOUT)),
        ])
        address = place?.address || place?.name || ''
      } catch {
        address = ''
      }
      if (closed || token !== pickToken) return
      emit(p, address)
    }, INLINE_PICK_DEBOUNCE)
  }

  qEl.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer)
    const q = qEl.value.trim()
    if (!q) {
      searchResults = null
      searching = false
      renderList()
      return
    }
    searching = true
    renderList()
    searchTimer = setTimeout(async () => {
      const list = await searchPlacesGcj(q, map ? map.getCenter() : start, 6)
      if (closed) return
      searching = false
      searchResults = list
      renderList()
    }, SEARCH_DEBOUNCE)
  })

  listEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest('.lp-item') as HTMLElement | null
    if (!btn || !map) return
    const id = btn.getAttribute('data-place-id')
    const place = (searchResults || []).find((p) => p.id === id)
    if (!place) return
    map.setCenter({ lat: place.lat, lon: place.lon })
    // 搜索结果自带地址，不用再反查
    commitPick({ lat: place.lat, lon: place.lon }, place.address || place.name)
    renderList()
  })

  locateBtn?.addEventListener('click', async () => {
    if (!opts.requestDevice || !locateBtn || !map) return
    locateBtn.classList.add('is-busy')
    let pos: GeoPoint | null = null
    try {
      const raw = await opts.requestDevice()
      pos = raw ? toGcj(raw) : null
    } catch {
      pos = null
    }
    locateBtn.classList.remove('is-busy')
    if (closed || !pos) {
      listEl.innerHTML = `<div class="lp-empty">定位失败：请检查系统定位权限与定位开关，或直接点地图选点。</div>`
      return
    }
    map.setCenter(pos)
    commitPick(pos)
    renderList()
  })

  function close(): void {
    if (closed) return
    closed = true
    if (pickTimer) clearTimeout(pickTimer)
    if (searchTimer) clearTimeout(searchTimer)
    if (pinRaf) cancelAnimationFrame(pinRaf)
    map?.destroy()
    map = null
    root.remove()
  }

  renderList()

  // —— 异步建图：高德优先，失败回落免 key 瓦片 ——
  void (async () => {
    const [view, amap] = await Promise.all([
      createMapView(mapEl, {
        center: start,
        zoom: ZOOM,
        onTileError: () => {
          if (searching || searchResults) return
          listEl.innerHTML = `<div class="lp-empty">底图加载失败（可能离线）。仍可点地图选点，坐标不受影响。</div>`
        },
        onTap: (p) => {
          commitPick(p)
          renderList()
        },
        onViewChange: () => syncPin(),
      }),
      loadAmap(),
    ])
    if (closed) {
      view.destroy()
      return
    }
    map = view
    AMap = amap
    attrib.textContent = view.provider === 'amap' ? '© 高德地图' : '© Esri · OSM'
    overlaysEl.append(pin, attrib)
    if (locateBtn) overlaysEl.appendChild(locateBtn)
    // 容器可能是刚插进 DOM / 刚显示出来的，下一帧再按真实宽高补画一次
    requestAnimationFrame(() => {
      if (closed) return
      view.render()
      paintPin()
    })
  })()

  return { close }
}

/**
 * 打开选点器，返回句柄（close 用于外部强制关闭）。
 *   · 传 container：内嵌模式，地图直接渲染进这个容器；
 *   · 不传 container：屏幕正中的选点窗口。
 */
export function openLocationPicker(opts: LocationPickerOptions): LocationPickerHandle
export function openLocationPicker(opts: InlineLocationPickerOptions): LocationPickerHandle
export function openLocationPicker(
  opts: LocationPickerOptions | InlineLocationPickerOptions,
): LocationPickerHandle {
  return 'container' in opts ? openInlineLocationPicker(opts) : openWindowLocationPicker(opts)
}
