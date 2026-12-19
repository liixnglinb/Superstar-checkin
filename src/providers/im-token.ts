import axios from 'axios'
import * as CryptoJS from 'crypto-js'
import { EASEMOB } from '../constants'
import { getProxyConfig } from './runtime-config'

/**
 * 环信 IM token 获取（2026-12-06 重构，替代已下线的 /webim/me 抓取）。
 *
 * 背景：
 * - 旧路径：GET https://im.chaoxing.com/webim/me，用 cheerio 抓 #myToken。
 *   学习通已于 2026 年 7 月前后下线 im.chaoxing.com（2026-09-19 实测带有效
 *   Cookie 仍返回「系统维护中，功能暂时无法使用」；同类开源项目
 *   aquamarine5/ChaoxingSignFaker 在 issue #188 中确认该域名已废弃，
 *   并改用下面的 easecdn/easemob 直连方式）。
 * - 新路径（与 ChaoxingSignFaker 的 ChaoxingIMHelper.getEasemobConfig 一致）：
 *   ① 登录时调 userLogin4Uname.do，取 msg.accountInfo.imAccount.password；
 *   ② 口令形状不固定：可能是 DES/ECB/PKCS5Padding（密钥 'SL2(M/eD'）加密的
 *      十六进制密文，也可能是**非 DES 形状的原文口令**（2026-12-08 用真实账号
 *      验证：服务端下发过 6 字符非 hex 短串，拿原文直接换 token 成功）。
 *      因此不能无条件 DES 解密——先用 describeImPasswordFormat 判形状，
 *      再由 resolveImPassword 决定「解密」还是「原文透传」；
 *   ③ POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token
 *      { grant_type: 'password', username: uid, password: 口令 }
 *      → { access_token, user: { uuid, username } }；
 *   ④ 用 access_token 走原有的环信 WebSocket 连接（conn.open），
 *      消息格式不变（attachmentType === 15，atype 2/74 为签到）。
 *
 * 实测（2026-12-06，无账号探针）：
 * - 该 token 接口在线：POST 任意 uid/口令返回 HTTP 200 + access_token
 *   （Easemob 侧对该应用开启了自动建号；探针用的假 uid 0000000000 在
 *   Easemob 侧建了一个无任何个人信息的空账号，请勿复用该 token）。
 * - a1-vip6.easecdn.com 同接口返回 400，因此 token 必须走 easemob.com 域名；
 * - wss 网关 im-api-vip6-v2.easecdn.com/ws 可达（GET 200）。
 * 真实账号的端到端验证仍需 Kai 在 Windows 上用真实账号跑一次启动日志确认。
 *
 * 安全注意：明文口令只在内存里短暂存在，绝不写日志、不写磁盘；
 * imEncryptedPassword 本身就是服务端加密串，内存保存与 Cookie 同级对待。
 */

export interface EasemobToken {
  accessToken: string
  uuid: string
  username: string
}

/** DES 密钥（ChaoxingSignFaker 公开代码中的常量，学习通 App 同款） */
export const IM_DES_KEY = 'SL2(M/eD'

/** 口令形状类别：空 / 十六进制（可能是 DES 密文）/ 非十六进制（只能是原文口令） */
export type ImPasswordCategory = 'empty' | 'hex' | 'non-hex'

/** 口令形状描述（只含类别与长度，绝不含口令原文） */
export interface ImPasswordFormat {
  category: ImPasswordCategory
  /** 去空白后的字符数 */
  length: number
  /** 按十六进制解析出的字节数；非 hex 形状为 0 */
  bytes: number
}

/**
 * 判断服务端下发的 IM 口令是什么形状（纯函数，可单元测试）。
 *
 * 只看形状，不解密、不返回原文：`hex` 表示「有可能是 DES 密文」，
 * 还需要长度是偶数（奇数长度无法构成完整字节，Hex.parse 会静默丢位）。
 */
export function describeImPasswordFormat(imPassword: string): ImPasswordFormat {
  const raw = typeof imPassword === 'string' ? imPassword.trim() : ''
  if (!raw) return { category: 'empty', length: 0, bytes: 0 }
  const isHex = /^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0
  return isHex
    ? { category: 'hex', length: raw.length, bytes: raw.length / 2 }
    : { category: 'non-hex', length: raw.length, bytes: 0 }
}

/**
 * 解出学习通下发的 IM 口令明文（纯函数，可单元测试）。
 *
 * 严格模式：只接受 DES 密文形状，失败即抛错并说明属于哪一类失败
 * （空口令 / 非 DES 密文形状 / 密钥不匹配）。需要兼容原文口令时请用
 * resolveImPassword。
 * @param imEncryptedPassword 服务端下发的十六进制 DES 密文
 */
export function decryptImPassword(imEncryptedPassword: string): string {
  const format = describeImPasswordFormat(imEncryptedPassword)
  if (format.category === 'empty') {
    throw new Error('IM 加密口令为空，无法获取环信 token')
  }
  if (format.category !== 'hex') {
    throw new Error(
      `IM 口令解密失败（密文格式异常：类别 ${format.category}，长度 ${format.length} 字符）`,
    )
  }
  const decrypted = CryptoJS.DES.decrypt(
    { ciphertext: CryptoJS.enc.Hex.parse(imEncryptedPassword.trim()) } as any,
    CryptoJS.enc.Utf8.parse(IM_DES_KEY),
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 },
  )
  const plain = decrypted.toString(CryptoJS.enc.Utf8)
  if (!plain) {
    throw new Error(
      `IM 口令解密失败（密钥不匹配：类别 ${format.category}，长度 ${format.length} 字符）`,
    )
  }
  return plain
}

/** 口令来源：DES 解密得到 / 直接用服务端下发的原文 */
export type ImPasswordSource = 'des' | 'raw'

export interface ResolvedImPassword {
  password: string
  source: ImPasswordSource
  format: ImPasswordFormat
}

/**
 * 得到可用于换环信 token 的口令（纯函数，可单元测试）。
 *
 * 规则：符合 DES 形状先尝试解密；解密失败或根本不是 DES 形状时，回落为
 * 服务端下发的原文口令；空口令仍然抛错。
 */
export function resolveImPassword(imPassword: string): ResolvedImPassword {
  const format = describeImPasswordFormat(imPassword)
  if (format.category === 'empty') {
    throw new Error('IM 加密口令为空，无法获取环信 token')
  }
  const raw = imPassword.trim()
  if (format.category === 'hex') {
    try {
      return { password: decryptImPassword(raw), source: 'des', format }
    } catch {
      return { password: raw, source: 'raw', format }
    }
  }
  return { password: raw, source: 'raw', format }
}

/** 换 token 过程中的诊断信息（只含形状类别、长度与口令来源，不含口令原文） */
export interface ImPasswordDiagnostic {
  format: ImPasswordFormat
  source: ImPasswordSource
}

export type TokenFetchFn = (url: string, body: Record<string, string>) => Promise<any>

/**
 * 从环信的错误响应体里挑出可读原因（纯函数，可单元测试）。
 *
 * 环信被拒时会把真实原因放在响应体里（`error` / `error_description`，例如口令错误、
 * 用户不存在、被其它设备挤下线）。响应体不会回显口令，所以可以安全地进诊断日志；
 * 只挑这几个已知键名，避免把整个响应体（可能含意外字段）写进日志。
 */
export function describeEasemobError(body: any): string {
  if (!body) return ''
  if (typeof body === 'string') return body.trim().slice(0, 120)
  if (typeof body !== 'object') return ''
  const parts = [body.error, body.error_description, body.message, body.msg]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim())
  return parts.join(' / ').slice(0, 120)
}

/** 默认 token 请求：JSON 体（Easemob REST API 文档格式）。 */
async function defaultTokenFetch(url: string, body: Record<string, string>): Promise<any> {
  const res = await axios.post(url, body, {
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Easemob-SDK(Android) 4.9.0.1',
    },
    proxy: getProxyConfig(),
    timeout: 15000,
  })
  return res.data
}

/**
 * 向环信换取当前账号的 access_token。
 * @param uid 学习通 UID（Easemob 侧用户名）
 * @param imEncryptedPassword userLogin4Uname.do 下发的 IM 口令（DES 密文或原文口令）
 * @param fetchFn 可注入的请求函数（测试用；默认走真实接口）
 * @param onDiagnostic 可选诊断回调：只给形状类别、长度与口令来源，不给口令原文
 */
export async function fetchEasemobToken(
  uid: number | string,
  imEncryptedPassword: string,
  fetchFn: TokenFetchFn = defaultTokenFetch,
  onDiagnostic?: (d: ImPasswordDiagnostic) => void,
): Promise<EasemobToken> {
  const resolved = resolveImPassword(imEncryptedPassword)
  onDiagnostic?.({ format: resolved.format, source: resolved.source })
  const password = resolved.password
  let data: any
  try {
    data = await fetchFn(EASEMOB.TOKEN_URL, {
      grant_type: 'password',
      username: String(uid),
      password,
    })
  } catch (e: any) {
    const status = e?.response?.status
    if (status === 400 || status === 401) {
      // 带上环信给的原因（不含凭据），否则界面只能显示一句「口令可能已失效」，没法定位
      const reason = describeEasemobError(e?.response?.data)
      throw new Error(
        `环信 token 换取被拒（HTTP ${status}${reason ? `：${reason}` : ''}）：IM 口令可能已失效，请重启软件重新登录一次`,
      )
    }
    throw new Error(`环信 token 接口请求失败: ${e.message}`)
  }
  const accessToken = data?.access_token
  const user = data?.user || {}
  if (!accessToken) throw new Error('环信 token 接口未返回 access_token')
  return { accessToken, uuid: user.uuid || '', username: user.username || String(uid) }
}
