import { CheckinEngine } from '../core/checkin-engine'
import * as fs from 'fs'
import * as path from 'path'
import { logger } from '../utils/logger'
import { randomDelay } from '../utils/anti-detect'
import { retry } from '../utils/retry'
import { DEFAULTS } from '../constants'
import type { AccountMetaData, CheckinInfo, CheckinResult, AppConfig } from '../types'
import type { AccountManager } from '../providers/account-manager'
import * as storage from '../providers/storage'
import { isSuccessfulMessage } from '../utils/checkin-result'

/** 统一成功判定：成功 / 签到成功 / 您已签到（重复提交但已签过，视同成功） */
function isSuccessMessage(result: string): boolean {
  return isSuccessfulMessage(result)
}

/**
 * 签到处理器：协调多账号签到、延迟、重试、历史记录
 */
export class CheckinHandler {
  private config: AppConfig
  private accountManager: AccountManager
  private history: CheckinResult[] = []
  /** 签到后二次核对开关（默认开启） */
  private verifyEnabled: boolean

  constructor(config: AppConfig, accountManager: AccountManager) {
    this.config = config
    this.accountManager = accountManager
    const raw: any = storage.get('checkinHistory')
    // 实测：superstar-data.json 里 checkinHistory 被改成字符串后，
    // `this.history.push(...)` 会抛 TypeError（字符串没有 push），签到流程中途炸。
    // 修复前先把原件另存一份，再把修复结果排队落盘，避免每次启动重复告警。
    if (Array.isArray(raw)) {
      const valid = raw.filter((r: any) => !!r && typeof r === 'object' && !Array.isArray(r))
      if (valid.length !== raw.length) {
        logger.warn(`签到历史里有 ${raw.length - valid.length} 条记录格式异常，已忽略（原件已备份）`)
        storage.preserveCorruptFile('checkinHistory 内含格式异常记录')
        this.history = valid as CheckinResult[]
        storage.set('checkinHistory', this.history)
      } else {
        this.history = raw as CheckinResult[]
      }
    } else if (raw !== null && raw !== undefined) {
      logger.warn('签到历史数据格式异常（不是列表），已从空记录开始（原件已备份）')
      storage.preserveCorruptFile('checkinHistory 不是列表')
      this.history = []
      storage.set('checkinHistory', this.history)
    } else {
      this.history = []
    }
    this.verifyEnabled = config.checkin.verify?.enabled !== false
    // 根据配置启用 UA 轮换（防检测增强）
    CheckinEngine.useragentRotation = config.checkin.antiDetect.enabled && config.checkin.antiDetect.useragentRotation
  }

  /**
   * 二次核对：提交成功后再次查询平台，确认账号已真正签到。
   * 核对失败会补交一次；补交仍无法确认时如实标注（不冒充成功，也不把提交结果谎报为失败）。
   */
  private async verifyAfterCheckin(
    meta: AccountMetaData,
    aid: string,
    courseId: number,
    classId: number,
    info: CheckinInfo,
    enc: string,
    result: string,
  ): Promise<string> {
    if (!this.verifyEnabled) return result
    try {
      const v = await CheckinEngine.verifyCheckin(meta.cookie, aid)
      if (!v.checked) return result + ' [已提交，核对暂不可用]'
      if (v.signed) return result + ' [已核对✓]'
      // 提交返回成功但平台显示未签到：补交一次再核对
      logger.warn(`${meta.name}: 提交成功但核对未通过，自动补交一次`)
      await randomDelay(2, 5)
      const retried = info.type === 'qr'
        ? await CheckinEngine.qrCheckin(meta, aid, enc)
        : await this.executeCheckin(meta, aid, courseId, classId, info)
      if (isSuccessMessage(retried)) {
        const v2 = await CheckinEngine.verifyCheckin(meta.cookie, aid)
        if (v2.checked && v2.signed) return result + ' [补交后已核对✓]'
      }
      return result + ' [⚠ 提交成功但平台未确认已签到，请手动检查]'
    } catch (e: any) {
      logger.warn(`${meta.name} 二次核对异常: ${e.message}`)
      return result + ' [核对失败]'
    }
  }

  /**
   * 处理一次签到事件（所有账号，或只处理指定的账号）
   *
   * @param usernames 只给这些账号签（手机端「多账号同时在线」用：只有选了这门课的账号才签）。
   *                  不传或传空数组 = 全部账号（桌面端原有行为）。
   */
  async handle(
    aid: string,
    courseId: number,
    classId: number,
    courseName: string,
    checkinInfo: CheckinInfo,
    usernames?: string[],
  ): Promise<CheckinResult[]> {
    const startTime = Date.now()
    const results: CheckinResult[] = []

    // 随机延迟（防检测）
    if (this.config.checkin.antiDetect.enabled && this.config.checkin.antiDetect.randomDelay) {
      const { min, max } = this.config.checkin.delay
      logger.info(`随机延迟 ${min}~${max} 秒后签到...`)
      await randomDelay(min, max)
    }

    const wanted = Array.isArray(usernames) ? new Set(usernames.map((u) => String(u))) : null
    // 遍历所有账号
    for (const account of this.accountManager.getAccounts()) {
      if (wanted && wanted.size > 0 && !wanted.has(String(account.username))) continue
      const meta = this.accountManager.getMeta(account.username)

      try {
        const result = await retry(
          () => this.executeCheckin(meta, aid, courseId, classId, checkinInfo),
          {
            maxAttempts: this.config.checkin.retry.maxAttempts,
            delayMs: this.config.checkin.retry.delayMs,
            label: `签到 ${meta.name}`,
          },
        )

        // 只有提交成功才进行二次核对；失败结果不能标成“已提交”，也不能触发补交。
        const verifiedMsg = isSuccessMessage(result)
          ? await this.verifyAfterCheckin(meta, aid, courseId, classId, checkinInfo, '', result)
          : result

        const cr: CheckinResult = {
          account: account.username,
          accountName: meta.name,
          success: isSuccessMessage(verifiedMsg),
          message: verifiedMsg,
          type: checkinInfo.type,
          courseName,
          aid,
          duration: Date.now() - startTime,
          timestamp: Date.now(),
        }

        results.push(cr)
        logger.info(`${meta.name}: ${cr.success ? '成功' : cr.message}`)
      } catch (e: any) {
        const cr: CheckinResult = {
          account: account.username,
          accountName: meta.name,
          success: false,
          message: `异常: ${e.message}`,
          type: checkinInfo.type,
          courseName,
          aid,
          timestamp: Date.now(),
        }
        results.push(cr)
        logger.error(`${meta.name} 签到失败: ${e.message}`)
      }
    }

    if (results.length) {
      this.history.push(...results)
      if (this.history.length > DEFAULTS.MAX_HISTORY) this.history = this.history.slice(-DEFAULTS.MAX_HISTORY)
      storage.set('checkinHistory', this.history)
    }

    return results
  }

  private async executeCheckin(
    account: AccountMetaData,
    aid: string,
    courseId: number,
    classId: number,
    info: CheckinInfo,
  ): Promise<string> {
    switch (info.type) {
      case 'location':
        return CheckinEngine.geoCheckin(
          account, aid, courseId, classId,
          info.location,
          this.config.geo.locations,
          this.config.geo.providers,
          this.config.geo.locationRadius,
          { gpsDrift: this.config.checkin.antiDetect.enabled && this.config.checkin.antiDetect.gpsDrift },
        )

      case 'qr':
        throw new Error('二维码签到需要提供 enc 参数，请拖拽/上传二维码图片提交')

      case 'normal':
      default:
        return CheckinEngine.simpleCheckin(account, aid, { courseId, classId })
    }
  }

  /**
   * 处理二维码签到（全部账号；手机上传页 / 钉钉群 / qrcode 目录的默认行为）
   */
  async handleQr(aid: string, enc: string, courseName = '二维码签到'): Promise<CheckinResult[]> {
    return this.handleQrForAccounts(aid, enc, [], courseName)
  }

  /**
   * 处理二维码签到（只签指定的账号；手机端「帮别人扫码」用）。
   *
   * @param usernames 要签到的账号（手机号）；空数组 = 全部账号（与 handleQr 相同）
   * @returns 每个账号一条结果；usernames 里写了不存在的账号时，该账号单独返回一条失败结果，不抛错
   */
  async handleQrForAccounts(
    aid: string,
    enc: string,
    usernames: string[],
    courseName = '二维码签到',
  ): Promise<CheckinResult[]> {
    const all = this.accountManager.getAccounts()
    const wanted = Array.isArray(usernames) ? [...new Set(usernames.map(u => String(u)))] : []
    const results: CheckinResult[] = []

    if (wanted.length === 0) {
      for (const account of all) {
        results.push(await this.signQrForAccount(account, aid, enc, courseName))
      }
    } else {
      for (const username of wanted) {
        const account = all.find(a => String(a.username) === username)
        if (!account) {
          results.push({
            account: username,
            accountName: username || '未知账号',
            success: false,
            message: '账号不存在（可能已被删除，请刷新账号列表后重试）',
            type: 'qr',
            courseName,
            aid,
            timestamp: Date.now(),
          })
          continue
        }
        results.push(await this.signQrForAccount(account, aid, enc, courseName))
      }
    }

    if (results.length) {
      this.history.push(...results)
      if (this.history.length > DEFAULTS.MAX_HISTORY) this.history = this.history.slice(-DEFAULTS.MAX_HISTORY)
      storage.set('checkinHistory', this.history)
    }
    return results
  }

  /** 单个账号的二维码签到（含重试与二次核对） */
  private async signQrForAccount(
    account: { username: string },
    aid: string,
    enc: string,
    courseName: string,
  ): Promise<CheckinResult> {
    const meta = this.accountManager.getMeta(account.username)
    try {
      const result = await retry(
        () => CheckinEngine.qrCheckin(meta, aid, enc),
        {
          maxAttempts: this.config.checkin.retry.maxAttempts,
          delayMs: Math.min(this.config.checkin.retry.delayMs, 3000),
          label: `二维码签到 ${meta.name}`,
        },
      )
      const finalMsg = isSuccessMessage(result)
        ? await this.verifyAfterCheckin(meta, aid, 0, 0, { type: 'qr' } as CheckinInfo, enc, result)
        : result
      return {
        account: account.username,
        accountName: meta.name,
        success: isSuccessMessage(finalMsg),
        message: finalMsg,
        type: 'qr',
        courseName,
        aid,
        timestamp: Date.now(),
      }
    } catch (e: any) {
      return {
        account: account.username,
        accountName: meta.name,
        success: false,
        message: e.message,
        type: 'qr',
        courseName,
        aid,
        timestamp: Date.now(),
      }
    }
  }

  getHistory(): CheckinResult[] {
    return [...this.history].reverse()
  }

  /** 清空签到历史（软件内「清空记录」用）；清空前先备份，误点不至于把记录永久丢掉 */
  clearHistory(): string {
    const backup = this.backupHistory()
    this.history = []
    storage.set('checkinHistory', this.history)
    logger.info(backup ? `签到历史已清空，备份在 ${backup}` : '签到历史已清空（原本没有记录）')
    return backup
  }

  /**
   * 备份当前历史到 dataDir/history-backups/，只保留最近 5 份。
   * 备份写不下去就直接失败：清空是不可逆操作，不能「备份没成功但记录没了」。
   */
  private backupHistory(): string {
    if (!this.history.length) return ''
    const dir = path.join(this.config.storage.dataDir, 'history-backups')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = path.join(dir, `checkin-history-${stamp}.json`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify(this.history, null, 2), 'utf-8')
    try {
      const all = fs.readdirSync(dir).filter((f) => f.startsWith('checkin-history-') && f.endsWith('.json')).sort()
      for (const f of all.slice(0, Math.max(0, all.length - 5))) fs.rmSync(path.join(dir, f), { force: true })
    } catch (e: any) {
      logger.warn(`清理旧的历史备份失败: ${e.message}`)
    }
    return file
  }
}
