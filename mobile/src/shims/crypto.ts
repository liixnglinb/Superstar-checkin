/**
 * node:crypto 最小替代（移动端）。
 * 引擎实际用到：
 * - randomUUID（mobile-qr.ts 的 PendingQrStore、common-locations.ts）
 * - randomBytes（secure-store.ts 生成 AES 密钥）
 * - createHash('sha256') / createHmac('sha256')（qr-decoder.ts 腾讯云 OCR 的
 *   TC3-HMAC-SHA256 签名；默认走本地 jsQR 时不调用，但必须存在）
 * 其余算法显式抛错，而不是静默返回错误结果。
 */
import { Buffer } from 'buffer'
import CryptoJS from 'crypto-js'

function toWordArray(data: string | Buffer | Uint8Array): any {
  if (typeof data === 'string') return CryptoJS.enc.Utf8.parse(data)
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as Uint8Array)
  return (CryptoJS as any).lib.WordArray.create(buf as any)
}

function wordArrayToBuffer(wa: any): Buffer {
  const hex = wa.toString(CryptoJS.enc.Hex)
  return Buffer.from(hex, 'hex')
}

export function randomUUID(): string {
  const c: any = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  // 回落：RFC 4122 v4 手工实现
  const b = new Uint8Array(16)
  c.getRandomValues(b)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function randomBytes(size: number): Buffer {
  const b = new Uint8Array(size)
  globalThis.crypto.getRandomValues(b)
  return Buffer.from(b)
}

export function createHash(algo: string): any {
  if (algo.toLowerCase() !== 'sha256') {
    throw new Error(`node crypto.createHash(${algo}) 在移动端不可用（仅支持 sha256）`)
  }
  let data = ''
  const h: any = {
    update(chunk: string | Buffer | Uint8Array): any {
      data += typeof chunk === 'string' ? chunk : Buffer.from(chunk as any).toString('utf-8')
      return h
    },
    digest(encoding?: string): any {
      const wa = CryptoJS.SHA256(CryptoJS.enc.Utf8.parse(data))
      if (encoding === 'hex') return wa.toString(CryptoJS.enc.Hex)
      if (encoding === 'base64') return wa.toString(CryptoJS.enc.Base64)
      return wordArrayToBuffer(wa)
    },
  }
  return h
}

export function createHmac(algo: string, key: string | Buffer | Uint8Array): any {
  if (algo.toLowerCase() !== 'sha256') {
    throw new Error(`node crypto.createHmac(${algo}) 在移动端不可用（仅支持 sha256）`)
  }
  const keyWA = toWordArray(key as any)
  let msg = ''
  const h: any = {
    update(chunk: string | Buffer | Uint8Array): any {
      msg += typeof chunk === 'string' ? chunk : Buffer.from(chunk as any).toString('utf-8')
      return h
    },
    digest(encoding?: string): any {
      const wa = CryptoJS.HmacSHA256(msg, keyWA)
      if (encoding === 'hex') return wa.toString(CryptoJS.enc.Hex)
      if (encoding === 'base64') return wa.toString(CryptoJS.enc.Base64)
      return wordArrayToBuffer(wa)
    },
  }
  return h
}

export default { randomUUID, randomBytes, createHash, createHmac }
