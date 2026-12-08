/**
 * 全屏地图选点器（对齐微信「发送位置」那类交互）。
 *
 * 布局：地图铺满上半屏，图钉固定在屏幕中心 —— 拖的是地图，不是图钉；
 * 底部是搜索框 + 地点列表；顶部左「取消」右「完成」。
 *
 * 为什么用「中心图钉」而不是「点哪选哪」：手指点选会被指腹挡住目标，
 * 拖动地图让目标落到图钉下才准，这是地图类 App 的通行做法。
 *
 * 数据来源见 geo-search.ts：搜索与反查走 Nominatim（免 key、中文）。
 * OSM 在国内的楼栋级 POI 覆盖很弱，「附近地点」经常只有一条反查结果，
 * 甚至为空 —— 此时界面给的是「拖动地图选点」的引导，不假装有数据。
 */

import { createTileMap, type GeoPoint, type TileMapHandle } from './tile-map'
import { reversePlace, searchPlaces, formatDistance, type GeoPlace } from './geo-search'

export interface LocationPickerResult {
  lat: number
  lon: number
  /** 地点名（搜索命中或反查得到的名称），可能为空串 */
  name: string
  /** 详细地址 */
  address: string
}

export interface LocationPickerOptions {
  /** 打开时的初始中心；没有就用设备位置，再没有就用北京天安门 */
  initial?: GeoPoint | null
  /** 已知的设备位置（用于画蓝点） */
  device?: GeoPoint | null
  /** 点「定位」按钮时向外部要当前 GPS；返回 null 表示失败 */
  requestDevice?: () => Promise<GeoPoint | null>
  onDone: (r: LocationPickerResult) => void
  onCancel: () => void
}

export interface LocationPickerHandle {
  close(): void
}

const FALLBACK: GeoPoint = { lat: 39.9087, lon: 116.3975 }
/**
 * 默认缩放 16。
 * Esri World Dark Gray 在中国三四线城市大致只到 16 级（17 级返回
 * "Map data not yet available"），定在 16 能保证打开就有图。
 * 大城市可手动放到 17-18，超出数据范围时底图会提示无数据，但不影响选点
 * （图钉坐标是纯投影计算，不依赖瓦片）。
 */
const ZOOM = 16
/** 拖动结束后多久去反查地址（Nominatim 本身还有 1.1s 限速） */
const REVERSE_DEBOUNCE = 450
/** 搜索输入防抖 */
const SEARCH_DEBOUNCE = 650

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

/** 打开全屏选点器，返回句柄（close 用于外部强制关闭） */
export function openLocationPicker(opts: LocationPickerOptions): LocationPickerHandle {
  const start: GeoPoint = opts.initial
    ? { lat: opts.initial.lat, lon: opts.initial.lon }
    : opts.device
      ? { lat: opts.device.lat, lon: opts.device.lon }
      : { ...FALLBACK }

  const root = document.createElement('div')
  root.className = 'lp'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', '选择位置')
  root.innerHTML = `
    <div class="lp-map" id="lp-map"></div>
    <div class="lp-top">
      <button type="button" class="lp-cancel">取消</button>
      <button type="button" class="lp-done">完成</button>
    </div>
    <div class="lp-sheet">
      <div class="lp-search">
        ${ICON_SEARCH}
        <input id="lp-q" type="search" placeholder="搜索地点" autocomplete="off" enterkeyhint="search" />
      </div>
      <div class="lp-list" id="lp-list" role="listbox" aria-label="地点列表"></div>
    </div>`

  document.body.appendChild(root)
  document.body.classList.add('lp-open')

  const mapEl = root.querySelector('#lp-map') as HTMLElement
  const listEl = root.querySelector('#lp-list') as HTMLElement
  const qEl = root.querySelector('#lp-q') as HTMLInputElement
  const doneEl = root.querySelector('.lp-done') as HTMLButtonElement

  let device: GeoPoint | null = opts.device ? { ...opts.device } : null
  let centerPlace: GeoPlace | null = null
  let searchResults: GeoPlace[] | null = null
  let selected: GeoPlace | null = null
  let reversing = false
  let searching = false
  let closed = false
  /** 程序化 setCenter 时抑制「清选中 + 重新反查」，避免和点击列表项打架 */
  let suppressCenterReset = false

  let reverseTimer: ReturnType<typeof setTimeout> | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  const map: TileMapHandle = createTileMap(mapEl, {
    center: start,
    zoom: ZOOM,
    onTileError: () => {
      // 底图挂了不该盖掉已有的搜索结果，只在列表还空着时给一句引导
      if (listEl.querySelector('.lp-item') || listEl.querySelector('.lp-empty')) return
      listEl.innerHTML = `<div class="lp-empty">底图加载失败（可能离线）。图钉坐标不受影响，可直接点「完成」提交。</div>`
    },
    onCenterChange: () => {
      if (suppressCenterReset) {
        suppressCenterReset = false
        syncDeviceDot()
        return
      }
      // 拖动 / 缩放后：清掉选中态，地址重新反查
      selected = null
      scheduleReverse()
      syncDeviceDot()
    },
  })

  // —— 地图上的浮层：中心图钉 / 设备蓝点 / 定位按钮 / 版权 ——
  // 必须挂在 mapEl 内（createTileMap 会清空容器，所以只能在其后 append），
  // 这样它们相对地图区域定位，图钉正好落在可视区中心。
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
  attrib.textContent = '© Esri · OSM'

  mapEl.append(pin, dot, locateBtn, attrib)

  /** 蓝点位置刷新走 rAF 节流：pointermove 每帧都来，直接读 clientWidth 会触发同步 layout */
  let dotRaf = 0
  function syncDeviceDot(): void {
    if (dotRaf) return
    dotRaf = requestAnimationFrame(() => {
      dotRaf = 0
      paintDeviceDot()
    })
  }

  function paintDeviceDot(): void {
    if (!device) {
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

  function renderList(): void {
    if (searching) {
      listEl.innerHTML = `<div class="lp-empty">搜索中…</div>`
      return
    }
    if (searchResults) {
      if (!searchResults.length) {
        listEl.innerHTML = `<div class="lp-empty">附近没搜到「${esc(qEl.value.trim())}」。试试更完整的名称（如「XX大学XX楼」），或直接拖动地图选点。</div>`
        return
      }
      const center = map.getCenter()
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
    listEl.innerHTML = `<div class="lp-empty">拖动地图把图钉对准要签到的地方，或搜索地点名称。</div>`
  }

  function distanceOf(a: GeoPoint, b: GeoPoint): number {
    // 局部 Haversine，避免为了一个距离再引一次 geo-search 的导出
    const R = 6371000
    const toRad = (d: number) => (d * Math.PI) / 180
    const dLat = toRad(b.lat - a.lat)
    const dLon = toRad(b.lon - a.lon)
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
  }

  // —— 反查中心点地址 ——
  function scheduleReverse(): void {
    if (reverseTimer) clearTimeout(reverseTimer)
    reversing = true
    renderList()
    reverseTimer = setTimeout(async () => {
      const at = map.getCenter()
      const place = await reversePlace(at)
      if (closed) return
      // 结果回来时用户可能又拖走了，只接受仍接近中心的这次结果
      const now = map.getCenter()
      const drifted = distanceOf(at, now) > 30
      reversing = false
      if (!drifted) {
        centerPlace = place
      }
      renderList()
    }, REVERSE_DEBOUNCE)
  }

  // —— 事件 ——
  function finish(): void {
    const center = map.getCenter()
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
    map.destroy()
    root.remove()
    document.body.classList.remove('lp-open')
  }

  root.querySelector('.lp-cancel')?.addEventListener('click', () => {
    opts.onCancel()
    close()
  })
  doneEl.addEventListener('click', finish)

  locateBtn.addEventListener('click', async () => {
    if (!opts.requestDevice) return
    locateBtn.classList.add('is-busy')
    const pos = await opts.requestDevice()
    locateBtn.classList.remove('is-busy')
    if (closed) return
    if (!pos) return
    device = pos
    suppressCenterReset = true
    map.setCenter(pos)
    syncDeviceDot()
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
      const list = await searchPlaces(q, { near: map.getCenter(), limit: 8 })
      if (closed) return
      searching = false
      searchResults = list
      renderList()
    }, SEARCH_DEBOUNCE)
  })

  listEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest('.lp-item') as HTMLElement | null
    if (!btn) return
    const id = btn.getAttribute('data-place-id')
    const pool = searchResults || (centerPlace ? [centerPlace] : [])
    const place = pool.find((p) => p.id === id)
    if (!place) return
    selected = place
    // 飞过去：抑制 onCenterChange 的清选中逻辑，否则刚选中的会被立刻清掉
    suppressCenterReset = true
    map.setCenter({ lat: place.lat, lon: place.lon })
    selected = place
    renderList()
    syncDeviceDot()
  })

  // 地图拖动时蓝点要跟着动
  mapEl.addEventListener('pointermove', syncDeviceDot)
  mapEl.addEventListener('pointerup', syncDeviceDot)

  scheduleReverse()
  syncDeviceDot()

  // 初始就尝试拿一次设备位置（不阻塞界面）
  if (!device && opts.requestDevice) {
    void opts.requestDevice().then((pos) => {
      if (closed || !pos) return
      device = pos
      syncDeviceDot()
      // 没有初始点时，把地图带到当前位置 —— 首次打开应该落在自己身边，
      // 而不是停在北京兜底坐标上。setCenter 会触发 onCenterChange 重新反查地址。
      if (!opts.initial) map.setCenter(pos)
    })
  }

  return { close }
}
