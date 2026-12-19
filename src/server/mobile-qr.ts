import * as crypto from 'crypto'

/**
 * 手机端二维码「先识别、后确认」流程的服务端暂存。
 *
 * 为什么需要它：手机拍完码要先在页面上给用户看「识别到了哪个活动、将用哪个账号签」，
 * 再由用户点「确认签到」才真正提交。aid/enc 不能在两步之间塞进前端（enc 是签到会话密钥，
 * 经前端往返等于把它交给任何能读到页面请求的人），所以解码后把 { aid, enc } 暂存在服务端
 * 内存里，只把一个一次性 qrToken 交给前端；确认时凭 qrToken 取回。
 *
 * - 内存暂存：进程重启即失效，天然不会长期留存；不写磁盘、不进日志。
 * - 单次签到成功后删除；失败保留到过期，方便「换个账号再点一次」重试。
 * - TTL 默认 10 分钟：老师的码本身时效就短，过期请重新拍照。
 */
export interface PendingQr {
  aid: string
  enc: string
  createdAt: number
}

export class PendingQrStore {
  private items = new Map<string, PendingQr>()
  private ttlMs: number

  constructor(ttlMs: number = 10 * 60 * 1000) {
    this.ttlMs = ttlMs
  }

  /** 存入一次识别结果，返回交给前端的一次性凭证 */
  create(aid: string, enc: string): string {
    this.sweep()
    const token = crypto.randomUUID()
    this.items.set(token, { aid, enc, createdAt: Date.now() })
    return token
  }

  /** 取回（不删除）：确认页展示与签到提交都用它 */
  peek(token: string): PendingQr | null {
    const item = this.items.get(token)
    if (!item) return null
    if (Date.now() - item.createdAt > this.ttlMs) {
      this.items.delete(token)
      return null
    }
    return item
  }

  /** 删除（全部签到成功后调用） */
  remove(token: string): void {
    this.items.delete(token)
  }

  /** 当前暂存数量（仅测试/诊断用） */
  get size(): number {
    this.sweep()
    return this.items.size
  }

  private sweep(): void {
    const now = Date.now()
    for (const [token, item] of this.items) {
      if (now - item.createdAt > this.ttlMs) this.items.delete(token)
    }
  }
}

/** 展示用：enc 只露头尾各 4 位，完整值绝不发给前端 */
export function maskEnc(enc: string): string {
  const s = String(enc || '')
  if (s.length <= 10) return s ? `${s.slice(0, 2)}…` : ''
  return `${s.slice(0, 4)}…${s.slice(-4)}`
}
