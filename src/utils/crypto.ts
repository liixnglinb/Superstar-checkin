import { spawnSync } from 'child_process'
import { logger } from './logger'

/**
 * 账号密码加密存储（Windows DPAPI / .NET ProtectedData）
 *
 * 密码以 `DPAPI:<base64>` 形式写入 config.yaml；解密时通过 PowerShell 调用
 * .NET ProtectedData（CurrentUser 作用域，与 Windows 登录用户绑定，无需用户记主密码）。
 * 非 Windows 或 PowerShell 不可用时降级为明文并告警（软件主要面向 Windows）。
 */

const PREFIX = 'DPAPI:'

/**
 * 可插拔加密后端（移动端用）。
 *
 * 桌面默认走 DPAPI；移动端（Capacitor）在启动时调用 setPasswordCryptoBackend
 * 注册自己的后端（如 WebCrypto AES-GCM，密钥进系统安全存储），此后
 * encryptPassword/decryptPassword/isEncrypted 都优先走该后端。
 * 后端返回 null/'' 表示失败，调用方按原有降级逻辑处理（明文告警 / 提示重填）。
 * 未注册后端时行为与原来完全一致。
 */
export interface PasswordCryptoBackend {
  /** 后端密文前缀，如 'MOB-AES:'；isEncrypted 靠它识别 */
  prefix: string
  /** 同步加解密（移动端用 crypto-js AES 实现，密钥启动时从安全存储读入内存） */
  encrypt(plain: string): string | null
  decrypt(stored: string): string
}

let backend: PasswordCryptoBackend | null = null

export function setPasswordCryptoBackend(b: PasswordCryptoBackend | null): void {
  backend = b
}
function runPs(script: string): string | null {
  try {
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: 10000, windowsHide: true },
    )
    if (r.status !== 0) {
      logger.warn(`DPAPI 调用失败(status=${r.status}): ${String(r.stderr || '').slice(0, 200)}`)
      return null
    }
    return String(r.stdout || '').trim()
  } catch (e: any) {
    logger.warn(`DPAPI 调用异常: ${e.message}`)
    return null
  }
}

function psEscape(s: string): string {
  // 单引号包裹并用两个单引号转义内部单引号（PowerShell 字符串规则）
  return "'" + s.replace(/'/g, "''") + "'"
}

/** 加密明文密码 → DPAPI:base64（失败返回 null） */
export function encryptPassword(plain: string): string | null {
  if (!plain) return plain
  if (backend) {
    try {
      const out = backend.encrypt(plain)
      return out ? backend.prefix + out : null
    } catch (e: any) {
      logger.warn(`加密密码失败: ${e.message}`)
      return null
    }
  }
  try {
    const b64 = Buffer.from(plain, 'utf8').toString('base64')
    const script =
      `Add-Type -AssemblyName System.Security; ` +
      `$b=[Convert]::FromBase64String(${psEscape(b64)}); ` +
      `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
    const out = runPs(script)
    if (!out) return null
    return PREFIX + out
  } catch (e: any) {
    logger.warn(`加密密码失败: ${e.message}`)
    return null
  }
}

/** 解密 DPAPI:base64 → 明文；未加密的旧数据原样返回（兼容迁移） */
export function decryptPassword(stored: string): string {
  if (!stored) return stored
  if (backend && stored.startsWith(backend.prefix)) {
    try {
      return backend.decrypt(stored.slice(backend.prefix.length))
    } catch (e: any) {
      logger.error(`解密密码失败: ${e.message}`)
      return ''
    }
  }
  if (!stored.startsWith(PREFIX)) return stored
  try {
    const b64 = stored.slice(PREFIX.length)
    // 关键：让 PowerShell 回传 **base64** 而不是明文。
    // 明文走 stdout 会被 PowerShell 按控制台代码页（中文 Windows 是 GBK）写出，
    // 而 Node 侧按 UTF-8 读回 —— 含中文的密码直接变乱码；runPs 还会 trim()，
    // 首尾带空格的密码会被裁掉。两者都会表现为「密码明明正确却登录失败」。
    // base64 只含 ASCII，编码与 trim 都不影响，Node 侧再按 UTF-8 还原，字节级保真。
    const script =
      `Add-Type -AssemblyName System.Security; ` +
      `$b=[Convert]::FromBase64String(${psEscape(b64)}); ` +
      `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
    const out = runPs(script)
    if (out === null) {
      logger.error('解密密码失败（DPAPI 不可用），请重新在设置页保存账号密码')
      return ''
    }
    return Buffer.from(out, 'base64').toString('utf8')
  } catch (e: any) {
    logger.error(`解密密码失败: ${e.message}`)
    return ''
  }
}

export function isEncrypted(stored: string): boolean {
  if (!stored) return false
  if (backend && stored.startsWith(backend.prefix)) return true
  return stored.startsWith(PREFIX)
}
