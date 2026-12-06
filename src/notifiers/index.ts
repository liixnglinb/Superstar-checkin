import { logger } from '../utils/logger'
import { minutesOf } from '../utils/validate'

export interface Notifier {
  send(title: string, content: string): Promise<void>
}

/**
 * 通知管理器：只保留桌面通知（唯一通知渠道）。
 * 外部通知渠道（PushPlus / Bark / 钉钉机器人 / 邮件 / Telegram / 飞书 / 企业微信 / Server酱）
 * 已于 2026-12-06 按 Kai 的决定删除。
 */
export class NotificationManager {
  private notifiers: Map<string, Notifier> = new Map()
  private desktopEnabled: boolean
  private quiet: { enabled: boolean; start: string; end: string }
  private quietWarned = false

  constructor(opts: { desktop?: boolean; quiet?: { enabled: boolean; start: string; end: string } } = {}) {
    this.desktopEnabled = opts.desktop !== false
    this.quiet = opts.quiet || { enabled: false, start: '23:00', end: '07:00' }

    if (this.desktopEnabled) {
      this.notifiers.set('desktop', new DesktopNotifier())
      logger.info('桌面通知已启用（免打扰: ' + (this.quiet.enabled ? `${this.quiet.start}~${this.quiet.end}` : '关闭') + '）')
    }

    logger.info(`已启用 ${this.notifiers.size} 个通知通道`)
  }

  /**
   * 桌面通知开关即时生效（P1-3）：保存设置后不用重启——开则注册 desktop 通道，
   * 关则摘掉；只改内存里的通道表。
   */
  setDesktopEnabled(on: boolean): void {
    this.desktopEnabled = on
    if (on) {
      if (!this.notifiers.has('desktop')) this.notifiers.set('desktop', new DesktopNotifier())
      logger.info('桌面通知已开启（即时生效）')
    } else {
      this.notifiers.delete('desktop')
      logger.info('桌面通知已关闭（即时生效）')
    }
  }

  /** 免打扰时段即时生效（与 setDesktopEnabled 同一批保存里一起应用） */
  setQuiet(quiet: { enabled: boolean; start: string; end: string }): void {
    this.quiet = quiet
  }

  /** 当前是否处于免打扰时段 */
  inQuietHours(now = new Date()): boolean {
    if (!this.quiet.enabled) return false
    const cur = now.getHours() * 60 + now.getMinutes()
    // 手改过的 config.yaml 里可能出现 abc / 99:99 / 25:00，这类值会静默把窗口算窄或移位，
    // 表现为「说好的免打扰没生效」；这里显式判无效并按不免打扰处理。
    const start = minutesOf(this.quiet.start || '23:00')
    const end = minutesOf(this.quiet.end || '07:00')
    if (Number.isNaN(start) || Number.isNaN(end)) {
      if (!this.quietWarned) {
        this.quietWarned = true
        logger.warn(`免打扰时段配置无效（${this.quiet.start}~${this.quiet.end}），本次按不免打扰处理，请在设置页重新填写`)
      }
      return false
    }
    if (start === end) return false
    return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end)
  }

  async notify(title: string, content: string): Promise<void> {
    // 免打扰时段内不弹桌面通知
    const quietNow = this.inQuietHours()
    const results = await Promise.allSettled(
      Array.from(this.notifiers.entries()).map(async ([name, notifier]) => {
        if (name === 'desktop' && quietNow) {
          logger.debug(`免打扰时段，跳过桌面通知: ${title}`)
          return
        }
        try {
          await notifier.send(title, content)
          logger.debug(`${name} 通知已发送: ${title}`)
        } catch (e: any) {
          logger.error(`${name} 通知发送失败: ${e.message}`)
          throw e
        }
      }),
    )

    const failed = results.filter(r => r.status === 'rejected')
    if (failed.length === this.notifiers.size && this.notifiers.size > 0) {
      logger.error(`全部 ${this.notifiers.size} 个通知通道均发送失败，用户可能无法收到: ${title}`)
    }
  }
}

// ============ 桌面通知（Electron 内置，唯一保留的通知渠道） ============

class DesktopNotifier implements Notifier {
  async send(title: string, content: string): Promise<void> {
    // 仅 Electron 主进程环境可用；纯 Node 运行（如 SEA 单文件版）自动跳过
    try {
      if (!process.versions.electron) return
      const electron = require('electron') as any
      const Notification = electron.Notification
      if (!Notification || !Notification.isSupported()) return
      const n = new Notification({ title, body: content, silent: false })
      n.show()
    } catch (e: any) {
      logger.debug(`桌面通知不可用: ${e.message}`)
    }
  }
}
