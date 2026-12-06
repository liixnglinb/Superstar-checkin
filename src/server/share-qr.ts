import * as crypto from 'crypto'

/**
 * 「分享给同学」的服务端暂存：分享链接指向的活动引用。
 *
 * 模型（见 docs/SHARE-QR.md）：链接分享的是**这次活动（aid + enc 的引用）**，
 * 绝不是分享者的账号凭据或会话。同学打开链接后用他自己的超星账号登录签到，
 * 全程不碰分享者的会话。
 *
 * 照 PendingQrStore（mobile-qr.ts）的写法：
 * - 内存暂存：进程重启即失效；不写磁盘、不进日志；
 * - 分享创建时把 { aid, enc, courseName } 复制一份进来；
 * - TTL 默认 10 分钟；最多 20 个有效分享（满了淘汰最旧的一条，并在日志里说明）；
 * - 分享者可随时撤销；过期自动清。
 *
 * 安全底线：enc 只在服务端内存里出现。任何响应、日志、页面（连掩码）都不输出它；
 * 对外只给 shareToken（UUID）与课程名、过期时间。
 */
export interface SharedQr {
  aid: string
  enc: string
  courseName: string
  createdAt: number
  expiresAt: number
}

export const SHARE_QR_TTL_MS = 10 * 60 * 1000
export const SHARE_QR_MAX = 20

export class ShareQrStore {
  private items = new Map<string, SharedQr>()
  private ttlMs: number
  private maxItems: number

  constructor(ttlMs: number = SHARE_QR_TTL_MS, maxItems: number = SHARE_QR_MAX) {
    this.ttlMs = ttlMs
    this.maxItems = maxItems
  }

  /** 创建一次分享，返回交给同学的链接凭证（UUID）；满 20 个时淘汰最旧的一条 */
  create(aid: string, enc: string, courseName: string): string {
    this.sweep()
    if (this.items.size >= this.maxItems) {
      const oldest = this.items.keys().next().value
      if (oldest) this.items.delete(oldest)
    }
    const token = crypto.randomUUID()
    const now = Date.now()
    this.items.set(token, { aid, enc, courseName, createdAt: now, expiresAt: now + this.ttlMs })
    return token
  }

  /** 取回（不删除）：分享页展示与同学签到都用它；过期返回 null */
  peek(token: string): SharedQr | null {
    const item = this.items.get(token)
    if (!item) return null
    if (Date.now() > item.expiresAt) {
      this.items.delete(token)
      return null
    }
    return item
  }

  /** 撤销指定分享：存在返回 true，不存在/已过期返回 false */
  revoke(token: string): boolean {
    return this.items.delete(token)
  }

  /** 当前有效分享列表（仅控制台展示与撤销用）：绝不能含 enc */
  list(): Array<{ token: string; courseName: string; createdAt: number; expiresAt: number }> {
    this.sweep()
    return Array.from(this.items.entries()).map(([token, item]) => ({
      token,
      courseName: item.courseName,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
    }))
  }

  /** 当前有效分享数量（仅测试/诊断用） */
  get size(): number {
    this.sweep()
    return this.items.size
  }

  private sweep(): void {
    const now = Date.now()
    for (const [token, item] of this.items) {
      if (now > item.expiresAt) this.items.delete(token)
    }
  }
}
