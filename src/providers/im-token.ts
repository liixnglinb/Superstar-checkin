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
 *   ① 登录时调 userLogin4Uname.do，取 msg.accountInfo.imAccount.password
 *     （服务端下发的 DES 加密口令，十六进制串）；
 *   ② DES/ECB/PKCS5Padding、密钥 'SL2(M/eD' 解出明文口令；
 *   ③ POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token
 *      { grant_type: 'password', username: uid, password: 明文口令 }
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

/**
 * 解出学习通下发的 IM 口令明文（纯函数，可单元测试）。
 * @param imEncryptedPassword 服务端下发的十六进制 DES 密文
 */
export function decryptImPassword(imEncryptedPassword: string): string {
  if (!imEncryptedPassword || typeof imEncryptedPassword !== 'string') {
    throw new Error('IM 加密口令为空，无法获取环信 token')
  }
  const decrypted = CryptoJS.DES.decrypt(
    { ciphertext: CryptoJS.enc.Hex.parse(imEncryptedPassword.trim()) } as any,
    CryptoJS.enc.Utf8.parse(IM_DES_KEY),
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 },
  )
  const plain = decrypted.toString(CryptoJS.enc.Utf8)
  if (!plain) throw new Error('IM 口令解密失败（密文格式异常或密钥不匹配）')
  return plain
}

export type TokenFetchFn = (url: string, body: Record<string, string>) => Promise<any>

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
 * @param imEncryptedPassword userLogin4Uname.do 下发的 DES 加密口令
 * @param fetchFn 可注入的请求函数（测试用；默认走真实接口）
 */
export async function fetchEasemobToken(
  uid: number | string,
  imEncryptedPassword: string,
  fetchFn: TokenFetchFn = defaultTokenFetch,
): Promise<EasemobToken> {
  const password = decryptImPassword(imEncryptedPassword)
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
      throw new Error(`环信 token 换取被拒（HTTP ${status}）：IM 口令可能已失效，请重启软件重新登录一次`)
    }
    throw new Error(`环信 token 接口请求失败: ${e.message}`)
  }
  const accessToken = data?.access_token
  const user = data?.user || {}
  if (!accessToken) throw new Error('环信 token 接口未返回 access_token')
  return { accessToken, uuid: user.uuid || '', username: user.username || String(uid) }
}
