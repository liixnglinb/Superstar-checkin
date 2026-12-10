import axios from 'axios'
import * as querystring from 'querystring'
import { CookieJar } from 'tough-cookie'
import { wrapper } from 'axios-cookiejar-support'
import { PC_AGENT, API } from '../constants'
import type { LoginResult, UserInfo } from '../types'
import { logger } from '../utils/logger'
import { getProxyConfig } from '../providers/runtime-config'

/**
 * 登录学习通，返回 cookie + uid + fid
 */
export async function login(username: string, password: string): Promise<LoginResult> {
  const jar = new CookieJar()
  const client = wrapper(axios.create({ jar, proxy: getProxyConfig(), timeout: 20000 }))

  logger.info(`正在登录 ${username}...`)

  const res = await client.post(
    API.LOGIN,
    querystring.stringify({ uname: username, code: password }),
    {
      headers: {
        'User-Agent': PC_AGENT,
        // 必须显式带 Content-Type：Android 端 CapacitorHttp 在没有 Content-Type 时
        // 会直接丢弃请求体（CapacitorHttpUrlConnection.setRequestBody 里 return），
        // 学习通收到空参数就回「参数为空」，表现为「账号密码正确却登录失败」。
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    },
  )

  const data = res.data
  if (!data.status) {
    throw new Error(`登录失败: ${data.mes}`)
  }

  const cookies = jar.toJSON().cookies
  const uidCookie = cookies.find(c => c.key === 'UID')
  if (!uidCookie) throw new Error('登录成功但未获取到 UID cookie')
  const uid = parseInt(uidCookie.value)

  const fidCookie = cookies.find(c => c.key === 'fid')
  const fid = fidCookie ? parseInt(fidCookie.value) : 0

  const cookie = jar.getCookieStringSync('https://mobilelearn.chaoxing.com')
  logger.success(`登录成功, UID=${uid}`)

  return { cookie, uid, fid }
}

/**
 * 从 userLogin4Uname.do 的 msg 里取学习通下发的 IM 加密口令（纯函数，可单元测试）。
 * 路径：msg.accountInfo.imAccount.password；任一环节缺失返回 undefined（不抛错，
 * 调用方按「无 IM 口令」处理，IM 通道降级为不可用，签到仍走轮询）。
 */
export function extractImEncryptedPassword(msg: any): string | undefined {
  const pw = msg?.accountInfo?.imAccount?.password
  return typeof pw === 'string' && pw.length > 0 ? pw : undefined
}

/**
 * 取 `msg.accountInfo.imAccount` 的键名列表与可能的「环信用户名」候选（纯函数，可单元测试）。
 *
 * 换 token 现在用的是登录 Cookie 里的 UID。不同账号下发的 imAccount 字段可能不一样，
 * 万一某些账号的环信用户名不是 UID（例如带前缀的 account 字段），只看得到「被拒」，
 * 定位不了。诊断里记一份**键名**（不含任何值）+ 候选用户名是否与 UID 相同，就够判断了。
 */
export function extractImAccountInfo(msg: any): { keys: string[]; name?: string } {
  const im = msg?.accountInfo?.imAccount
  if (!im || typeof im !== 'object') return { keys: [] }
  const keys = Object.keys(im)
  const candidate = ['account', 'username', 'userName', 'user', 'name', 'uid', 'userId', 'id']
    .map((k) => im[k])
    .find((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
  return { keys, name: candidate === undefined ? undefined : String(candidate).trim() }
}

/**
 * 从 userLogin4Uname.do 的 msg 里取头像 URL（纯函数，可单元测试）。
 *
 * ⚠️ 字段名**未实测**：`getUserInfo` 以前只挑 5 个字段、`msg` 全量被丢弃，
 * 接口返回里有没有头像、叫什么名字，代码层面无法确认。这里按多候选键名兼容读取
 * （顶层 msg 与 msg.accountInfo / msg.userInfo / msg.user 三个常见嵌套对象），
 * 只认 http(s) 绝对地址，取不到返回 undefined。
 *
 * 兼容的键名清单（未实测，纯属防御式兼容）：
 *   avatar / avatarUrl / avatar_url / headPic / headpic / head_pic / headImg / headimg /
 *   head_img / headImage / photo / photoUrl / photo_url / pic / picUrl / pic_url /
 *   userPic / userpic / faceUrl / face_url / faceurl / logo / img / imgUrl / img_url /
 *   image / imageUrl / image_url
 */
/**
 * 头像地址（纯函数，可单元测试）。
 *
 * 字段名**一直未实测**：接口返回里到底有没有头像、叫什么名字，代码层面无法确认，
 * 之前只按 26 个固定候选键名读，猜不中就永远没有头像。
 * 现在改成「深扫」：最多 4 层，把所有键名像头像/图片的字符串值都找出来，
 * 先认头像类键名（avatar/head/face/portrait/photo），再退化到图片类键名（pic/img/image/logo/icon）。
 * 只认 http(s) 与协议相对地址（// 开头补 https:）。
 */
const AVATAR_STRONG_RE = /avatar|head|face|portrait|userpic|photo/i
const AVATAR_WEAK_RE = /pic|img|image|logo|icon|thumb/i

function normalizeUrl(v: string): string | undefined {
  const s = String(v || '').trim()
  if (!/^(https?:)?\/\//i.test(s)) return undefined
  if (/\.svg(\?|$)/i.test(s)) return undefined
  return s.startsWith('//') ? `https:${s}` : s
}

function scanForUrl(node: any, depth: number, seen: Set<any>, strong: boolean): string | undefined {
  if (!node || typeof node !== 'object' || depth > 4 || seen.has(node)) return undefined
  seen.add(node)
  const re = strong ? AVATAR_STRONG_RE : AVATAR_WEAK_RE
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === 'string' && re.test(k)) {
      const url = normalizeUrl(v)
      if (url) return url
    }
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') {
      const hit = scanForUrl(v, depth + 1, seen, strong)
      if (hit) return hit
    }
  }
  return undefined
}

export function extractAvatarUrl(msg: any): string | undefined {
  // 2026-12-08 抓包实测：头像字段就是 `msg.pic`（http://photo.chaoxing.com/... 绝对地址，
  // 公开直链、无需 Cookie）。先按实测字段取，取不到再退回深扫兜底。
  const direct = normalizeUrl(msg?.pic)
  if (direct) return direct
  return scanForUrl(msg, 0, new Set(), true) || scanForUrl(msg, 0, new Set(), false)
}

/**
 * 获取用户信息
 */
export async function getUserInfo(cookie: string): Promise<UserInfo> {
  const res = await axios.get(API.USER_INFO, {
    headers: { Cookie: cookie, 'User-Agent': PC_AGENT },
    proxy: getProxyConfig(),
    timeout: 10000,
  })

  if (res.data.result !== 1) {
    throw new Error('获取用户信息失败: ' + res.data.result)
  }

  const msg = res.data.msg
  // 头像字段名未实测：把 msg 的键名（只含键名、不含任何值）记进日志，方便下次定位真实字段
  try {
    logger.info(`用户信息字段：${Object.keys(msg || {}).join(',')}`)
  } catch {
    /* 诊断失败不影响登录 */
  }
  const imAccount = extractImAccountInfo(msg)
  return {
    uid: msg.uid,
    name: msg.name,
    schoolname: msg.schoolname,
    phone: msg.phone,
    imEncryptedPassword: extractImEncryptedPassword(msg),
    imAccountKeys: imAccount.keys,
    imAccountName: imAccount.name,
    avatar: extractAvatarUrl(msg),
  }
}

/**
 * 验证 Cookie 是否仍然有效
 *
 * 旧实现：请求 space 页面并判断返回文本是否包含「用户登录」字符串——非常脆弱，
 * 一旦页面结构变动就会误判。改为请求 userLogin4Uname.do（需登录态），
 * 只有 Cookie 有效时 result 才为 1。
 */
export type CookieCheck = 'valid' | 'invalid' | 'unknown'

/**
 * 三态 Cookie 校验。
 *
 * 'unknown' 表示请求本身没成功（断网、超时、被风控挡下），此时**不能**判定 Cookie 失效——
 * 误判会触发一次密码登录，而学习通对密码登录的风控更严，反而可能把可用会话挤掉。
 */
export async function checkCookie(cookie: string): Promise<CookieCheck> {
  try {
    const res = await axios.get(API.USER_INFO, {
      headers: { Cookie: cookie, 'User-Agent': PC_AGENT },
      timeout: 10000,
      proxy: getProxyConfig(),
    })
    if (!res.data || typeof res.data !== 'object' || !('result' in res.data)) return 'unknown'
    return res.data.result === 1 ? 'valid' : 'invalid'
  } catch (e) {
    logger.error('Cookie 验证请求失败', e)
    return 'unknown'
  }
}
