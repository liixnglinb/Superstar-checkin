import * as http from 'http'
import * as crypto from 'crypto'
import * as fs from 'fs'
import YAML from 'yaml'
import axios from 'axios'
import { logger } from '../utils/logger'
import { getProxyConfig, getProxy, setProxy } from '../providers/runtime-config'
import { encryptPassword, isEncrypted } from '../utils/crypto'
import { getConsolePage, ConsoleStatus } from './console-ui'
import { writeFileAtomic } from '../utils/fs'
import { PendingQrStore, maskEnc } from './mobile-qr'
import { ShareQrStore } from './share-qr'
import { listPendingQr } from '../providers/sign-state'
import { listCommonLocations, addCommonLocation, deleteCommonLocation } from '../providers/common-locations'
import type { QrPayload } from '../utils/qr-decoder'
import type { CheckinResult, AccountMetaData } from '../types'
import { BadRequestError, boolFlag, intInRange, proxyUrl, requiredText, textField, timeOfDay } from '../utils/validate'
import { isSuccessfulMessage, isSuccessfulRecord } from '../utils/checkin-result'

/** 上传图片读取失败（带 HTTP 状态）：413 超限 / 415 非图片 */
class ImageUploadError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface DingTalkMessage {
  msgtype: string
  text?: { content: string }
  richText?: { richText: Array<{ pictureDownloadCode?: string; text?: string }> }
  pictureDownloadCode?: string
  senderStaffId?: string
  conversationId?: string
  chatbotCorpId?: string
  msgId?: string
}

type ImageHandler = (imageBuffer: Buffer) => Promise<string | void>

/** 控制台首页数据提供者（每次请求时实时获取） */
export type StatusProvider = () => Record<string, any>

/** 抹掉代理地址里的凭据（http://user:pass@host:port → http://***@host:port） */
function maskProxyUrl(p: string): string {
  if (!p) return ''
  try {
    const u = new URL(p)
    if (u.username || u.password) {
      u.username = u.username ? '***' : ''
      u.password = ''
    }
    return u.toString()
  } catch {
    return p.replace(/\/\/[^@/]+@/, '//***@')
  }
}

/** config.yaml 的唯一路径来源（进程内不变，CONFIG_FILE 启动时注入） */
const CONFIG_FILE_PATH = process.env.CONFIG_FILE || 'config.yaml'

/**
 * 读 config.yaml 为对象：此前 12 处路由各自 `fs.existsSync ? YAML.parse || {} : {}`，
 * 行为漂移风险集中到这里——文件不存在/空文件/解析为 null 一律得到空对象。
 */
function readConfigDoc(): Record<string, any> {
  if (!fs.existsSync(CONFIG_FILE_PATH)) return {}
  return YAML.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf-8')) || {}
}

export interface DingTalkServerOptions {
  /** 企业内部应用的 AppKey（用于获取 access_token 与图片下载） */
  appKey?: string
  /** 上传接口鉴权 token；不填则上传接口不鉴权（不推荐） */
  token?: string
  /** 允许跨域的来源（可选） */
  allowedOrigin?: string
  /** 控制台首页状态数据提供者（可选） */
  statusProvider?: StatusProvider
  /** 全量签到历史（导出 CSV 用） */
  historyProvider?: () => any[]
  /** 清空签到历史 */
  clearHistory?: () => string
  /** 发送测试通知 */
  sendTestNotify?: () => Promise<void>
  /**
   * 运行设置保存后即时应用通知类设置（桌面开关 / 免打扰 / 收到签到响铃），
   * 由宿主更新内存配置与通知器；其余设置（轮询间隔等）仍需重启（见 RESTART_HINT）。
   */
  applyNotifySettings?: (s: { desktop: boolean; quiet: { enabled: boolean; start: string; end: string }; ringOnNewSignin: boolean }) => void
  /** 重新拉取课程列表并重建轮询监听 */
  refreshCourses?: () => Promise<{ ok: boolean; count: number; message: string }>
  /**
   * 监听总开关（控制台「开启监听 / 停止监听」按钮）。
   * 这是原 IM 通道的替代物：IM 被学习通关掉后，用户需要一个随时能停、
   * 一眼能看懂的开关，而不是只能靠关掉整个软件来停止轮询。
   */
  setListening?: (on: boolean) => { ok: boolean; listening: boolean; listeningCount: number }
  /** 切换单门课程的监听开关，返回切换后的状态 */
  toggleCourse?: (courseId: string, on: boolean) => { ok: boolean; listening: boolean; listeningCount: number; message?: string }
  /** 恢复所有课程的监听（清除手动关闭） */
  resetCourses?: () => { ok: boolean; listeningCount: number }
  /**
   * 批量设置监听课程（控制台「保存监听设置」）。
   * 传入要监听的 courseId 列表；由宿主决定如何落到运行时状态，返回生效后的门数。
   */
  applyWatchCourses?: (ids: string[]) => { ok: boolean; listeningCount: number }
  /** 读取课表（含节次定义、可填课程、完整度状态） */
  getTimetablePayload?: () => any
  /** 依据签到观测时间生成课表填充建议（用于「自动填充」按钮） */
  suggestTimetable?: (draft?: any) => any
  /** 保存课表；未填满时返回 ok=false 与提示（不落盘） */
  saveTimetable?: (table: any) => { ok: boolean; message: string; status?: any }
  /** 免责声明：读取接受状态（含当前声明版本） */
  getConsent?: () => { accepted: boolean; acceptedAt?: string; version?: number; currentVersion: number }
  /** 免责声明：记录用户已接受（带时间与服务端持久化，便于事后举证） */
  acceptDisclaimer?: () => { accepted: boolean; acceptedAt: string; version: number }
  /** 「签到前确认」倒计时里用户点了取消链接：把 aid 交回给主流程的取消集合 */
  cancelCheckin?: (aid: string) => void
  /**
   * 立即扫描一次全部课程（忽略课表时段与监听开关）。
   * 手机端在教室外拿到二维码、或想立刻确认有没有新签到时用 ——
   * 课表驱动扫描上线后，非上课时段不再自动扫描，必须有这个手动入口兜底。
   */
  scanNow?: () => Promise<{ ok: boolean; scanned: number; found: number; message: string }>
  /** 日志文件路径（软件内日志查看页用） */
  getLogFile?: () => string
  /** 主账号 Cookie（网络诊断用） */
  getPrimaryCookie?: () => string
  /**
   * 手机端二维码「先识别、后确认」流程（feat/mobile-qr-multi-account）。
   *
   * listAccounts：返回账号摘要（用户名/姓名/学校/是否主账号/Cookie 状态）。
   *   绝不含密码与 Cookie；手机上传页据此渲染「本次用哪个账号签」。
   * addAccount：手机端新增他人账号——登录验证 + 落盘 + 运行时热生效，由宿主实现，
   *   成功后无需重启；失败返回 ok=false 与原因（密码错误等），密码不回显、不记日志。
   * decodeQr：只解码不签到（图片 → { aid, enc }），宿主接 decodeQrFromBuffer。
   * signQrForAccounts：凭 aid/enc 给指定账号签到（空列表 = 全部账号），宿主接
   *   CheckinHandler.handleQrForAccounts。
   */
  listAccounts?: () => AccountSummary[]
  addAccount?: (username: string, password: string) => Promise<{ ok: boolean; message: string; account?: AccountSummary }>
  decodeQr?: (buffer: Buffer) => Promise<QrPayload | null>
  signQrForAccounts?: (aid: string, enc: string, usernames: string[]) => Promise<CheckinResult[]>
  /**
   * 「分享给同学」（feat/share-qr）的注入依赖。
   *
   * shareBaseUrl：分享链接的基址，宿主传 getMobileBaseUrl(config)——
   *   优先 config.dingtalk.publicUrl，否则局域网 IP，未配 host 时回 127.0.0.1；
   *   未传时退回 http://127.0.0.1:端口（同学打不开，分享面板会如实提示）。
   * loginForShare / getUserInfoForShare / qrCheckinForShare：同学签到用的
   *   一次性登录与签到，宿主接 core/login 的 login/getUserInfo 与
   *   CheckinEngine.qrCheckin；未注入时 POST /share/:token/sign 回 503。
   *   同学密码只进这一次请求：内存登录一次、用完即丢，不写 config、不进
   *   accountManager、不落盘；任何日志、错误信息、返回值里都不出现密码。
   */
  shareBaseUrl?: string
  loginForShare?: (username: string, password: string) => Promise<{ cookie: string; uid: number; fid: number }>
  getUserInfoForShare?: (cookie: string) => Promise<{ name: string; schoolname: string }>
  qrCheckinForShare?: (meta: AccountMetaData, aid: string, enc: string) => Promise<string>
}

/** 账号摘要：手机端展示用。密码与 Cookie 永远不经过这个结构。 */
export interface AccountSummary {
  username: string
  name: string
  schoolname: string
  /** 是否主账号（数组首位，负责课程轮询） */
  primary: boolean
  /** Cookie 状态：valid / invalid / unknown（未校验过） */
  cookieState: string
}

/**
 * 钉钉机器人消息回调服务器
 * 接收群内消息（文字、图片），用于二维码签到流程
 *
 * 优化点：
 * - 真正实现了「钉钉群内发图 → 通过钉钉 API 下载图片 → OCR → 签到」链路；
 * - 为 /upload/image 增加了可选 token 鉴权，防止外人任意上传；
 * - 上传页面自动携带 token。
 */
/**
 * 需要完全退出软件才生效的提示。
 * 界面上的 location.reload() 只刷新页面，不会重启内置的签到服务，
 * 所以措辞必须把「刷新页面」和「退出重开」区分开，否则用户以为已经生效。
 */
const RESTART_HINT = '需完全退出软件后重新打开才生效（关闭窗口不会退出，请在系统托盘右键选择「退出」）'

export class DingTalkServer {
  private server: http.Server | null = null
  private imageHandler: ImageHandler | null = null
  private rateBuckets = new Map<string, { count: number; resetAt: number }>()
  private appSecret: string
  private appKey?: string
  private token?: string
  private allowedOrigin?: string
  private statusProvider?: StatusProvider
  private historyProvider?: () => any[]
  private clearHistory?: () => string
  private sendTestNotify?: () => Promise<void>
  private applyNotifySettings?: (s: { desktop: boolean; quiet: { enabled: boolean; start: string; end: string }; ringOnNewSignin: boolean }) => void
  private refreshCourses?: () => Promise<{ ok: boolean; count: number; message: string }>
  private setListening?: (on: boolean) => { ok: boolean; listening: boolean; listeningCount: number }
  private toggleCourse?: (courseId: string, on: boolean) => { ok: boolean; listening: boolean; listeningCount: number; message?: string }
  private resetCourses?: () => { ok: boolean; listeningCount: number }
  private applyWatchCourses?: (ids: string[]) => { ok: boolean; listeningCount: number }
  private getTimetablePayload?: () => any
  private suggestTimetable?: (draft?: any) => any
  private saveTimetable?: (table: any) => { ok: boolean; message: string; status?: any }
  private getConsent?: () => { accepted: boolean; acceptedAt?: string; version?: number; currentVersion: number }
  private acceptDisclaimer?: () => { accepted: boolean; acceptedAt: string; version: number }
  private cancelCheckin?: (aid: string) => void
  private scanNow?: () => Promise<{ ok: boolean; scanned: number; found: number; message: string }>
  private getLogFile?: () => string
  private getPrimaryCookie?: () => string
  private listAccounts?: () => AccountSummary[]
  private addAccount?: (username: string, password: string) => Promise<{ ok: boolean; message: string; account?: AccountSummary }>
  private decodeQr?: (buffer: Buffer) => Promise<QrPayload | null>
  private signQrForAccounts?: (aid: string, enc: string, usernames: string[]) => Promise<CheckinResult[]>
  private shareBaseUrl?: string
  private loginForShare?: (username: string, password: string) => Promise<{ cookie: string; uid: number; fid: number }>
  private getUserInfoForShare?: (cookie: string) => Promise<{ name: string; schoolname: string }>
  private qrCheckinForShare?: (meta: AccountMetaData, aid: string, enc: string) => Promise<string>
  /** 手机端二维码待确认暂存（aid/enc 只放内存，见 mobile-qr.ts） */
  private pendingQr = new PendingQrStore()
  /** 「分享给同学」暂存（aid/enc 的引用只放内存，见 share-qr.ts） */
  private shareQr = new ShareQrStore()

  constructor(
    private port: number,
    appSecret: string,
    options: DingTalkServerOptions = {},
  ) {
    this.appSecret = appSecret
    this.appKey = options.appKey
    this.token = options.token
    this.allowedOrigin = options.allowedOrigin
    this.statusProvider = options.statusProvider
    this.historyProvider = options.historyProvider
    this.clearHistory = options.clearHistory
    this.sendTestNotify = options.sendTestNotify
    this.applyNotifySettings = options.applyNotifySettings
    this.refreshCourses = options.refreshCourses
    this.setListening = options.setListening
    this.toggleCourse = options.toggleCourse
    this.resetCourses = options.resetCourses
    this.applyWatchCourses = options.applyWatchCourses
    this.getTimetablePayload = options.getTimetablePayload
    this.suggestTimetable = options.suggestTimetable
    this.saveTimetable = options.saveTimetable
    this.getConsent = options.getConsent
    this.acceptDisclaimer = options.acceptDisclaimer
    this.cancelCheckin = options.cancelCheckin
    this.scanNow = options.scanNow
    this.getLogFile = options.getLogFile
    this.getPrimaryCookie = options.getPrimaryCookie
    this.listAccounts = options.listAccounts
    this.addAccount = options.addAccount
    this.decodeQr = options.decodeQr
    this.signQrForAccounts = options.signQrForAccounts
    this.shareBaseUrl = options.shareBaseUrl
    this.loginForShare = options.loginForShare
    this.getUserInfoForShare = options.getUserInfoForShare
    this.qrCheckinForShare = options.qrCheckinForShare
  }

  /**
   * 注册图片消息处理器（收到图片 → OCR → 签到）
   */
  onImage(handler: ImageHandler) {
    this.imageHandler = handler
  }

  private clientKey(req: http.IncomingMessage): string {
    return req.socket.remoteAddress || 'unknown'
  }

  private allowRequest(req: http.IncomingMessage, limit: number, windowMs: number): boolean {
    const key = `${this.clientKey(req)}:${req.url?.split('?')[0] || ''}`
    const now = Date.now()
    if (this.rateBuckets.size > 1000) {
      for (const [bucketKey, bucket] of this.rateBuckets) {
        if (bucket.resetAt <= now) this.rateBuckets.delete(bucketKey)
      }
    }
    const bucket = this.rateBuckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      this.rateBuckets.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }
    bucket.count++
    return bucket.count <= limit
  }

  private extractToken(req: http.IncomingMessage): string {
    const header = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '')
    if (header) return header
    const custom = String(req.headers['x-web-token'] || '')
    if (custom) return custom
    try {
      return new URL(req.url || '/', `http://localhost:${this.port}`).searchParams.get('token') || ''
    } catch {
      return ''
    }
  }

  private authorize(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const path = (req.url || '').split('?')[0]
    const protectedPath =
      path.startsWith('/api/') ||
      path === '/' ||
      path === '/console' ||
      path === '/upload' ||
      path.startsWith('/upload/image') ||
      path.startsWith('/dingtalk/callback')
    if (!protectedPath) return true

    const provided = this.extractToken(req)
    const expected = this.token || ''
    const ok = !!expected && !!provided &&
      provided.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
    if (ok) return true

    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, error: '未授权，请在 URL 或 Authorization 头中提供控制台 token' }))
    return false
  }

  /**
   * 启动 HTTP 服务器
   */
  start() {
    this.server = http.createServer(async (req, res) => {
      this.applyCors(res)

      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      // 页面/接口全部同源自用：CSP 主要防 XSS 后外联或加载远程脚本（页面只有内联脚本与样式，
      // 因此 script/style 允许 unsafe-inline；渲染进程本身有 sandbox+contextIsolation 兜底）
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'")

      // CORS 预检请求：浏览器在跨域 POST 前会先发 OPTIONS，必须直接返回
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }

      // 所有数据和状态修改接口必须带 token；控制台页面本身不包含业务数据。
      if (!this.authorize(req, res)) return

      const routePath = (req.url || '').split('?')[0]

      // 图标静态资源（软件界面 logo 用）
      if (req.method === 'GET' && (routePath === '/assets/app-icon.png' || routePath === '/icon.png' || routePath === '/favicon.ico')) {
        try {
          const iconPath = require('path').join(__dirname, '..', '..', 'assets', 'app-icon.png')
          if (fs.existsSync(iconPath)) {
            const data = fs.readFileSync(iconPath)
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' })
            res.end(data)
          } else {
            res.writeHead(404); res.end()
          }
        } catch (e) { res.writeHead(500); res.end() }
        return
      }

      // PWA 清单：手机浏览器据此提供「添加到主屏幕」，以独立 App 形态打开
      if (req.method === 'GET' && routePath === '/manifest.webmanifest') {
        res.writeHead(200, {
          'Content-Type': 'application/manifest+json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        })
        res.end(JSON.stringify({
          name: '学习通自动签到',
          short_name: '学习通签到',
          description: '学习通（超星）自动签到助手 · 手机控制台',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#F3F5F6',
          theme_color: '#355B7D',
          lang: 'zh-CN',
          icons: [
            { src: '/assets/app-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/assets/app-icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/assets/app-icon.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        }))
        return
      }

      // 192×192 图标（PWA 安装所需的小尺寸）
      if (req.method === 'GET' && routePath === '/assets/app-icon-192.png') {
        try {
          const p192 = require('path').join(__dirname, '..', '..', 'assets', 'app-icon-192.png')
          const fallback = require('path').join(__dirname, '..', '..', 'assets', 'app-icon.png')
          const target = fs.existsSync(p192) ? p192 : fallback
          if (fs.existsSync(target)) {
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' })
            res.end(fs.readFileSync(target))
          } else {
            res.writeHead(404); res.end()
          }
        } catch (e) { res.writeHead(500); res.end() }
        return
      }

      // Service Worker：让控制台可安装、并在断网时回退到缓存壳
      // 注意：/api/* 一律直连不缓存——控制台数据必须实时，缓存会导致看到过期状态
      if (req.method === 'GET' && routePath === '/sw.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Service-Worker-Allowed': '/',
        })
        res.end([
          "const CACHE = 'checkin-console-v2'",
          "const PRECACHE = ['/', '/assets/app-icon.png', '/assets/app-icon-192.png', '/manifest.webmanifest']",
          "self.addEventListener('install', (e) => {",
          "  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).catch(() => {}).then(() => self.skipWaiting()))",
          "})",
          "self.addEventListener('activate', (e) => {",
          "  e.waitUntil(caches.keys()",
          "    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))",
          "    .then(() => self.clients.claim()))",
          "})",
          "self.addEventListener('fetch', (e) => {",
          "  const req = e.request",
          "  if (req.method !== 'GET') return",
          "  const url = new URL(req.url)",
          "  if (url.origin !== self.location.origin) return",
          "  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return",
          "  e.respondWith(fetch(req).catch(() => caches.match(req).then((r) => r || caches.match('/'))))",
          "})",
        ].join('\n'))
        return
      }

    // 健康检查
      if (req.method === 'GET' && routePath === '/health') {        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }))
        return
      }


      // 状态 API（控制台数据）
      if (req.method === 'GET' && routePath === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(this.enrichStatus(this.getStatus())))
        return
      }

      // 账号保存/添加（首次运行引导；已存在同账号则更新密码，否则追加 → 支持多账号）
      if (req.method === 'POST' && routePath === '/api/config') {
        try {
          const body = await this.parseJsonBody(req)
          // 长度上限：超长的「账号/密码」会原样写进 config.yaml（实测 5000 字符可写入，
          // 配置文件膨胀到 8KB 且后续每次读写都带着它），控制字符/换行会破坏 YAML 结构。
          const username = requiredText(body.username, '账号', 64)
          // 密码不 trim 首尾空格（可能是真实密码的一部分），只去控制字符并限长
          const password = requiredText(body.password, '密码', 128, { trim: false })
          const existing = readConfigDoc()
          const accounts = Array.isArray(existing.accounts) ? existing.accounts : []
          const idx = accounts.findIndex((a: any) => String(a.username) === username)
          // 密码加密存储（DPAPI，绑定当前 Windows 用户；加密失败降级明文并告警）
          const encPwd = encryptPassword(password) || password
          let action = '新增'
          if (idx >= 0) {
            accounts[idx] = { ...accounts[idx], username, password: encPwd }
            action = '更新'
          } else {
            accounts.push({ username, password: encPwd })
          }
          existing.accounts = accounts
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          logger.info(`账号已${action}到 ${CONFIG_FILE_PATH}（用户名: ${username}），当前共 ${accounts.length} 个账号，${RESTART_HINT}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: `账号已${action}（当前 ${accounts.length} 个），${RESTART_HINT}` }))
        } catch (e: any) {
          this.fail(res, e, '保存账号失败: ')
        }
        return
      }

      // 删除账号
      if (req.method === 'POST' && routePath === '/api/accounts/remove') {
        try {
          const body = await this.parseJsonBody(req)
          const username = requiredText(body.username, '账号', 64)
          const existing = readConfigDoc()
          const before = Array.isArray(existing.accounts) ? existing.accounts.length : 0
          existing.accounts = (Array.isArray(existing.accounts) ? existing.accounts : [])
            .filter((a: any) => String(a.username) !== username)
          if (existing.accounts.length === before) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '未找到该账号' }))
            return
          }
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          logger.info(`账号已删除: ${username}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: '账号已删除，' + RESTART_HINT }))
        } catch (e: any) {
          this.fail(res, e, '删除账号失败: ')
        }
        return
      }

      // 设为主账号（移到数组首位 = 课程轮询监听使用该账号）
      if (req.method === 'POST' && routePath === '/api/accounts/primary') {
        try {
          const body = await this.parseJsonBody(req)
          const username = requiredText(body.username, '账号', 64)
          const existing = readConfigDoc()
          const accounts = Array.isArray(existing.accounts) ? existing.accounts : []
          const idx = accounts.findIndex((a: any) => String(a.username) === username)
          if (idx < 0) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '未找到该账号' }))
            return
          }
          const [acc] = accounts.splice(idx, 1)
          accounts.unshift(acc)
          existing.accounts = accounts
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          logger.info(`主账号已切换为: ${username}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: `已将 ${username} 设为主账号，${RESTART_HINT}` }))
        } catch (e: any) {
          this.fail(res, e, '切换主账号失败: ')
        }
        return
      }

      // 账号列表（手机端用）：只含展示字段，密码与 Cookie 绝不下发；别名优先于真实姓名显示
      if (req.method === 'GET' && routePath === '/api/accounts') {
        try {
          if (!this.listAccounts) throw new Error('账号列表未接入')
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, accounts: this.withAlias(this.listAccounts()) }))
        } catch (e: any) {
          this.fail(res, e, '获取账号列表失败: ')
        }
        return
      }

      // 新增账号（手机端帮别人登录）：登录验证 + 落盘 + 运行时热生效，无需重启。
      // 密码只进这一条请求：不记日志、不回显；5 次/分钟限流防撞库（token 鉴权之外的第二道）。
      if (req.method === 'POST' && routePath === '/api/accounts/add') {
        if (!this.allowRequest(req, 5, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '添加过于频繁，请稍后再试' }))
          return
        }
        try {
          if (!this.addAccount) throw new Error('添加账号未接入')
          const body = await this.parseJsonBody(req)
          const username = requiredText(body.username, '账号', 64)
          const password = requiredText(body.password, '密码', 128, { trim: false })
          const r = await this.addAccount(username, password)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(r))
        } catch (e: any) {
          this.fail(res, e, '添加账号失败: ')
        }
        return
      }

      // 账号别名（个性配置）：只改展示用的 alias，不碰密码与 Cookie；空字符串 = 清除别名。
      // 与删除/设为主账号同款写法：直接读写 config.yaml（见该处注释的既有限制）。
      if (req.method === 'POST' && routePath === '/api/accounts/alias') {
        try {
          const body = await this.parseJsonBody(req)
          const username = requiredText(body.username, '账号', 64)
          const alias = String(body.alias ?? '').trim()
          if (alias.length > 32) throw new BadRequestError('别名不能超过 32 个字符')
          const existing = readConfigDoc()
          const accounts = Array.isArray(existing.accounts) ? existing.accounts : []
          const acc = accounts.find((a: any) => String(a.username) === username)
          if (!acc) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '未找到该账号' }))
            return
          }
          if (alias) acc.alias = alias
          else delete acc.alias
          existing.accounts = accounts
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          logger.info(`账号别名已保存: ${username} → ${alias || '（已清除）'}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: alias ? `别名已保存为「${alias}」` : '别名已清除', alias }))
        } catch (e: any) {
          this.fail(res, e, '保存别名失败: ')
        }
        return
      }

      // 常用位置：对标 Misaka「常用信息配置 → 常用位置」，存 dataDir/common-locations.json。
      // 全部走 token 鉴权（authorize 在路由分发前已统一拦截 /api/*）。
      if (routePath === '/api/locations') {
        try {
          if (req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, locations: listCommonLocations(this.getDataDir()) }))
            return
          }
          if (req.method === 'POST') {
            const body = await this.parseJsonBody(req)
            const r = addCommonLocation(this.getDataDir(), {
              name: body.name,
              lat: body.lat,
              lon: body.lon,
              address: body.address,
            })
            if (!r.ok) {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: r.message }))
              return
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, message: '常用位置已保存', location: r.location }))
            return
          }
          if (req.method === 'DELETE') {
            const id = new URL(req.url || '/', `http://localhost:${this.port}`).searchParams.get('id') || ''
            if (!id) {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '缺少位置 id' }))
              return
            }
            if (!deleteCommonLocation(this.getDataDir(), id)) {
              res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '未找到该常用位置' }))
              return
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, message: '常用位置已删除' }))
            return
          }
        } catch (e: any) {
          this.fail(res, e, '常用位置操作失败: ')
        }
        return
      }

      // 二维码识别（手机端两步流程第 1 步）：只解码、不签到。
      // 成功返回一次性 qrToken（10 分钟有效）+ 活动编号 aid；enc 完整值留在服务端内存，
      // 前端只拿到掩码 encPreview，确认签到时凭 qrToken 取回。
      if (req.method === 'POST' && routePath === '/api/qr/decode') {
        if (!this.allowRequest(req, 10, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '识别过于频繁，请稍后再试' }))
          return
        }
        try {
          if (!this.decodeQr) throw new Error('二维码识别未接入')
          const buffer = await this.readUploadImage(req)
          const payload = await this.decodeQr(buffer)
          if (!payload) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '未能识别二维码，请发送原图（不要截图压缩或转发压缩后的图）' }))
            return
          }
          const qrToken = this.pendingQr.create(payload.aid || '', payload.enc)
          logger.info(`手机端二维码已识别: aid=${payload.aid || '（无活动编号）'}，待确认签到`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            qrToken,
            aid: payload.aid || '',
            encPreview: maskEnc(payload.enc),
            message: payload.aid ? '已识别二维码，请确认签到账号' : '已识别二维码（不含活动编号），提交后可能失败，可先试一次',
          }))
        } catch (e: any) {
          if (e instanceof ImageUploadError) {
            res.writeHead(e.status, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: e.message }))
            return
          }
          this.fail(res, e, '识别二维码失败: ')
        }
        return
      }

      // 二维码确认签到（手机端两步流程第 2 步）：凭 qrToken + 选中的账号提交。
      // 全部选中账号成功后凭证失效；有失败时保留凭证，可换账号重试或点重试（10 分钟内有效）。
      if (req.method === 'POST' && routePath === '/api/qr/sign') {
        if (!this.allowRequest(req, 10, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '提交过于频繁，请稍后再试' }))
          return
        }
        try {
          if (!this.signQrForAccounts) throw new Error('二维码签到未接入')
          const body = await this.parseJsonBody(req)
          const qrToken = requiredText(body.qrToken, '二维码凭证', 64)
          const usernames = Array.isArray(body.usernames)
            ? body.usernames.map((u: any) => String(u)).filter(Boolean).slice(0, 50)
            : []
          const pending = this.pendingQr.peek(qrToken)
          if (!pending) {
            res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, expired: true, message: '二维码凭证已过期（10 分钟），请重新拍照/上传' }))
            return
          }
          const results = await this.signQrForAccounts(pending.aid, pending.enc, usernames)
          const allSuccess = results.length > 0 && results.every(r => r.success)
          if (allSuccess) this.pendingQr.remove(qrToken)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: allSuccess,
            allSuccess,
            results: results.map(r => ({ account: r.account, accountName: r.accountName, success: r.success, message: r.message })),
            message: results.length
              ? results.map(r => `${r.accountName}: ${r.success ? '✅' : '❌'} ${r.message}`).join('\n')
              : '没有可用账号，未能提交签到',
          }))
        } catch (e: any) {
          this.fail(res, e, '二维码签到失败: ')
        }
        return
      }

      // 待处理二维码活动（分享面板与 Today Hero 用）：只含 aid 与课程名，不含 enc。
      // 活动来自 IM 检测（processCheckin 里 type==='qr' 时 setPendingQr），TTL 30 分钟。
      if (req.method === 'GET' && routePath === '/api/qr/pending') {
        try {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, pending: listPendingQr() }))
        } catch (e: any) {
          this.fail(res, e, '获取待处理二维码失败: ')
        }
        return
      }

      // 创建分享（feat/share-qr）：链接分享的是这次活动（aid + enc 的引用），
      // 绝不是分享者的账号凭据或会话。入参二选一：
      //   1. JSON { qrToken }：复用已解码的凭证（手机 /upload 页、App 扫码弹层）；
      //   2. 直接上传一张二维码图片（raw body，桌面控制台拖拽流程没有 qrToken 暂存，
      //      服务端当场解码，不替分享者签到）。
      // 出参 { ok, shareToken, shareUrl, expiresAt, courseName, lanReachable }。
      // shareUrl = getMobileBaseUrl + /share/{shareToken}，不带 web.token、不带 enc、不带 aid。
      if (req.method === 'POST' && routePath === '/api/share/create') {
        if (!this.allowRequest(req, 5, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '创建分享过于频繁，请稍后再试' }))
          return
        }
        try {
          if (!this.decodeQr) throw new Error('二维码识别未接入')
          const contentType = String(req.headers['content-type'] || '')
          let aid = ''
          let enc = ''
          if (contentType.includes('application/json')) {
            const body = await this.parseJsonBody(req)
            const qrToken = requiredText(body.qrToken, '二维码凭证', 64)
            const pending = this.pendingQr.peek(qrToken)
            if (!pending) {
              res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, expired: true, message: '二维码凭证已过期（10 分钟），请重新拍照/上传' }))
              return
            }
            aid = pending.aid
            enc = pending.enc
          } else {
            const buffer = await this.readUploadImage(req)
            const payload = await this.decodeQr(buffer)
            if (!payload) {
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '未能识别二维码，请发送原图（不要截图压缩或转发压缩后的图）' }))
              return
            }
            aid = payload.aid || ''
            enc = payload.enc
          }
          if (!aid || !enc) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '二维码里没有签到活动信息，无法创建分享' }))
            return
          }
          const courseName = this.pendingCourseName(aid)
          const shareToken = this.shareQr.create(aid, enc, courseName)
          const share = this.shareQr.peek(shareToken)!
          logger.info(`已创建二维码分享: ${courseName}（aid=${aid}），10 分钟有效`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            shareToken,
            shareUrl: this.shareUrlFor(shareToken),
            expiresAt: share.expiresAt,
            courseName,
            lanReachable: this.shareLanReachable(),
          }))
        } catch (e: any) {
          if (e instanceof ImageUploadError) {
            res.writeHead(e.status, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: e.message }))
            return
          }
          this.fail(res, e, '创建分享失败: ')
        }
        return
      }

      // 列出当前有效分享（控制台展示与撤销用）：shareToken 前 8 位展示用；
      // 完整 shareToken 也一并返回——控制台持有者就是分享者本人，撤销需要它；
      // 响应里绝不能含 enc。
      if (req.method === 'GET' && routePath === '/api/share') {
        try {
          const shares = this.shareQr.list().map(s => ({
            shareToken: s.token,
            tokenPreview: s.token.slice(0, 8),
            shareUrl: this.shareUrlFor(s.token),
            courseName: s.courseName,
            expiresAt: s.expiresAt,
            remainingMs: Math.max(0, s.expiresAt - Date.now()),
          }))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, shares, lanReachable: this.shareLanReachable() }))
        } catch (e: any) {
          this.fail(res, e, '获取分享列表失败: ')
        }
        return
      }

      // 撤销指定分享（控制台分享面板用）
      if (req.method === 'POST' && routePath.startsWith('/api/share/') && routePath.endsWith('/revoke')) {
        try {
          const token = routePath.slice('/api/share/'.length, -'/revoke'.length)
          if (!token || !this.shareQr.revoke(token)) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '分享不存在或已过期' }))
            return
          }
          logger.info(`已撤销二维码分享: ${token.slice(0, 8)}…`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: '分享已撤销，链接立即失效' }))
        } catch (e: any) {
          this.fail(res, e, '撤销分享失败: ')
        }
        return
      }

      // 运行设置（轮询间隔 / 桌面通知 / 免打扰时段 → 写 config.yaml → 重启生效）
      if (req.method === 'POST' && routePath === '/api/settings') {
        try {
          const body = await this.parseJsonBody(req)
          const existing = readConfigDoc()
          // 界面上每个字段都填了值就必须被采纳或明确报错；旧写法是「越界静默丢弃 + 回 ok:true」，
          // 实测 pollInterval 填 0/-1/abc 都提示保存成功，实际存的还是旧值。
          const pollSec = intInRange(body.pollInterval, '轮询间隔（秒）', 10, 600)
          if (pollSec !== null) {
            existing.listener = { ...(existing.listener || {}), pollInterval: pollSec * 1000 }
          }
          if (body.desktop !== undefined) {
            existing.notify = { ...(existing.notify || {}), desktop: boolFlag(body.desktop, "桌面通知") }
          }
          // 收到签到响铃：发现新签到任务时多发一条桌面通知（系统提示音即响铃），默认关闭
          if (body.ringOnNewSignin !== undefined) {
            existing.notify = { ...(existing.notify || {}), ringOnNewSignin: boolFlag(body.ringOnNewSignin, "收到签到响铃") }
          }
          // 历史记录详情默认折叠（纯界面偏好）
          if (body.collapseSigninDetails !== undefined) {
            existing.ui = { ...(existing.ui || {}), collapseSigninDetails: boolFlag(body.collapseSigninDetails, "折叠签到信息") }
          }
          if (body.quietEnabled !== undefined || body.quietStart !== undefined || body.quietEnd !== undefined) {
            existing.notify = {
              ...(existing.notify || {}),
              quiet: {
                enabled: boolFlag(body.quietEnabled, "免打扰开关"),
                start: timeOfDay(body.quietStart, '免打扰开始时间') || '23:00',
                end: timeOfDay(body.quietEnd, '免打扰结束时间') || '07:00',
              },
            }
          }
          // 轮询随机抖动（秒，0=关闭）
          const jitter = intInRange(body.pollJitter, '轮询随机抖动（秒）', 0, 120)
          if (jitter !== null) {
            existing.listener = { ...(existing.listener || {}), pollJitter: jitter }
          }
          // 签到重试（同一次签到内的请求重试次数与间隔）
          const retryAttempts = intInRange(body.retryMaxAttempts, '签到重试次数', 1, 10)
          if (retryAttempts !== null) {
            existing.checkin = { ...(existing.checkin || {}), retry: { ...((existing.checkin || {}).retry || {}), maxAttempts: retryAttempts } }
          }
          const retryDelay = intInRange(body.retryDelayMs, '签到重试间隔（毫秒）', 1000, 120000)
          if (retryDelay !== null) {
            existing.checkin = { ...(existing.checkin || {}), retry: { ...((existing.checkin || {}).retry || {}), delayMs: retryDelay } }
          }
          // 位置签到半径（米）
          const radius = intInRange(body.locationRadius, '位置签到半径（米）', 1, 500)
          if (radius !== null) {
            existing.geo = { ...(existing.geo || {}), locationRadius: radius }
          }
          // 签到后二次核对（提交成功后查询平台确认已签到）
          if (body.verifyEnabled !== undefined) {
            existing.checkin = { ...(existing.checkin || {}), verify: { enabled: boolFlag(body.verifyEnabled, "签到后二次核对") } }
          }
          // 每日签到日报（注意 hour 允许 0 = 零点，旧写法 `Number(x) || 22` 会把 0 变成 22）
          if (body.reportEnabled !== undefined || body.reportHour !== undefined) {
            const reportHour = intInRange(body.reportHour, '日报推送小时', 0, 23)
            existing.report = {
              enabled: body.reportEnabled !== undefined ? boolFlag(body.reportEnabled, "每日日报开关") : !!((existing.report || {}).enabled),
              hour: reportHour !== null ? reportHour : (((existing.report || {}).hour ?? 22)),
            }
          }
          // 每周签到周报（每周日推送本周统计）
          if (body.weeklyReport !== undefined) {
            existing.report = {
              ...(existing.report || {}),
              weekly: boolFlag(body.weeklyReport, "每周周报开关"),
            }
          }
          // 每日课前预检查
          if (body.preCheckEnabled !== undefined || body.preCheckHour !== undefined) {
            const preCheckHour = intInRange(body.preCheckHour, '课前预检查小时', 0, 23)
            existing.preCheck = {
              enabled: body.preCheckEnabled !== undefined ? boolFlag(body.preCheckEnabled, "课前预检查开关") : !!((existing.preCheck || {}).enabled),
              hour: preCheckHour !== null ? preCheckHour : (((existing.preCheck || {}).hour ?? 7)),
            }
          }
          // 智能轮询
          if (body.smartPollEnabled !== undefined) {
            existing.smartPoll = {
              ...(existing.smartPoll || { dayStart: 8, dayEnd: 22, nightMultiplier: 3 }),
              enabled: boolFlag(body.smartPollEnabled, "智能轮询开关"),
            }
          }
          // 模拟人类延迟
          if (body.humanDelayEnabled !== undefined || body.humanDelayMin !== undefined || body.humanDelayMax !== undefined) {
            existing.checkin = existing.checkin || {}
            const hdMin = intInRange(body.humanDelayMin, '人类模拟延迟下限（秒）', 5, 600)
            const hdMax = intInRange(body.humanDelayMax, '人类模拟延迟上限（秒）', 10, 900)
            const minSeconds = hdMin !== null ? hdMin : ((existing.checkin.humanDelay || {}).minSeconds ?? 30)
            const maxSeconds = hdMax !== null ? hdMax : ((existing.checkin.humanDelay || {}).maxSeconds ?? 300)
            if (minSeconds > maxSeconds) throw new BadRequestError('人类模拟延迟的下限不能大于上限')
            existing.checkin.humanDelay = {
              enabled: body.humanDelayEnabled !== undefined ? boolFlag(body.humanDelayEnabled, "人类模拟延迟开关") : !!((existing.checkin.humanDelay || {}).enabled),
              minSeconds,
              maxSeconds,
            }
          }
          // 签到前确认
          if (body.confirmBeforeEnabled !== undefined || body.confirmBeforeWait !== undefined) {
            existing.checkin = existing.checkin || {}
            const wait = intInRange(body.confirmBeforeWait, '签到前确认等待（秒）', 3, 120)
            existing.checkin.confirmBefore = {
              enabled: body.confirmBeforeEnabled !== undefined ? boolFlag(body.confirmBeforeEnabled, "签到前确认开关") : !!((existing.checkin.confirmBefore || {}).enabled),
              waitSeconds: wait !== null ? wait : ((existing.checkin.confirmBefore || {}).waitSeconds ?? 10),
            }
          }
          // 学期开始日期（YYYY-MM-DD，周一为周首的那一周为第 1 周），用于计算教学周
          if (body.semesterStart !== undefined) {
            const v = String(body.semesterStart || '').trim()
            if (v === '') {
              existing.semesterStart = ''
            } else if (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00'))) {
              existing.semesterStart = v
            } else {
              throw new BadRequestError('学期开始日期格式应为 YYYY-MM-DD')
            }
          }
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          // P1-3：通知类设置即时生效——只写盘不更新内存的话，/api/status 仍返回旧值，
          // 前端刷新后开关看起来“回滚”。其余设置（轮询间隔等）仍需重启，见返回文案。
          if (this.applyNotifySettings) {
            const n = existing.notify || {}
            const q = n.quiet || { enabled: false, start: '23:00', end: '07:00' }
            this.applyNotifySettings({
              desktop: n.desktop !== false,
              quiet: { enabled: !!q.enabled, start: q.start || '23:00', end: q.end || '07:00' },
              ringOnNewSignin: !!n.ringOnNewSignin,
            })
          }
          logger.info('运行设置已保存（桌面通知已即时生效），其余设置' + RESTART_HINT)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: '设置已保存：桌面通知开关已即时生效；其他设置' + RESTART_HINT }))
        } catch (e: any) {
          this.fail(res, e, '保存设置失败: ')
        }
        return
      }

      // 历史记录：全量列表（出勤记录页按日期 / 课程 / 状态筛选；/api/status 只下发最近 10 条不够筛）
      // 返回字段与导出 CSV 同源；limit 上限 2000，默认 500。
      if (req.method === 'GET' && routePath === '/api/history') {
        try {
          const url = new URL(req.url || '/', `http://localhost:${this.port}`)
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 500) || 500, 1), 2000)
          const rows = this.historyProvider ? this.historyProvider() : []
          const records = rows.slice(0, limit).map((r: any) => ({
            time: r.time || '',
            courseName: r.courseName || '',
            type: r.type || '',
            result: r.message || r.result || '',
            accountName: r.accountName || r.account || '',
            timestamp: r.timestamp || Date.parse(r.time || '') || 0,
          }))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, total: rows.length, records }))
        } catch (e: any) {
          this.fail(res, e, '获取签到记录失败: ')
        }
        return
      }

      // 历史记录：导出 CSV
      if (req.method === 'GET' && routePath === '/api/history/export') {
        const rows = this.historyProvider ? this.historyProvider() : []
        let csv = '\uFEFF时间,课程,类型,结果,账号\n'
        for (const r of rows) {
          const cell = (v: any) => `"${String(v ?? '').replace(/"/g, '""').replace(/\n/g, ' ')}"`
          csv += [cell(r.time || r.timestamp || ''), cell(r.courseName || ''), cell(r.type || ''), cell(r.message || r.result || ''), cell(r.accountName || r.account || '')].join(',') + '\n'
        }
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="checkin-history.csv"',
        })
        res.end(csv)
        return
      }

      // 历史记录：清空（清空前自动备份到 data/history-backups，保留最近 5 份）
      if (req.method === 'POST' && routePath === '/api/history/clear') {
        try {
          const backup = this.clearHistory ? this.clearHistory() : ''
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            backup,
            message: backup
              ? `签到历史已清空，原记录备份为 ${backup.split(/[\\/]/).pop()}`
              : '签到历史已清空',
          }))
        } catch (e: any) {
          this.fail(res, e, '清空历史失败: ')
        }
        return
      }

      // 运行日志（软件内查看，默认最近 200 行）
      if (req.method === 'GET' && routePath.startsWith('/api/logs')) {
        try {
          const url = new URL(req.url || '/', `http://localhost:${this.port}`)
          const want = Math.min(Number(url.searchParams.get('lines') || 200) || 200, 1000)
          const file = this.getLogFile ? this.getLogFile() : ''
          if (!file || !fs.existsSync(file)) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, file: file || '', lines: [], message: '暂无日志文件' }))
            return
          }
          // 只读文件尾部：日志轮转上限 10MB，整读再切等于每次刷新搬 10MB IO；
          // 512KB 尾部远超 want 上限 1000 行。start>0 时丢掉首行（可能截断半个 UTF-8 字符）
          const TAIL_BYTES = 512 * 1024
          const stat = fs.statSync(file)
          const start = Math.max(0, stat.size - TAIL_BYTES)
          const buf = Buffer.alloc(stat.size - start)
          const fd = fs.openSync(file, 'r')
          try {
            fs.readSync(fd, buf, 0, buf.length, start)
          } finally {
            fs.closeSync(fd)
          }
          let lines = buf.toString('utf-8').split(/\r?\n/).filter(Boolean)
          if (start > 0 && lines.length > 1) lines = lines.slice(1)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, file, truncated: start > 0, lines: lines.slice(-want) }))
        } catch (e: any) {
          logger.error(`读取日志失败: ${e.message}`)
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `读取日志失败: ${e.message}` }))
        }
        return
      }

      // 配置导出
      if (req.method === 'GET' && routePath === '/api/config/export') {
        try {
          const raw = readConfigDoc()
          const safe = JSON.parse(JSON.stringify(raw))
          const SENSITIVE_KEYS = new Set([
            'password', 'cookie', 'token', 'secret', 'secretId', 'secretKey',
            'appSecret', 'webhook', 'key', 'smtpPass', 'smtpPassword', 'accessKey',
            'botToken', 'sendKey', 'amapKey', 'baiduKey',
          ])
          const scrub = (value: any): any => {
            if (Array.isArray(value)) return value.map(scrub)
            if (value && typeof value === 'object') {
              for (const [key, child] of Object.entries(value)) {
                if (SENSITIVE_KEYS.has(key)) delete value[key]
                else value[key] = scrub(child)
              }
            }
            return value
          }
          scrub(safe)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="checkin-config.json"' })
          res.end(JSON.stringify(safe, null, 2))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '导出失败: ' + e.message }))
        }
        return
      }

      // 配置导入
      if (req.method === 'POST' && routePath === '/api/config/import') {
        const CONFIG_FILE_PATH = process.env.CONFIG_FILE || 'config.yaml'
        try {
          const imported = await this.parseJsonBody(req)
          const existing = YAML.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf-8')) || {}
          // 只接受已知的顶层配置键：导入文件可能来自别人，盲合并等于把任意内容写进 config.yaml
          const ALLOWED = new Set([
            'proxy', 'accounts', 'listener', 'checkin', 'geo', 'notify', 'ocr', 'dingtalk',
            'web', 'storage', 'log', 'ignoreCourses', 'watchCourses', 'courseNotes',
            'preCheck', 'report', 'smartPoll', 'timetable',
          ])
          const picked: any = {}
          const skipped: string[] = []
          for (const k of Object.keys(imported)) {
            if (ALLOWED.has(k)) picked[k] = imported[k]
            else skipped.push(k)
          }
          // 导入的代理地址同样要过校验，否则 file:// 之类的值会绕过设置页的白名单直接进入网络层
          if (typeof picked.proxy === 'string' && picked.proxy) picked.proxy = proxyUrl(picked.proxy, '导入配置里的代理地址')
          const merged = { ...existing, ...picked }
          if (existing.accounts) merged.accounts = existing.accounts
          if (existing.dingtalk?.appSecret) merged.dingtalk = { ...merged.dingtalk, appSecret: existing.dingtalk.appSecret }
          if (existing.web?.token) merged.web = { ...merged.web, token: existing.web.token }
          if (existing.notify?.channels) merged.notify = { ...merged.notify, channels: existing.notify.channels }
          if (existing.ocr) merged.ocr = existing.ocr
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(merged))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            message: '配置已导入，' + RESTART_HINT
              + (skipped.length ? `（忽略了 ${skipped.length} 个无法识别的项：${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ' 等' : ''}）` : ''),
          }))
        } catch (e: any) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '导入失败: ' + e.message }))
        }
        return
      }

      // 课表数据
      if (req.method === 'GET' && routePath === '/api/schedule') {
        try {
          const status = this.statusProvider ? this.statusProvider() : {}
          const courses = (status as any).courses || []
          const watchCourses = (status as any).watchCourses || []
          const courseStats = (status as any).courseStats || []
          const courseHealth = (status as any).courseHealth || {}
          const wset = new Set(watchCourses.map(String))
          const allOn = watchCourses.length === 0
          const statsMap: Map<string, { success: number; fail: number }> = new Map(courseStats.map((s: any) => [s.course, s]))
          const schedule = courses.map((c: any) => {
            const cid = String(c.courseId)
            const st = statsMap.get(c.courseName) || { success: 0, fail: 0 }
            return { courseId: cid, classId: c.classId, courseName: c.courseName, teacherName: c.teacherName || '', watching: allOn || wset.has(cid), isRetired: c.isRetired || false, success: st.success, fail: st.fail, healthFail: courseHealth[cid] || 0 }
          })
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, schedule }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '获取课表失败: ' + e.message }))
        }
        return
      }

      // 取消签到：用户点击通知里的取消链接
      if (req.method === 'GET' && routePath.startsWith('/api/confirm/cancel')) {
        try {
          const u = new URL(req.url || '', 'http://localhost')
          const aid = u.searchParams.get('aid') || ''
          if (aid) {
            // 必须交回主流程的取消集合：此前写的是本类自己的临时 Set，没人读，链接点了没反应
            if (this.cancelCheckin) this.cancelCheckin(aid)
            logger.info('用户取消签到: aid=' + aid)
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f5f6"><div style="text-align:center;padding:40px;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(17,24,39,.08)"><div style="font-size:48px;margin-bottom:12px">✋</div><h2 style="color:#18181b;margin:0 0 8px">已取消签到</h2><p style="color:#55565c;margin:0">可以关闭此页面了</p></div></body></html>')
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: e.message }))
        }
        return
      }

      // 课程备注：获取
      if (req.method === 'GET' && routePath === '/api/course-notes') {
        try {
          const existing = readConfigDoc()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, notes: existing.courseNotes || {} }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: e.message }))
        }
        return
      }

      // 课程备注：保存
      if (req.method === 'POST' && routePath === '/api/course-notes') {
        try {
          const body = await this.parseJsonBody(req)
          const entries = Object.entries(body)
          if (entries.length > 100) throw new BadRequestError(`一次最多保存 100 条课程备注（当前 ${entries.length} 条）`)
          const cleaned: Record<string, string> = {}
          for (const [courseId, value] of entries) {
            if (typeof value !== 'string' && typeof value !== 'number') {
              throw new BadRequestError('课程备注内容格式不正确（应为文本）')
            }
            const cid = textField(courseId, '课程标识', 64)
            if (!cid) throw new BadRequestError('课程标识不能为空')
            const note = textField(value, '课程备注', 200, { multiline: true })
            // 键与值都取清理后的结果：旧写法把外部传入的任意键名直接写进 config.yaml
            if (note) cleaned[cid] = note
          }
          const existing = readConfigDoc()
          existing.courseNotes = { ...(existing.courseNotes || {}), ...cleaned }
          for (const k of Object.keys(existing.courseNotes)) {
            if (!existing.courseNotes[k] || String(existing.courseNotes[k]).trim() === '') delete existing.courseNotes[k]
          }
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: '备注已保存' }))
        } catch (e: any) {
          this.fail(res, e, '保存备注失败: ')
        }
        return
      }

      // 课程签到详情：获取某门课的所有签到记录
      if (req.method === 'GET' && routePath.startsWith('/api/course-detail')) {
        try {
          const u = new URL(req.url || '', 'http://localhost')
          const courseName = decodeURIComponent(u.searchParams.get('course') || '')
          const history = this.historyProvider ? this.historyProvider() : []
          const records = history.filter((r: any) => (r.courseName || '') === courseName)
            .slice(0, 100)
            .map((r: any) => ({
              time: r.time || '',
              type: r.type || '',
              result: r.message || r.result || '',
              account: r.accountName || r.account || '',
              timestamp: r.timestamp || 0,
            }))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, courseName, records, total: records.length }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: e.message }))
        }
        return
      }

      // 日志导出（设置页「导出日志」：下载完整 app.log）
      if (req.method === 'GET' && routePath === '/api/logs/export') {
        try {
          const file = this.getLogFile ? this.getLogFile() : ''
          const content = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '(暂无日志内容)'
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': 'attachment; filename="app.log"',
          })
          res.end(content)
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '导出失败: ' + e.message }))
        }
        return
      }

      // 一键网络诊断：依次检测各关键接口连通性，失败给原因与建议
      if (req.method === 'GET' && routePath === '/api/diag') {
        try {
          const cookie = this.getPrimaryCookie ? this.getPrimaryCookie() : ''
          const proxyCfg = getProxyConfig()
          const results: any[] = []
          const probe = async (name: string, url: string) => {
            const start = Date.now()
            try {
              const r = await axios.get(url, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', ...(cookie ? { Cookie: cookie } : {}) },
                proxy: proxyCfg,
                timeout: 8000,
              })
              results.push({ name, ok: true, ms: Date.now() - start, status: r.status, detail: '' })
            } catch (e: any) {
              const status = e.response?.status
              const code = e.code || ''
              let detail = ''
              if (status) detail = 'HTTP ' + status + (status === 502 || status === 503 ? '（网关临时故障，重试即可）' : status === 401 ? '（未登录，需重新登录）' : '')
              else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') detail = '域名解析失败（DNS/网络不可达）'
              else if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') detail = '连接超时（网络慢或被限制，可配置代理）'
              else if (code === 'ECONNREFUSED') detail = '连接被拒绝'
              else if (code === 'ECONNRESET') detail = '连接被重置（可能被防火墙拦截）'
              else detail = String(e.message || '未知错误').substring(0, 80)
              results.push({ name, ok: false, ms: Date.now() - start, status: status || 0, detail })
            }
          }
          await probe('公网出口', 'https://www.baidu.com')
          await probe('学习通登录域', 'https://passport2-api.chaoxing.com/v11/loginregister')
          await probe('课程列表接口', 'https://mooc1-api.chaoxing.com/mycourse/backclazzdata?view=json&rss=1&pageIndex=1&pageSize=5')
          await probe('签到接口', 'https://mobilelearn.chaoxing.com/newsign/preSign')
          await probe('IM 实时通道', 'https://im.chaoxing.com/webim/me')
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          // 诊断结果常被整段贴给别人求助，代理里的 user:pass 必须先抹掉
          res.end(JSON.stringify({ ok: true, cookie: !!cookie, proxy: maskProxyUrl(getProxy() || ''), results }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '诊断失败: ' + e.message }))
        }
        return
      }

      // 代理配置：读取当前值
      if (req.method === 'GET' && routePath === '/api/proxy') {
        const existing = readConfigDoc()
        const pv = String(existing.proxy || '')
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: true, proxy: pv, enabled: !!pv }))
        return
      }

      // 代理配置：保存（写 config.yaml + 运行时立即生效，无需重启）
      if (req.method === 'POST' && routePath === '/api/proxy') {
        try {
          const body = await this.parseJsonBody(req)
          // 旧写法接受任意字符串，实测 `file:///etc/passwd` 会被写进配置并交给网络层
          const pv = proxyUrl(body.proxy)
          const existing = readConfigDoc()
          existing.proxy = pv
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))
          setProxy(pv)
          logger.info('代理配置已保存并立即生效: ' + (pv ? maskProxyUrl(pv) : '(直连)'))
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: pv ? '代理已保存并立即生效' : '已切换为直连（不使用代理）' }))
        } catch (e: any) {
          this.fail(res, e, '保存代理配置失败: ')
        }
        return
      }

      // 代理配置：测试连通性（不改变当前代理设置）
      if (req.method === 'POST' && routePath === '/api/proxy/test') {
        let pv = ''
        try {
          pv = proxyUrl((await this.parseJsonBody(req)).proxy)
        } catch (e: any) {
          this.fail(res, e)
          return
        }
        try {
          let proxyCfg: any = false
          if (pv) {
            const u = new URL(pv.includes('://') ? pv : 'http://' + pv)
            // https 代理省略端口时按 443，旧写法一律当 80 会把正常代理误判为连不上
            proxyCfg = { protocol: u.protocol.replace(':', ''), host: u.hostname, port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80) }
          }
          const start = Date.now()
          const r = await axios.get('https://passport2-api.chaoxing.com/v11/loginregister', {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            proxy: proxyCfg,
            timeout: 8000,
          })
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ms: Date.now() - start, status: r.status, message: '连接成功（' + (Date.now() - start) + 'ms）' }))
        } catch (e: any) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '连接失败: ' + String(e.message || '未知错误').substring(0, 120) }))
        }
        return
      }

      // 签到日历：?month=YYYY-MM 返回当月每日签到统计（历史记录月历视图）
      if (req.method === 'GET' && routePath.startsWith('/api/calendar')) {
        try {
          const url = new URL(req.url || '/', 'http://localhost:' + this.port)
          const month = url.searchParams.get('month') || ''
          const m = /^(\d{4})-(\d{2})$/.exec(month)
          if (!m) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: 'month 格式应为 YYYY-MM' }))
            return
          }
          const year = Number(m[1])
          const mon = Number(m[2])
          const rows = this.historyProvider ? this.historyProvider() : []
          const okRe = /成功|✅|已签到/
          const days: any = {}
          for (const r of rows) {
            const ts = r.timestamp || Date.parse(r.time || '') || 0
            if (!ts) continue
            const d = new Date(ts)
            if (d.getFullYear() !== year || d.getMonth() + 1 !== mon) continue
            const day = String(d.getDate())
            const e = days[day] || { success: 0, fail: 0, items: [] }
            if (isSuccessfulRecord(r)) e.success++
            else e.fail++
            if (e.items.length < 20) e.items.push({ course: r.courseName || '未知课程', type: r.type || '普通', result: r.message || r.result || '', time: r.time || '' })
            days[day] = e
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, days }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '日历获取失败: ' + e.message }))
        }
        return
      }

      // 桌面通知真实状态（设置页展示用，不谎称已授权）
      // supported: Electron Notification.isSupported()；非 Electron 进程（如纯 node 启动）
      // 里 require('electron') 拿不到 API 时返回 null，界面如实写「无法确认」。
      // 系统级开关 Electron 查不到，只能给开启路径说明。
      if (req.method === 'GET' && routePath === '/api/notify/status') {
        try {
          let supported: boolean | null = null
          try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const el: any = require('electron')
            if (el && el.Notification && typeof el.Notification.isSupported === 'function') {
              supported = el.Notification.isSupported()
            }
          } catch {
            supported = null
          }
          const st: any = this.statusProvider ? this.statusProvider() : {}
          const platform = process.platform
          const hint =
            platform === 'win32'
              ? 'Windows：设置 → 系统 → 通知 → 找到「学习通自动签到」并开启；还要确认「免打扰」没有开着。'
              : platform === 'darwin'
                ? 'macOS：系统设置 → 通知 → 找到「学习通自动签到」并允许通知。'
                : 'Linux：通知由系统通知服务提供；桌面环境需允许本应用发送通知。'
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            supported,
            platform,
            desktopEnabled: st.notifyDesktop !== false,
            quiet: st.quiet || { enabled: false, start: '23:00', end: '07:00' },
            hint,
          }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `读取通知状态失败: ${e.message}` }))
        }
        return
      }

      // 测试通知
      if (req.method === 'POST' && routePath === '/api/notify/test') {
        try {
          // P1-3：桌面通知已关闭时根本没有 desktop 通道，不能谎报「已发送」。
          const st: any = this.statusProvider ? this.statusProvider() : {}
          if (st.notifyDesktop === false) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '桌面通知已关闭，未发送测试通知：请先在设置里开启桌面通知' }))
            return
          }
          if (this.sendTestNotify) await this.sendTestNotify()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, message: '测试通知已发送（免打扰时段内桌面通知不会弹出）' }))
        } catch (e: any) {
          logger.error(`测试通知失败: ${e.message}`)
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `发送失败: ${e.message}` }))
        }
        return
      }

      // 重新拉取课程列表（解决小课程/新课程未出现的问题）
      if (req.method === 'POST' && routePath === '/api/courses/refresh') {
        try {
          if (!this.refreshCourses) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '课程刷新暂不可用（未配置账号？）' }))
            return
          }
          const r = await this.refreshCourses()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: !!r.ok, message: r.message, count: r.count || 0 }))
        } catch (e: any) {
          logger.error(`刷新课程失败: ${e.message}`)
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `刷新失败: ${e.message}` }))
        }
        return
      }

      // 钉钉图片通道设置（写 config.yaml；Stream 长连接需重启后建立）
      if (req.method === 'POST' && routePath === '/api/dingtalk/stream') {
        try {
          const body = await this.parseJsonBody(req)
          const existing = readConfigDoc()
          const appKey = textField(body.appKey ?? existing.dingtalk?.appKey, '钉钉 AppKey', 64).trim()
          // 密钥字段：留空 = 保持已存值（UI 承诺「留空则不修改」；旧实现的 `??` 会把
          // 空字符串当新值，保存时把已配好的 AppSecret 抹掉）
          const inputSecret = textField(body.appSecret ?? '', '钉钉 AppSecret', 128).trim()
          const prevSecret = typeof existing.dingtalk?.appSecret === 'string' ? existing.dingtalk.appSecret : ''
          let appSecret = inputSecret || prevSecret
          // 落盘前 DPAPI 加密（绑定当前 Windows 用户）；载入时在 config 层统一解密回内存
          if (appSecret && !isEncrypted(appSecret)) {
            const enc = encryptPassword(appSecret)
            if (enc) appSecret = enc
            else logger.warn('AppSecret DPAPI 加密不可用，将明文写入 config.yaml')
          }
          const enabled = body.enabled !== undefined ? boolFlag(body.enabled, '钉钉图片通道开关') : !!existing.dingtalk?.stream?.enabled

          existing.dingtalk = {
            ...(existing.dingtalk || {}),
            appKey,
            appSecret,
            stream: { ...(existing.dingtalk?.stream || {}), enabled },
          }
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))

          const missing: string[] = []
          if (!appKey) missing.push('AppKey')
          if (!appSecret) missing.push('AppSecret')
          const message = enabled && missing.length
            ? `已保存，但缺少 ${missing.join(' 和 ')}，图片通道无法连接`
            : enabled
              ? '已保存。请重启软件以建立钉钉长连接（重启后在顶部状态条查看是否"已连接"）'
              : '已保存（图片通道已关闭）'
          logger.info(`钉钉图片通道设置已保存：enabled=${enabled} 凭据${missing.length ? '不完整' : '完整'}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            message,
            needsRestart: enabled && !missing.length,
            // 回显 appKey 便于核对；appSecret 一律不回显
            appKey,
            hasSecret: !!appSecret,
          }))
        } catch (e: any) {
          this.fail(res, e, '保存钉钉设置失败: ')
        }
        return
      }

      // 钉钉图片通道设置：读取（appKey 回显、appSecret 只报是否存在）
      if (req.method === 'GET' && routePath === '/api/dingtalk/settings') {
        try {
          const cfg = readConfigDoc()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            appKey: cfg.dingtalk?.appKey || '',
            hasSecret: !!cfg.dingtalk?.appSecret,
            enabled: !!cfg.dingtalk?.stream?.enabled,
          }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: e.message }))
        }
        return
      }

      // 监听课程设置（保存 → 立即生效；此前是「写配置 + 提示重启」，实际点了没反应）
      if (req.method === 'POST' && routePath === '/api/watch') {
        try {
          const body = await this.parseJsonBody(req)
          if (body.watchCourses !== undefined && body.watchCourses !== null && !Array.isArray(body.watchCourses)) {
            throw new BadRequestError('监听课程应为列表')
          }
          const rawWatch = Array.isArray(body.watchCourses) ? body.watchCourses : []
          if (rawWatch.length > 200) throw new BadRequestError(`一次最多监听 200 门课程（当前 ${rawWatch.length} 门）`)
          const watchCourses: string[] = rawWatch
            .map((c: any) => textField(c, '课程名称', 200))
            .filter(Boolean)
          // 仍写回配置，保证重启后保持同样的监听范围
          const existing = readConfigDoc()
          existing.watchCourses = watchCourses
          writeFileAtomic(CONFIG_FILE_PATH, YAML.stringify(existing))

          let listeningCount: number | undefined
          if (this.applyWatchCourses) {
            listeningCount = this.applyWatchCourses(watchCourses).listeningCount
            logger.info(`监听课程设置已保存并立即生效（在监听 ${listeningCount} 门）`)
          } else {
            logger.info(`监听课程设置已保存（${watchCourses.length} 门）`)
          }

          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({
            ok: true,
            listeningCount,
            message: watchCourses.length
              ? `已生效：只监听 ${watchCourses.length} 门课程（无需重启）`
              : `已生效：监听全部课程${listeningCount !== undefined ? `（${listeningCount} 门）` : ''}（无需重启）`,
          }))
        } catch (e: any) {
          this.fail(res, e, '保存监听课程失败: ')
        }
        return
      }

      // 监听总开关：开启/停止轮询监听（运行时立即生效，无需重启）
      if (req.method === 'POST' && routePath === '/api/listen') {
        try {
          const body = await this.parseJsonBody(req)
          if (!this.setListening) throw new Error('监听开关未接入')
          const on = boolFlag(body.on, '监听开关')
          const r = this.setListening(on)
          logger.info(`监听已${on ? '开启' : '停止'}（在监听 ${r.listeningCount} 门课程）`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ...r, message: on ? `已开启监听（${r.listeningCount} 门课程）` : '已停止监听（不再轮询，二维码上传仍可用）' }))
        } catch (e: any) {
          this.fail(res, e, '监听开关操作失败: ')
        }
        return
      }

      // 单门课程监听开关（运行时立即生效）
      if (req.method === 'POST' && routePath === '/api/courses/toggle') {
        try {
          const body = await this.parseJsonBody(req)
          // 参数缺失属客户端错误：BadRequestError → 400（500 应只表示服务端自身失败）
          const courseId = requiredText(body.courseId, '课程标识', 64)
          if (!this.toggleCourse) throw new Error('课程开关未接入')
          const on = boolFlag(body.on, '课程监听开关')
          const r = this.toggleCourse(courseId, on)
          // 失败时保留 toggleCourse 给出的原因，不要用成功文案覆盖掉
          const message = r.ok ? (on ? '已开启该课程监听' : '已关闭该课程监听') : (r.message || '操作失败')
          if (r.ok) logger.info(`课程 ${courseId} 监听已${on ? '开启' : '关闭'}`)
          else logger.warn(`课程开关被拒绝（courseId=${courseId}）：${message}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ...r, message }))
        } catch (e: any) {
          this.fail(res, e, '课程开关操作失败: ')
        }
        return
      }

      // 恢复全部课程监听
      if (req.method === 'POST' && routePath === '/api/courses/reset') {
        try {
          if (!this.resetCourses) throw new Error('课程开关未接入')
          const r = this.resetCourses()
          logger.info(`已恢复全部课程监听（${r.listeningCount} 门）`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ...r, message: `已恢复全部课程监听（${r.listeningCount} 门）` }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `操作失败: ${e.message}` }))
        }
        return
      }

      // 课表：读取（含节次定义、可填课程、完整度）
      if (req.method === 'GET' && routePath === '/api/timetable') {
        try {
          if (!this.getTimetablePayload) throw new Error('课表未接入')
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ...this.getTimetablePayload() }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `读取课表失败: ${e.message}` }))
        }
        return
      }

      // 课表：按「最近签到时间」生成填充建议
      if (req.method === 'POST' && routePath === '/api/timetable/suggest') {
        try {
          const body = await this.parseJsonBody(req, { allowEmpty: true })
          if (!this.suggestTimetable) throw new Error('课表未接入')
          const r = this.suggestTimetable(body.table)
          logger.info(`课表自动填充建议：${r.filled} 个格子（依据最近签到时间）`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ...r }))
        } catch (e: any) {
          this.fail(res, e, '生成建议失败: ')
        }
        return
      }

      // 课表：保存（必须填满，否则拒绝并提示）
      if (req.method === 'POST' && routePath === '/api/timetable/save') {
        try {
          const body = await this.parseJsonBody(req, { allowEmpty: true })
          if (!this.saveTimetable) throw new Error('课表未接入')
          const r = this.saveTimetable(body.table || body)
          if (!r.ok) logger.warn(`课表未保存：${r.message}`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(r))
        } catch (e: any) {
          this.fail(res, e, '保存课表失败: ')
        }
        return
      }

      // 立即扫描一次（手机端手动催扫；忽略课表时段与监听开关）
      if (req.method === 'POST' && routePath === '/api/scan-now') {
        try {
          if (!this.scanNow) throw new Error('扫描功能未接入')
          const r = await this.scanNow()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(r))
        } catch (e: any) {
          logger.error(`立即扫描失败: ${e.message}`)
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: `扫描失败: ${e.message}` }))
        }
        return
      }

      // 免责声明：读取接受状态（客户端据此决定是否弹窗）
      if (req.method === 'GET' && routePath === '/api/disclaimer') {
        try {
          const r = this.getConsent ? this.getConsent() : { accepted: false, currentVersion: 1 }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ...r }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, accepted: false, message: e.message }))
        }
        return
      }

      // 免责声明：记录已接受（服务端持久化，留存时间与版本）
      if (req.method === 'POST' && routePath === '/api/disclaimer/accept') {
        try {
          if (!this.acceptDisclaimer) throw new Error('免责声明未接入')
          const r = this.acceptDisclaimer()
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, ...r }))
        } catch (e: any) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: e.message }))
        }
        return
      }

      // 控制台首页（软件主界面）
      if (req.method === 'GET' && (routePath === '/' || routePath === '/console')) {
        const scriptNonce = crypto.randomBytes(18).toString('base64url')
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          // 不给缓存：否则升级后浏览器仍拿旧界面（实测出现过改版后页面纹丝不动）
          'Cache-Control': 'no-store',
          // unpkg.com：常用位置卡片的 Leaflet 地图（免 Key，OpenStreetMap 瓦片）走该 CDN；
          // img-src 已放行 https:（瓦片域名 tile.openstreetmap.org 在内）。地图加载失败时
          // 前端有明确提示且不阻塞手动输入经纬度，见 console-ui.ts 的地图懒加载。
          'Content-Security-Policy': `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://unpkg.com; script-src 'self' 'nonce-${scriptNonce}' https://unpkg.com; connect-src 'self'`,
          'X-Frame-Options': 'DENY',
        })
        res.end(getConsolePage(this.enrichStatus(this.getStatus()), this.token || '', { scriptNonce }))
        return
      }

      // 钉钉回调
      if (req.method === 'POST' && routePath.startsWith('/dingtalk/callback')) {
        try {
          const body = await this.readBody(req)
          const data = JSON.parse(body) as DingTalkMessage

          logger.debug(`钉钉消息: ${data.msgtype}`)

          // 处理图片消息（富文本中的图片 或 直接发图）
          // 兼容三种形态：{ richText: [...] }、{ content: { richText: [...] } }、{ content: { downloadCode } }
          const robotCode = (data as any).robotCode || undefined
          const imageCodes: string[] = []
          const collect = (item: any) => {
            const code = item?.pictureDownloadCode || item?.downloadCode
            if (code && typeof code === 'string') imageCodes.push(code)
          }
          if (Array.isArray((data as any).richText)) (data as any).richText.forEach(collect)
          if (Array.isArray((data as any).content?.richText)) (data as any).content.richText.forEach(collect)
          if ((data as any).msgtype === 'picture') collect((data as any).content)

          for (const code of imageCodes) {
            await this.handleImageCode(code, robotCode)
          }

          // 处理文字指令
          if (data.msgtype === 'text' && data.text?.content) {
            logger.info(`钉钉文字消息: ${data.text.content}`)
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true }))
        } catch (e: any) {
          logger.error(`钉钉回调处理失败: ${e.message}`)
          res.writeHead(500)
          res.end('error')
        }
        return
      }

      // 上传页面（手机端，仅二维码签到上传）
      if (req.method === 'GET' && routePath.startsWith('/upload')) {
        if (!this.allowRequest(req, 30, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: '请求过于频繁' }))
          return
        }
        const scriptNonce = crypto.randomBytes(18).toString('base64url')
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; connect-src 'self'`,
          'X-Frame-Options': 'DENY',
        })
        res.end(this.getUploadPage('qr', scriptNonce))
        return
      }

      // 二维码图片上传接口（旧流程：选中即识别并给全部账号签到；钉钉回调与 qrcode 目录共用 imageHandler）
      if (req.method === 'POST' && routePath.startsWith('/upload/image')) {
        if (!this.allowRequest(req, 10, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: '上传过于频繁' }))
          return
        }

        try {
          const buffer = await this.readUploadImage(req)

          if (this.imageHandler && buffer.length > 0) {
            // 把处理结果回给上传页：此前一律返回"正在处理"，用户在手机上
            // 既看不到识别失败，也看不到签到成功与否，只能回来翻日志
            const r = String((await (this.imageHandler as any)(buffer)) || '')
            const ok = !r || !/❌|⚠️|失败|未能/.test(r)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(ok
              ? { success: true, message: r || '图片已接收' }
              : { success: false, error: r || '处理失败' }))
            return
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, message: '图片已接收，正在处理...' }))
        } catch (e: any) {
          if (e instanceof ImageUploadError) {
            res.writeHead(e.status, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: e.message }))
            return
          }
          logger.error(`上传图片处理失败: ${e.message}`)
          res.writeHead(500)
          res.end(JSON.stringify({ error: e.message }))
        }
        return
      }

      // 同学打开分享链接（公开路径，不走控制台 token；凭路径里的 shareToken 鉴权）。
      // authorize() 只拦截 /api/*、/、/console、/upload、/dingtalk/callback，
      // /share/* 本来就不在拦截范围，不要改它的保护范围。
      // 限流 30/分钟/IP；无效/过期显示「分享已过期，请让同学重新分享」；
      // 页面绝不输出 enc（连掩码也不输出）。
      if (req.method === 'GET' && routePath.startsWith('/share/')) {
        if (!this.allowRequest(req, 30, 60000)) {
          res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body style="font-family:sans-serif;text-align:center;padding:40px">请求过于频繁，请稍后再试</body></html>')
          return
        }
        const shareToken = routePath.slice('/share/'.length)
        const share = shareToken && !shareToken.includes('/') ? this.shareQr.peek(shareToken) : null
        const scriptNonce = crypto.randomBytes(18).toString('base64url')
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; connect-src 'self'`,
          'X-Frame-Options': 'DENY',
        })
        res.end(this.getSharePage(shareToken, share, scriptNonce))
        return
      }

      // 同学用自己的超星账号签到（公开路径，凭路径里的 shareToken 鉴权；限流 5/分钟/IP）。
      // 流程：login(phone, password) → getUserInfo 取姓名 → 组一次性 AccountMetaData
      // （不写 config、不进 accountManager、不落盘）→ CheckinEngine.qrCheckin。
      // 密码只存在于这一次请求处理中：任何日志、错误信息、返回值里都不出现密码；
      // 上游报错里万一含密码原文，先 scrub 再返回/记录。
      if (req.method === 'POST' && routePath.startsWith('/share/') && routePath.endsWith('/sign')) {
        if (!this.allowRequest(req, 5, 60000)) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '签到过于频繁，请稍后再试' }))
          return
        }
        let password = ''
        try {
          const shareToken = routePath.slice('/share/'.length, -'/sign'.length)
          const share = shareToken && !shareToken.includes('/') ? this.shareQr.peek(shareToken) : null
          if (!share) {
            res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, expired: true, message: '分享已过期，请让同学重新分享' }))
            return
          }
          if (!this.loginForShare || !this.qrCheckinForShare) {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '分享签到未接入，请让同学联系分享者' }))
            return
          }
          const body = await this.parseJsonBody(req)
          const username = requiredText(body.username, '手机号', 64)
          password = requiredText(body.password, '密码', 128, { trim: false })
          let loginResult: { cookie: string; uid: number; fid: number }
          try {
            loginResult = await this.loginForShare(username, password)
          } catch (e: any) {
            logger.warn(`分享签到登录失败（${username}）: ${this.scrubSecret(e.message || '登录失败', password)}`)
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, success: false, message: `登录失败：${this.scrubSecret(e.message || '请检查账号密码', password)}` }))
            return
          }
          let accountName = username
          let schoolname = ''
          try {
            if (this.getUserInfoForShare) {
              const info = await this.getUserInfoForShare(loginResult.cookie)
              if (info?.name) accountName = info.name
              schoolname = info?.schoolname || ''
            }
          } catch {
            // 用户信息拿不到不影响签到，用手机号当显示名
          }
          const meta: AccountMetaData = {
            cookie: loginResult.cookie,
            name: accountName,
            schoolname,
            uid: loginResult.uid,
            fid: loginResult.fid,
          }
          let message = ''
          try {
            message = await this.qrCheckinForShare(meta, share.aid, share.enc)
          } catch (e: any) {
            message = this.scrubSecret(e.message || '签到失败', password)
            logger.warn(`分享签到失败（${accountName}，${share.courseName}）: ${message}`)
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, success: false, accountName, message }))
            return
          }
          const success = isSuccessfulMessage(message)
          logger.info(`分享签到${success ? '成功' : '失败'}（${accountName}，${share.courseName}）`)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: success, success, accountName, message }))
        } catch (e: any) {
          // fail() 会记日志：先 scrub，密码绝不能进日志
          if (e instanceof BadRequestError) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: this.scrubSecret(e.message, password) }))
            return
          }
          logger.error(`分享签到异常: ${this.scrubSecret(e.message || '未知错误', password)}`)
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, message: '签到失败，请稍后重试' }))
        } finally {
          password = ''
        }
        return
      }

      res.writeHead(404)
      res.end('not found')
    })

    const host = process.env.WEB_HOST || '127.0.0.1'
    // 没有 error 处理时，端口冲突会以未捕获异常退出，用户只看到「软件打不开」
    this.server.on('error', (e: any) => {
      if (e?.code === 'EADDRINUSE') {
        logger.error(`端口 ${this.port} 已被占用：可能同时开着两份本软件，或别的服务占用了 ${host}:${this.port}。关掉多余的一份，或在 config.yaml 改 web.port 后重启`)
      } else {
        logger.error(`本地服务监听失败: ${e?.message || e}`)
      }
    })
    this.server.listen(this.port, host, () => {
      logger.success(`本地服务已启动: http://${host}:${this.port}`)
      logger.info(`消息回调: POST /dingtalk/callback${this.token ? ' （需 token）' : ''}`)
      logger.info(`手机上传: GET  /upload${this.token ? ' （已开启 token 鉴权）' : ''}`)
      logger.info(`健康检查: GET  /health`)
    })
  }

  /**
   * 通过钉钉 API 下载图片（企业内部机器人）
   *
   * 链路：gettoken(appKey+appSecret) → messageFiles/download(downloadCode, robotCode)
   *       → downloadUrl → 下载为 Buffer
   *
   * robotCode 优先用调用方传入的值（Stream 模式的消息里自带 robotCode，比 appKey 准确）；
   * 未传时退回 appKey（HTTP 回调场景下多数企业内部机器人两者相等）。
   */
  async downloadImageByCode(downloadCode: string, robotCode?: string): Promise<Buffer | null> {
    if (!this.appKey || !this.appSecret) {
      logger.warn('未配置 appKey/appSecret，无法从钉钉下载图片，请改用 /upload 页面上传')
      return null
    }
    const tokenResp = await axios.get('https://oapi.dingtalk.com/gettoken', {
      params: { appkey: this.appKey, appsecret: this.appSecret },
      proxy: getProxyConfig(),
    })
    const accessToken: string = tokenResp.data?.access_token
    if (!accessToken) throw new Error('获取钉钉 access_token 失败: ' + JSON.stringify(tokenResp.data))

    const dl = await axios.post(
      'https://oapi.dingtalk.com/robot/messageFiles/download',
      { downloadCode, robotCode: robotCode || this.appKey },
      {
        headers: { 'x-acs-dingtalk-access-token': accessToken },
        proxy: getProxyConfig(),
      },
    )
    const downloadUrl: string | undefined = dl.data?.downloadUrl
    if (!downloadUrl) throw new Error('钉钉未返回图片下载地址: ' + JSON.stringify(dl.data))

    const imgResp = await axios.get(downloadUrl, { responseType: 'arraybuffer', proxy: getProxyConfig() })
    return Buffer.from(imgResp.data)
  }

  /** HTTP 回调入口：下载后交给 imageHandler（Stream 模式不走这里，见 dingtalk-listener.ts） */
  private async handleImageCode(downloadCode: string, robotCode?: string) {
    try {
      logger.info(`收到钉钉图片: ${downloadCode}`)
      const buffer = await this.downloadImageByCode(downloadCode, robotCode)
      if (buffer && this.imageHandler) await this.imageHandler(buffer)
    } catch (e: any) {
      logger.error(`下载钉钉图片失败: ${e.message}`)
      logger.warn('图片下载失败，请改用手机 /upload 页面直接上传二维码')
    }
  }

  private applyCors(res: http.ServerResponse) {
    if (this.allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', this.allowedOrigin)
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Web-Token')
    }
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: string[] = []
      let size = 0
      req.on('data', (chunk: string) => {
        size += Buffer.byteLength(chunk)
        if (size > 1024 * 1024) {
          req.destroy()
          reject(new BadRequestError('请求体超过 1MB 限制'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(chunks.join('')))
      req.on('error', reject)
    })
  }

  /**
   * 解析 JSON 请求体。
   * 旧写法在每个路由里裸调 `JSON.parse(await this.readBody(req))`，客户端送来坏 JSON 时
   * 被外层 catch 当成服务端故障回了 500（实测 `/api/settings` 空 body/坏 JSON → HTTP 500）。
   * 这里统一成 400 + 可读原因；同时要求顶层是对象，避免 `[1,2]` 之类让 `body.xxx` 全 undefined
   * 却仍报「保存成功」。
   */
  private async parseJsonBody(req: http.IncomingMessage, opts: { allowEmpty?: boolean } = {}): Promise<Record<string, any>> {
    const raw = await this.readBody(req)
    if (!raw.trim()) {
      if (opts.allowEmpty) return {}
      throw new BadRequestError('请求体为空，未提交任何内容')
    }
    let parsed: any
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new BadRequestError('请求体不是合法的 JSON')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestError('请求体应为 JSON 对象')
    }
    return parsed
  }

  /** 统一的失败响应：入参问题 400 且不写错误日志，服务端故障 500 并记日志 */
  private fail(res: http.ServerResponse, e: any, prefix = ''): void {
    if (e instanceof BadRequestError) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, message: e.message }))
      return
    }
    logger.error(`${prefix}${e && e.message ? e.message : e}`)
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, message: `${prefix}${(e && e.message) || '未知错误'}` }))
  }

  /**
   * 常用位置的数据目录：与其它 dataDir 存储（签到时段/课表/历史）同源，
   * 取自 config.yaml 的 storage.dataDir，缺失时默认 ./data。
   * 这里直接读文件而不是走 index.ts 注入 —— index.ts 本次只允许改发现新签到的
   * 两处回调，不新增初始化接线；读一份小 YAML 的开销可忽略。
   */
  private getDataDir(): string {
    try {
      const doc = readConfigDoc()
      const dir = doc?.storage?.dataDir
      return typeof dir === 'string' && dir.trim() ? dir : './data'
    } catch {
      return './data'
    }
  }

  /**
   * 给控制台状态补齐「只存在 config.yaml 里、不经过 index.ts 状态提供者」的字段：
   * 收到签到响铃（notify.ringOnNewSignin）、折叠签到详情（ui.collapseSigninDetails）、
   * 账号别名（accounts[].alias）。旧 config 缺失这些字段时一律按默认 false / 无别名处理，
   * 控制台与 /api/status 共用，避免两处各写一份。
   */
  private enrichStatus(status: Record<string, any>): Record<string, any> {
    const doc = readConfigDoc()
    status.ringOnNewSignin = doc?.notify?.ringOnNewSignin === true
    status.collapseSigninDetails = doc?.ui?.collapseSigninDetails === true
    if (Array.isArray(status.accounts)) status.accounts = this.withAlias(status.accounts, doc)
    return status
  }

  /** 把 config.yaml 里 accounts[].alias 合并进账号列表（仅展示用，不碰密码与 Cookie）。
   * 无别名的账号不附加 alias 字段，保持旧接口的返回形状不变。 */
  private withAlias(accounts: Array<Record<string, any>>, doc?: Record<string, any>): Array<Record<string, any>> {
    const cfg = doc || readConfigDoc()
    const aliasByUser = new Map<string, string>()
    for (const a of Array.isArray(cfg?.accounts) ? cfg.accounts : []) {
      if (a && typeof a.username === 'string' && typeof a.alias === 'string' && a.alias.trim()) {
        aliasByUser.set(a.username, a.alias.trim())
      }
    }
    return accounts.map(a => {
      const alias = aliasByUser.get(String(a.username))
      return alias ? { ...a, alias } : { ...a }
    })
  }

  /**
   * 读一张上传的图片（原始字节，非 multipart）。
   * 15MB 上限 + 魔数校验；失败抛 ImageUploadError（带 HTTP 状态），调用方按状态回包。
   * /upload/image（旧流程：选中即给全部账号签）与 /api/qr/decode（新流程：先识别后确认）共用，
   * 此前是两份内联逻辑，行为漂移过一次（见 index.ts 启动期缓冲注释），现收敛到一处。
   */
  private async readUploadImage(req: http.IncomingMessage): Promise<Buffer> {
    const contentLength = Number(req.headers['content-length'] || 0)
    if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > 15 * 1024 * 1024) {
      throw new ImageUploadError(413, '图片必须小于 15MB')
    }
    const chunks: Buffer[] = []
    let received = 0
    await new Promise<void>((resolve, reject) => {
      req.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > 15 * 1024 * 1024) {
          req.destroy()
          reject(new ImageUploadError(413, '图片超过 15MB 限制'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', resolve)
      req.on('error', reject)
    })
    const buffer = Buffer.concat(chunks)
    if (!this.isSupportedImage(buffer)) {
      throw new ImageUploadError(415, '仅支持 PNG、JPEG、BMP 或 WebP 图片')
    }
    return buffer
  }

  private isSupportedImage(buffer: Buffer): boolean {
    if (buffer.length < 12) return false
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true
    if (buffer[0] === 0x42 && buffer[1] === 0x4d) return true
    return buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'
  }

  /** 待处理二维码活动里的课程名（分享创建时用）；没登记过就用通用名 */
  private pendingCourseName(aid: string): string {
    const found = listPendingQr().find(p => p.aid === aid)
    return found?.courseName || '二维码签到'
  }

  /** 分享链接：getMobileBaseUrl + /share/{shareToken}；URL 里不带 web.token、不带 enc、不带 aid */
  private shareUrlFor(token: string): string {
    const base = (this.shareBaseUrl || '').replace(/\/+$/, '')
    return `${base || `http://127.0.0.1:${this.port}`}/share/${token}`
  }

  /** 分享链接同学的手机能不能打开：基址是 127.0.0.1/localhost 时打不开 */
  private shareLanReachable(): boolean {
    const base = (this.shareBaseUrl || '').trim()
    if (!base) return false
    try {
      const host = new URL(base).hostname
      return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1'
    } catch {
      return false
    }
  }

  /** 上游报错里万一含密码原文，先抹掉再返回/记录；密码绝不能进日志与响应 */
  private scrubSecret(message: string, secret: string): string {
    const m = String(message || '')
    if (!secret) return m
    return m.split(secret).join('******')
  }

  /**
   * 同学打开的分享页（服务端直出，仿 getUploadPage 的写法：内联样式+脚本、注意转义）。
   *
   * 展示：课程名、剩余有效期倒计时、登录表单（手机号 + 密码）、
   * 一次性使用说明与密码处理说明；token 无效/过期显示
   * 「分享已过期，请让同学重新分享」。
   * 绝不输出 enc（连掩码也不输出）；视觉沿用 voyra-ui.ts 的 token
   * （浅色 #F2F6F5 / #196454，深色 #10171B / #84D5BE）。
   */
  private getSharePage(shareToken: string, share: { courseName: string; expiresAt: number } | null, scriptNonce = ''): string {
    const escHtml = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
    const head = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>同学分享的二维码签到</title>
<style>
:root {
  --bg-canvas: #F2F6F5;
  --bg-surface: #FFFFFF;
  --bg-surface-sub: #E8EFEC;
  --ink-primary: #182522;
  --ink-secondary: #4A5A54;
  --ink-tertiary: #6B7B74;
  --brand-500: #2E7D64;
  --brand-600: #196454;
  --brand-700: #124B3F;
  --brand-on: #FFFFFF;
  --line-dim: #DCE5E0;
  --status-ok-bg: #EDFDF5;
  --status-ok-ink: #065F46;
  --status-ok-line: #A7F3D0;
  --status-err-bg: #FEF2F2;
  --status-err-ink: #991B1B;
  --status-err-line: #FECACA;
  --status-warn-bg: #FFFBEB;
  --status-warn-ink: #92400E;
  --status-warn-line: #FDE68A;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg-canvas: #10171B;
    --bg-surface: #182228;
    --bg-surface-sub: #1F2C33;
    --ink-primary: #F0F6F4;
    --ink-secondary: #A9B8B2;
    --ink-tertiary: #8CA09A;
    --brand-500: #84D5BE;
    --brand-600: #A5E2CF;
    --brand-700: #C4EFE0;
    --brand-on: #10171B;
    --line-dim: rgba(240, 246, 244, 0.14);
    --status-ok-bg: #16241E;
    --status-ok-ink: #6EE7B7;
    --status-ok-line: #2E463C;
    --status-err-bg: #271918;
    --status-err-ink: #FCA5A5;
    --status-err-line: #4A2C29;
    --status-warn-bg: #26201A;
    --status-warn-ink: #FCD34D;
    --status-warn-line: #4A3A26;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 20px 16px calc(20px + env(safe-area-inset-bottom));
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}
.card {
  background: var(--bg-surface);
  border: 1px solid var(--line-dim);
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 4px 12px rgba(17, 24, 39, 0.08);
  margin-bottom: 12px;
  max-width: 560px;
  margin-left: auto;
  margin-right: auto;
}
.card.center { text-align: center; }
h1 { font-size: 20px; margin: 0 0 6px; letter-spacing: -0.01em; }
h2 { font-size: 16px; margin: 0 0 8px; }
p.sub { font-size: 13px; color: var(--ink-secondary); margin: 0 0 16px; line-height: 1.7; }
p.desc { font-size: 13px; color: var(--ink-secondary); margin: 0 0 12px; line-height: 1.7; }
.kv { font-size: 14px; color: var(--ink-secondary); line-height: 1.9; }
.kv b { color: var(--ink-primary); }
.countdown { font-size: 28px; font-weight: 700; color: var(--brand-600); font-variant-numeric: tabular-nums; }
.text-input {
  display: block;
  width: 100%;
  height: 48px;
  padding: 0 12px;
  margin-bottom: 10px;
  font-size: 16px;
  color: var(--ink-primary);
  background: var(--bg-surface);
  border: 1px solid var(--line-dim);
  border-radius: 10px;
  outline: none;
}
.text-input:focus { border-color: var(--brand-500); }
.btn {
  display: block;
  width: 100%;
  min-height: 48px;
  padding: 12px 16px;
  background: var(--brand-600);
  color: var(--brand-on);
  font-size: 16px;
  font-weight: 600;
  border-radius: 12px;
  border: none;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(25, 100, 84, 0.22);
  margin-bottom: 10px;
}
.btn:active { transform: scale(.98); }
.btn.disabled { opacity: .6; pointer-events: none; }
.hint { font-size: 12px; color: var(--ink-tertiary); margin-top: 12px; line-height: 1.7; }
.warn-box {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.7;
  background: var(--status-warn-bg);
  color: var(--status-warn-ink);
  border: 1px solid var(--status-warn-line);
  text-align: left;
}
.result-box {
  margin-top: 16px;
  padding: 12px 14px;
  border-radius: 10px;
  font-size: 14px;
  line-height: 1.7;
  display: none;
  word-break: break-all;
  text-align: left;
  white-space: pre-wrap;
}
.result-box.ok { background: var(--status-ok-bg); color: var(--status-ok-ink); border: 1px solid var(--status-ok-line); }
.result-box.err { background: var(--status-err-bg); color: var(--status-err-ink); border: 1px solid var(--status-err-line); }
.result-box.loading { background: var(--bg-surface-sub); color: var(--brand-700); border: 1px solid var(--brand-500); }
</style>
</head>
<body>`
    if (!share) {
      return head + `
  <div class="card center">
    <h1>分享已过期</h1>
    <p class="sub">分享已过期，请让同学重新分享。</p>
    <p class="sub">链接 10 分钟有效，过期或被分享者撤销后都会失效。</p>
  </div>
</body>
</html>`
    }
    return head + `
  <div class="card center">
    <h1>同学分享的二维码签到</h1>
    <p class="sub">用你自己的超星账号登录，只签这一次课，不会用到分享者的账号。</p>
    <div class="kv">课程：<b>${escHtml(share.courseName)}</b></div>
    <div class="kv">链接剩余有效期</div>
    <div class="countdown" id="countdown">--:--</div>
  </div>

  <div class="card">
    <h2>用我的超星账号签到</h2>
    <p class="desc">登录只用于这一次签到。你的密码只发给提供分享的这台电脑，
    在内存里登录一次、用完即丢弃，不写磁盘、不记日志、不保存成账号。</p>
    <input type="tel" class="text-input" id="username" placeholder="手机号（学习通账号）" autocomplete="off" inputmode="numeric">
    <input type="password" class="text-input" id="password" placeholder="密码（仅用于登录一次）" autocomplete="off">
    <button type="button" class="btn" id="signBtn">用我的账号签到</button>
    <div id="resultBox" class="result-box"></div>
    <div class="warn-box">⚠️ 不信任分享者就不要用这个链接登录：密码会发给分享者的电脑，
    虽然承诺只用一次、不保存，但你无法验证对方的电脑有没有被动过手脚。
    链接 10 分钟后失效，过期请让同学重新分享。</div>
    <div class="hint">签到结果只代表本次提交是否成功，最终考勤以学习通官方记录为准。</div>
  </div>
  <script${scriptNonce ? ` nonce="${scriptNonce}"` : ''}>
    var TOKEN = ${JSON.stringify(shareToken).replace(/<\//g, '<\\/')}
    var EXPIRES_AT = ${share.expiresAt}
    function el(id) { return document.getElementById(id) }
    var resultBox = el('resultBox')
    var countdown = el('countdown')
    function showMsg(kind, text) {
      resultBox.style.display = 'block'
      resultBox.className = 'result-box ' + kind
      resultBox.textContent = text
    }
    function tick() {
      var ms = EXPIRES_AT - Date.now()
      if (ms <= 0) {
        countdown.textContent = '已过期'
        return
      }
      var s = Math.floor(ms / 1000)
      var m = Math.floor(s / 60)
      countdown.textContent = String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
    }
    tick()
    setInterval(tick, 1000)
    el('signBtn').addEventListener('click', function () {
      var u = el('username').value.trim()
      var p = el('password').value
      if (!u || !p) { showMsg('err', '请填写手机号和密码'); return }
      var btn = this
      btn.classList.add('disabled')
      showMsg('loading', '正在用你的账号登录并签到…')
      fetch('/share/' + encodeURIComponent(TOKEN) + '/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }),
      }).then(function (r) { return r.json() }).then(function (d) {
        btn.classList.remove('disabled')
        el('password').value = ''
        if (!d) { showMsg('err', '服务端无响应'); return }
        if (d.expired) {
          showMsg('err', '分享已过期，请让同学重新分享')
          return
        }
        if (d.success) {
          showMsg('ok', '✅ ' + (d.accountName || '') + ' 签到成功：' + (d.message || ''))
        } else {
          showMsg('err', '❌ ' + ((d && d.message) || '签到失败'))
        }
      }).catch(function (e) {
        btn.classList.remove('disabled')
        showMsg('err', '网络请求异常：' + e.message)
      })
    })
  </script>
</body>
</html>`
  }

  /**
   * 手机端上传页面（二维码签到专用，自动携带 token）
   *
   * 设计（模块 9）：延续桌面控制台的蓝灰配色，并跟随手机系统深浅主题；
   *   · 不加 capture 属性 —— 二维码常常是群里分享的截图 / 相册原图，强制开摄像头会让人传不了；
   *   · 选中即上传（一步完成），状态直接回显成功或具体失败原因，不做「正在处理」静默遮蔽。
   */
  /**
   * 手机端上传页面（二维码签到专用，自动携带 token）。
   *
   * 两步流程（feat/mobile-qr-multi-account）：
   *   1. 拍照 / 从相册选图 → POST /api/qr/decode 只识别不签到，页面显示活动编号与将签到的账号；
   *   2. 用户点「确认签到」→ POST /api/qr/sign 凭 qrToken 提交，逐账号显示结果，失败可换账号重试。
   * 账号区：GET /api/accounts 拉列表（默认全选；只帮某个人签就只勾他），「添加账号」可现场输
   * 他人手机号+密码登录一次（POST /api/accounts/add，热生效，无需重启）。
   * 保留旧行为：/upload/image（选中即给全部账号签）仍在，供钉钉回调等通道复用，本页不再走它。
   */
  private getUploadPage(_type: 'qr' = 'qr', scriptNonce = ''): string {
    const token = this.token || ''
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>超星签到码快捷上传</title>
<style>
:root {
  --bg-canvas: #F3F5F6;
  --bg-surface: #FFFFFF;
  --bg-surface-sub: #EDF1F3;
  --ink-primary: #18181B;
  --ink-secondary: #55565C;
  --ink-tertiary: #696B72;
  --brand-50: #EFF4F7;
  --brand-500: #426987;
  --brand-600: #355B7D;
  --brand-700: #284C6B;
  --brand-on: #FFFFFF;
  --line-dim: #E3E3E7;
  --status-ok-bg: #EDFDF5;
  --status-ok-ink: #065F46;
  --status-ok-line: #A7F3D0;
  --status-err-bg: #FEF2F2;
  --status-err-ink: #991B1B;
  --status-err-line: #FECACA;
  --status-warn-bg: #FFFBEB;
  --status-warn-ink: #92400E;
  --status-warn-line: #FDE68A;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg-canvas: #10151B;
    --bg-surface: #171E25;
    --bg-surface-sub: #202932;
    --ink-primary: #F4F4F5;
    --ink-secondary: #A7AAB1;
    --ink-tertiary: #A7AAB1;
    --brand-50: #1B2A35;
    --brand-500: #BDD1E0;
    --brand-600: #A3BED3;
    --brand-700: #C5D9E8;
    --brand-on: #0B0B0E;
    --line-dim: rgba(255,255,255,.13);
    --status-ok-bg: #16241E;
    --status-ok-ink: #6EE7B7;
    --status-ok-line: #2E463C;
    --status-err-bg: #271918;
    --status-err-ink: #FCA5A5;
    --status-err-line: #4A2C29;
    --status-warn-bg: #241D12;
    --status-warn-ink: #FCD34D;
    --status-warn-line: #453512;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 20px 16px calc(20px + env(safe-area-inset-bottom));
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}
.card {
  background: var(--bg-surface);
  border: 1px solid var(--line-dim);
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 4px 12px rgba(17,24,39,0.08);
  margin-bottom: 12px;
}
.card.center { text-align: center; }
.app-icon { width: 44px; height: 44px; margin: 0 auto 12px; display: block; }
h1 { font-size: 18px; margin: 0 0 6px; letter-spacing: -0.01em; }
h2 { font-size: 15px; margin: 0 0 4px; }
p.sub { font-size: 13px; color: var(--ink-secondary); margin: 0 0 16px; line-height: 1.6; }
p.desc { font-size: 12px; color: var(--ink-tertiary); margin: 0 0 12px; line-height: 1.6; }
.btn {
  display: block;
  width: 100%;
  min-height: 48px;
  line-height: 1.3;
  padding: 12px 16px;
  background: var(--brand-600);
  color: var(--brand-on);
  font-size: 16px;
  font-weight: 600;
  border-radius: 12px;
  border: none;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(53,91,125,0.22);
  transition: filter .15s ease, transform .12s ease;
  margin-bottom: 10px;
}
.btn:active { transform: scale(.98); filter: brightness(.97); }
.btn.disabled { opacity: .6; pointer-events: none; }
.btn.secondary {
  background: var(--bg-surface-sub);
  color: var(--ink-primary);
  box-shadow: none;
  border: 1px solid var(--line-dim);
}
.btn.ghost {
  background: transparent;
  color: var(--brand-600);
  box-shadow: none;
  border: 1px dashed var(--brand-500);
  font-size: 14px;
  min-height: 40px;
}
.btn.danger-outline {
  background: transparent;
  color: var(--status-err-ink);
  box-shadow: none;
  border: 1px solid var(--status-err-line);
  font-size: 14px;
  min-height: 40px;
}
input[type="file"] { display: none; }
.text-input {
  display: block;
  width: 100%;
  height: 46px;
  padding: 0 12px;
  margin-bottom: 10px;
  font-size: 16px;
  color: var(--ink-primary);
  background: var(--bg-surface);
  border: 1px solid var(--line-dim);
  border-radius: 10px;
  outline: none;
}
.text-input:focus { border-color: var(--brand-500); }
.hint { font-size: 12px; color: var(--ink-tertiary); margin-top: 12px; line-height: 1.6; }
.result-box {
  margin-top: 16px;
  padding: 12px 14px;
  border-radius: 10px;
  font-size: 14px;
  line-height: 1.7;
  display: none;
  word-break: break-all;
  text-align: left;
  white-space: pre-wrap;
}
.result-box.ok { background: var(--status-ok-bg); color: var(--status-ok-ink); border: 1px solid var(--status-ok-line); }
.result-box.err { background: var(--status-err-bg); color: var(--status-err-ink); border: 1px solid var(--status-err-line); }
.result-box.loading { background: var(--brand-50); color: var(--brand-700); border: 1px solid var(--brand-500); }
.result-box.warn { background: var(--status-warn-bg); color: var(--status-warn-ink); border: 1px solid var(--status-warn-line); }
.preview { max-width: 100%; max-height: 200px; border-radius: 10px; margin-top: 14px; display: none; }
.acct-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--line-dim);
  font-size: 14px;
  text-align: left;
}
.acct-row:last-child { border-bottom: none; }
.acct-row input[type="checkbox"] { width: 20px; height: 20px; flex: none; accent-color: var(--brand-600); }
.acct-row .acct-name { flex: 1; min-width: 0; }
.acct-row .acct-name b { display: block; font-size: 14px; }
.acct-row .acct-name span { font-size: 12px; color: var(--ink-tertiary); }
.chip {
  flex: none;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line-dim);
  color: var(--ink-secondary);
}
.chip.ok { background: var(--status-ok-bg); color: var(--status-ok-ink); border-color: var(--status-ok-line); }
.chip.warn { background: var(--status-warn-bg); color: var(--status-warn-ink); border-color: var(--status-warn-line); }
.chip.primary { background: var(--brand-50); color: var(--brand-700); border-color: var(--brand-500); }
.kv { font-size: 13px; color: var(--ink-secondary); line-height: 1.8; text-align: left; }
.kv b { color: var(--ink-primary); }
#addAccountForm { display: none; margin-top: 12px; }
.scan-toggle { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-secondary); margin: 4px 0 0; text-align: left; cursor: pointer; line-height: 1.5; }
.scan-toggle input[type="checkbox"] { width: 18px; height: 18px; flex: none; accent-color: var(--brand-600); }
.loc-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.loc-chip { padding: 8px 12px; border-radius: 999px; border: 1px solid var(--line-dim); background: var(--bg-surface-sub); color: var(--ink-primary); font-size: 13px; cursor: pointer; }
.loc-chip:active { transform: scale(.97); }
.loc-row { display: flex; gap: 8px; margin-top: 12px; }
.loc-row .btn { margin-bottom: 0; }
#continueScanBtn { display: none; margin-top: 12px; }
#coordText { font-size: 15px; font-weight: 600; word-break: break-all; }
#confirmBox { display: none; }
#accountsEmpty { font-size: 13px; color: var(--ink-secondary); line-height: 1.6; }
</style>
</head>
<body>
  <div class="card">
    <h2>签到账号</h2>
    <p class="desc">默认给全部勾选的账号签到；只帮某个人签，就只勾他一个。现场加别人的号也可以，输手机号 + 密码登录一次即可。</p>
    <div id="accountsBox"></div>
    <div id="accountsEmpty" style="display:none">还没有账号，请先添加一个学习通账号。</div>
    <button type="button" class="btn ghost" id="toggleAddBtn">＋ 添加账号</button>
    <div id="addAccountForm">
      <input type="tel" class="text-input" id="newUsername" placeholder="手机号（学习通账号）" autocomplete="off" inputmode="numeric">
      <input type="password" class="text-input" id="newPassword" placeholder="密码（仅用于登录一次）" autocomplete="off">
      <button type="button" class="btn" id="addAccountBtn">添加并登录</button>
      <div class="hint">密码只发给本机服务做一次登录，加密存在电脑上，不回显、不记日志。添加后立即生效，不用重启软件。</div>
    </div>
    <div id="accountMsg" class="result-box"></div>
  </div>

  <div class="card center">
    <svg class="app-icon" viewBox="0 0 512 512" fill="none" aria-hidden="true">
      <rect width="512" height="512" rx="104" fill="#355B7D"/>
      <path d="M148 264l74 78 142-168" stroke="#FFFFFF" stroke-width="78" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <h1>提交二维码签到</h1>
    <p class="sub">拍老师的二维码，或从相册选群里分享的截图；先识别确认，再点一下签到</p>
    <label class="btn" id="cameraBtn" for="cameraInput">📷 拍照签到</label>
    <input type="file" id="cameraInput" accept="image/*" capture="environment">
    <label class="btn secondary" id="pickBtn" for="fileInput">🖼 从手机相册选取</label>
    <input type="file" id="fileInput" accept="image/*">
    <img id="preview" class="preview" alt="预览">
    <div id="resultBox" class="result-box"></div>
    <div id="confirmBox">
      <div class="kv" id="qrInfo"></div>
      <button type="button" class="btn" id="confirmBtn">✅ 确认签到</button>
      <button type="button" class="btn ghost" id="reselectBtn">重新选择图片</button>
    </div>
    <div class="hint">支持 PNG / JPG / BMP · 本地纯 JS 解码，无需联网 · 识别后 10 分钟内确认有效</div>
    <label class="scan-toggle"><input type="checkbox" id="continuousScan"> 🔁 连续扫码：全部签到成功后自动准备下一张（循环扫码，直到全部完成）</label>
    <button type="button" class="btn" id="continueScanBtn">📷 继续扫下一张</button>
  </div>

  <div class="card">
    <h2>📍 签到坐标</h2>
    <p class="desc">对照老师发布的签到位置用：从常用位置选一个，或点手机定位取当前坐标；只显示在手机上，不影响本次二维码签到提交。开源免费，无广告、无会员。</p>
    <div class="kv">当前坐标：<b id="coordText">未设置</b></div>
    <div class="loc-row">
      <button type="button" class="btn secondary" id="geoBtn">📍 手机定位</button>
      <button type="button" class="btn secondary" id="copyCoordBtn">📋 复制坐标</button>
    </div>
    <div id="coordMsg" class="result-box"></div>
    <div class="loc-chips" id="locChips"></div>
    <div class="hint">常用位置在电脑控制台「设置 → 常用位置」里添加；点一个即填入上方坐标。</div>
  </div>

  <script${scriptNonce ? ` nonce="${scriptNonce}"` : ''}>
    var TOKEN = ${JSON.stringify(token).replace(/<\//g, '<\\/')}
    function qs() { return TOKEN ? ('?token=' + encodeURIComponent(TOKEN)) : '' }
    function api(path, opts) {
      var url = path + (path.indexOf('?') >= 0 ? '&' : '?') + (TOKEN ? ('token=' + encodeURIComponent(TOKEN)) : '')
      return fetch(url, opts)
    }
    function el(id) { return document.getElementById(id) }
    var accountsBox = el('accountsBox')
    var accountsEmpty = el('accountsEmpty')
    var accountMsg = el('accountMsg')
    var resultBox = el('resultBox')
    var confirmBox = el('confirmBox')
    var qrInfo = el('qrInfo')
    var preview = el('preview')
    var cameraInput = el('cameraInput')
    var fileInput = el('fileInput')
    var qrToken = null
    var accounts = []

    // 签到坐标（仅显示用，不参与签到提交）：手机定位或常用位置填入
    var coordText = el('coordText')
    var coordMsg = el('coordMsg')
    var currentCoord = null // {lat, lon} | null
    function setCoord(lat, lon, source) {
      currentCoord = { lat: lat, lon: lon }
      coordText.textContent = lat.toFixed(6) + ',' + lon.toFixed(6) + (source ? '（' + source + '）' : '')
      hideMsg(coordMsg)
    }

    // 连续扫码（对标 Misaka「连续扫码」）：开关记在手机 localStorage，默认关闭。
    var CONT_KEY = 'cx-continuous-scan'
    var continuousBox = el('continuousScan')
    var continueBtn = el('continueScanBtn')
    var continuousOn = false
    try { continuousOn = localStorage.getItem(CONT_KEY) === '1' } catch (_) { continuousOn = false }
    continuousBox.checked = continuousOn
    continuousBox.addEventListener('change', function () {
      continuousOn = continuousBox.checked
      try { localStorage.setItem(CONT_KEY, continuousOn ? '1' : '0') } catch (_) { /* 隐私模式写失败也不阻塞签到 */ }
    })
    // 「继续扫下一张」：点它必定是用户手势，click(cameraInput) 能正常唤起相机。
    // 全部成功后的自动唤起（见下方 allSuccess 分支）则不一定：fetch 回调已不在用户手势内，
    // 多数手机浏览器会静默拦截程序化 click——所以自动唤起只是「试一下」，这个按钮才是可靠路径。
    continueBtn.addEventListener('click', function () {
      resetScanState()
      continueBtn.style.display = 'none'
      cameraInput.click()
    })

    function showMsg(box, kind, text) {
      box.style.display = 'block'
      box.className = 'result-box ' + kind
      box.textContent = text
    }
    function hideMsg(box) { box.style.display = 'none'; box.textContent = '' }

    function cookieChip(state) {
      if (state === 'valid') return '<span class="chip ok">已登录</span>'
      if (state === 'invalid') return '<span class="chip warn">登录失效</span>'
      return '<span class="chip">待核验</span>'
    }
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      })
    }

    function renderAccounts() {
      accountsBox.innerHTML = ''
      accountsEmpty.style.display = accounts.length ? 'none' : 'block'
      accounts.forEach(function (a) {
        var row = document.createElement('label')
        row.className = 'acct-row'
        row.innerHTML =
          '<input type="checkbox" data-username="' + esc(a.username) + '" checked>' +
          '<span class="acct-name"><b>' + esc(a.alias || a.name || a.username) + '</b>' +
          '<span>' + esc(a.username) + (a.schoolname ? ' · ' + esc(a.schoolname) : '') + '</span></span>' +
          (a.primary ? '<span class="chip primary">主账号</span>' : '') +
          cookieChip(a.cookieState)
        accountsBox.appendChild(row)
      })
    }

    function loadAccounts() {
      return api('/api/accounts').then(function (r) { return r.json() }).then(function (d) {
        if (d && d.ok && Array.isArray(d.accounts)) {
          accounts = d.accounts
          renderAccounts()
        } else {
          showMsg(accountMsg, 'err', '❌ 账号列表加载失败：' + ((d && d.message) || '未知错误'))
        }
      }).catch(function (e) {
        showMsg(accountMsg, 'err', '❌ 账号列表加载失败：' + e.message)
      })
    }

    function selectedUsernames() {
      var list = []
      var boxes = accountsBox.querySelectorAll('input[type="checkbox"]:checked')
      for (var i = 0; i < boxes.length; i++) list.push(boxes[i].getAttribute('data-username'))
      return list
    }

    el('toggleAddBtn').addEventListener('click', function () {
      var form = el('addAccountForm')
      var open = form.style.display === 'block'
      form.style.display = open ? 'none' : 'block'
      this.textContent = open ? '＋ 添加账号' : '收起添加'
    })

    el('addAccountBtn').addEventListener('click', function () {
      var u = el('newUsername').value.trim()
      var p = el('newPassword').value
      if (!u || !p) { showMsg(accountMsg, 'err', '❌ 请填写手机号和密码'); return }
      var btn = this
      btn.classList.add('disabled')
      showMsg(accountMsg, 'loading', '正在登录验证…')
      api('/api/accounts/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }),
      }).then(function (r) { return r.json() }).then(function (d) {
        btn.classList.remove('disabled')
        el('newPassword').value = ''
        if (d && d.ok) {
          showMsg(accountMsg, 'ok', '✅ ' + (d.message || '账号已添加'))
          // 手机定位（对标 Misaka「手机定位」）：只读当前经纬度显示出来，不上传、不参与签到提交。
    el('geoBtn').addEventListener('click', function () {
      if (!('geolocation' in navigator)) { showMsg(coordMsg, 'err', '❌ 当前浏览器不支持定位，请换系统浏览器打开本页'); return }
      showMsg(coordMsg, 'loading', '正在定位…（请允许浏览器获取位置）')
      navigator.geolocation.getCurrentPosition(function (pos) {
        setCoord(pos.coords.latitude, pos.coords.longitude, '手机定位')
        showMsg(coordMsg, 'ok', '✅ 已取到当前坐标')
      }, function (err) {
        var reason = err && err.code === 1 ? '未获得定位权限：请在浏览器设置里允许本页使用位置信息后重试'
          : err && err.code === 2 ? '无法获取位置：无 GPS 信号或定位服务不可用，请到开阔处重试'
          : err && err.code === 3 ? '定位超时：请检查定位服务是否开启后重试'
          : '定位失败：' + (err && err.message ? err.message : '未知错误')
        showMsg(coordMsg, 'err', '❌ ' + reason)
      }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 })
    })

    el('copyCoordBtn').addEventListener('click', function () {
      if (!currentCoord) { showMsg(coordMsg, 'err', '❌ 还没有坐标：先点「📍 手机定位」或选一个常用位置'); return }
      var text = currentCoord.lat.toFixed(6) + ',' + currentCoord.lon.toFixed(6)
      function done() { showMsg(coordMsg, 'ok', '✅ 坐标已复制：' + text) }
      function fallback() {
        var ta = document.createElement('textarea')
        ta.value = text
        document.body.appendChild(ta)
        ta.select()
        try { document.execCommand('copy'); done() } catch (_) { showMsg(coordMsg, 'err', '❌ 复制失败，请手动长按上方坐标复制') }
        document.body.removeChild(ta)
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback)
      } else fallback()
    })

    // 常用位置快捷选择：点一个填入坐标显示区；拉不到不阻塞签到
    function loadLocChips() {
      api('/api/locations').then(function (r) { return r.json() }).then(function (d) {
        var box = el('locChips')
        if (!d || !d.ok || !Array.isArray(d.locations)) return
        box.innerHTML = ''
        d.locations.forEach(function (loc) {
          var b = document.createElement('button')
          b.type = 'button'
          b.className = 'loc-chip'
          b.textContent = '📍 ' + loc.name
          b.addEventListener('click', function () { setCoord(loc.lat, loc.lon, loc.name) })
          box.appendChild(b)
        })
        if (!d.locations.length) box.innerHTML = '<span class="hint">暂无常用位置，去电脑控制台「设置 → 常用位置」添加。</span>'
      }).catch(function () { /* 常用位置拉不到不阻塞签到，只是不显示快捷选择 */ })
    }

    loadAccounts()
    loadLocChips()
        } else {
          showMsg(accountMsg, 'err', '❌ ' + ((d && d.message) || '添加失败'))
        }
      }).catch(function (e) {
        btn.classList.remove('disabled')
        showMsg(accountMsg, 'err', '❌ 网络请求异常：' + e.message)
      })
    })

    function handleFile(file) {
      if (!file) return
      if (file.type.indexOf('image/') !== 0) { showMsg(resultBox, 'err', '❌ 请选择图片文件'); return }
      if (window.URL && window.URL.createObjectURL) {
        preview.src = window.URL.createObjectURL(file)
        preview.style.display = 'block'
      }
      hideMsg(resultBox)
      confirmBox.style.display = 'none'
      qrToken = null
      showMsg(resultBox, 'loading', '正在上传并识别二维码…')
      fetch('/api/qr/decode' + qs(), { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } })
        .then(function (r) { return r.json() })
        .then(function (data) {
          if (data && data.ok) {
            qrToken = data.qrToken
            qrInfo.innerHTML =
              '活动编号：<b>' + esc(data.aid || '（未识别到，提交后可能失败）') + '</b><br>' +
              '签到凭证：<b>' + esc(data.encPreview || '') + '</b><br>' +
              '将为上方勾选的账号签到（默认全部）。确认无误后点下方按钮。'
            confirmBox.style.display = 'block'
            showMsg(resultBox, 'ok', '✅ ' + (data.message || '已识别二维码'))
          } else {
            showMsg(resultBox, 'err', '❌ ' + ((data && data.message) || '未能识别二维码'))
          }
        })
        .catch(function (err) {
          showMsg(resultBox, 'err', '❌ 网络请求异常：' + err.message)
        })
    }

    cameraInput.addEventListener('change', function () { handleFile(cameraInput.files && cameraInput.files[0]) })
    fileInput.addEventListener('change', function () { handleFile(fileInput.files && fileInput.files[0]) })

    function resetScanState() {
      cameraInput.value = ''
      fileInput.value = ''
      preview.style.display = 'none'
      confirmBox.style.display = 'none'
      hideMsg(resultBox)
      qrToken = null
    }

    el('reselectBtn').addEventListener('click', resetScanState)

    el('confirmBtn').addEventListener('click', function () {
      if (!qrToken) { showMsg(resultBox, 'err', '❌ 请先拍照或选择二维码图片'); return }
      var users = selectedUsernames()
      if (!users.length) { showMsg(resultBox, 'err', '❌ 请至少勾选一个签到账号'); return }
      var btn = this
      btn.classList.add('disabled')
      showMsg(resultBox, 'loading', '正在为 ' + users.length + ' 个账号签到…')
      api('/api/qr/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrToken: qrToken, usernames: users }),
      }).then(function (r) { return r.json() }).then(function (d) {
        btn.classList.remove('disabled')
        if (!d) { showMsg(resultBox, 'err', '❌ 服务端无响应'); return }
        if (d.expired) {
          qrToken = null
          confirmBox.style.display = 'none'
          showMsg(resultBox, 'err', '❌ ' + (d.message || '二维码凭证已过期，请重新拍照/上传'))
          return
        }
        var lines = (d.results || []).map(function (r) {
          return (r.success ? '✅ ' : '❌ ') + (r.accountName || r.account) + '：' + r.message
        }).join('\\n')
        if (d.allSuccess) {
          var okText = '✅ 全部签到成功\\n' + lines
          if (continuousOn) {
            // 连续扫码：清空状态准备下一张，再「尝试」自动唤起相机。
            // 注意：这里已是 fetch 回调、不在用户手势内，浏览器很可能静默拦截 click；
            // 因此无论唤起成败，都亮出「📷 继续扫下一张」按钮，点它（用户手势）一定能打开相机。
            qrToken = null
            confirmBox.style.display = 'none'
            preview.style.display = 'none'
            cameraInput.value = ''
            fileInput.value = ''
            continueBtn.style.display = 'block'
            showMsg(resultBox, 'ok', okText + '\\n🔁 连续扫码已开启：已清空，可继续扫下一张')
            try { cameraInput.click() } catch (_) { /* 被拦截就走按钮，不报错 */ }
          } else {
            qrToken = null
            confirmBox.style.display = 'none'
            showMsg(resultBox, 'ok', okText)
          }
        } else {
          showMsg(resultBox, 'err', '❌ 部分或全部账号签到失败（凭证 10 分钟内有效，可换账号点「确认签到」重试）\\n' + (lines || d.message || ''))
        }
      }).catch(function (e) {
        btn.classList.remove('disabled')
        showMsg(resultBox, 'err', '❌ 网络请求异常：' + e.message)
      })
    })

    loadAccounts()
  </script>
</body>
</html>`
  }

  /**
   * 控制台状态数据（实时获取）
   */
  getStatus(): ConsoleStatus {
    return this.statusProvider ? (this.statusProvider() as ConsoleStatus) : {}
  }

  stop() {
    this.server?.close()
  }
}

