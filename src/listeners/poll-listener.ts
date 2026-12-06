import { logger } from '../utils/logger'
import { getCourseActivities, shouldPollActivity, type ActivityItem, type CourseInfo } from '../core/course'
import { recordSigninTime } from '../providers/signin-window'
import { isProcessed, trimProcessed } from '../providers/sign-state'

type ActivityHandler = (activeId: string, courseId: number, classId: number, courseName: string) => void
/** 单门课程扫描健康回调：ok=false 表示本轮该课扫描失败（连续失败会反映到 UI 状态列） */
type HealthHandler = (courseId: string, ok: boolean) => void

/** 瞬时错误（网关 502/5xx/网络中断）需要重试；4xx 等确定性错误直接失败 */
function isTransientError(e: any): boolean {
  const status = e?.response?.status
  return !status || status === 502 || status === 503 || status === 504 || status === 500
}

/**
 * 轮询监听器：定时检查课程活动列表，发现新的签到活动
 *
 * 去重：只调用 isProcessed 做「只查不标」判断，真正的标记由 processCheckin 统一完成。
 * 注意：不能在这里调用 markProcessed 直接标记——否则 processCheckin 内部二次判重
 * 会把轮询发现的签到全部跳过（此前纯 poll 模式 100% 漏签的回归 bug）。
 */
export class PollListener {
  private timer: NodeJS.Timeout | null = null
  /** stop() 与「在途的那一轮」之间需要同步：只清 timer 的话，正在 await 的轮询结束后会再排一次，监听器复活 */
  private running = false
  private interval: number
  /** 随机抖动（毫秒）：每次轮询在固定间隔上叠加 0~jitter 随机值，降低规律性（防风控） */
  private jitterMs: number
  private handler: ActivityHandler | null = null
  private healthHandler: HealthHandler | null = null
  /**
   * 拉取单门课活动列表的函数（默认走真实接口）。
   * 可注入假函数做无账号自测：构造时传入即可，不影响正常启动。
   */
  private fetchFn: (cookie: string, courseId: string, classId: string) => Promise<ActivityItem[]>
  /**
   * 每轮扫描前动态决定某门课是否要查（运行时可变：控制台开关、结课停用、时段过滤都走它）。
   * 取代此前「启动时传入固定 courses 数组」的做法 —— 那样任何改动都必须重启才生效。
   */
  private shouldPoll: ((course: CourseInfo) => boolean) | null = null

  constructor(
    intervalMs: number = 30000,
    jitterMs: number = 15000,
    fetchFn?: (cookie: string, courseId: string, classId: string) => Promise<ActivityItem[]>,
  ) {
    this.interval = intervalMs
    this.jitterMs = jitterMs
    this.fetchFn = fetchFn || getCourseActivities
  }

  onActivity(handler: ActivityHandler) {
    this.handler = handler
  }

  /** 注册课程扫描健康回调（成功/失败都会上报，供 UI 展示"扫描异常"） */
  onHealth(handler: HealthHandler) {
    this.healthHandler = handler
  }

  /** 单门课程拉活动：瞬时错误（502/网络抖动）等 1.2s 重试一次，仍失败才抛错 */
  private async fetchWithRetry(cookie: string, course: CourseInfo): Promise<ActivityItem[]> {
    try {
      return await this.fetchFn(cookie, course.courseId, course.classId)
    } catch (e: any) {
      if (!isTransientError(e)) throw e
      logger.warn(`轮询 ${course.courseName} 瞬时失败(${e.response?.status || e.code})，1.2s 后重试...`)
      await new Promise(r => setTimeout(r, 1200))
      return this.fetchFn(cookie, course.courseId, course.classId)
    }
  }

  start(cookie: string | (() => string), courses: CourseInfo[], shouldPoll?: (course: CourseInfo) => boolean) {
    this.shouldPoll = shouldPoll || null
    logger.info(`轮询监听已启动, 间隔 ${this.interval / 1000}s, 监控 ${courses.length} 门课程`)

    const poll = async () => {
      /** 本轮开始时刻：用于区分「本轮新出现的签到」与历史活动（详见下方记录逻辑） */
      const pollStartedAt = Date.now()
      for (const course of courses) {
        // 运行时过滤：控制台关掉的课、已结课、当前不在签到时段内的课都不发请求
        if (this.shouldPoll && !this.shouldPoll(course)) continue
        try {
          const currentCookie = typeof cookie === 'function' ? cookie() : cookie
          if (!currentCookie) throw new Error('账号尚未登录')
          const activities = await this.fetchWithRetry(currentCookie, course)
          if (!this.running || (this.shouldPoll && !this.shouldPoll(course))) continue

          this.healthHandler?.(course.courseId, true)

          for (const act of activities) {
            if (!this.running || (this.shouldPoll && !this.shouldPoll(course))) break
            // 只处理签到活动（activeType=2 或 activeType=0 但名字含"签到"）
            const isCheckin = act.activeType === 2 ||
              (act.activeType === 0 && act.name?.includes('签到'))

            /**
             * 学习「这门课什么时候发签到」——只在**本轮新出现**（发布时间晚于本次
             * 轮询开始）时记录，否则服务重启后第一轮会把几十条历史活动的时间全灌进去，
             * 样本立刻被历史数据污染。
             * 用 startTime 作为发布时刻的近似（签到一般发布即开始）。
             */
            if (isCheckin && act.startTime > pollStartedAt && act.startTime <= Date.now()) {
              recordSigninTime(course.courseId, act.startTime)
            }

            // 已结束的历史签到不处理：活动列表会把它们一并返回，
            // 修好 classId 后会第一次被读到（见 course.ts shouldPollActivity 注释）
            if (isCheckin && !shouldPollActivity(act)) {
              logger.debug(`跳过已结束签到: ${course.courseName} - ${act.name} (aid: ${act.activeId})`)
              continue
            }

            // 只查不标：已处理（含 IM 已处理的情况）则跳过，标记交给 processCheckin
            if (isCheckin && !isProcessed(act.activeId)) {
              logger.info(`发现新签到: ${course.courseName} - ${act.name} (aid: ${act.activeId})`)
              this.handler?.(
                act.activeId,
                Number(course.courseId),
                Number(course.classId),
                course.courseName,
              )
            }
          }
        } catch (e: any) {
          this.healthHandler?.(course.courseId, false)
          logger.error(`轮询 ${course.courseName} 失败: ${e.message}`)
        }
      }

      // 清理旧记录防止内存泄漏
      trimProcessed(1000)
    }

    // 首次执行 + 后续定时执行统一走 chain（间隔带随机抖动，防规律性被风控识别）
    const scheduleNext = () => {
      const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0
      this.timer = setTimeout(chain, this.interval + jitter)
    }
    const chain = async () => {
      if (!this.running) return
      await poll()
      // 轮询途中被 stop()：不要续排，否则「已停止」的监听器会自己复活并重复轮询
      if (!this.running) return
      if (this.timer) clearTimeout(this.timer)
      scheduleNext()
    }
    this.running = true
    chain()
  }

  /** 动态调整轮询间隔（毫秒）：智能轮询在白天/夜间切换时调用，下一轮生效 */
  setInterval(intervalMs: number) {
    this.interval = Math.max(5000, intervalMs)
    logger.info('轮询间隔已调整为 ' + (this.interval / 1000) + 's')
  }

  /** 动态调整轮询抖动（毫秒）：与 setInterval 配对，上课时段加密时同步收窄 */
  setJitter(jitterMs: number) {
    this.jitterMs = Math.max(0, Math.min(60000, jitterMs))
  }

  stop() {
    this.running = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      logger.info('轮询监听已停止')
    }
  }
}
