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
  /** 学习通头像 URL（字段名未实测，取不到就不写）；仅用于展示 */
  avatar?: string
}

export interface AccountMetaData {
  cookie: string
  name: string
  schoolname: string
  uid: number
  fid: number
  /** 学习通头像 URL（字段名未实测，取不到为 undefined）；仅用于展示 */
  avatar?: string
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
  /**
   * `msg.accountInfo.imAccount` 的键名列表（只含键名，不含任何值）。
   * 不同账号下发的字段可能不一样，诊断日志里记一份键名，便于定位「为什么这个账号换不到 token」。
   */
  imAccountKeys?: string[]
  /**
   * `imAccount` 里可能存在的「环信用户名」候选（account / username / user / name / uid 等键）。
   * 目前换 token 用的是登录 Cookie 里的 UID；如果某些账号的环信用户名不是 UID，
   * 诊断里会看到「与 uid 不同」，据此再决定要不要改用这个值。
   */
  imAccountName?: string
  /**
   * 学习通头像 URL。
   * ⚠️ 字段名**未实测**：`userLogin4Uname.do` 的 `msg` 里到底有没有头像、叫什么名字，
   * 代码层面无法确认；`getUserInfo` 按多候选键名兼容读取，取不到就不填。
   */
  avatar?: string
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
  /** 活动所属课程编号（活动详情有下发时记录，供二维码带位置时匹配课程预设位置） */
  courseId?: number
  /** 活动所属班级编号（活动详情有下发时记录） */
  classId?: number
  /** 老师是否要求同时上报位置（ifopenAddress=1；位置签到恒为 true，二维码开启时也为 true） */
  requireLocation?: boolean
  location?: GeoLocation & { range: string }
  /** 老师填的地址文字（即使活动没带坐标也有；位置签到卡片上展示用） */
  teacherAddress?: string
  /** 老师设的可签到范围（米，原样保存活动下发的字符串） */
  teacherRange?: string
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
  /** 环信会话类型（群消息可能是 GroupChat）；仅诊断用，本应用不按它丢弃消息 */
  chatType?: string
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
      /**
       * 官方 App 字符串表里与 `att_chat_course` 并列存在的另一个附件键，**结构未知、未实测**。
       * 带上它的消息不静默丢弃：记一条只含附件键名与 atype 的诊断日志。
       */
      att_chat_group?: Record<string, any>
      [key: string]: any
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
    /**
     * 位置签到是否自动完成（默认 true）。
     * true：只有「提前预设好位置」的课程才会自动签，没预设的仍然让用户手动选；
     * false：每次位置签到都要手动选位置，App 只提醒不自动签。
     */
    autoSign?: boolean
    /**
     * 已保存位置的坐标口径。
     * 缺省 / 'wgs84' = 旧口径（v3.18.0 之前）；'gcj02' = 高德口径（与学习通教师坐标一致）。
     * 首次读到非 'gcj02' 时会把全部已存位置从 WGS-84 转成 GCJ-02 并写回本字段，只做一次。
     */
    coordSystem?: 'wgs84' | 'gcj02'
  }
  notify: {
    channels: NotifyChannel[]
    /** 签到结果与新签到提醒：默认开启，false 关闭 */
    desktop?: boolean
    /** 异常告警（通道断开 / 签到过期 / 登录失效等）：默认开启，独立控制 */
    alerts?: boolean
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
