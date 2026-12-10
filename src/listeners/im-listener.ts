import jsdom from 'jsdom'
import { logger } from '../utils/logger'
import { EASEMOB } from '../constants'
import type { ImMessage } from '../types'
import { fetchEasemobToken } from '../providers/im-token'
import { isImFailureDiagnostic, isSessionInvalidError } from '../utils/im-status'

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
 * 环信拒绝 token 后的重试间隔：5 分钟。
 *
 * 和「口令根本拿不到」（6 小时）不同：被拒多半是口令被学习通轮换过，重新拉一次口令就能恢复，
 * 锁 6 小时会让用户「重新登录后还要等半天」。5 分钟一次也不会对接口造成压力。
 */
const TOKEN_REJECTED_RETRY_MS = 5 * 60 * 1000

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
 * 判定规则（与 src/index.ts 的 onMessage 回调、mobile/src/engine.ts 共用）：
 * - `atype === 2`：签到；
 * - `atype === 74`：签到。2026-12-08 反编译核对（docs/IM-PROTOCOL.md §5.1）：
 *   官方 App 包的字符串表含 `atype` / `att_chat_course` / `atypeName`；同类开源项目
 *   aquamarine5/ChaoxingSignFaker 的 parseIMSignActivityInfo（公开代码）把 atype 2 与 74
 *   一并当作签到处理。官方 App 的 dex 经 Bangcle 加壳，74 的 App 代码级确认仍待真实课堂
 *   出现 74 消息时最终验证；在此之前按「74 是签到」处理——漏签到的代价远大于误判
 *   （误判的活动仍会进统一签到处理，由服务端 preSign 返回的类型决定实际行为）。
 * - `atype === 0`：启发式——pcUrl / url 含 `sign`，或 logo 含 `qd3.png`，或 title 含“签到”。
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
  if (!att) return false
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

/** IM 通道诊断事件（供界面与启动诊断日志定位「IM 未连接」的真实原因）。 */
export interface ImDiagnostic {
  /** 机器可读的事件码 */
  code:
    | 'token-ok'
    | 'password-format'
    | 'no-password'
    | 'token-rejected'
    | 'token-error'
    | 'session-invalid'
    | 'open-called'
    | 'opened'
    | 'closed'
    | 'error'
    | 'handshake-timeout'
    | 'reconnect'
  /** 面向用户的一句话原因（不含任何凭据） */
  message: string
  at: number
}

/**
 * 握手看门狗超时：`conn.open()` 是异步的，调用返回不代表连上了。
 * 若超时内没收到 `onOpened`，判定本次握手失败并重连——否则连接会永远停在
 * 「已调用 open 但从未连上」的静默状态（2026-12-08 手机端「IM 未连接」的
 * 直接成因：没有任何回调会触发重连）。
 */
const HANDSHAKE_TIMEOUT_MS = 15000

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
/**
 * 环信 SDK 的「多实例」是假的：socket 存在模块级变量 `y` 和 `connection.prototype.sock` 上，
 * 所有 connection 实例共享同一个 socket（2026-12-10 逐行核对 src/sdk/Easemob-chat-3.6.3.js）。
 *
 * 后果（GitHub 用户 FENG5643142 反馈，现象完全对得上）：
 *  - `login()` 里 `if (!this.isOpened())` 读到的是**别人的** socket，只要另一个账号已经连上，
 *    这个账号就跳过 `_login` —— 永远停在「已换到 token」，等不到 `onOpened`；
 *  - 后一个账号 `_login` 会把原型上的 sock 顶掉；
 *  - `close()` / `reconnect()` / `sendMSync()` 读到的都是别人的 socket，A 调 close 关掉的是 B；
 *  - `_base64transform`（发 provision / 心跳 / 消息）直接用模块级 `y` 发送，会发到别人的连接上。
 *
 * 这里在 SDK 加载后打两个补丁（只打一次）：
 *  1) `_login` 跑完立刻把 socket 落到实例自有属性，并删掉原型上那份；
 *  2) `_base64transform` 改成用 conn 自己的 socket 发送（原来用模块级 `y`）。
 * 另外原型上的可变容器（`_queues` / `_msgHash`）也是共享的，实例创建后各给一份。
 */
export function isolateConnectionSockets(): void {
  const proto: any = (window as any)?.WebIM?.connection?.prototype
  if (!proto || proto.__voyraSocketIsolated) return
  const origLogin = proto._login
  if (typeof origLogin !== 'function') return
  const origTransform = proto._base64transform

  proto._login = function (this: any, e: any, t: any) {
    // 只有本次调用真的新建了 socket（原型上的值变了）才落到实例上：
    // e 为假时原实现什么都不做，原型上若留着别人的 socket 不能当成自己的
    const before = proto.sock
    const result = origLogin.call(this, e, t)
    const conn = t || this
    const shared = proto.sock
    if (shared && shared !== before && conn) {
      try {
        Object.defineProperty(conn, 'sock', {
          value: shared,
          writable: true,
          configurable: true,
          enumerable: true,
        })
      } catch {
        conn.sock = shared
      }
      try {
        delete proto.sock
      } catch {
        proto.sock = undefined
      }
    }
    return result
  }

  if (typeof origTransform === 'function') {
    proto._base64transform = function (
      this: any,
      payload: any,
      conn: any,
      onlyTransform?: any,
      extra?: any,
    ) {
      // 第三个参数为真时原实现只做 base64 转换并返回，不发送
      if (onlyTransform) return origTransform.call(this, payload, conn, true, extra)
      const b64 = origTransform.call(this, payload, conn, true, extra)
      const sock = conn && conn.sock
      try {
        if (!sock) throw new Error('当前连接还没有建立 socket')
        sock.send(b64)
      } catch (err: any) {
        // 999 = SDK_RUNTIME_ERROR（与原实现一致），让上层按普通错误处理
        conn?.onError?.({ type: 999, message: 'send message error', data: err })
      }
    }
  }

  proto.__voyraSocketIsolated = true
}

export class ImListener {
  private cookie = ''
  private uid = 0
  /** 取本账号 IM 加密口令的回调（启动时从 userLogin4Uname.do 拉取，内存保存）。 */
  private getImPassword: (() => string | null | undefined) | null = null
  /** 重新拉一次 IM 口令（口令被学习通轮换后用它恢复；拿不到返回 null）。 */
  private refreshImPassword: (() => Promise<string | null>) | null = null
  /** 最近一次换到的环信 access_token（班级群扫描复用，避免同一个账号反复换 token 被挤下线）。 */
  private accessToken = ''
  private handler: MessageHandler | null = null
  private connected = false
  /** 已 dispose：SDK 的异步回调仍会打进来（onClosed/onError），必须一律忽略，
   *  否则会对着已经释放的连接无限重连（2026-12-10 诊断日志里「token-ok 之后再也没 opened」就是它）。 */
  private disposed = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  /** 握手看门狗：conn.open() 之后等 onOpened，超时判失败并重连 */
  private handshakeTimer: NodeJS.Timeout | null = null
  private reconnectAttempt = 0
  private reconnectFailCount = 0
  /** 平台侧是否明确未开放（口令拿不到 / token 被拒）。
   *  为 true 时所有重连路径（含环信握手失败触发的 onError）都走低频探测，不再高频重试。 */
  private platformDown = false
  /** 平台侧确认未开放的起始时间（毫秒时间戳），供界面展示「IM 已离线 X 小时」 */
  private platformDownSince: number | null = null
  private tokenRefreshMs: number
  /**
   * 本监听器自己的连接实例。
   * 以前直接写在 `window.WebIM.conn` 上——多账号同时监听时后创建的会覆盖先创建的，
   * 先创建的监听器在 onError 里 `WebIM.conn.close()` 就会关掉别人的连接。
   * 注意：实例分开**不等于**连接分开——SDK 把 socket 存在原型上，见 isolateConnectionSockets()。
   */
  private conn: any = null
  /** 最近一次诊断事件（界面展示「为什么没连上」用） */
  private lastDiag: ImDiagnostic | null = null
  /** 最近一次**失败类**诊断：过程信息（口令格式、已换到 token、已连接）不算失败，
   *  界面展示失败原因只认它，否则握手超时后会显示成一句「IM 口令格式：hex，长度 32 字符……」 */
  private lastFailureDiag: ImDiagnostic | null = null
  /** 连接状态回调（看门狗用） */
  onStatusChange: ((connected: boolean) => void) | null = null
  /** 诊断回调（界面 / 启动诊断日志用；只带原因，不带任何凭据） */
  onDiagnostic: ((d: ImDiagnostic) => void) | null = null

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

  /**
   * 环信 Protobuf 根（`easemob.pb.*`），供「按群拉历史」解码漫游消息用。
   *
   * SDK 在 `conn.login()` 里把根挂到 `conn.context.root`（`conn.open()` 会走 login），
   * 所以握手成功与否都能拿到；连接还没 open 过、或 SDK 缺失时返回 null，
   * 调用方据此跳过按群拉历史（不自己造解析器）。
   */
  getProtobufRoot(): any | null {
    try {
      return this.conn?.context?.root || null
    } catch {
      return null
    }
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

  /** 记一条诊断（界面与启动诊断日志共用；message 里绝不包含凭据） */
  private diag(code: ImDiagnostic['code'], message: string): void {
    const d: ImDiagnostic = { code, message, at: Date.now() }
    this.lastDiag = d
    if (isImFailureDiagnostic(code)) this.lastFailureDiag = d
    try {
      this.onDiagnostic?.(d)
    } catch {
      /* 诊断回调抛错不能影响连接本身 */
    }
  }

  /** 最近一次诊断事件；从未连接过时为 null */
  getLastDiagnostic(): ImDiagnostic | null {
    return this.lastDiag
  }

  /** 最近一次**失败类**诊断（过程信息不算）；界面展示失败原因只认它 */
  getLastFailureDiagnostic(): ImDiagnostic | null {
    return this.lastFailureDiag
  }

  /** 等握手结果：连上返回 true，超时返回 false（不抛错，供调用方决定怎么提示） */
  waitUntilOpen(timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<boolean> {
    if (this.connected) return Promise.resolve(true)
    return new Promise((resolve) => {
      const started = Date.now()
      const timer = setInterval(() => {
        if (this.connected) {
          clearInterval(timer)
          resolve(true)
        } else if (this.disposed || Date.now() - started >= timeoutMs) {
          clearInterval(timer)
          resolve(false)
        }
      }, 250)
    })
  }

  private clearHandshakeWatchdog(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
  }

  /** open 之后挂看门狗：超时还没 onOpened 就判失败并重连（否则会永远静默停在「未连接」） */
  private armHandshakeWatchdog(): void {
    this.clearHandshakeWatchdog()
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null
      if (this.disposed || this.connected) return
      this.diag('handshake-timeout', `握手超时：${Math.round(HANDSHAKE_TIMEOUT_MS / 1000)} 秒内没有收到环信「连接成功」回调`)
      logger.warn('IM 握手超时，判定本次连接失败并重连')
      try {
        this.conn?.close()
      } catch {
        /* SDK 内部状态异常时 close 可能抛错，忽略 */
      }
      this.scheduleReconnect(3000)
    }, HANDSHAKE_TIMEOUT_MS)
  }

  private setupWebIM() {
    const W: any = window as any
    isolateConnectionSockets()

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

    this.conn = new W.WebIM.connection({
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
    // 原型上的可变容器是共享的（_queues 漫游队列 / _msgHash 去重缓存）：
    // 不各给一份的话，两个账号会互相 splice 对方的队列、把对方的 msgId 当成自己的去重
    this.conn._queues = []
    this.conn._msgHash = {}
    // 兼容旧调用方（个别 SDK 辅助函数会读全局 conn）；每个监听器仍然用 this.conn 操作自己的连接
    W.WebIM.conn = this.conn

    this.conn.listen({
      onOpened: () => {
        if (this.disposed) return
        this.clearHandshakeWatchdog()
        this.connected = true
        this.reconnectAttempt = 0
        this.reconnectFailCount = 0
        this.lastFailureDiag = null
        this.clearPlatformDown()
        logger.success('IM 协议连接成功')
        this.diag('opened', '已连接')
        this.onStatusChange?.(true)
      },
      onClosed: () => {
        if (this.disposed) return
        this.clearHandshakeWatchdog()
        this.connected = false
        logger.warn('IM 协议连接关闭，准备重连')
        this.diag('closed', '连接被关闭，正在重连')
        this.onStatusChange?.(false)
        this.scheduleReconnect()
      },
      onTextMessage: (message: ImMessage) => {
        if (this.disposed) return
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
        if (this.disposed) return
        logger.warn('IM 协议错误', message)
        this.clearHandshakeWatchdog()
        // 任何错误都先标记断开，保证看门狗状态一致
        this.connected = false
        this.onStatusChange?.(false)
        const type = Number(message?.type)
        const detail = String(message?.msg || message?.data?.message || message?.data || '').slice(0, 120)
        this.diag('error', `环信报错（type=${Number.isFinite(type) ? type : '未知'}）${detail ? `：${detail}` : ''}`)
        if (type === 40) {
          // 身份验证失败：重新获取 token 并重连
          try {
            this.conn?.close()
          } catch {
            /* ignore */
          }
          logger.warn('IM 身份验证失败，重新获取 token 并重连...')
          this.scheduleReconnect(2000)
          return
        }
        // 旧实现只对 type 40 重连，其它错误一律放任不管——连接会永远停在「未连接」。
        // 现在所有错误都走退避重连（平台确认不可用时自动降为低频探测）。
        this.scheduleReconnect(5000)
      },
      onBlacklistUpdate: () => {},
    })
  }

  async connect(
    cookie: string,
    uid: number,
    getImPassword?: () => string | null | undefined,
    refreshImPassword?: () => Promise<string | null>,
  ): Promise<void> {
    this.cookie = cookie
    this.uid = uid
    if (getImPassword) this.getImPassword = getImPassword
    if (refreshImPassword) this.refreshImPassword = refreshImPassword
    try {
      await this.openWithFreshToken()
      this.startTokenRefresh()
    } catch (e: any) {
      this.reconnectFailCount++
      if (e?.retryAfterMs) {
        // IM 暂不可用（口令未拿到 / token 被拒）：不是本机/账号问题，降为低频重试并且不当成错误刷屏
        logger.warn(`IM 通道当前不可用：${e.message}；已降为每 ${Math.round(e.retryAfterMs / 60000)} 分钟探测一次`)
      } else {
        // 首次连接失败（Cookie 失效 / 网络抖动等）：记录日志并调度重连，不向调用方抛错
        logger.error(`IM 连接失败（hybrid/poll 模式由轮询兜底）: ${e.message}`)
      }
      this.scheduleReconnect(e?.retryAfterMs)
    }
  }

  /** 最近一次换到的环信 access_token（班级群扫描复用，避免同一账号反复换 token） */
  getAccessToken(): string {
    return this.accessToken
  }

  /** 重新拉取 IM token 并打开连接 */
  private async openWithFreshToken(): Promise<void> {
    if (this.disposed) return
    const token = await this.fetchToken()
    if (this.disposed) return
    // dispose 之后 conn 已被置空：不能再 open（否则抛 TypeError，且看门狗会一直重连）
    if (!this.conn) throw new Error('连接实例已释放')
    this.diag('token-ok', '已换取环信 token，正在建立长连接')
    this.conn.open({
      apiUrl: EASEMOB.API_URL,
      user: this.uid,
      accessToken: token,
      appKey: EASEMOB.APP_KEY,
    })
    // conn.open 是异步的：调用返回 ≠ 连上。挂看门狗，超时没 onOpened 就判失败重连。
    this.armHandshakeWatchdog()
  }

  /** 断线后按退避间隔重连，避免雪崩。
   *  连续失败超过阈值（如 token 接口被服务端下线）时降为低频重试（30 分钟一次），
   *  避免对已失效接口高频发送无效请求刷屏日志。
   *  @param platformDownMs 平台侧明确不可用时的固定重试间隔（如「系统维护中」→ 6 小时） */
  private scheduleReconnect(delayMs = 5000, platformDownMs?: number) {
    if (this.disposed || this.reconnectTimer) return
    this.reconnectFailCount++

    // 平台侧已确认未开放：无论从哪条路径进来（含环信握手失败触发的 onError）都统一低频探测，
    // 否则 onError 会用 2s 的默认参数绕过这里的判断，把死接口重新拉回高频重试。
    if (!platformDownMs && this.platformDown) platformDownMs = PLATFORM_DOWN_RETRY_MS

    if (platformDownMs && platformDownMs > 0) {
      // 平台侧未开放：不做指数退避，固定低频探测即可（避免日志与无效请求刷屏）
      this.reconnectAttempt++
      this.reconnectTimer = setTimeout(async () => {
        this.reconnectTimer = null
        if (this.disposed) return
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
      if (this.disposed) return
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
    if (this.disposed || this.refreshTimer) return
    this.refreshTimer = setInterval(async () => {
      if (this.disposed || !this.connected) return // 未连接时交给重连逻辑处理
      try {
        await this.fetchToken()
        logger.debug('IM token 已刷新')
      } catch (e: any) {
        logger.warn(`IM token 刷新失败: ${e.message}`)
      }
    }, this.tokenRefreshMs)
  }

  /** 重新拉一次 IM 口令（学习通每次下发可能不同）；拉不到返回 null，不抛错 */
  private async refreshPassword(): Promise<string | null> {
    if (!this.refreshImPassword) return null
    try {
      const fresh = (await this.refreshImPassword()) || null
      if (fresh) this.getImPassword = () => fresh
      return fresh
    } catch (e: any) {
      const message = String(e?.message || e || '')
      if (!isSessionInvalidError(message)) return null // 超时 / 断网：这次没拿到，下次再试
      // 学习通会话已死：不能吞成「这次没下发口令」——那样监听器会拿着死会话一直重试，
      // 永远好不了。抛出带标记的错误，让引擎用已存密码重新登录后再重连。
      this.diag('session-invalid', `学习通登录态已失效：${message}`)
      const err: any = new Error(`学习通登录态已失效：${message}`)
      err.sessionInvalid = true
      err.retryAfterMs = TOKEN_REJECTED_RETRY_MS
      throw err
    }
  }

  /** 用给定口令换一次 token（成功才更新缓存的 access_token） */
  private async exchangeToken(imPassword: string): Promise<string> {
    const { accessToken } = await fetchEasemobToken(this.uid, imPassword, undefined, (d) => {
      // 只记形状类别、长度与口令来源：口令原文、密文、token 一律不进日志
      const source = d.source === 'des' ? 'DES 解密' : '原文口令'
      this.diag(
        'password-format',
        `IM 口令格式：${d.format.category}，长度 ${d.format.length} 字符，口令来源：${source}`,
      )
    })
    this.accessToken = accessToken
    return accessToken
  }

  /**
   * 仅拉取 token，不触发 conn.open。
   *
   * 2026-12-06 起不再请求 /webim/me（该域名已下线）：改为用登录时从
   * userLogin4Uname.do 拿到的 DES 加密口令，向环信 token 接口直连换取
   * access_token（见 providers/im-token.ts）。口令拿不到时抛带 retryAfterMs
   * 的错误，走 6 小时低频探测（重登后口令会重新拉取，重试时自动恢复）。
   *
   * 2026-12-10：被拒时先重新拉一次口令再试——学习通每次 userLogin4Uname.do 下发的
   * 口令可能不同（多账号 / 多次启动会互相顶掉旧口令），旧口令换 token 必然 400。
   */
  private async fetchToken(): Promise<string> {
    let imPassword = this.getImPassword?.() || (await this.refreshPassword())
    if (!imPassword) {
      this.platformDown = true
      if (this.platformDownSince === null) this.platformDownSince = Date.now()
      this.diag('no-password', '学习通没有下发 IM 口令（重新登录一次账号即可恢复）')
      const err: any = new Error('未拿到 IM 加密口令（需登录后从 userLogin4Uname.do 拉取），IM 暂不可用')
      err.retryAfterMs = PLATFORM_DOWN_RETRY_MS
      throw err
    }
    try {
      return await this.exchangeToken(imPassword)
    } catch (e: any) {
      if (!e?.message?.includes('被拒')) {
        this.diag('token-error', `换取环信 token 失败：${e?.message || '未知错误'}`)
        throw e
      }
      // 口令可能已被轮换：重新拉一次再试一次，还是被拒才判这个账号的 IM 不可用
      const fresh = await this.refreshPassword()
      if (fresh && fresh !== imPassword) {
        try {
          return await this.exchangeToken(fresh)
        } catch (e2: any) {
          e = e2
          if (!e?.message?.includes('被拒')) {
            this.diag('token-error', `换取环信 token 失败：${e?.message || '未知错误'}`)
            throw e
          }
        }
      }
      this.platformDown = true
      if (this.platformDownSince === null) this.platformDownSince = Date.now()
      this.diag('token-rejected', `环信拒绝了这个账号的 token：${e.message}`)
      const err: any = new Error(e.message)
      err.retryAfterMs = TOKEN_REJECTED_RETRY_MS
      throw err
    }
  }

  dispose() {
    // 先置标记：SDK 的 onClosed / onError 是异步回调，dispose 之后仍会打进来，
    // 不挡住的话它们会对已释放的连接继续 scheduleReconnect（无限重连、token 反复换）
    this.disposed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.clearHandshakeWatchdog()
    this.reconnectTimer = null
    this.refreshTimer = null
    try {
      this.conn?.close()
    } catch {
      /* SDK 内部状态异常时 close 可能抛错，忽略 */
    }
    this.conn = null
    this.connected = false
    this.accessToken = ''
  }
}
