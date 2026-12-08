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

/**
 * 内嵌模式：地图直接渲染进表单容器，不开全屏遮罩、没有关闭按钮。
 * 点一下地图取经纬度并回调 onPick；地址用现有 Nominatim 反查补，
 * 反查失败 / 断网时 address 留空（不抛错、不卡表单）。
 */
export interface InlineLocationPickerOptions {
  /** 地图直接渲染进这个容器 */
  container: HTMLElement
  /** 初始中心；没有就用北京天安门兜底 */
  initial?: { lat: number; lon: number }
  onPick: (p: { lat: number; lon: number; address?: string }) => void
  /** 可选：给了才渲染「定位」按钮；返回 null / 抛错都只是没定位上，不影响选点 */
  requestDevice?: () => Promise<GeoPoint | null>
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
/** 内嵌地图高度：固定值，容器再窄也不把地图压没 */
const INLINE_MAP_HEIGHT = 220
/** 内嵌模式点选防抖：连点时只认最后一击 */
const INLINE_PICK_DEBOUNCE = 200
/** 内嵌模式最多等反查多久；超时就 address 留空先回调，绝不卡住表单 */
const INLINE_REVERSE_TIMEOUT = 3500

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

/** 地点列表的一行（全屏与内嵌共用） */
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

/** 全屏选点器（内部实现；对外入口是文件末尾带重载的 openLocationPicker） */
function openFullscreenLocationPicker(opts: LocationPickerOptions): LocationPickerHandle {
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

/**
 * 内嵌选点器：地图直接渲染进 opts.container（表单里的一格），不开全屏遮罩、没有关闭按钮。
 *
 * 与全屏版的区别：
 *   · 全屏是「中心图钉 + 拖地图」，内嵌是「点哪选哪」——容器小，拖动找点太费劲；
 *   · 反查地址只用来填 onPick 的 address，失败 / 断网 / 超时就留空，绝不抛错；
 *   · 坐标系不变：WGS-84 直存，不做坐标转换（和全屏版、本机 GPS 是同一套）。
 * close() 会销毁地图、摘掉事件监听、移除注入的节点，不留泄漏。
 */
function openInlineLocationPicker(opts: InlineLocationPickerOptions): LocationPickerHandle {
  const start: GeoPoint = opts.initial
    ? { lat: opts.initial.lat, lon: opts.initial.lon }
    : { ...FALLBACK }

  let closed = false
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
    <div class="lp-map lp-inline-map" id="lp-inline-map" style="flex:none;height:${INLINE_MAP_HEIGHT}px;border-radius:12px"></div>
    <div class="lp-list" id="lp-inline-list" role="listbox" aria-label="地点列表" style="flex:none;margin-top:0;max-height:148px"></div>`
  // 全屏地图上下那两条渐隐是给悬浮顶栏/底栏做的，内嵌小图上会糊掉大半张图
  const style = document.createElement('style')
  style.textContent = '.lp-inline-map::before,.lp-inline-map::after{display:none}'
  root.appendChild(style)
  opts.container.appendChild(root)

  const mapEl = root.querySelector('#lp-inline-map') as HTMLElement
  const listEl = root.querySelector('#lp-inline-list') as HTMLElement
  const qEl = root.querySelector('#lp-inline-q') as HTMLInputElement

  const map: TileMapHandle = createTileMap(mapEl, {
    center: start,
    zoom: ZOOM,
    onTileError: () => {
      // 底图挂了不该盖掉已有的搜索结果
      if (searching || searchResults) return
      listEl.innerHTML = `<div class="lp-empty">底图加载失败（可能离线）。仍可点地图选点，坐标不受影响。</div>`
    },
    onCenterChange: () => syncPin(),
  })

  // —— 地图上的浮层：选点图钉 / 版权 / 定位按钮（必须挂在 createTileMap 之后，它会清空容器）——
  const pin = document.createElement('div')
  pin.className = 'lp-pin'
  pin.setAttribute('aria-hidden', 'true')
  pin.innerHTML = PIN_SVG
  pin.hidden = true

  const attrib = document.createElement('div')
  attrib.className = 'lp-attrib'
  attrib.textContent = '© Esri · OSM'

  mapEl.append(pin, attrib)

  let locateBtn: HTMLButtonElement | null = null
  if (opts.requestDevice) {
    locateBtn = document.createElement('button')
    locateBtn.type = 'button'
    locateBtn.className = 'lp-locate'
    locateBtn.setAttribute('aria-label', '定位到当前位置')
    locateBtn.innerHTML = ICON_LOCATE
    mapEl.appendChild(locateBtn)
  }

  function paintPin(): void {
    if (!picked) {
      pin.hidden = true
      return
    }
    const { x, y } = map.project(picked)
    pin.hidden = false
    pin.style.left = `${x}px`
    pin.style.top = `${y}px`
  }

  /** 图钉跟着地图走；pointermove 每帧都来，rAF 节流一下 */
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
    const center = map.getCenter()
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
   * 否则防抖后走 Nominatim 反查，反查失败 / 断网 / 超时都只是 address 留空。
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
          reversePlace(p),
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

  // —— 点哪选哪：按下到抬起几乎没动才算点选，拖动 / 长按不算 ——
  let downId = -1
  let downX = 0
  let downY = 0
  let downAt = 0

  const onPointerDown = (ev: PointerEvent): void => {
    // 定位按钮上的按下不算点选
    if ((ev.target as HTMLElement).closest('button')) {
      downId = -1
      return
    }
    downId = ev.pointerId
    downX = ev.clientX
    downY = ev.clientY
    downAt = performance.now()
  }

  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== downId) return
    downId = -1
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 8) return
    if (performance.now() - downAt > 600) return
    const rect = mapEl.getBoundingClientRect()
    commitPick(map.unproject(ev.clientX - rect.left, ev.clientY - rect.top))
    renderList()
  }

  mapEl.addEventListener('pointerdown', onPointerDown)
  mapEl.addEventListener('pointerup', onPointerUp)
  mapEl.addEventListener('pointermove', syncPin)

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
      const list = await searchPlaces(q, { near: map.getCenter(), limit: 6 })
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
    const place = (searchResults || []).find((p) => p.id === id)
    if (!place) return
    map.setCenter({ lat: place.lat, lon: place.lon })
    // 搜索结果自带地址，不用再反查
    commitPick({ lat: place.lat, lon: place.lon }, place.address || place.name)
    renderList()
  })

  locateBtn?.addEventListener('click', async () => {
    if (!opts.requestDevice || !locateBtn) return
    locateBtn.classList.add('is-busy')
    let pos: GeoPoint | null = null
    try {
      pos = await opts.requestDevice()
    } catch {
      pos = null
    }
    locateBtn.classList.remove('is-busy')
    if (closed || !pos) return
    map.setCenter(pos)
    commitPick({ lat: pos.lat, lon: pos.lon })
    renderList()
  })

  function close(): void {
    if (closed) return
    closed = true
    if (pickTimer) clearTimeout(pickTimer)
    if (searchTimer) clearTimeout(searchTimer)
    if (pinRaf) cancelAnimationFrame(pinRaf)
    mapEl.removeEventListener('pointerdown', onPointerDown)
    mapEl.removeEventListener('pointerup', onPointerUp)
    mapEl.removeEventListener('pointermove', syncPin)
    map.destroy()
    root.remove()
  }

  renderList()
  // 容器可能是刚插进 DOM / 刚显示出来的，下一帧再按真实宽高补画一次瓦片
  requestAnimationFrame(() => {
    if (closed) return
    map.render()
    paintPin()
  })

  return { close }
}

/**
 * 打开选点器，返回句柄（close 用于外部强制关闭）。
 *   · 传 container：内嵌模式，地图直接渲染进这个容器；
 *   · 不传 container：全屏选点器（原行为不变）。
 */
export function openLocationPicker(opts: LocationPickerOptions): LocationPickerHandle
export function openLocationPicker(opts: InlineLocationPickerOptions): LocationPickerHandle
export function openLocationPicker(
  opts: LocationPickerOptions | InlineLocationPickerOptions,
): LocationPickerHandle {
  return 'container' in opts ? openInlineLocationPicker(opts) : openFullscreenLocationPicker(opts)
}
