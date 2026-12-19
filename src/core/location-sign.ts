/**
 * 位置签到的定位结果签名（locationResult）
 *
 * 2026-12-14 实测：学习通的位置签到不再只看经纬度，提交里必须带一份
 * 「客户端定位结果」`locationResult`，服务端按下面的口径重算签名后比对：
 *
 *   signConfig.signToken = md5( "cxcid"+cid + "cxtime"+cxtime + "data"+data + sc )
 *   data = {"latitude":<lat>,"longitude":<lon>,"address":"<address>"}（键序固定）
 *
 * cid / sc 是登录会话下发的设备标识：POST sso.chaoxing.com/apis/login/userLogin4Uname.do，
 * 请求体 data = RSA(PKCS#1 v1.5) 加密的设备信息 JSON；响应 msg.clientId 用同一把公钥
 * 「反解」（服务端私钥签名）后就是 {"cid","sc","_t"}。
 *
 * 另外服务端只认官方 App 的 UA：UA 里那段 `(schild:<md5>)` 必须按
 * md5("(schild:" + SALT + ")" + suffix) 算出来，否则整条签到请求回「签到环境异常」。
 *
 * 全部用 BigInt + 纯 JS 实现（不依赖 Node 内置模块），移动端 WebView 与桌面端共用。
 */

/** 学习通 App 内置的 RSA 公钥（1024 位，PKCS#1 v1.5） */
const RSA_N = BigInt('0xbbf5df0eb748426f1c522120bac7c482c1306ca454b394b28725462aa0536ed534916b0e2111890e9ef11a2f5572a3157a1d7703af3c18bda15969968f40f1677c21d9cb9750c3172689f8121ea4bea0a5f0e3462ce1c548aa753977dd12ec459245d060957e3cf6396a55a35c412903c764d8982f836c0abd155fc1534f4849')
const RSA_E = 65537n
/** 1024 位密钥的模数长度（字节） */
const KEY_BYTES = 128
/** UA 里 schild 的盐（各版本一致） */
const SCHILD_SALT = 'ipL$TkeiEmfy1gTXb2XHrdLN0a@7c^vu'
/** clientId / 设备信息接口 */
const PROFILE_URL = 'https://sso.chaoxing.com/apis/login/userLogin4Uname.do'

// ———————————————————————————— 基础工具 ————————————————————————————

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function utf8(text: string): Uint8Array {
  return encoder.encode(text)
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function toBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += B64_CHARS[b0 >> 2]
    out += B64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)]
    out += i + 1 < bytes.length ? B64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)] : '='
    out += i + 2 < bytes.length ? B64_CHARS[b2 & 0x3f] : '='
  }
  return out
}

function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  const len = Math.floor(clean.length * 3 / 4)
  const out = new Uint8Array(len)
  let p = 0
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i])
    const c1 = B64_CHARS.indexOf(clean[i + 1])
    const c2 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : -1
    const c3 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : -1
    if (p < len) out[p++] = (c0 << 2) | (c1 >> 4)
    if (c2 >= 0 && p < len) out[p++] = ((c1 & 0x0f) << 4) | (c2 >> 2)
    if (c3 >= 0 && p < len) out[p++] = ((c2 & 0x03) << 6) | c3
  }
  return out.subarray(0, p)
}

function randomBytes(n: number): Uint8Array {
  const buf = new Uint8Array(n)
  const g: any = globalThis as any
  if (g.crypto?.getRandomValues) {
    g.crypto.getRandomValues(buf)
    return buf
  }
  // 极端环境兜底（理论上走不到：Node 18+ 与所有 WebView 都有 WebCrypto）
  for (let i = 0; i < n; i++) buf[i] = Math.floor(Math.random() * 256)
  return buf
}

function randomHex(n: number): string {
  const b = randomBytes(Math.ceil(n / 2))
  let s = ''
  for (const x of b) s += x.toString(16).padStart(2, '0')
  return s.slice(0, n)
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return hex ? BigInt('0x' + hex) : 0n
}

function bigIntToBytes(n: bigint, length: number): Uint8Array {
  const hex = n.toString(16).padStart(length * 2, '0')
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16)
  return out
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

// ———————————————————————————— MD5 ————————————————————————————

const MD5_K = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]

function rotl(x: number, c: number): number {
  return ((x << c) | (x >>> (32 - c))) >>> 0
}

/** MD5（UTF-8 输入，32 位小写十六进制输出） */
export function md5Hex(text: string): string {
  const data = utf8(text)
  const origLen = data.length
  const padLen = (56 - ((origLen + 1) % 64) + 64) % 64
  const total = origLen + 1 + padLen + 8
  const buf = new Uint8Array(total)
  buf.set(data)
  buf[origLen] = 0x80
  const bitLen = origLen * 8
  const view = new DataView(buf.buffer)
  view.setUint32(total - 8, bitLen >>> 0, true)
  view.setUint32(total - 4, Math.floor(bitLen / 4294967296), true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  for (let offset = 0; offset < total; offset += 64) {
    const M = new Array<number>(16)
    for (let i = 0; i < 16; i++) M[i] = view.getUint32(offset + i * 4, true)
    let A = a0, B = b0, C = c0, D = d0
    for (let i = 0; i < 64; i++) {
      let F = 0
      let g = 0
      if (i < 16) { F = (B & C) | (~B & D); g = i }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16 }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * i) % 16 }
      F = (F + A + MD5_K[i] + M[g]) >>> 0
      A = D
      D = C
      C = B
      B = (B + rotl(F, MD5_S[i])) >>> 0
    }
    a0 = (a0 + A) >>> 0
    b0 = (b0 + B) >>> 0
    c0 = (c0 + C) >>> 0
    d0 = (d0 + D) >>> 0
  }

  const out = new Uint8Array(16)
  const ov = new DataView(out.buffer)
  ov.setUint32(0, a0, true)
  ov.setUint32(4, b0, true)
  ov.setUint32(8, c0, true)
  ov.setUint32(12, d0, true)
  let hex = ''
  for (const b of out) hex += b.toString(16).padStart(2, '0')
  return hex
}

// ———————————————————————————— RSA ————————————————————————————

/** 公钥加密（PKCS#1 v1.5，超长按 117 字节分块），返回 base64 */
export function rsaEncrypt(text: string): string {
  const data = utf8(text)
  const size = KEY_BYTES - 11
  const parts: Uint8Array[] = []
  for (let i = 0; i < data.length; i += size) {
    const chunk = data.subarray(i, i + size)
    const psLen = KEY_BYTES - chunk.length - 3
    const em = new Uint8Array(KEY_BYTES)
    em[0] = 0x00
    em[1] = 0x02
    const ps = randomBytes(psLen)
    for (let k = 0; k < psLen; k++) if (ps[k] === 0) ps[k] = 1
    em.set(ps, 2)
    em[2 + psLen] = 0x00
    em.set(chunk, 3 + psLen)
    parts.push(bigIntToBytes(modPow(bytesToBigInt(em), RSA_E, RSA_N), KEY_BYTES))
  }
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of parts) { out.set(p, pos); pos += p.length }
  return toBase64(out)
}

/** 用公钥「反解」服务端私钥签名的密文（PKCS#1 v1.5 块），返回明文 */
export function rsaPublicDecrypt(b64: string): string {
  const data = fromBase64(b64)
  const chunks: Uint8Array[] = []
  for (let i = 0; i < data.length; i += KEY_BYTES) {
    const block = data.subarray(i, i + KEY_BYTES)
    if (block.length < KEY_BYTES) break
    const raw = bigIntToBytes(modPow(bytesToBigInt(block), RSA_E, RSA_N), KEY_BYTES)
    if (raw[0] !== 0x00 || (raw[1] !== 0x01 && raw[1] !== 0x02)) throw new Error('clientId 解密失败：填充非法')
    let idx = 2
    while (idx < raw.length && raw[idx] !== 0x00) idx++
    chunks.push(raw.subarray(idx + 1))
  }
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const c of chunks) { out.set(c, pos); pos += c.length }
  return decoder.decode(out)
}

// ———————————————————————————— UA / 设备信息 ————————————————————————————

export interface AppUaOptions {
  model?: string
  versionName?: string
  versionCode?: string
  agentCode?: string
  uniqueId?: string
}

/**
 * 官方 App 的 UA：`(schild:<md5>)` 必须按 md5("(schild:" + 盐 + ")" + suffix) 算出来，
 * 否则签到请求会被服务端判成非客户端（回「签到环境异常」）。
 */
export function buildAppUserAgent(opts: AppUaOptions = {}): string {
  const model = opts.model || 'Pixel 8'
  const versionName = opts.versionName || '6.7.2'
  const versionCode = opts.versionCode || '10936'
  const agentCode = opts.agentCode || '311'
  const uniqueId = opts.uniqueId || randomHex(32)
  const suffix = ` (device:${model}) Language/zh_CN com.chaoxing.mobile/ChaoXingStudy_3_${versionName}_android_phone_${versionCode}_${agentCode} (@Kalimdor)_${uniqueId}`
  const schild = md5Hex(`(schild:${SCHILD_SALT})${suffix}`)
  return `Dalvik/2.1.0 (Linux; U; Android 14; ${model} Build/UQ1A.240205.002) (schild:${schild})${suffix}`
}

/** 换取 cid / sc 时上报的设备信息（字段与官方 App 一致，device_id 每次随机） */
export function buildDeviceInfo(now: number = Date.now()): Record<string, string | number> {
  const id = randomHex(32)
  return {
    app_name: 'com.chaoxing.mobile',
    app_ver: '6.7.4',
    board: 'caiman',
    brand: 'google',
    cdid: id,
    cdtype: 'Pixel 9 Pro',
    cpu_ar: 'arm64-v8a,armeabi-v7a,armeabi',
    device_id: id,
    dpi: '440',
    hardware: 'caiman',
    mediaDrmId: '',
    oaid: '1004',
    os_lang: '',
    os_name: 'REL',
    os_ver: '16',
    platform: 'android',
    resolution: '1080*2243',
    time_stamp: now,
  }
}

// ———————————————————————————— locationResult ————————————————————————————

export interface LocationPayloadInput {
  address: string
  lat: number
  lon: number
  cid: string
  sc: string
  now?: number
}

/**
 * 拼 `location`（纯坐标）与 `locationResult`（带签名的客户端定位结果）。
 *
 * 经纬度先收成 6 位小数：服务端会按 `data` 的口径重算签名，数字写法必须两边一致。
 */
export function buildLocationPayload(input: LocationPayloadInput): { location: string; locationResult: string } {
  const lat = Number(input.lat.toFixed(6))
  const lon = Number(input.lon.toFixed(6))
  const address = input.address || ''
  const cxtime = String(input.now ?? Date.now())
  const data = JSON.stringify({ latitude: lat, longitude: lon, address })
  // 键按字典序：cxcid → cxtime → data，末尾直接接 sc
  const signToken = md5Hex(`cxcid${input.cid}cxtime${cxtime}data${data}${input.sc}`)
  const basic = { result: 1, address, longitude: lon, latitude: lat }
  const full = {
    ...basic,
    mockData: { strategy: 0, probability: -1 },
    locType: 161,
    signConfig: { signToken, cxcid: input.cid, cxtime },
  }
  return { location: JSON.stringify(basic), locationResult: JSON.stringify(full) }
}

/** 拆分可能被逗号拼在一起的多条 Set-Cookie（原生 HTTP 会把它们 join 成一条） */
export function splitSetCookie(value: string): string[] {
  if (!value.includes(',')) return [value]
  return value.split(/,\s*(?=[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/).filter(Boolean)
}

/** 从响应头里取 Set-Cookie（键名大小写不敏感；值可能是数组或逗号拼起来的一条） */
export function readSetCookie(headers: any): string[] {
  if (!headers) return []
  const out: string[] = []
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== 'set-cookie') continue
    const v: any = (headers as any)[key]
    if (Array.isArray(v)) out.push(...v.map(String))
    else if (typeof v === 'string') out.push(...splitSetCookie(v))
  }
  return out
}

/** 把响应里的 Set-Cookie 合并进现有 cookie 串（同名以后者为准） */
export function mergeSetCookie(cookie: string, setCookie: string[] | string | undefined): string {
  const jar = new Map<string, string>()
  for (const part of String(cookie || '').split(';')) {
    const kv = part.trim()
    if (!kv) continue
    const idx = kv.indexOf('=')
    if (idx <= 0) continue
    jar.set(kv.slice(0, idx), kv)
  }
  const list = Array.isArray(setCookie)
    ? setCookie
    : typeof setCookie === 'string' && setCookie
      ? splitSetCookie(setCookie)
      : []
  for (const raw of list) {
    const kv = String(raw).split(';')[0].trim()
    if (!kv) continue
    const idx = kv.indexOf('=')
    if (idx <= 0) continue
    jar.set(kv.slice(0, idx), kv)
  }
  return [...jar.values()].join('; ')
}

export interface ClientId {
  cid: string
  sc: string
  /** 合并了 SSO 会话 cookie 的完整 cookie 串（签到请求必须带上） */
  cookie: string
}

/**
 * 取当前会话的 cid / sc（设备标识），顺带把接口下发的 SSO 会话 cookie 合并出来。
 * 失败抛错，由调用方决定降级（不带签名直接签 → 会被 LCR001 拦下）。
 */
export async function fetchClientId(client: any, cookie: string, ua: string): Promise<ClientId> {
  const body = new URLSearchParams({ data: rsaEncrypt(JSON.stringify(buildDeviceInfo())) }).toString()
  const res = await client.post(PROFILE_URL, body, {
    headers: {
      Cookie: cookie,
      'User-Agent': ua,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    timeout: 20000,
  })
  const merged = mergeSetCookie(cookie, readSetCookie(res?.headers))
  const msg = res?.data?.msg
  if (!msg?.clientId) throw new Error('获取设备标识失败（clientId 为空）')
  const info = JSON.parse(rsaPublicDecrypt(String(msg.clientId)))
  return { cid: String(info.cid || ''), sc: String(info.sc || ''), cookie: merged }
}
