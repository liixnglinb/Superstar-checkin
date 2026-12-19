/**
 * 账号密码加密（移动端）：AES + 系统安全存储。
 *
 * - 密钥：启动时从系统安全存储取回的 256 位随机串（iOS Keychain / Android Keystore，
 *   @aparajita/capacitor-secure-storage）；没有就现生成并存入。
 * - 算法：crypto-js AES（同步，满足 src/utils/crypto.ts 的同步后端接口），
 *   密文以 `MOB-AES:` 前缀写入 config.yaml（与桌面 DPAPI: 互不干扰）。
 * - 安全存储不可用时（如浏览器调试）回落到 Preferences 存密钥并打警告——
 *   仍比明文强，但会明确告诉用户这不是硬件级存储。
 */
import CryptoJS from 'crypto-js'
import { Preferences } from '@capacitor/preferences'
import { setPasswordCryptoBackend } from '../../src/utils/crypto'
import { randomBytes } from './shims/crypto'

const KEY_NAME = 'mob-aes-key'
const FALLBACK_KEY = 'mob-aes-key-fallback'
const PREFIX = 'MOB-AES:'

let keyHex: string | null = null
/** 注意：Capacitor 插件对象是 Proxy，任意属性（含 then）都会被拦截；
 * 绝不能把它作为 Promise 的 resolve 值（await 会把它当 thenable 调用
 * proxy.then() 而炸掉）。所以只把它存在模块变量里，函数只返回 boolean。 */
let cachedPlugin: any = null

async function loadSecureStorage(): Promise<boolean> {
  if (cachedPlugin) return true
  try {
    // 动态 import：安全存储插件在非原生环境不存在时不炸 bundle
    const mod: any = await import('@aparajita/capacitor-secure-storage')
    cachedPlugin = mod.SecureStorage ?? mod.default ?? null
    return !!cachedPlugin
  } catch {
    return false
  }
}

async function ensureKey(): Promise<string> {
  if (keyHex) return keyHex
  const hasPlugin = await loadSecureStorage()
  const store = hasPlugin ? cachedPlugin : null
  if (store) {
    try {
      const value = await store.get(KEY_NAME)
      if (typeof value === 'string' && value) {
        keyHex = value
        return keyHex
      }
    } catch {
      // 取不到按缺失处理（首次 / 被清掉）
    }
    keyHex = randomBytes(32).toString('hex')
    try {
      await store.set(KEY_NAME, keyHex)
      console.log('[secure] AES 密钥已生成并存入系统安全存储')
    } catch (e) {
      // 安全存储写失败（如 Web 环境无实现）：回落到 Preferences
      console.warn('[secure] 系统安全存储写入失败，密钥回落到 Preferences:', e)
      await Preferences.set({ key: FALLBACK_KEY, value: keyHex })
    }
    return keyHex
  }
  // 回落：Preferences（仅调试/插件不可用时）
  console.warn('[secure] 系统安全存储不可用，密钥回落到 Preferences（非硬件级存储）')
  const { value } = await Preferences.get({ key: FALLBACK_KEY })
  if (value) {
    keyHex = value
    return keyHex
  }
  keyHex = randomBytes(32).toString('hex')
  await Preferences.set({ key: FALLBACK_KEY, value: keyHex })
  return keyHex
}

/** 启动时调用：取回密钥并注册为密码加密后端 */
export async function registerMobileCrypto(): Promise<void> {
  const hex = await ensureKey()
  const keyWA = CryptoJS.enc.Hex.parse(hex)
  setPasswordCryptoBackend({
    prefix: PREFIX,
    encrypt: (plain: string): string | null => {
      try {
        // 注意：crypto-js 4.2.0 的 WordArray 密钥不传 iv 会在内部崩溃，
        // 必须每次随机生成 iv 并拼进密文（格式 ivHex:cipherB64）。
        const iv = (CryptoJS as any).lib.WordArray.random(16)
        const cipher = CryptoJS.AES.encrypt(plain, keyWA, { iv }).toString()
        return `${iv.toString(CryptoJS.enc.Hex)}:${cipher}`
      } catch {
        return null
      }
    },
    decrypt: (stored: string): string => {
      const i = stored.indexOf(':')
      if (i <= 0) return ''
      const iv = CryptoJS.enc.Hex.parse(stored.slice(0, i))
      const cipher = stored.slice(i + 1)
      return CryptoJS.AES.decrypt(cipher, keyWA, { iv }).toString(CryptoJS.enc.Utf8)
    },
  })
  console.log('[secure] 密码加密后端已注册（MOB-AES:）')
}
