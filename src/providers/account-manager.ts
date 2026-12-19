import { login, checkCookie, getUserInfo, type CookieCheck } from '../core/login'
import * as storage from './storage'
import { logger } from '../utils/logger'
import { retry } from '../utils/retry'
import type { Account, AccountMetaData } from '../types'

export class AccountManager {
  private accounts: Account[]
  private refreshTimer: NodeJS.Timeout | null = null
  private initialRefreshTimer: NodeJS.Timeout | null = null
  private cookieStates = new Map<string, CookieCheck>()
  /** 刷新失败回调（看门狗/通知用） */
  onRefreshFail: ((username: string, err: Error) => void) | null = null
  onRefreshSuccess: ((username: string) => void) | null = null

  constructor(accounts: Account[]) {
    this.accounts = accounts
  }

  /**
   * 检查并刷新所有账号的 Cookie
   */
  async checkAll(): Promise<void> {
    logger.info(`开始检查 ${this.accounts.length} 个账号的 Cookie...`)
    let failed = 0
    for (const account of this.accounts) {
      try { await this.refreshIfNeeded(account) } catch (e: any) {
        failed++
        logger.error(`账号 ${account.username} 刷新失败: ${e.message}`)
        this.onRefreshFail?.(account.username, e)
      }
    }
    if (failed) throw new Error(`${failed} 个账号检查失败`)
  }

  /**
   * 刷新单个账号（如果 Cookie 失效）
   * @param force 为 true 时忽略已有 Cookie 的有效性，直接重新登录（强制刷新用）
   */
  private async refreshIfNeeded(account: Account, force = false): Promise<void> {
    const meta = this.getMeta(account.username)

    if (!force && meta?.cookie) {
      const state = await checkCookie(meta.cookie)
      this.cookieStates.set(account.username, state)
      if (state === 'valid') {
        logger.success(`${meta.name} 的 Cookie 仍然有效`)
        return
      }
      if (state === 'unknown') {
        logger.warn(`${meta.name} 的 Cookie 校验请求未成功（网络或风控），本轮不重新登录，保留现有 Cookie`)
        return
      }
      logger.warn(`${account.username} 的 Cookie 已失效`)
    }

    // 优先使用配置中的 Cookie（绕过云端登录风控）
    if (!force && account.cookie) {
      logger.info(`使用配置文件中的 Cookie (${account.username})`)
      storage.set(`cookie_${account.username}`, account.cookie)
      storage.set(`uid_${account.username}`, account.uid || 0)
      storage.set(`fid_${account.username}`, account.fid || 0)

      const state = await checkCookie(account.cookie)
      this.cookieStates.set(account.username, state)
      if (state === 'unknown') {
        // 配置里手填的 Cookie 本来就是用来绕开登录风控的：校验请求失败时保留它，别去动密码登录
        logger.warn(`配置 Cookie 校验请求未成功（网络或风控），暂按有效继续使用`)
        if (!meta.cookie) this.onRefreshSuccess?.(account.username)
        return
      }
      if (state === 'valid') {
        try {
          const userInfo = await getUserInfo(account.cookie)
          storage.set(`name_${account.username}`, userInfo.name)
          storage.set(`schoolname_${account.username}`, userInfo.schoolname)
          if (userInfo.avatar) storage.set(`avatar_${account.username}`, userInfo.avatar)
          logger.success(`${userInfo.name} 的配置 Cookie 已生效`)
          if (!meta.cookie) this.onRefreshSuccess?.(account.username)
          return
        } catch (e: any) {
          logger.warn(`获取用户信息失败: ${e.message}，使用用户名代替`)
          storage.set(`name_${account.username}`, account.username)
          if (!meta.cookie) this.onRefreshSuccess?.(account.username)
          return
        }
      }
      logger.warn(`配置中的 Cookie 已失效，尝试重新登录...`)
    }

    // 重新登录
    const loginResult = await retry(
      () => login(account.username, account.password),
      { maxAttempts: 3, delayMs: 5000, label: `登录 ${account.username}` },
    )

    storage.set(`cookie_${account.username}`, loginResult.cookie)
    storage.set(`uid_${account.username}`, loginResult.uid)
    storage.set(`fid_${account.username}`, loginResult.fid)
    this.cookieStates.set(account.username, 'valid')

    // 获取用户信息
    try {
      const userInfo = await getUserInfo(loginResult.cookie)
      storage.set(`name_${account.username}`, userInfo.name)
      storage.set(`schoolname_${account.username}`, userInfo.schoolname)
      if (userInfo.avatar) storage.set(`avatar_${account.username}`, userInfo.avatar)
      logger.success(`${userInfo.name} 的凭据已刷新`)
    } catch (e: any) {
      storage.set(`name_${account.username}`, account.username)
      logger.warn(`登录成功但用户信息获取失败: ${e.message}`)
    }
    this.onRefreshSuccess?.(account.username)
  }

  /**
   * 获取账号元数据
   */
  getMeta(username: string): AccountMetaData {
    return {
      cookie: storage.get<string>(`cookie_${username}`) || '',
      uid: storage.get<number>(`uid_${username}`) || 0,
      fid: storage.get<number>(`fid_${username}`) || 0,
      name: storage.get<string>(`name_${username}`) || username,
      schoolname: storage.get<string>(`schoolname_${username}`) || '',
      avatar: storage.get<string>(`avatar_${username}`) || undefined,
    }
  }

  /** 写入账号头像（头像字段名未实测，取不到时调用方不会调本方法） */
  setAvatar(username: string, avatar: string): void {
    storage.set(`avatar_${username}`, avatar)
  }

  getCookieState(username: string): CookieCheck {
    return this.cookieStates.get(username) || 'unknown'
  }

  /**
   * 获取所有账号
   */
  getAccounts(): Account[] {
    return [...this.accounts]
  }

  /**
   * 运行时热添加账号（手机端新增他人账号用）。
   *
   * 调用方（index.ts 的 addAccount 回调）负责先 login() 验明身份、把 Cookie 写进
   * storage 并落盘 config.yaml；这里只接管内存里的账号列表，已存在同名账号返回 false。
   * 不重启的原因：账号列表、课程拉取、签到处理器都读这份内存列表，启动时那份
   * config.accounts 只是初始快照。
   */
  addAccount(account: Account): boolean {
    if (this.accounts.some(a => String(a.username) === String(account.username))) return false
    this.accounts.push(account)
    return true
  }

  /** 是否已存在该账号（热添加前去重用） */
  hasAccount(username: string): boolean {
    return this.accounts.some(a => String(a.username) === String(username))
  }

  /**
   * 外部已完成登录后，直接登记会话（手机端热添加账号用）。
   *
   * 调用方已调 login() 拿到有效 Cookie，这里只写 storage 并把 Cookie 状态记为 valid，
   * 避免再打一次校验请求；同时触发 onRefreshSuccess，让登录恢复逻辑能刷新课程。
   */
  registerSession(username: string, cookie: string, uid: number, fid: number, name: string, schoolname: string): void {
    storage.set(`cookie_${username}`, cookie)
    storage.set(`uid_${username}`, uid)
    storage.set(`fid_${username}`, fid)
    storage.set(`name_${username}`, name)
    storage.set(`schoolname_${username}`, schoolname)
    this.cookieStates.set(username, 'valid')
    this.onRefreshSuccess?.(username)
  }

  /**
   * 启动 Cookie 定时自动刷新
   *
   * 旧实现只在启动时校验一次 Cookie；运行中途 Cookie 过期会导致静默签到失败。
   * 这里周期性校验并刷新每个账号的 Cookie（默认 6 小时一次）。
   * 首次调度会延迟一个随机时间，避免多个进程同时打登录接口。
   *
   * @param intervalMs 刷新间隔，默认 6 小时
   * @param opts.initialDelayMs 首次刷新延迟；缺省 0~60 秒错峰
   * @param opts.checkOnly 只校验不重登：Cookie 失效时只记状态并回调 onRefreshFail，
   *                       不走密码登录 —— 学习通对密码登录有风控，主动重登可能把可用会话挤掉
   */
  startAutoRefresh(
    intervalMs: number = 6 * 60 * 60 * 1000,
    opts?: { initialDelayMs?: number; checkOnly?: boolean },
  ) {
    if (this.refreshTimer) return
    const initialDelay = opts?.initialDelayMs ?? Math.floor(Math.random() * 60000) // 缺省 0~60s 错峰
    const run = (): void => {
      const p = opts?.checkOnly ? this.checkAllOnly() : this.refreshAll()
      p.catch(e => logger.error('Cookie 定时刷新出错', e))
    }
    this.refreshTimer = setInterval(run, intervalMs)
    // 不阻塞启动：用一次性定时器错峰触发首次刷新
    this.initialRefreshTimer = setTimeout(() => {
      this.initialRefreshTimer = null
      run()
    }, initialDelay)
    logger.info(
      `已启动 Cookie 自动刷新（间隔 ${Math.round(intervalMs / 60000)} 分钟${opts?.checkOnly ? '，只校验不重登' : ''}）`,
    )
  }

  /** 停止 Cookie 定时刷新（重建 AccountManager 时必须先调用，避免旧定时器泄漏） */
  stopAutoRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
    if (this.initialRefreshTimer) {
      clearTimeout(this.initialRefreshTimer)
      this.initialRefreshTimer = null
    }
  }

  /** 立即校验并刷新所有账号（由定时任务或外部调用） */
  async refreshAll(): Promise<void> {
    for (const account of this.accounts) {
      try {
        await this.refreshIfNeeded(account)
      } catch (e: any) {
        logger.error(`账号 ${account.username} 刷新失败: ${e.message}`)
        this.onRefreshFail?.(account.username, e)
      }
    }
  }

  /**
   * 只刷新一个账号的登录态（单账号会话失效恢复用）。
   * 与 checkAll 同一套三态判断与重登逻辑，只是只处理这一个账号。
   */
  async refreshOne(username: string): Promise<void> {
    const account = this.accounts.find((a) => String(a.username) === String(username))
    if (!account) throw new Error(`账号不存在：${username}`)
    try {
      await this.refreshIfNeeded(account)
    } catch (e: any) {
      logger.error(`账号 ${account.username} 刷新失败: ${e.message}`)
      this.onRefreshFail?.(account.username, e)
      throw e
    }
  }

  /**
   * 定时校验用：只查各账号 Cookie 还在不在，不重登。
   * 三态判断与 refreshIfNeeded 一致：valid 放行、unknown（网络 / 风控）保留现有 Cookie 不动、
   * invalid 只报告（学习通对密码登录有风控，定时校验不主动重登）。
   */
  async checkAllOnly(): Promise<void> {
    for (const account of this.accounts) {
      try {
        await this.checkCookieOnly(account)
      } catch (e: any) {
        logger.error(`账号 ${account.username} Cookie 校验失败: ${e.message}`)
        this.onRefreshFail?.(account.username, e)
      }
    }
  }

  private async checkCookieOnly(account: Account): Promise<void> {
    const meta = this.getMeta(account.username)
    if (!meta?.cookie) {
      logger.warn(`${account.username} 本地没有登录态，定时校验跳过`)
      return
    }
    const state = await checkCookie(meta.cookie)
    this.cookieStates.set(account.username, state)
    if (state === 'valid') {
      logger.success(`${meta.name} 的 Cookie 仍然有效`)
      return
    }
    if (state === 'unknown') {
      logger.warn(`${meta.name} 的 Cookie 校验请求未成功（网络或风控），本轮不处理，保留现有 Cookie`)
      return
    }
    logger.warn(`${meta.name} 的 Cookie 已失效（定时校验不自动重登，请手动重新登录该账号）`)
    this.onRefreshFail?.(account.username, new Error('登录态已失效，请重新登录该账号'))
  }
}
