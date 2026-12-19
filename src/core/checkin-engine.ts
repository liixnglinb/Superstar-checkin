import axios from 'axios'
import { CookieJar } from 'tough-cookie'
import { wrapper } from 'axios-cookiejar-support'
import { MOBILE_AGENT, API, DEFAULTS } from '../constants'
import type { AccountMetaData, CheckinInfo, CheckinType } from '../types'
import { logger } from '../utils/logger'
import { addGpsDrift, getRandomMobileUA } from '../utils/anti-detect'
import { gcj02ToBd09 } from '../utils/gcj'
import { getProxyConfig } from '../providers/runtime-config'
import { buildAppUserAgent, buildLocationPayload, fetchClientId, md5Hex, mergeSetCookie, readSetCookie } from './location-sign'

/**
 * 取第一个「看起来是真坐标」的值（纯函数，可单元测试）。
 *
 * 空串 / null / undefined / 非数字 / 0 都视为无效（学习通实测会把没坐标的字段下发成空串）。
 * 2026-12-15 实测：老师没选点时 `latitude` / `longitude` 会下发 **-1** 当占位值（其余字段是空串），
 * 以前只挡 0 和 NaN，-1 被当成有效坐标 → 拿 (-1,-1) 去提交，服务端回「距教师指定签到地点 1.23E7 米」。
 * 所以 -1 也视为无效。全部无效时返回 null。
 */
export function pickCoordinate(...values: any[]): number | null {
  for (const v of values) {
    if (v === undefined || v === null) continue
    const s = String(v).trim()
    if (!s) continue
    const n = Number(s)
    if (!Number.isFinite(n) || n === 0 || n === -1) continue
    return n
  }
  return null
}

/**
 * 从 pptSign/analysis 返回里抠 analysis2 需要的 code（纯函数，可单元测试）。
 * 页面里是 `code='+'<hex>'` 形式（不同版本引号/反斜杠略有差异，做兼容）。
 */
export function extractAnalysisCode(html: string): string {
  const text = String(html || '')
  const patterns = [
    /code=['"]\+['"]([^'"]+)['"]/i,
    /code=['"]\+([^'"]+)['"]/i,
    /code=['"]\+\\['"]([^'"]+)['"]/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m && m[1] && m[1].trim()) return m[1].trim()
  }
  return ''
}

/**
 * 生成稳定的设备码（纯函数）：同一账号每次一致，不同账号不同。
 * 学习通以 deviceCode 识别设备，二维码提交时带上非空值。
 */
export function buildDeviceCode(seed: string): string {
  const s = String(seed || '')
  return md5Hex(`cx-device:${s}:a`) + md5Hex(`cx-device:${s}:b`)
}

/**
 * 一对经纬度能不能拿去签到（纯函数，可单元测试）：
 * 有限、在合法范围内、不是 0，也不是学习通下发的占位值 -1。
 */
export function isUsableCoord(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false
  if (lat === 0 || lon === 0 || lat === -1 || lon === -1) return false
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180
}

/** 签到页上下文：preSign 下发的会话 cookie + 签到页地址（提交时当 Referer 用） */
interface SignPage {
  cookie: string
  referer: string
}

/**
 * 把服务端的签到返回翻成人话（纯函数，可单元测试）。
 *
 * 2026-12-14 实测：位置签到带对签名（locationResult + 官方 App UA + SSO 会话）时服务端放行，
 * 走到「距教师指定签到地点 X 米」这种业务校验；被 `locationAuthError_LCR00x` 拦下说明
 * 签名 / 会话 / UA 有一项没对上（不是「必须用官方 App 才能签」）。
 * 少带签到页那组字段则回「签到环境异常」。
 */
export function humanizeSignResult(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return text
  if (/^locationAuthError/i.test(text)) {
    return `位置签到被学习通的定位校验拦下（${text}）：定位签名、登录会话或客户端标识没对上，请在学习通 App 内手动完成这次签到`
  }
  if (text.includes('签到环境异常')) {
    return `${text}（签到页参数或校验已更新，自动签到被拒，请在学习通 App 内手动签到）`
  }
  if (text === 'validate') return '需要图形验证码，无法自动完成，请在学习通 App 内手动签到'
  if (/^faceFail_/i.test(text)) return '需要人脸识别，无法自动完成，请在学习通 App 内手动签到'
  return text
}

/**
 * 签到引擎 - 核心签到逻辑
 *
 * 完整签到流程：preSign → analysis → stuSignajax
 */

export class CheckinEngine {
  /** 是否启用 UA 轮换（由 CheckinHandler 根据配置设置） */
  static useragentRotation = false

  /** 当前请求使用的手机 UA：启用轮换时从池中取，否则用默认 */
  private static mobileUA(): string {
    return CheckinEngine.useragentRotation ? getRandomMobileUA() : MOBILE_AGENT
  }
  /**
   * 签到后二次核对：提交成功后再次查询活动详情，确认该账号已真正签到。
   * 防御式解析常见状态字段（signState / stuSignState / ifSign / isSign / isSignIn）。
   * @returns checked=false 表示接口未返回可判定字段或请求失败（如实标注，不冒充确认成功）
   */
  static async verifyCheckin(cookie: string, activeId: string | number): Promise<{ signed: boolean; checked: boolean; field?: string }> {
    try {
      const res = await axios.get(API.CHECKIN_DETAIL, {
        headers: { Cookie: cookie, 'User-Agent': this.mobileUA() },
        params: { activeId },
        proxy: getProxyConfig(),
        timeout: 20000,
      })
      if (res.data.result !== 1) {
        logger.warn(`二次核对失败: 活动详情接口返回异常 activeId=${activeId}`)
        return { signed: false, checked: false }
      }
      const d = res.data.data || {}
      const keys = ['signState', 'stuSignState', 'ifSign', 'isSign', 'isSignIn']
      for (const k of keys) {
        const v = d[k]
        if (v !== undefined && v !== null) {
          const signed = v === 1 || v === true || v === '1' || v === 'true'
          return { signed, checked: true, field: k }
        }
      }
      // 接口未返回任何状态字段：无法确认（老接口/接口变更），如实标注
      logger.info(`二次核对: 接口未返回状态字段，无法确认 activeId=${activeId}`)
      return { signed: false, checked: false }
    } catch (e: any) {
      logger.warn(`二次核对请求失败: ${e.message}`)
      return { signed: false, checked: false }
    }
  }

  /**
   * 获取签到活动详情
   */
  static async getDetail(cookie: string, activeId: string | number): Promise<CheckinInfo> {
    const res = await axios.get(API.CHECKIN_DETAIL, {
      headers: { Cookie: cookie, 'User-Agent': this.mobileUA() },
      params: { activeId },
      proxy: getProxyConfig(),
      timeout: 20000,
    })

    if (res.data.result !== 1) {
      throw new Error(`查询签到详情失败, activeId=${activeId}`)
    }

    const d = res.data.data
    let type: CheckinType

    // 只代签位置(4)与二维码(2)；手势(3)、签到码(5)与普通签到一律按 normal 忽略（不签也不提醒）；拍照(ifphoto)提示不支持
    switch (Number(d.otherId)) {
      case 2: type = 'qr'; break
      case 4: type = 'location'; break
      default:
        if (d.ifphoto) throw new Error('拍照签到需要本人到场拍摄，已停止支持，请在手机学习通 APP 内手动签到')
        type = 'normal'
    }

    const result: CheckinInfo = { type }
    const detailCourseId = Number(d.courseId)
    if (Number.isFinite(detailCourseId) && detailCourseId > 0) result.courseId = detailCourseId
    const detailClassId = Number(d.clazzId ?? d.clazzid ?? d.classId)
    if (Number.isFinite(detailClassId) && detailClassId > 0) result.classId = detailClassId
    const requireLocation = type === 'location' || Number(d.ifopenAddress) === 1 || d.ifopenAddress === true
    if (requireLocation) result.requireLocation = true

    // 位置签到、或开启了位置要求（ifopenAddress=1）的二维码签到：取活动携带的教师发布坐标与地址。
    // 2026-12-08 抓包实测：`locationLatitude` / `locationLongitude` 可能是空串、`locationRange` 可能是 null，
    // 坐标实际落在 `latitude` / `longitude` 或高德坐标 `locationLatitude_gd` / `locationLongitude_gd` 里，
    // 所以三组字段依次兜底（原来只读第一组 → 实测活动全部读不到坐标）。
    if (type === 'location' || requireLocation) {
      // 老师填的地址与范围：不管带不带坐标都留着（卡片上要显示「老师指定的位置 / 可签到范围」）
      result.teacherAddress = d.locationText || ''
      result.teacherRange = d.locationRange || ''
      const lat = pickCoordinate(d.locationLatitude, d.latitude, d.locationLatitude_gd)
      const lon = pickCoordinate(d.locationLongitude, d.longitude, d.locationLongitude_gd)
      // 坐标必须成对且可用：老师没选点时这里会是 null / -1，不能当成教师坐标用
      if (lat !== null && lon !== null && isUsableCoord(lat, lon)) {
        result.location = {
          address: d.locationText || '',
          lat,
          lon,
          range: d.locationRange || '',
          courseId: '*',
        }
      } else if (type === 'location') {
        logger.warn(`位置签到活动 ${activeId} 未带教师坐标（locationLatitude / latitude / _gd 三组字段都为空或占位值）`)
      }
    }

    return result
  }

  /**
   * 执行 preSign 步骤（进入签到页），返回提交时要带的上下文：
   * 签到页下发的会话 cookie（JSESSIONID 等）+ 签到页地址（提交时当 Referer）。
   *
   * 2026-12-13 抓包实测：签到页现在用 POST 提交，并固定带一组防作弊字段；
   * 少带字段 / 不带签到页 Referer，服务端一律回「签到环境异常，请重新进入签到页」。
   */
  private static async preSign(
    client: any,
    cookie: string,
    params: { activeId: string; uid: number },
    extra?: { courseId?: number | string; classId?: number | string },
    /** 位置签到要传官方 App 的 UA（带 schild），其它签到沿用默认 UA */
    ua?: string,
  ): Promise<SignPage> {
    const userAgent = ua || this.mobileUA()
    const query: Record<string, any> = {
      courseId: extra?.courseId || '',
      classId: extra?.classId || '',
      activePrimaryId: params.activeId,
      general: 1, sys: 1, ls: 1, appType: 15,
      tid: '', uid: params.uid, ut: 's',
    }
    const res = await client.get(API.PRE_SIGN, {
      headers: { Cookie: cookie, 'User-Agent': userAgent },
      params: query,
    })

    // 签到页下发的会话 cookie：原生 HTTP 会把多条 Set-Cookie 拼成一条、键名也可能大写，统一走 mergeSetCookie
    const sessionCookie = mergeSetCookie(cookie, readSetCookie(res?.headers))
    const referer = `${API.PRE_SIGN}?${new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    ).toString()}`

    // analysis 步骤（非必须但推荐）：用 preSign 下发后的会话 cookie，analysis2 是「看过签到分析页」的凭证
    try {
      const aRes = await client.get(API.ANALYSIS, {
        headers: { Cookie: sessionCookie, 'User-Agent': userAgent },
        params: { vs: 1, DB_STRATEGY: 'RANDOM', aid: params.activeId },
      })
      const text = String(aRes.data)
      const code = extractAnalysisCode(text)
      if (code) {
        await client.get(API.ANALYSIS2, {
          headers: { Cookie: sessionCookie, 'User-Agent': userAgent },
          params: { DB_STRATEGY: 'RANDOM', code },
        })
      }
    } catch { /* analysis 可选 */ }

    return { cookie: sessionCookie, referer }
  }

  /**
   * 提交签到请求（POST 表单，和签到页一致）
   */
  private static async submitSign(
    client: any,
    page: SignPage,
    params: {
      name: string
      address?: string
      activeId: string
      /** 课程编号：官方签到页带真实值（位置签到由 geoCheckin 传进来） */
      courseId?: number | string
      uid: number
      latitude?: number
      longitude?: number
      fid?: number
      enc?: string
      objectId?: string
      /** 设备码（二维码签到提交时带） */
      deviceCode?: string
    },
    /** 位置签到专用：官方 App UA + 会话设备标识（cid / sc），用来给定位结果签名 */
    opts?: { ua?: string; cid?: string; sc?: string },
  ): Promise<string> {
    const address = params.address || ''
    const hasCoords = Number.isFinite(params.latitude) && Number.isFinite(params.longitude)
    const signed = hasCoords && !!opts?.cid && !!opts?.sc
    const body: Record<string, any> = {
      name: params.name,
      address,
      activeId: params.activeId,
      courseId: params.courseId ?? '',
      uid: params.uid,
      clientip: '',
      latitude: params.latitude != null ? params.latitude : -1,
      longitude: params.longitude != null ? params.longitude : -1,
      fid: params.fid ?? 0,
      appType: '15',
      ifTiJiao: address ? 1 : 2,
      // 签到页固定带的一组防作弊字段：缺一个就是「签到环境异常，请重新进入签到页」。
      // 取值与官方签到页保持一致（页面里这几个变量默认都是空串）。
      validate: '',
      deviceCode: params.deviceCode ?? '',
      vpProbability: '',
      vpStrategy: '',
      currentFaceId: '',
      ifCFP: '0',
      faceEnc: '',
      faceCode: '',
      // 没有设备标识就签不了名：和签到页在浏览器里一样交空串（服务端回 locationAuthError_LCR001）
      locationResult: '""',
      faceFailConfirmed: '0',
    }

    if (signed) {
      // 服务端按 locationResult 里的签名重算比对；经纬度收成 6 位小数，两边写法必须一致
      const payload = buildLocationPayload({
        address,
        lat: Number(params.latitude),
        lon: Number(params.longitude),
        cid: String(opts!.cid),
        sc: String(opts!.sc),
      })
      body.latitude = Number(params.latitude).toFixed(6)
      body.longitude = Number(params.longitude).toFixed(6)
      // 纯位置签到只交 locationResult（官方位置页无 location 字段）；
      // 二维码附带位置要求时同时补齐 address 与 location，对齐客户端提交口径。
      if (params.enc) {
        body.address = address
        body.location = payload.location
        body.ifTiJiao = address ? 1 : 2
      }
      body.locationResult = payload.locationResult
    }

    if (params.enc) body.enc = params.enc
    if (params.objectId) body.objectId = params.objectId

    const res = await client.post(API.SIGN_AJAX, new URLSearchParams(
      Object.entries(body).map(([k, v]) => [k, String(v)]),
    ).toString(), {
      headers: {
        Cookie: page.cookie,
        'User-Agent': opts?.ua || this.mobileUA(),
        // 必须显式带 Content-Type：安卓端 CapacitorHttp 没有它会直接丢掉请求体
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: page.referer,
        Origin: 'https://mobilelearn.chaoxing.com',
      },
    })

    const data = res.data
    if (typeof data === 'string') return humanizeSignResult(data)
    if (typeof data === 'object' && data !== null) {
      if (data.status === 1 || data.status === true || data.success === true) return 'success'
      return 'failed: ' + humanizeSignResult(String(data.mes || data.msg || data.message || JSON.stringify(data)))
    }
    return humanizeSignResult(String(data))
  }

  /**
   * 解析课程预设位置并转换为服务端使用的百度 BD-09 坐标（附带半径内随机漂移）。
   * 位置签到、要求位置的二维码签到共用同一口径：只认课程预设或通配 '*'。
   */
  private static resolvePresetLocation(
    courseId: number | string | undefined,
    configLocations?: any[],
    geoInfo?: { address?: string },
    radius?: number,
  ): { lat: number; lon: number; address: string } | null {
    const cid = Number(courseId || 0)
    const loc = configLocations?.length ? this.findConfigLocation(configLocations, cid) : null
    const presetLat = loc ? parseFloat(String(loc.lat)) : NaN
    const presetLon = loc ? parseFloat(String(loc.lon)) : NaN
    if (!isUsableCoord(presetLat, presetLon)) return null
    const bd = gcj02ToBd09(presetLat, presetLon)
    const address = String(loc?.address || '') || geoInfo?.address || ''
    logger.info(`使用预设位置: (${presetLat}, ${presetLon}) → 百度口径 (${bd.lat}, ${bd.lon})`)
    const radiusM = radius && radius > 0 ? radius : DEFAULTS.GEO_RADIUS
    const drifted = addGpsDrift(bd.lat, bd.lon, radiusM)
    return { lat: drifted.lat, lon: drifted.lon, address }
  }

  /**
   * 为需要定位校验的签到准备官方 App UA 与设备标识（cid / sc + SSO 会话 cookie）。
   */
  private static async prepareLocationSign(
    client: any,
    cookie: string,
  ): Promise<{ ua: string; device: { cid: string; sc: string; cookie: string } | null }> {
    const ua = buildAppUserAgent()
    let device: { cid: string; sc: string; cookie: string } | null = null
    try {
      device = await fetchClientId(client, cookie, ua)
    } catch (e: any) {
      logger.warn(`获取设备标识失败，带位置校验的签到可能被服务端拦下：${e?.message || e}`)
    }
    return { ua, device }
  }

  /**
   * 普通签到
   */
  static async simpleCheckin(
    account: AccountMetaData,
    activeId: string,
    extra?: { courseId?: number | string; classId?: number | string },
  ): Promise<string> {
    const jar = new CookieJar()
    const client = wrapper(axios.create({ jar, proxy: getProxyConfig(), timeout: 20000 }))

    const page = await this.preSign(client, account.cookie, { activeId, uid: account.uid }, extra)
    return this.submitSign(client, page, {
      name: account.name,
      activeId,
      uid: account.uid,
      fid: account.fid,
    })
  }

  /**
   * 二维码签到：支持老师开启「同时要求位置」（ifopenAddress=1），复用课程预设位置与定位签名链提交。
   */
  static async qrCheckin(
    account: AccountMetaData,
    activeId: string,
    enc: string,
    extra?: {
      courseId?: number | string
      classId?: number | string
      requireLocation?: boolean
      geoInfo?: { address?: string; lat?: any; lon?: any; range?: string }
      configLocations?: any[]
      radius?: number
    },
  ): Promise<string> {
    let resolvedLoc: { lat: number; lon: number; address: string } | null = null
    if (extra?.requireLocation) {
      resolvedLoc = this.resolvePresetLocation(extra.courseId, extra.configLocations, extra.geoInfo, extra.radius)
      if (!resolvedLoc) {
        logger.warn(`课程 ${extra.courseId ?? ''} 的二维码签到要求位置但没有可用预设位置：不签到`)
        return '未签到：本次二维码签到要求位置，但这门课还没设预设位置。请在「签到 → 位置签到」或「课程」里给该课程设置位置后再试。'
      }
    }
    const jar = new CookieJar()
    const client = wrapper(axios.create({ jar, proxy: getProxyConfig(), timeout: 20000 }))
    let ua: string | undefined
    let signOpts: { ua?: string; cid?: string; sc?: string } | undefined
    let preSignCookie = account.cookie
    if (resolvedLoc) {
      const prep = await this.prepareLocationSign(client, account.cookie)
      ua = prep.ua
      preSignCookie = prep.device?.cookie || account.cookie
      signOpts = prep.device ? { ua: prep.ua, cid: prep.device.cid, sc: prep.device.sc } : { ua: prep.ua }
    }

    const page = await this.preSign(client, preSignCookie, { activeId, uid: account.uid }, extra, ua)
    return this.submitSign(client, page, {
      name: account.name,
      address: resolvedLoc?.address,
      activeId,
      courseId: extra?.courseId,
      uid: account.uid,
      fid: account.fid,
      latitude: resolvedLoc?.lat,
      longitude: resolvedLoc?.lon,
      enc,
      deviceCode: buildDeviceCode(`${account.uid}|${account.fid}`),
    }, signOpts)
  }


  /**
   * 位置签到：只用用户自己的位置（课程预设 / 通配 '*'），在半径内加 GPS 漂移后提交一次。
   * 不用教师坐标顶替、不做三角定位——选哪就签哪（2026-12-15 用户明确要求）。
   */
  static async geoCheckin(
    account: AccountMetaData,
    activeId: string,
    courseId: number,
    classId: number,
    geoInfo?: { address: string; lat: any; lon: any; range?: string },
    configLocations?: any[],
    geoProviders?: { amapKey?: string; baiduKey?: string },
    /** 签到点生成半径（米），默认 10（DEFAULTS.GEO_RADIUS），可由设置页调整 */
    radius?: number,
  ): Promise<string> {
    const jar = new CookieJar()
    const client = wrapper(axios.create({ jar, proxy: getProxyConfig(), timeout: 20000 }))

    // 位置签到要先拿到会话里的设备标识（cid / sc）给定位结果签名，并换成官方 App 的 UA：
    // 少了任一项，服务端直接回 locationAuthError_LCR001 / 「签到环境异常」。
    const { ua, device } = await this.prepareLocationSign(client, account.cookie)

    // preSign
    const page = await this.preSign(client, device?.cookie || account.cookie,
      { activeId, uid: account.uid },
      { courseId, classId },
      ua,
    )
    const signOpts = device ? { ua, cid: device.cid, sc: device.sc } : undefined

    // 坐标只认用户自己的位置：课程预设，没有就用通配 '*'。
    // 2026-12-15 用户明确要求：选哪就签哪——不用教师坐标顶替，也不再做三角定位去试探老师位置。
    const loc = configLocations?.length ? this.findConfigLocation(configLocations, courseId) : null
    const presetLat = loc ? parseFloat(String(loc.lat)) : NaN
    const presetLon = loc ? parseFloat(String(loc.lon)) : NaN
    if (!isUsableCoord(presetLat, presetLon)) {
      // 没设位置就不能瞎签（旧实现会降级成「普通签到」把活动签掉，用户没设地点也被签了）
      logger.warn(`课程 ${courseId} 没有可用的预设位置：不签到`)
      return '未签到：这门课还没设预设位置。请在「签到 → 位置签到」里给该课程设置位置，或在卡片上选位置后再试。'
    }
    // 预设位置存的是高德口径（地图选点 / 本机 GPS 转换后），学习通服务端按百度口径比对：
    // 提交前先转成 BD-09，否则平白多出几百米（2026-12-15 实测：同一位置 GCJ-02 报 1215 米、BD-09 在范围内）
    const bd = gcj02ToBd09(presetLat, presetLon)
    const lat = bd.lat
    const lon = bd.lon
    // 地址文字：预设自带的优先（地址与坐标同源）；没有就用老师填的地址
    const address = String(loc?.address || '') || geoInfo?.address || ''
    logger.info(`使用预设位置: (${presetLat}, ${presetLon}) → 百度口径 (${lat}, ${lon})`)

    const radiusM = radius && radius > 0 ? radius : DEFAULTS.GEO_RADIUS

    // 在预设位置 radiusM 米范围内生成签到点（漂移无条件常开：2026-12-08 起不留开关），只提交一次
    const drifted = addGpsDrift(lat, lon, radiusM)
    return this.submitSign(client, page, {
      name: account.name, address, activeId, courseId, uid: account.uid, fid: account.fid,
      latitude: drifted.lat, longitude: drifted.lon,
    }, signOpts)
  }

  private static findConfigLocation(locations: any[], courseId: number) {
    const weekday = new Date().getDay()
    const matches = locations.filter((e: any) =>
      e.courseId === courseId || String(e.courseId) === String(courseId),
    )
    for (const loc of matches) {
      if (!loc.onlyOnWeekdays) return loc
      if (loc.onlyOnWeekdays?.includes(weekday)) return loc
    }
    // fallback
    return locations.find((e: any) => e.courseId === '*')
  }
}
