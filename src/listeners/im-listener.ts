import jsdom from 'jsdom'
import { logger } from '../utils/logger'
import { EASEMOB } from '../constants'
import type { ImMessage } from '../types'
import { fetchEasemobToken } from '../providers/im-token'

const { JSDOM } = jsdom

// 给环信 SDK 准备 window/document/navigator/WebSocket。
//
// 只有 Node（桌面端）才需要 jsdom 造一个假 window；浏览器（移动端 WebView）
// 里这些全是真实存在的，直接用即可。
//
// 注意：绝不能在模块顶层引用裸 `global`——浏览器里没有 `global`，
// 整个 bundle 会在加载时直接崩掉（2026-12-06 实测：安卓 App 只剩标题栏
// “启动中…”、内容区全黑，因为 app.js 在求值阶段就抛错，boot() 从未执行）。
// 一律用 globalThis，且只在 window 不存在时才补。
if (typeof window === 'undefined') {
  const { window: jsdomWindow } = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://im.chaoxing.com/webim/me',
  })
  const g = globalThis as any
  Object.defineProperty(g, 'window', { value: jsdomWindow, writable: true, configurable: true })
  Object.defineProperty(g, 'navigator', { value: jsdomWindow.navigator, writable: true, configurable: true })
  Object.defineProperty(g, 'location', { value: jsdomWindow.location, writable: true, configurable: true })
  Object.defineProperty(g, 'document', { value: jsdomWindow.document, writable: true, configurable: true })
  Object.defineProperty(g, 'WebSocket', { value: jsdomWindow.WebSocket, writable: true, configurable: true })
}

// 学习通环信 SDK：文件较大且为外部资源，用 require 动态加载并容错。
// 缺失时 IM 监听不可用，但进程仍可启动（轮询/上传页不受影响）。
let webimAvailable = true
try {
  require('../sdk/Easemob-chat-3.6.3')
} catch (e: any) {
  webimAvailable = false
  // 模块加载阶段不能引用 logger（顺序未定），延迟到构造时再打日志
}

type MessageHandler = (message: ImMessage, cookie: string) => void

/** 平台侧确认未开放（系统维护中）时的探测间隔：6 小时。
 *  IM 是「锦上添花」的实时通道，签到检测由轮询承担，因此低频探测即可，
 *  既不放弃「服务恢复后自动接回」，也不对死接口高频空转。 */
const PLATFORM_DOWN_RETRY_MS = 6 * 60 * 60 * 1000

/**
 * 识别学习通返回的「系统维护中」页（纯函数，可单元测试）。
 *
 * 旧路径遗留：2026-09-19 之前，/webim/me 返回 HTTP 200 + 一张「信息提示 /
 * 系统维护中，功能暂时无法使用」页，而不是 4xx/5xx。2026-12-06 起 token
 * 改走环信直连（见 fetchToken），不再请求 /webim/me；本函数仅保留作
 * 回归测试与文档，不再位于热路径上。
 */
export function detectPlatformDownPage(html: string): boolean {
  if (!html || typeof html !== 'string') return false
  return html.includes('系统维护中') && html.includes('功能暂时无法使用')
}

/**
 * 判断一条 IM 课程活动消息是否为签到（纯函数，可单元测试）。
 *
 * 判定规则（与 src/index.ts 的 onMessage 回调共用）：
 * - `atype === 2`：签到；
 * - `atype === 74`：签到。2026-12-08 反编译核对确认：官方 App 包的字符串表含
 *   `atype` / `att_chat_course` / `atypeName`；同类开源项目
 *   aquamarine5/ChaoxingSignFaker 的 parseIMSignActivityInfo（公开代码，
 *   2026-12-08 以纯文本方式复核）把 atype 2 与 74 一并当作签到处理。
 *   注意：官方 App 的 dex 经 Bangcle 加壳，代码段无法静态反编译，74 的
 *   App 代码级确认仍待真实课堂出现 74 消息时最终验证（见 docs/IM-PROTOCOL.md §5.1）。
 *   在此之前按 74 是签到来处理：漏签到的代价远大于误判（误判的活动仍会
 *   进 processCheckin，由服务端 preSign 返回的类型决定实际行为）。
 * - `atype === 0`：启发式——pcUrl / url 含 `sign`，或 logo 含 `qd3.png`，
 *   或 title 含“签到”。
 * 其余 atype 一律不是签到。
 */
export function isImCheckinActivity(att: {
  atype: number
  atypeName?: string
  pcUrl?: string
  url?: string
  logo?: string
  title?: string
}): boolean {
  if (att.atype === 2 || att.atype === 74) return true
  if (att.atype === 0) {
    return !!(
      att.pcUrl?.toLowerCase().includes('sign') ||
      att.url?.toLowerCase().includes('sign') ||
      att.logo?.toLowerCase().includes('qd3.png') ||
      att.title?.includes('签到')
    )
  }
  return false
}

/**
 * 环信 IM 监听器
 *
 * Token 来源（2026-12-06 重构）：不再抓取已下线的 https://im.chaoxing.com/webim/me
 * （2026-07 前后学习通关闭该域名；2026-09-19 实测返回「系统维护中」页；
 * 同类项目 aquamarine5/ChaoxingSignFaker issue #188 亦确认废弃并改用直连）。
 * 新流程见 providers/im-token.ts：登录时从 userLogin4Uname.do 取 DES 加密口令 →
 * 解密 → POST 环信 token 接口换 access_token → conn.open。WebSocket 与消息格式不变。
 *
 * 优化点（相对旧版）：
 * - 跟踪连接状态（isConnected），供看门狗判断是否需要告警；
 * - 记录最近一次成功连接时间，看门狗据此判断「长时间无活动」；
 * - token 定时刷新：IM token 会过期，过期后静默重连会失败，这里周期性重新获取并重连；
 * - 断线自动重连（带退避），避免 onError 里只重连一次就放弃。
 */
export class ImListener {
  private cookie = ''
  private uid = 0
  /** 取主账号 IM 加密口令的回调（启动时从 userLogin4Uname.do 拉取，内存保存）。 */
  private getImPassword: (() => string | null | undefined) | null = null
  private handler: MessageHandler | null = null
  private connected = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  private reconnectAttempt = 0
  private reconnectFailCount = 0
  /** 平台侧是否明确未开放（如 /webim/me 返回「系统维护中」）。
   *  为 true 时所有重连路径（含环信握手失败触发的 onError）都走低频探测，不再高频重试。 */
  private platformDown = false
  /** 平台侧确认未开放的起始时间（毫秒时间戳），供界面展示「IM 已离线 X 小时」 */
  private platformDownSince: number | null = null
  private tokenRefreshMs: number
  /** 连接状态回调（看门狗用） */
  onStatusChange: ((connected: boolean) => void) | null = null

  constructor(tokenRefreshMs = 20 * 60 * 1000) {
    this.tokenRefreshMs = tokenRefreshMs
    if (!webimAvailable) {
      logger.error('Easemob SDK 缺失（src/sdk/Easemob-chat-3.6.3），IM 监听不可用，请改用 poll/hybrid 模式')
      return
    }
    this.setupWebIM()
  }

  onMessage(handler: MessageHandler) {
    this.handler = handler
  }

  isConnected(): boolean {
    return this.connected
  }

  /** 平台侧是否已确认未开放（/webim/me 返回维护页）。界面据此展示兜底提示 */
  isPlatformDown(): boolean {
    return this.platformDown
  }

  /** 平台侧确认未开放的起始时间（毫秒时间戳）；未下线时为 null */
  getPlatformDownSince(): number | null {
    return this.platformDownSince
  }

  /** 平台恢复：清掉下线标记与起始时间（onOpened 与重连成功处都会调） */
  private clearPlatformDown() {
    this.platformDown = false
    this.platformDownSince = null
  }

  private setupWebIM() {
    const W: any = window as any

    W.WebIM.config = {
      xmppURL: EASEMOB.XMPP_URL,
      apiURL: EASEMOB.API_URL,
      appkey: EASEMOB.APP_KEY,
      Host: 'easemob.com',
      https: true,
      isHttpDNS: false,
      isMultiLoginSessions: true,
      isAutoLogin: true,
      isWindowSDK: false,
      isSandBox: false,
      isDebug: false,
      autoReconnectNumMax: Number.POSITIVE_INFINITY,
      autoReconnectInterval: 2,
      isWebRTC: true,
      heartBeatWait: 2000,
      delivery: false,
    }

    W.WebIM.conn = new W.WebIM.connection({
      appKey: W.WebIM.config.appkey,
      isHttpDNS: W.WebIM.config.isHttpDNS,
      isMultiLoginSessions: W.WebIM.config.isMultiLoginSessions,
      host: W.WebIM.config.Host,
      https: W.WebIM.config.https,
      url: W.WebIM.config.xmppURL,
      apiUrl: W.WebIM.config.apiUrl,
      isAutoLogin: false,
      heartBeatWait: W.WebIM.config.heartBeatWait,
      autoReconnectNumMax: W.WebIM.config.autoReconnectNumMax,
      autoReconnectInterval: W.WebIM.config.autoReconnectInterval,
      delivery: W.WebIM.config.delivery,
      isDebug: W.WebIM.config.isDebug,
    })

    W.WebIM.conn.listen({
      onOpened: () => {
        this.connected = true
        this.reconnectAttempt = 0
        this.reconnectFailCount = 0
        this.clearPlatformDown()
        logger.success('IM 协议连接成功')
        this.onStatusChange?.(true)
      },
      onClosed: () => {
        this.connected = false
        logger.warn('IM 协议连接关闭，准备重连')
        this.onStatusChange?.(false)
        this.scheduleReconnect()
      },
      onTextMessage: (message: ImMessage) => {
        logger.debug('IM 收到消息', JSON.stringify(message).substring(0, 200))
        this.handler?.(message, this.cookie)
      },
      onEmojiMessage: () => {},
      onPictureMessage: () => {},
      onCmdMessage: () => {},
      onAudioMessage: () => {},
      onLocationMessage: () => {},
      onFileMessage: () => {},
      onVideoMessage: () => {},
      onPresence: () => {},
      onRoster: () => {},
      onInviteMessage: () => {},
      onOnline: () => {},
      onOffline: () => logger.warn('IM 下线'),
      onError: async (message: any) => {
        logger.warn('IM 协议错误', message)
        // 任何错误都先标记断开，保证看门狗状态一致
        this.connected = false
        this.onStatusChange?.(false)
        if (message.type === 40) {
          // 身份验证失败：重新获取 token 并重连
          W.WebIM.conn.close()
          logger.warn('IM 身份验证失败，重新获取 token 并重连...')
          this.scheduleReconnect(2000)
        }
      },
      onBlacklistUpdate: () => {},
    })
  }

  async connect(cookie: string, uid: number, getImPassword?: () => string | null | undefined): Promise<void> {
    this.cookie = cookie
    this.uid = uid
    if (getImPassword) this.getImPassword = getImPassword
    try {
      await this.openWithFreshToken()
      this.startTokenRefresh()
    } catch (e: any) {
      this.reconnectFailCount++
      if (e?.retryAfterMs) {
        // IM 暂不可用（口令未拿到 / token 被拒）：不是本机/账号问题，降为低频重试并且不当成错误刷屏
        logger.warn(`IM 通道当前不可用：${e.message}；已降为每 ${Math.round(e.retryAfterMs / 3600000)} 小时探测一次，签到检测由轮询承担`)
      } else {
        // 首次连接失败（Cookie 失效 / 网络抖动等）：记录日志并调度重连，不向调用方抛错
        logger.error(`IM 连接失败（hybrid/poll 模式由轮询兜底）: ${e.message}`)
      }
      this.scheduleReconnect(e?.retryAfterMs)
    }
  }

  /** 重新拉取 IM token 并打开连接 */
  private async openWithFreshToken(): Promise<void> {
    const token = await this.fetchToken()
    const W: any = window as any
    W.WebIM.conn.open({
      apiUrl: EASEMOB.API_URL,
      user: this.uid,
      accessToken: token,
      appKey: EASEMOB.APP_KEY,
    })
  }

  /** 断线后按退避间隔重连，避免雪崩。
   *  连续失败超过阈值（如 token 接口被服务端下线）时降为低频重试（30 分钟一次），
   *  避免对已失效接口高频发送无效请求刷屏日志。
   *  @param platformDownMs 平台侧明确不可用时的固定重试间隔（如「系统维护中」→ 6 小时） */
  private scheduleReconnect(delayMs = 5000, platformDownMs?: number) {
    if (this.reconnectTimer) return
    this.reconnectFailCount++

    // 平台侧已确认未开放：无论从哪条路径进来（含环信握手失败触发的 onError）都统一低频探测，
    // 否则 onError 会用 2s 的默认参数绕过这里的判断，把死接口重新拉回高频重试。
    if (!platformDownMs && this.platformDown) platformDownMs = PLATFORM_DOWN_RETRY_MS

    if (platformDownMs && platformDownMs > 0) {
      // 平台侧未开放：不做指数退避，固定低频探测即可（避免日志与无效请求刷屏）
      this.reconnectAttempt++
      this.reconnectTimer = setTimeout(async () => {
        this.reconnectTimer = null
        try {
          await this.openWithFreshToken()
          this.reconnectAttempt = 0
          this.reconnectFailCount = 0
          this.clearPlatformDown()
          logger.info('IM 通道已恢复，重新开始实时监听')
          this.startTokenRefresh()
        } catch (e: any) {
          this.scheduleReconnect(delayMs, e?.retryAfterMs || platformDownMs)
        }
      }, platformDownMs)
      return
    }

    if (this.reconnectFailCount > 5) {
      delayMs = 30 * 60 * 1000
    }
    const backoff = Math.min(delayMs * Math.pow(2, this.reconnectAttempt), 60000)
    this.reconnectAttempt++
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      try {
        logger.info(`IM 重连中（第 ${this.reconnectAttempt} 次）...`)
        await this.openWithFreshToken()
        this.clearPlatformDown()
        this.startTokenRefresh()
      } catch (e: any) {
        logger.error(`IM 重连失败: ${e.message}`)
        this.scheduleReconnect(5000, e?.retryAfterMs)
      }
    }, backoff)
  }

  /** 周期性刷新 token（保持会话不过期）。
   *  仅刷新 token 缓存，不重复调用 conn.open（重复 open 会触发环信异常）。
   *  连接断开时交给重连逻辑处理，这里只维护缓存。 */
  private startTokenRefresh() {
    if (this.refreshTimer) return
    this.refreshTimer = setInterval(async () => {
      if (!this.connected) return // 未连接时交给重连逻辑处理
      try {
        await this.fetchToken()
        logger.debug('IM token 已刷新')
      } catch (e: any) {
        logger.warn(`IM token 刷新失败: ${e.message}`)
      }
    }, this.tokenRefreshMs)
  }

  /**
   * 仅拉取 token，不触发 conn.open。
   *
   * 2026-12-06 起不再请求 /webim/me（该域名已下线）：改为用登录时从
   * userLogin4Uname.do 拿到的 DES 加密口令，向环信 token 接口直连换取
   * access_token（见 providers/im-token.ts）。口令拿不到时抛带 retryAfterMs
   * 的错误，走 6 小时低频探测（重登后口令会重新拉取，重试时自动恢复）。
   */
  private async fetchToken(): Promise<string> {
    const imPassword = this.getImPassword?.()
    if (!imPassword) {
      this.platformDown = true
      if (this.platformDownSince === null) this.platformDownSince = Date.now()
      const err: any = new Error('未拿到 IM 加密口令（需登录后从 userLogin4Uname.do 拉取），IM 暂不可用')
      err.retryAfterMs = PLATFORM_DOWN_RETRY_MS
      throw err
    }
    try {
      const { accessToken } = await fetchEasemobToken(this.uid, imPassword)
      return accessToken
    } catch (e: any) {
      // token 被拒/接口异常：同样降为低频探测，避免对着死口令高频刷请求
      if (e?.message?.includes('被拒') || e?.message?.includes('解密失败')) {
        this.platformDown = true
        if (this.platformDownSince === null) this.platformDownSince = Date.now()
        const err: any = new Error(e.message)
        err.retryAfterMs = PLATFORM_DOWN_RETRY_MS
        throw err
      }
      throw e
    }
  }

  dispose() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.reconnectTimer = null
    this.refreshTimer = null
  }
}
