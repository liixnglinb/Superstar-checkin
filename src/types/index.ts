// ===================== 账号与用户 =====================

export interface Account {
  username: string
  password: string
  cookie?: string  // 浏览器预获取的 Cookie（跳过登录）
  uid?: number
  fid?: number
  /**
   * 别名（个性配置）：控制台与手机上传页优先显示别名，而不是真实姓名/手机号。
   * 仅用于展示，不参与登录与签到；留空 = 用真实姓名。
   */
  alias?: string
}

export interface AccountMetaData {
  cookie: string
  name: string
  schoolname: string
  uid: number
  fid: number
}

export interface LoginResult {
  cookie: string
  uid: number
  fid: number
}

export interface UserInfo {
  uid: number
  name: string
  schoolname: string
  phone: string
  /**
   * 学习通下发的 IM 加密口令（msg.accountInfo.imAccount.password，DES 密文十六进制串）。
   * 用于向环信换取 IM access_token（见 providers/im-token.ts）；拿不到时 IM 通道不可用，
   * 但不影响登录与签到本身。注意：这是服务端加密串，内存保存即可，绝不写日志。
   */
  imEncryptedPassword?: string
}

// ===================== 签到相关 =====================

export type CheckinType = 'normal' | 'qr' | 'location'

export interface GeoLocation {
  courseId: number | string
  lat: number
  lon: number
  address: string
  onlyOnWeekdays?: number[]
}

export interface CheckinInfo {
  type: CheckinType
  location?: GeoLocation & { range: string }
}

export interface CheckinResult {
  account: string
  accountName: string
  success: boolean
  message: string
  type: CheckinType
  courseName?: string
  aid: string
  duration?: number
  /** 签到发生时间戳（今日统计/日报用） */
  timestamp?: number
}

export interface CheckinRecord {
  time: string
  aid: string
  courseName: string
  type: string
  result: string
  account: string
  timestamp: number
}

// ===================== IM 消息 =====================

export interface ImMessage {
  id: string
  type: string
  from: string
  to: string
  data: string
  ext: {
    attachment?: {
      attachmentType: number
      att_chat_course: {
        aid: number
        atype: number
        atypeName: string
        courseInfo: {
          bbsid: string
          classid: number
          courseid: string
          coursename: string
        }
        logo: string
        pcUrl: string
        title: string
        url: string
      }
    }
  }
}

// ===================== API 响应 =====================

export interface LoginReturn {
  mes: string
  type: number
  url: string
  status: boolean
}

export interface CheckinDetailRet {
  result: number
  msg: string
  data: {
    id: number
    otherId: number
    ifphoto: number
    ifopenAddress: number
    locationText: string
    locationLatitude: string
    locationLongitude: string
    locationRange: string
    [key: string]: any
  }
}

// ===================== 配置 =====================

export interface AppConfig {
  /** 学期开始日期（'YYYY-MM-DD'，周一为周首的那一周为第 1 周），用于计算教学周；未配置时不显示周数 */
  semesterStart?: string
  /** 代理地址（如 http://127.0.0.1:7890）；留空或省略则不使用代理。
   *  用于把登录/签到请求走住宅代理，规避数据中心 IP 被学习通风控的问题。 */
  proxy?: string
  accounts: Account[]
  listener: {
    mode: 'im' | 'poll' | 'hybrid'
    pollInterval: number
    /** 轮询随机抖动（秒）：每次轮询在固定间隔上叠加 0~jitter 随机延迟，降低被风控识别的规律性；0 = 关闭 */
    pollJitter?: number
  }
  checkin: {
    delay: { min: number; max: number }
    retry: { maxAttempts: number; delayMs: number }
    /** 签到后二次核对：提交成功后查询平台确认已签到（默认开启） */
    verify?: { enabled: boolean }
    /** 模拟人类延迟：检测到签到后随机等待一段时间再提交，避免秒签被怀疑 */
    humanDelay?: { enabled: boolean; minSeconds: number; maxSeconds: number }
    /** 签到前确认：检测到签到后先弹通知倒计时，用户可取消，超时自动签 */
    confirmBefore?: { enabled: boolean; waitSeconds: number }
    antiDetect: {
      enabled: boolean
      randomDelay: boolean
      useragentRotation: boolean
      gpsDrift: boolean
    }
  }
  geo: {
    locations: GeoLocation[]
    providers: {
      amapKey?: string
      baiduKey?: string
    }
    /** 位置签到半径（米）：以老师发布坐标为中心生成签到点，默认 10 */
    locationRadius?: number
  }
  notify: {
    channels: NotifyChannel[]
    /** 桌面通知（软件自带弹窗）：默认开启，false 关闭 */
    desktop?: boolean
    /**
     * 收到签到响铃：发现新签到任务时额外发一条桌面通知（桌面通知自带系统提示音，即为响铃）。
     * 默认 false（旧配置缺失时不响铃）；免打扰时段内同样不弹，与桌面通知共用同一静默规则。
     */
    ringOnNewSignin?: boolean
    /** 免打扰时段：期间不弹桌面通知（签到照常进行） */
    quiet?: {
      enabled: boolean
      /** 开始时间 HH:mm，如 23:00 */
      start: string
      /** 结束时间 HH:mm，如 07:00 */
      end: string
    }
  }
  /** 每日签到日报：每天固定时间推送当日签到总结 */
  report?: {
    enabled: boolean
    /** 推送小时（0~23），默认 22 */
    hour: number
    /** 每周签到周报：每周日推送本周统计（默认开启） */
    weekly?: boolean
  }
  /** 课程备注：courseId -> 备注文本 */
  courseNotes?: Record<string, string>
  /**
   * 界面偏好（纯展示，不影响签到行为；旧配置缺失时全部按默认 false 处理）。
   * collapseSigninDetails：历史记录页的日历详情默认折叠，点「展开详情」再看。
   */
  ui?: {
    collapseSigninDetails?: boolean
  }
  /** 每日课前预检查：每天固定时间检查 Cookie 有效性和网络连通性，有问题提前推送 */
  preCheck?: {
    enabled: boolean
    /** 检查小时（0~23），默认 7 */
    hour: number
  }
  /** 智能轮询：白天用短间隔，夜间用长间隔，减少无效请求 */
  smartPoll?: {
    enabled: boolean
    /** 白天开始小时，默认 8 */
    dayStart: number
    /** 白天结束小时，默认 22 */
    dayEnd: number
    /** 夜间间隔倍数，默认 3 */
    nightMultiplier: number
  }
  dingtalk?: {
    appKey: string
    appSecret: string
    publicUrl?: string
    /**
     * 钉钉 Stream 模式接收图片（推荐）。
     * 用「企业内部应用机器人」的长连接接收群里的图片消息，无需公网地址、无需内网穿透：
     * 软件主动向外连 wss-open-connection.dingtalk.com，你在群里发图即自动识别签到。
     */
    stream?: {
      enabled: boolean
      /** 输出 SDK 调试日志（排查连不上/收不到消息时打开） */
      debug?: boolean
    }
  }
  ocr?: {
    provider: 'tencent' | 'local'
    tencent?: { secretId: string; secretKey: string }
  }
  web?: {
    port: number
    /** 服务监听地址；默认 127.0.0.1，设置为 0.0.0.0 时必须通过 token 访问 */
    host?: string
    /** 监听剪贴板中的二维码图片，复制截图后自动识别签到 */
    watchClipboard?: boolean
    /**
     * 全局热键：复制二维码图片后按下即签到（钉钉图片通道的备用入口）。
     * 例 'Control+Alt+Q'（默认）；设为空字符串则关闭。
     */
    hotkey?: string
    token?: string
    allowedOrigin?: string
    /** 启动成功后自动在浏览器打开控制台首页（默认 true） */
    openBrowser?: boolean
  }
  /** 只监听这些课程（courseId 数组）；留空/省略 = 监听全部课程 */
  watchCourses?: string[]
  storage: {
    dataDir: string
  }
  log: {
    level: 'debug' | 'info' | 'warn' | 'error'
    file?: string
  }
}

export interface NotifyChannel {
  type: 'pushplus' | 'bark' | 'dingtalk' | 'email' | 'telegram' | 'feishu' | 'wecom' | 'serverchan'
  enabled: boolean
  config: Record<string, any>
}

// ===================== 前端重设计共享类型（桌面 + 移动共用） =====================

/** 主题：light 浅色 / dark 深色 / system 跟随系统 */
export type Theme = 'light' | 'dark' | 'system'

/** 记录核对状态（全站统一用词，不许另造同义词） */
export type RecordStatus = '已提醒' | '我已记录' | '待核对'

/** 记录来源：本地记录 ≠ 官方回执；「官方确认」只在真的拿到可信来源时才出现 */
export type RecordSource = '本人记录' | '官方确认'

/** 提醒权限真实状态：unknown = 还没读到系统值，不许谎称已授权 */
export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unknown'

export interface Course {
  courseId: string
  classId?: string
  courseName: string
  teacherName?: string
  watching?: boolean
  isRetired?: boolean
}

export interface TimetableSlot {
  slot: number
  label: string
  startText: string
  endText: string
  courseId: string | null
  courseName?: string
}

/** 一天的课表：weekday 1=周一 … 7=周日 */
export interface TimetableDay {
  weekday: number
  weekdayName: string
  slots: TimetableSlot[]
}

export interface Reminder {
  id: string
  courseId: string
  courseName: string
  weekday: number
  slot: number
  startText: string
  /** 提前提醒分钟数 */
  minutesBefore: number
  enabled: boolean
  status: RecordStatus
}

/** 一条出勤记录：本地记录，不等于官方回执 */
export interface AttendanceRecord {
  id: string
  courseId: string
  courseName: string
  type: CheckinType
  /** 签到发生时间戳 */
  timestamp: number
  /** 展示用时间，如 '12-06 07:42' */
  time: string
  accountName: string
  status: RecordStatus
  source: RecordSource
  note?: string
}
