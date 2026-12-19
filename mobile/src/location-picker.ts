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
import { Capacitor } from '@capacitor/core'
import { openLocationSettings, type DeviceLocateReason, type DeviceLocateResult } from './engine'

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
  /**
   * 参考点（老师发布的签到位置）：地图上标一个橙色标记，列表里给一行「对准这里」。
   * 没有 initial 时选点器直接以它为中心打开（用户不用自己找老师在哪）。
   */
  reference?: { lat: number; lon: number; label?: string; address?: string; range?: string } | null
  /**
   * 老师只填了地址、没在地图上选点（活动不带坐标）时的线索：列表顶部给一行
   * 「老师指定：<地址>（可签到范围 N 米）」+「搜索这个地址」入口（走 geo-search）。
   * 不传这个选项时行为完全不变。
   */
  referenceAddress?: { address: string; range?: string } | null
  /** 点「定位」按钮 / 打开时向外部要当前 GPS（WGS-84）；pos 为 null 时 reason 说明为什么失败 */
  requestDevice?: () => Promise<DeviceLocateResult>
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
  /** 可选：给了才渲染「定位」按钮；pos 为 null / 抛错都只是没定位上，不影响选点 */
  requestDevice?: () => Promise<DeviceLocateResult>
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
/**
 * 一个已知点都没有时，开图前最多等定位多久。
 * 系统定位通常几十毫秒就回（最近一次已知位置），等这一小会儿就能直接落在当前位置，
 * 不用先看到兜底坐标（天安门）再跳一下；超时也照常开图，位置回来时再跟过去。
 */
const LOCATE_GRACE = 900
/** 窗口版最多等反查多久；超时就提示「地址获取失败」，不让列表一直卡在「正在获取当前位置…」 */
const REVERSE_TIMEOUT = 4000

const ICON_SEARCH = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>`
const ICON_LOCATE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.4"/><path d="M12 2.6v3.2M12 18.2v3.2M2.6 12h3.2M18.2 12h3.2"/></svg>`
const ICON_CHECK = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5 9.5 17.5 19.5 6.5"/></svg>`
const PIN_SVG = `<svg viewBox="0 0 34 46" width="34" height="46" aria-hidden="true">
  <path d="M17 1.5C8.44 1.5 1.5 8.44 1.5 17c0 11.6 15.5 27.5 15.5 27.5S32.5 28.6 32.5 17C32.5 8.44 25.56 1.5 17 1.5z" fill="currentColor" stroke="rgba(0,0,0,0.35)" stroke-width="1.5"/>
  <circle cx="17" cy="17" r="6.2" fill="#0B0F16" fill-opacity="0.55"/>
  <circle cx="17" cy="17" r="2.6" fill="#FFFFFF"/>
</svg>`
/** 参考点（老师发布的签到位置）标记：橙色，和中心图钉一眼能分开 */
const REF_SVG = `<svg viewBox="0 0 34 46" width="30" height="40" aria-hidden="true">
  <path d="M17 1.5C8.44 1.5 1.5 8.44 1.5 17c0 11.6 15.5 27.5 15.5 27.5S32.5 28.6 32.5 17C32.5 8.44 25.56 1.5 17 1.5z" fill="#F59E0B" stroke="rgba(0,0,0,0.35)" stroke-width="1.5"/>
  <circle cx="17" cy="17" r="6.2" fill="#0B0F16" fill-opacity="0.55"/>
  <path d="M13.4 17.4l2.7 2.7 4.7-5.6" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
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
 * 定位失败时列表里的那一行：说清是哪一类失败（权限 / 定位开关 / 超时），
 * 能靠去系统设置解决的就带一个「去开启」按钮，别让用户只看到一句「定位失败」。
 */
function locateFailHtml(reason: DeviceLocateReason | '', tail = '也可以直接拖动地图，或点一下地图选点。'): string {
  const head =
    reason === 'denied'
      ? '定位失败：没有定位权限。'
      : reason === 'disabled'
        ? '定位失败：系统定位服务没开。'
        : reason === 'timeout'
          ? '定位超时：室内或刚开机时信号弱，可以再点一次右上角的定位按钮。'
          : '定位失败：暂时拿不到位置，可以再点一次右上角的定位按钮。'
  const section = reason === 'denied' ? 'app' : reason === 'disabled' ? 'location' : ''
  // 只有安卓能跳到系统设置页；iOS / 网页上画按钮只会让人点了没反应
  const fix =
    section && Capacitor.getPlatform() === 'android'
      ? `<button type="button" class="lp-fix" data-lp-fix="${section}">去开启</button>`
      : ''
  return `<div class="lp-empty">${esc(head)}${fix}<span class="lp-empty-sub">${esc(tail)}</span></div>`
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
  /** 参考点（老师发布的签到位置）：有就标在地图上，并在列表里给一行「对准这里」 */
  const ref: GeoPlace | null = opts.reference
    ? {
        id: 'teacher-ref',
        // 提交时 name 会当成地点名用：老师填的地址为准，没有就留空（不拿标签冒充地址）
        name: opts.reference.address || '',
        address: opts.reference.address || '',
        lat: opts.reference.lat,
        lon: opts.reference.lon,
      }
    : null
  const refLabel = opts.reference?.label || '老师发布的签到位置'

  let start: GeoPoint = opts.initial
    ? { lat: opts.initial.lat, lon: opts.initial.lon }
    : ref
      ? { lat: ref.lat, lon: ref.lon }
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
  /** 建图失败：没有地图可拖，但搜索仍可用（选中搜到的地点即可提交） */
  let mapFailed = false
  /** 一次性提示（底图 / 反查失败之类），列表没别的内容时显示 */
  let notice = ''
  /** 重新定位失败、地图停在旧位置时的提醒；用户自己动过地图后清掉 */
  let staleNotice = ''
  /** 定位失败的原因（权限 / 定位开关 / 超时…）；有值时列表显示失败说明和「去开启」按钮 */
  let fixReason: DeviceLocateReason | '' = ''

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

  const refDot = document.createElement('div')
  refDot.className = 'lp-ref'
  refDot.hidden = true
  refDot.innerHTML = `<span class="lp-ref-tag">老师的位置</span>${REF_SVG}`

  const locateBtn = document.createElement('button')
  locateBtn.type = 'button'
  locateBtn.className = 'lp-locate'
  locateBtn.setAttribute('aria-label', '定位到当前位置')
  locateBtn.innerHTML = ICON_LOCATE

  const attrib = document.createElement('div')
  attrib.className = 'lp-attrib'
  attrib.textContent = '© 高德地图'

  /**
   * 浮层位置：蓝点与「老师的位置」标记都要钉在地理坐标上。
   * 位置没变就不写样式；每帧重算一次（见 followOverlays）——不能只靠 onViewChange：
   * 高德视图下拖动时容器收不到 pointer 事件，标记会停在屏幕原地、看起来「跟着地图滑动」
   * 而不是固定在地图上（2026-12-15 真机反馈）。
   */
  let lastDotPos = ''
  function paintDeviceDot(): void {
    if (!device || !map) {
      if (!dot.hidden) dot.hidden = true
      lastDotPos = ''
      return
    }
    const { x, y } = map.project(device)
    const pos = `${x.toFixed(1)},${y.toFixed(1)}`
    if (pos === lastDotPos) return
    lastDotPos = pos
    // 超出可视区就藏起来，避免贴边误导
    if (x < -12 || y < -12 || x > mapEl.clientWidth + 12 || y > mapEl.clientHeight + 12) {
      dot.hidden = true
      return
    }
    dot.hidden = false
    dot.style.left = `${x}px`
    dot.style.top = `${y}px`
  }

  let lastRefPos = ''
  function paintRefDot(): void {
    if (!ref || !map) {
      if (!refDot.hidden) refDot.hidden = true
      lastRefPos = ''
      return
    }
    const { x, y } = map.project(ref)
    const pos = `${x.toFixed(1)},${y.toFixed(1)}`
    if (pos === lastRefPos) return
    lastRefPos = pos
    if (x < -12 || y < -12 || x > mapEl.clientWidth + 12 || y > mapEl.clientHeight + 12) {
      refDot.hidden = true
      return
    }
    refDot.hidden = false
    refDot.style.left = `${x}px`
    refDot.style.top = `${y}px`
  }

  /** 立刻重画一次浮层（程序化移动后用；持续跟随交给 followOverlays） */
  function syncOverlays(): void {
    paintDeviceDot()
    paintRefDot()
  }

  /** 每帧跟着地图走：地图一动（拖动 / 惯性 / 缩放动画）浮层就重新贴回地理坐标 */
  let followRaf = 0
  function followOverlays(): void {
    if (closed) return
    paintDeviceDot()
    paintRefDot()
    followRaf = requestAnimationFrame(followOverlays)
  }

  /** 列表里的「老师发布的签到位置」一行：点一下把图钉对准过去（没给 reference 就没有这一行） */
  function refRowHtml(): string {
    if (!ref) return ''
    const center = map ? map.getCenter() : start
    const range = Number(opts.reference?.range)
    const sub = [
      ref.address,
      Number.isFinite(range) && range > 0 ? `可签到范围 ${range} 米` : '',
      `距图钉 ${formatDistance(distanceOf(center, ref)) || '0m'}`,
    ]
      .filter(Boolean)
      .join('｜')
    const isSel = selected?.id === ref.id
    return `<button type="button" class="lp-ref-row${isSel ? ' is-sel' : ''}" data-lp-ref>
        <div class="lp-item-main">
          <div class="lp-item-name">${esc(refLabel)}</div>
          <div class="lp-item-sub">${esc(sub)}</div>
        </div>
        <span class="lp-ref-act">${isSel ? '已对准' : '对准这里'}</span>
      </button>`
  }

  /**
   * 图钉（没选中任何地点时）是不是还停在兜底坐标（天安门）上：
   * 一个已知点都没有时交上去的就是北京坐标，所以这种情况下不许提交。
   * 只看坐标本身：老师坐标 / 本机定位都是真实坐标，不会和天安门重合，行为不变。
   */
  function atFallback(): boolean {
    if (selected) return false
    const c = map ? map.getCenter() : start
    return Math.abs(c.lat - FALLBACK.lat) < 1e-6 && Math.abs(c.lon - FALLBACK.lon) < 1e-6
  }

  /** 「完成」能不能点：地图没建好不能点（没有真实中心点）；图钉还在兜底坐标上也不能点 */
  function syncDone(): void {
    doneEl.disabled = !(map || mapFailed) || atFallback()
  }

  /** 一个已知点都没有时的提示：别让人以为可以直接提交北京坐标 */
  const NO_KNOWN_POINT_NOTICE =
    '现在没有任何已知位置，图钉停在默认位置（北京天安门），不能直接提交。请先拖动地图、点一下地图，或搜索一个地点。'

  /**
   * 老师只填了地址、没在地图上选点时的线索行（没有 referenceAddress 就没有这一行）：
   * 顶部显示「老师指定：<地址>（可签到范围 N 米）」，点一下把这个地址丢进搜索。
   */
  function addrRowHtml(): string {
    const a = opts.referenceAddress
    if (!a || !a.address) return ''
    const range = Number(a.range)
    const rangeText = Number.isFinite(range) && range > 0 ? `（可签到范围 ${range} 米）` : ''
    return `<button type="button" class="lp-ref-row" data-lp-addr>
        <div class="lp-item-main">
          <div class="lp-item-name">老师指定：${esc(a.address)}</div>
          ${rangeText ? `<div class="lp-item-sub">${esc(rangeText)}</div>` : ''}
        </div>
        <span class="lp-ref-act">搜索这个地址</span>
      </button>`
  }

  let searchSeq = 0
  let reverseSeq = 0

  /** 搜一个关键词（输入框防抖与「搜索这个地址」共用）：走 geo-search，搜不到也在列表里说清楚 */
  async function runSearch(q: string): Promise<void> {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    const seq = ++searchSeq
    searching = true
    renderList()
    const list = await searchPlacesGcj(q, map ? map.getCenter() : start, 8)
    // 请求回来前已被新搜索或清空输入框替代：丢弃旧结果
    if (closed || seq !== searchSeq || !qEl.value.trim()) return
    searching = false
    searchResults = list
    renderList()
  }

  // —— 列表渲染 ——
  function renderList(): void {
    syncDone()
    const addrHtml = addrRowHtml()
    if (searching) {
      listEl.innerHTML = addrHtml + `<div class="lp-empty">搜索中…</div>`
      return
    }
    if (searchResults) {
      if (!searchResults.length) {
        const tail = mapFailed
          ? '地图没能加载，可以换个更完整的名称再搜一次。'
          : '试试更完整的名称（如「XX大学XX楼」），或直接拖动 / 点击地图选点。'
        listEl.innerHTML = addrHtml + `<div class="lp-empty">附近没搜到「${esc(qEl.value.trim())}」。${tail}</div>`
        return
      }
      const center = map ? map.getCenter() : start
      listEl.innerHTML =
        addrHtml +
        searchResults
          .map((p) => {
            const d = p.distance ?? distanceOf(center, p)
            return itemHtml(p, selected?.id === p.id, formatDistance(d))
          })
          .join('')
      return
    }
    // 默认态：中心点反查结果（最上面先放「老师发布的签到位置」那一行）
    // 定位失败最要紧：反查还在转圈时也要先把它顶出来，别让用户对着「正在获取…」猜
    const staleHtml = staleNotice ? `<div class="lp-empty">${esc(staleNotice)}</div>` : ''
    // 图钉还停在兜底坐标时必须明说「不能直接提交」（最后那个分支的 notice 已经覆盖了这句，不重复）
    const fallbackHtml = atFallback() ? `<div class="lp-empty">${esc(NO_KNOWN_POINT_NOTICE)}</div>` : ''
    if (fixReason) {
      listEl.innerHTML = addrHtml + refRowHtml() + staleHtml + fallbackHtml + locateFailHtml(fixReason)
      return
    }
    if (reversing && !centerPlace) {
      listEl.innerHTML =
        addrHtml + refRowHtml() + staleHtml + fallbackHtml + `<div class="lp-empty">正在获取当前位置…</div>`
      return
    }
    if (centerPlace) {
      listEl.innerHTML = addrHtml + refRowHtml() + staleHtml + fallbackHtml + itemHtml(centerPlace, true, '')
      return
    }
    listEl.innerHTML =
      addrHtml +
      refRowHtml() +
      staleHtml +
      `<div class="lp-empty">${esc(notice || '拖动地图把图钉对准要签到的地方，或直接点一下地图。')}</div>`
  }

  // —— 反查中心点地址 ——
  function scheduleReverse(): void {
    if (reverseTimer) clearTimeout(reverseTimer)
    const seq = ++reverseSeq
    reversing = true
    // 用户自己动过地图了：之前那次定位失败不再适用，别让旧提示盖在新位置上面
    fixReason = ''
    renderList()
    reverseTimer = setTimeout(async () => {
      const at = map ? map.getCenter() : start
      // 反查地址可能卡很久（国内访问 Nominatim 很慢）：到点就放行，别让列表一直转圈
      const place = await Promise.race([
        reversePlaceGcj(at, AMap),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), REVERSE_TIMEOUT)),
      ])
      if (closed || seq !== reverseSeq) return
      // 结果回来时用户可能又拖走了，只接受仍接近中心的这次结果
      const now = map ? map.getCenter() : at
      const drifted = distanceOf(at, now) > 30
      reversing = false
      if (!drifted) {
        centerPlace = place
        // 没有任何已知点时不能说「可直接点完成」：那等于让人提交北京坐标
        notice = place
          ? ''
          : atFallback()
            ? NO_KNOWN_POINT_NOTICE
            : '地址获取失败（网络较慢或离线）。图钉坐标不受影响，可直接点「完成」提交。'
      }
      renderList()
    }, REVERSE_DEBOUNCE)
  }

  /** 把中心移到某点（定位 / 点选 / 列表命中共用）：清选中、重新反查、刷新浮层 */
  function moveTo(p: GeoPoint): void {
    if (!map) return
    selected = null
    staleNotice = ''
    map.setCenter(p)
    syncOverlays()
    scheduleReverse()
  }

  /** 向外部要一次本机 GPS（转成 GCJ-02）；失败时带上原因 */
  async function requestDeviceGcj(): Promise<{ pos: GeoPoint | null; reason: DeviceLocateReason | '' }> {
    if (!opts.requestDevice) return { pos: null, reason: 'unavailable' }
    try {
      const fix = await opts.requestDevice()
      return { pos: fix.pos ? toGcj(fix.pos) : null, reason: fix.reason }
    } catch {
      return { pos: null, reason: 'unavailable' }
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
    if (followRaf) cancelAnimationFrame(followRaf)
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
    const fix = await requestDeviceGcj()
    locateBtn.classList.remove('is-busy')
    if (closed) return
    if (!fix.pos) {
      fixReason = fix.reason || 'unavailable'
      notice = ''
      centerPlace = null
      renderList()
      return
    }
    device = fix.pos
    fixReason = ''
    notice = ''
    if (!map) {
      // 建图失败（或地图还在建）：没有地图可移，把这次定位当成图钉位置（提交口径与图钉一致）
      start = fix.pos
      renderList()
      return
    }
    moveTo(fix.pos)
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
    searchTimer = setTimeout(() => {
      void runSearch(q)
    }, SEARCH_DEBOUNCE)
  })

  listEl.addEventListener('click', (ev) => {
    const fixBtn = (ev.target as HTMLElement).closest('[data-lp-fix]') as HTMLElement | null
    if (fixBtn) {
      void openLocationSettings(fixBtn.getAttribute('data-lp-fix') === 'location' ? 'location' : 'app')
      return
    }
    // 「老师指定：<地址>」那一行：把地址填进搜索框并走现有搜索链路（搜不到会在列表里明说）
    const addrBtn = (ev.target as HTMLElement).closest('[data-lp-addr]') as HTMLElement | null
    if (addrBtn) {
      const q = String(opts.referenceAddress?.address || '').trim()
      if (!q) return
      qEl.value = q
      void runSearch(q)
      return
    }
    // 「老师发布的签到位置」那一行：图钉对准过去，提交时直接用它的坐标与地址
    const refBtn = (ev.target as HTMLElement).closest('[data-lp-ref]') as HTMLElement | null
    if (refBtn && ref && (map || mapFailed)) {
      selected = ref
      map?.setCenter({ lat: ref.lat, lon: ref.lon })
      syncOverlays()
      renderList()
      return
    }
    const btn = (ev.target as HTMLElement).closest('.lp-item') as HTMLElement | null
    if (!btn) return
    const id = btn.getAttribute('data-place-id')
    const pool = searchResults || (centerPlace ? [centerPlace] : [])
    const place = pool.find((p) => p.id === id)
    if (!place) return
    // 建图失败时没有地图可移：只记选中，提交用的是这一行的坐标（与图钉同一口径）
    selected = place
    map?.setCenter({ lat: place.lat, lon: place.lon })
    syncOverlays()
    renderList()
  })

  renderList()

  // —— 异步建图：高德优先，失败回落免 key 瓦片 ——
  void (async () => {
    try {
      // 一个已知点都没有：先给定位一小会儿（系统定位通常几十毫秒就回），直接落在当前位置，
      // 不让用户先看到兜底坐标（天安门）再跳一下；到点还没回来就照常开图，位置回来时再跟过去。
      // 有参考点（老师发布的位置）时直接以它为中心开图，不先定位。
      let lateDevice: Promise<{ pos: GeoPoint | null; reason: DeviceLocateReason | '' }> | null = null
      if (!opts.initial && !opts.device && !ref && opts.requestDevice) {
        reversing = true
        const loading = mapEl.querySelector('.lp-loading')
        if (loading) loading.textContent = '正在定位…'
        renderList()
        const pending = requestDeviceGcj()
        const quick = await Promise.race([
          pending,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), LOCATE_GRACE)),
        ])
        if (closed) return
        reversing = false
        if (quick && quick.pos) {
          start = quick.pos
          device = quick.pos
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
            // 没有任何已知点时不能说「可直接点完成」：那等于让人提交北京坐标
            notice = atFallback()
              ? NO_KNOWN_POINT_NOTICE
              : '底图加载失败（可能离线）。图钉坐标不受影响，可直接点「完成」提交。'
            renderList()
          },
          onCenterChange: () => {
            // 用户拖动 / 缩放：清掉选中态与「位置可能是旧的」提醒，地址重新反查
            selected = null
            staleNotice = ''
            scheduleReverse()
          },
          onTap: (p) => moveTo(p),
          onViewChange: () => syncOverlays(),
        }),
        loadAmap(),
      ])
      if (closed) {
        view.destroy()
        return
      }
      map = view
      AMap = amap
      attrib.textContent = '© 高德地图'
      overlaysEl.append(pin, dot, refDot, locateBtn, attrib)
      syncDone()
      syncOverlays()
      // 从这里开始每帧跟着地图走（关窗时在 close() 里取消）
      followRaf = requestAnimationFrame(followOverlays)
      scheduleReverse()

      // 定位比开图慢：位置回来时用户还没动过地图就移过去；定位失败才把原因写进列表
      if (lateDevice) {
        const fix = await lateDevice
        if (closed) return
        if (fix.pos) {
          device = fix.pos
          if (!userTouched) {
            fixReason = ''
            notice = ''
            moveTo(fix.pos)
          } else {
            syncOverlays()
          }
        } else if (!userTouched && !centerPlace) {
          fixReason = fix.reason || 'unavailable'
          renderList()
        }
      }

      // 初始点只是启动时缓存的本机位置：打开后再定位一次，位置变了（用户走动了）就跟着移过去；
      // 用户已经自己动过地图就不打扰
      if (opts.initialIsDeviceCache && opts.requestDevice && !userTouched) {
        const fix = await requestDeviceGcj()
        if (closed) return
        if (!fix.pos) {
          // 重新定位失败：地图还停在启动时缓存的位置（可能是几小时前的），必须提醒用户确认，
          // 否则他会以为图钉就是自己现在的位置（2026-12-15 真机实测：提交的是旧位置，范围外）
          staleNotice = '没能获取当前位置：地图停在上次的位置，请确认图钉是否在你现在所在的地方'
          renderList()
          return
        }
        device = fix.pos
        if (!userTouched && distanceOf(fix.pos, map.getCenter()) > 60) moveTo(fix.pos)
        else syncOverlays()
      }
    } catch {
      if (closed) return
      reversing = false
      searching = false
      if (!map) {
        // 建图失败：不能把界面永远停在「正在加载地图…」+「完成」永久禁用；
        // 放开搜索这条路（搜到后点那一行即可选中提交），并把原因说清楚
        mapFailed = true
        const loading = mapEl.querySelector('.lp-loading')
        if (loading) loading.textContent = '地图没能加载出来'
        notice =
          '地图没能加载出来（可能离线或被拦截）。仍可以搜索地点：搜到后点那一行就能选中并提交；也可以点「取消」关掉重试。'
      }
      renderList()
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

  /** 图钉钉在选中的地理坐标上：每帧重算一次（位置没变就不写样式） */
  let lastPinPos = ''
  function paintPin(): void {
    if (!picked || !map) {
      if (!pin.hidden) pin.hidden = true
      lastPinPos = ''
      return
    }
    const { x, y } = map.project(picked)
    const pos = `${x.toFixed(1)},${y.toFixed(1)}`
    if (pos === lastPinPos) return
    lastPinPos = pos
    pin.hidden = false
    pin.style.left = `${x}px`
    pin.style.top = `${y}px`
  }

  /**
   * 每帧跟着地图走：高德视图下拖动时容器收不到 pointer 事件，
   * 只靠 onViewChange 图钉会停在屏幕原地「跟着地图滑动」（2026-12-15 真机反馈）
   */
  function followPin(): void {
    if (closed) return
    paintPin()
    pinRaf = requestAnimationFrame(followPin)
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
    paintPin()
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

  let inlineSearchSeq = 0
  qEl.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer)
    const q = qEl.value.trim()
    const seq = ++inlineSearchSeq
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
      if (closed || seq !== inlineSearchSeq || !qEl.value.trim()) return
      searching = false
      searchResults = list
      renderList()
    }, SEARCH_DEBOUNCE)
  })

  listEl.addEventListener('click', (ev) => {
    const fixBtn = (ev.target as HTMLElement).closest('[data-lp-fix]') as HTMLElement | null
    if (fixBtn) {
      void openLocationSettings(fixBtn.getAttribute('data-lp-fix') === 'location' ? 'location' : 'app')
      return
    }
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
    let reason: DeviceLocateReason | '' = 'unavailable'
    try {
      const fix = await opts.requestDevice()
      pos = fix.pos ? toGcj(fix.pos) : null
      reason = fix.reason
    } catch {
      pos = null
    }
    locateBtn.classList.remove('is-busy')
    if (closed) return
    if (!pos) {
      listEl.innerHTML = locateFailHtml(reason, '也可以直接点地图选点。')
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
    try {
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
          onViewChange: () => paintPin(),
        }),
        loadAmap(),
      ])
      if (closed) {
        view.destroy()
        return
      }
      map = view
      AMap = amap
      attrib.textContent = '© 高德地图'
      overlaysEl.append(pin, attrib)
      if (locateBtn) overlaysEl.appendChild(locateBtn)
      // 从这里开始每帧跟着地图走（关闭时在 close() 里取消）
      pinRaf = requestAnimationFrame(followPin)
      // 容器可能是刚插进 DOM / 刚显示出来的，下一帧再按真实宽高补画一次
      requestAnimationFrame(() => {
        if (closed) return
        view.render()
        paintPin()
      })
    } catch {
      if (!closed) {
        listEl.innerHTML = `<div class="lp-empty">地图初始化失败，请搜地点或稍后重试。</div>`
      }
    }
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
