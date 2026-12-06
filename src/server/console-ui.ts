/**
 * 控制台 UI（软件主界面）—— 课程工作台版（2026-12-06 重设计，见 docs/UI-REDESIGN.md）
 *
 * 设计气质：安静清楚的课程工作台 —— 日历 / 桌面效率工具的信息密度，字阶、
 * 对齐、留白做层级；首页最多空间给下一节课和今日时间轴。青绿只用于选中与主要操作。
 *
 * 四页：今天（下一节课 + 今日时间轴 + 近期提醒与待核对）/ 课表（周视图 + 监听课程）
 * / 出勤记录（表格 + 日历 + 核对状态）/ 设置（监听与防风控 / 通知与推送 / 账号管理
 * / 数据与维护 / 显示 / 日志 / 关于）。日志原来是独立视图，现并入设置页签。
 *
 * 诚实性：没有任何官方回查出勤结果的接口 —— 本地记录一律标「待核对」，
 * 「官方确认」只在有可信来源时才出现；演示模式（UI_DEMO=1）的数据标「演示数据」。
 *
 * 三条重构原则：
 *   1. 状态透明，责任清楚 —— 引擎状态 / 网络与凭据健康 / 课表时段命中，分层级展现；
 *   2. 零依赖自绘 —— 严守 SSR 模板字符串架构，图表与进度环一律轻量内联 SVG 计算；
 *   3. 无缝无障碍与动效克制 —— 过渡收敛在 120~240ms，优先 transform/opacity，完整支持 reduced-motion。
 *
 * 结构：
 *   · 布局框架：无边框自绘标题栏 + 左侧导航 + 侧栏「引擎心脏监视器」
 *   · 今天：下一节课 Hero + 今日时间轴 + 近期提醒与待核对
 *   · 课表：5×8 网格 + 完整度进度 + 监听课程表
 *   · 出勤记录：类型/结果/核对筛选 + 紧凑流水 + 签到日历
 *   · 日志（设置页签）：级别过滤 + 自动滚屏锁
 *   · 设置：分组卡片 + 危险区隔离
 *   · 二维码签到弹窗 / 手机上传页（dingtalk-server）
 *
 * Design Tokens 全部来自 voyra-ui.ts（本软件唯一 UI 数值来源）。
 *
 * ─────────────────────────────────────────────────────────────
 * 与外部设计规范的**有意偏离**（按 Voyra 说明 §0.9 第 4 条登记，共 6 处）
 * 偏离原因同时登记在 README「界面设计系统」与 Voyra 说明 §5.2，三处保持一致。
 *   1. 规范示例用内联 `onclick=` → 改为 `addEventListener` + `data-*` 事件委托。
 *      原因：本软件 CSP 是 `script-src 'nonce-…'`，内联处理器会被**静默拦死**。
 *   2. 规范模块 9 示例用 `FormData` 上传 → 改为原始字节 `body: file`。
 *      原因：`/upload/image` 按**图片魔数**校验原始字节、不解析 multipart；照抄会 100% 失败。
 *   3. 规范用 `fill="var(--status-ok-dot)"` 呈现属性 → 改为内联 `style="fill:var(...)"`。
 *      原因：SVG 呈现属性对 `var()` 支持不稳。
 *   4. 规范的 `id="topStatusStrip"` → 保留现有 `id="statusStrip"`。
 *      原因：`scripts/validate-ui.js` 依赖旧 id 做门禁断言。
 *   5. 规范的 `data-day` → 保留现有 `data-dow`；`preserveAspectRatio="none"` → 改等比缩放。
 *      原因：与既有实现一致 / 避免图表文字被拉伸。
 *   6. 规范要求课程页区分「已结课停用」→ 已落地（v3.11.0）。
 *      原先 `/api/status` 不下发 `isRetired`（仅 `/api/schedule` 有），现已在状态接口补齐，
 *      课程卡显示「已结课」徽标，状态胶囊区分「已结课停用」与「已手动暂停」。
 *
 * 语义色无障碍（Voyra 说明 §0.9 第 3 条）：低对比的 `--status-*-dot`
 * 只用于圆点 / 描边 / 进度条 / SVG 填充，不承载文字；文字一律用 `--status-*-ink`。
 * ─────────────────────────────────────────────────────────────
 */

import { VOYRA_UI_CSS, VOYRA_UI_JS } from './voyra-ui'
import {
  ICONS,
  esc,
  modeText,
  renderCourseRow,
  fmtTime,
  isSuccess,
  VOYRA_COMPONENTS_CSS,
} from './components'

/**
 * 每门课的固定配色（名称与颜色各处一致的依据）：
 * 按课程名哈希 → 8 色 muted 调色板，只用于名称前的圆点，不承载文字。
 * 用课程名而不用 courseId：出勤记录里只有课程名，名哈希才能让今天页 /
 * 时间轴 / 课表卡片 / 出勤记录表 / 课程详情的同一门课颜色完全一致。
 * 桌面与移动共用这一份映射（客户端 courseColor 与之一致）。
 */
const COURSE_COLORS = ['var(--course-0)', 'var(--course-1)', 'var(--course-2)', 'var(--course-3)', 'var(--course-4)', 'var(--course-5)', 'var(--course-6)', 'var(--course-7)']
export function courseColorHex(courseName: string): string {
  const s = String(courseName ?? '')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return COURSE_COLORS[h % COURSE_COLORS.length]
}
export function courseDot(courseName: string): string {
  return `<span class="course-dot" style="background:${courseColorHex(courseName)}" aria-hidden="true"></span>`
}

/**
 * 核对状态胶囊：本地记录一律「待核对」——没有任何官方回查出勤结果的接口，
 * 「官方确认」只在有可信来源给出实际结果时才出现，平时不渲染。
 */
export function verifyPillHtml(): string {
  return '<span class="verify-pill"><span class="pill-dot"></span><span class="pill-text">待核对</span></span>'
}

/**
 * 今天页右侧「近期提醒与待核对记录」SSR 行：表头是 时间 / 课程 / 结果 / 核对，
 * 行必须与表头对齐（旧实现复用 4 列的 renderRecentRows，类型列错位到结果列下）。
 * 来源一律是本软件本地保存的记录，核对一律「待核对」。
 */
export function renderTodayRecentRows(recent: Array<any>): string {
  const list = recent || []
  if (!list.length) return '<tr><td colspan="4" class="cell-empty">还没有签到记录</td></tr>'
  return list.map((r: any) => {
    const ok = isSuccess(r.result)
    const badge = ok
      ? '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">成功</span></span>'
      : '<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">失败</span></span>'
    return `
      <tr>
        <td class="cell-sub" data-label="时间">${esc(fmtTime(r.timestamp))}</td>
        <td class="cell-main" data-label="课程">${courseDot(r.courseName || '未知课程')}${esc(r.courseName || '未知课程')}</td>
        <td class="cell-sub" data-label="结果">${badge}</td>
        <td class="cell-sub" data-label="核对">${verifyPillHtml()}</td>
      </tr>`
  }).join('')
}

export interface ConsoleStatus {
  version?: string
  mode?: string
  /** 演示模式：true 时页面展示演示数据并标「演示数据」 */
  demo?: boolean
  /** 学期开始日期（YYYY-MM-DD），前端据此算教学周；未配置为空 */
  semesterStart?: string
  pollInterval?: number
  /** 当前实际轮询间隔（毫秒，上课时段会加密；未下发时用 pollInterval） */
  pollEffectiveIntervalMs?: number
  pollEffectiveJitterMs?: number
  /** 当前轮询最长检测延迟（秒） */
  pollWorstDelaySec?: number
  pollMode?: string
  /** IM 平台侧是否已确认未开放（/webim/me 返回「系统维护中」） */
  imPlatformDown?: boolean
  imDownSince?: number | null
  port?: number
  /** 本机局域网 IPv4（手机端访问控制台/上传页用），取不到则为空 */
  lanIp?: string
  /** 服务监听地址：127.0.0.1 时手机无法访问，界面会给出提示 */
  webHost?: string
  uptime?: number
  accounts?: Array<{ username: string; name?: string; schoolname?: string; alias?: string }>
  courses?: Array<{ courseName: string; courseId: number; classId: number }>
  watchCourses?: string[]
  /** 监听总开关：false 时轮询完全停止（控制台「停止监听」按钮的替代物） */
  listening?: boolean
  /** 被手动关掉监听的 courseId 列表 */
  disabledCourses?: string[]
  /** 当前实际在监听的课程数（已排除已结课与手动关闭的） */
  listeningCount?: number
  /** 每门课学到的签到活跃时段摘要（courseId -> 描述）。仅用于展示与课表自动填充，不参与扫描决策 */
  signinWindows?: Record<string, { known: boolean; text: string; samples: number }>
  /** 课程扫描健康：courseId -> 连续轮询失败次数（≥3 时 UI 显示"扫描异常"） */
  courseHealth?: Record<string, number>
  /** 签到趋势（近 14 天逐日成功/失败） */
  trend?: Array<{ date: string; success: number; fail: number }>
  courseStats?: Array<{ course: string; success: number; fail: number }>
  /** 多账号独立统计（服务端计算） */
  accountStats?: Array<{ username: string; name?: string; success: number; fail: number; lastTime: number }>
  recent?: Array<{ time: string; courseName: string; type: string; result: string; accountName: string; timestamp?: number }>
  recordCount?: number
  successCount?: number
  failCount?: number
  cookieValid?: boolean
  imConnected?: boolean
  /** 钉钉图片通道（Stream 模式）：是否启用 / 凭据是否齐全 / 长连接是否已建立 */
  dingtalkStreamEnabled?: boolean
  dingtalkStreamConfigured?: boolean
  dingtalkStreamConnected?: boolean
  /** 最近一次收到钉钉消息的时间戳（0 表示还没收到过） */
  dingtalkLastMessageAt?: number
  qrPending?: boolean
  notifyDesktop?: boolean
  /** 收到签到响铃：发现新签到任务时多发一条桌面通知（系统提示音即响铃），默认关闭 */
  ringOnNewSignin?: boolean
  /** 历史记录页的日历详情默认折叠，默认关闭 */
  collapseSigninDetails?: boolean
  quiet?: { enabled: boolean; start: string; end: string }
  todayStats?: { total: number; success: number; fail: number }
  pollJitter?: number
  locationRadius?: number
  retryMaxAttempts?: number
  retryDelayMs?: number
  verifyEnabled?: boolean
  report?: { enabled: boolean; hour: number; weekly?: boolean }
  preCheck?: { enabled: boolean; hour: number }
  smartPoll?: { enabled: boolean; dayStart: number; dayEnd: number; nightMultiplier: number }
  humanDelay?: { enabled: boolean; minSeconds: number; maxSeconds: number }
  confirmBefore?: { enabled: boolean; waitSeconds: number }
}

/** 生成完整控制台单页界面 */
export function getConsolePage(status: ConsoleStatus, token: string, options?: { scriptNonce?: string }): string {
  const accounts = status.accounts || []
  const courses = status.courses || []
  const watchSet = new Set((status.watchCourses || []).map((c: any) => String(c)))
  /** 服务端已关闭监听的课程（运行时状态，优先于配置文件白名单） */
  const disabledSet = new Set((status.disabledCourses || []).map((c: any) => String(c)))
  const recent = status.recent || []
  const mode = status.mode || '-'
  const qs = token ? '?token=' + encodeURIComponent(token) : ''
  const scriptNonce = options?.scriptNonce || ''
  const version = status.version || '—'

  /**
   * 手机端访问地址：直接给出带 token 的完整 URL（页面本身已在 token 保护下，不存在额外泄露面），
   * 用户扫码/输入即可在手机上传签到码，不必手拼 token。
   */
  const webPort = status.port || 3456
  const lanHost = status.lanIp || '电脑IP'
  const mobileUploadUrl = `http://${lanHost}:${webPort}/upload${token ? '?token=' + encodeURIComponent(token) : ''}`
  /** 仅监听本机时手机连不上（最常见的新手问题），界面直接提示改法 */
  const loopbackOnly = !status.webHost || /^(127\.0\.0\.1|localhost|::1)$/.test(status.webHost)

  // ---------- 派生状态 ----------
  const total = (status.successCount || 0) + (status.failCount || 0)
  const successRate = total > 0 ? ((status.successCount || 0) / total * 100).toFixed(1) + '%' : '—'
  const todayStats = status.todayStats || { total: 0, success: 0, fail: 0 }
  const quiet = status.quiet || { enabled: false, start: '23:00', end: '07:00' }
  const listeningOn = status.listening !== false
  const accountsEmpty = accounts.length === 0
  const cookieOk = status.cookieValid === true
  const runtimeReady = !accountsEmpty && status.cookieValid !== false && listeningOn

  // 引擎心跳文案
  const engineState = accountsEmpty ? '未配置账号' : status.cookieValid === false ? '登录异常' : !listeningOn ? '已暂停监听' : '后台监听运转中'
  const engineTone = accountsEmpty || status.cookieValid === false ? 'is-warn' : !listeningOn ? 'is-idle' : 'is-running'

  // ---------- 课程行 ----------
  const courseRows = courses.length
    ? courses.map(c => {
        const watching = !disabledSet.has(String(c.courseId)) && (watchSet.size === 0 || watchSet.has(String(c.courseId)))
        const fails = (status.courseHealth || {})[String(c.courseId)] || 0
        return renderCourseRow(c, {
          watching,
          fails,
          runtimeReady,
          accountsEmpty,
          cookieValid: status.cookieValid,
          listening: listeningOn,
          window: (status.signinWindows || {})[String(c.courseId)],
        })
      }).join('')
    : `<tr><td colspan="4" class="cell-empty">暂无课程数据</td></tr>`

  // ---------- 账号管理（设置页） ----------
  const accountManageRows = accounts.length
    ? accounts.map((a, i) => `
      <div class="acct-row">
        <span class="acct-avatar">${esc((a.alias || a.name || a.username || '?').slice(0, 1))}</span>
        <div class="acct-info">
          <div class="acct-name">${esc(a.alias || a.name || a.username)}${i === 0 ? ' <span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">主账号</span></span>' : ''}</div>
          <div class="acct-sub">${esc(a.schoolname || '')} · ${esc(a.username)}</div>
        </div>
        ${i === 0 ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-primary="${esc(a.username)}">设为主账号</button>`}
        <button type="button" class="btn btn-secondary btn-sm btn-danger-hover" data-remove="${esc(a.username)}">${ICONS.trash}<span>删除</span></button>
      </div>
      <div style="display:flex;gap:8px;margin:0 0 12px;padding-left:44px">
        <input class="field-input" data-alias-input="${esc(a.username)}" type="text" maxlength="32" placeholder="别名（选填，如：本人），总览与上传页优先显示别名" value="${esc(a.alias || '')}" style="flex:1">
        <button type="button" class="btn btn-secondary btn-sm" data-alias-save="${esc(a.username)}">保存别名</button>
      </div>`).join('')
    : `<div class="empty"><p>未配置账号</p><p class="empty-sub">添加学习通账号后，软件会用它自动签到（支持多账号，全部账号都会签到）</p></div>`

  // ---------- 时间字段（滚轮选择器） ----------
  const tpField = (id: string, mode: 'hm' | 'h', value: string, extra = '') =>
    `<input class="field-input tp-field" id="${id}" type="text" readonly data-tp="${mode}" inputmode="none" aria-haspopup="dialog" value="${esc(value)}" ${extra}>`

  // ---------- 开关 ----------
  const sw = (id: string, on: boolean, label: string) =>
    `<button class="switch ${on ? 'on' : ''}" id="${id}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="knob"></span></button>`

  const s = status
  const settingsCards = `
    <div class="settings-pane active" data-pane="guard">
    <!-- 区域 1：监听与防风控 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">扫描机制与防风控</h3><p class="card-desc">配置轮询心跳与行为仿真，降低被平台识别为自动脚本的概率</p></div>
      </div>
      <div class="card-body form-grid">
        <div class="form-item">
          <label class="form-label" for="setPoll">基础轮询间隔（秒）</label>
          <input class="field-input" id="setPoll" type="number" min="10" max="600" value="${Math.round((s.pollInterval || 30000) / 1000)}">
          <span class="form-help">单门课程轮询活动的时间周期；越小发现越快，越频繁越可能被风控（默认 30）</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setJitter">随机抖动范围（秒）</label>
          <input class="field-input" id="setJitter" type="number" min="0" max="120" value="${Math.round(s.pollJitter || 15)}">
          <span class="form-help">每轮轮询在此范围内随机加减延迟，消除机械规律（0 = 关闭）</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setHumanDelayMin">人工仿真延迟区间（秒）</label>
          <div class="input-range-group">
            ${sw('setHumanDelay', !!s.humanDelay?.enabled, '模拟人类延迟')}
            <input class="field-input" id="setHumanDelayMin" type="number" min="5" max="600" value="${s.humanDelay?.minSeconds ?? 30}">
            <span class="range-sep">至</span>
            <input class="field-input" id="setHumanDelayMax" type="number" min="10" max="900" value="${s.humanDelay?.maxSeconds ?? 300}">
          </div>
          <span class="form-help">发现签到后等待此时间再提交，避免发布瞬间「秒签」被怀疑</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setConfirmWait">签到前确认（秒）</label>
          <div class="input-range-group">
            ${sw('setConfirmBefore', !!s.confirmBefore?.enabled, '签到前确认')}
            <input class="field-input" id="setConfirmWait" type="number" min="3" max="120" value="${s.confirmBefore?.waitSeconds ?? 10}">
          </div>
          <span class="form-help">检测到签到后先弹通知倒计时，可点击取消，超时自动签</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setRetry">失败重试</label>
          <div class="input-range-group">
            <input class="field-input" id="setRetry" type="number" min="1" max="10" value="${s.retryMaxAttempts || 3}">
            <span class="range-sep">次 ·</span>
            <input class="field-input" id="setRetryDelay" type="number" min="1" max="120" value="${Math.round((s.retryDelayMs || 5000) / 1000)}">
            <span class="range-sep">秒间隔</span>
          </div>
          <span class="form-help">签到失败后自动重试的次数与间隔</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setVerify">签到后二次核对</label>
          <div class="input-range-group">${sw('setVerify', s.verifyEnabled !== false, '签到后二次核对')}<span class="form-help" style="margin:0">提交成功后再次查询平台确认已签到，避免「显示成功实际没签上」</span></div>
        </div>
        <div class="form-item">
          <label class="form-label" for="setSmartPoll">智能轮询</label>
          <div class="input-range-group">${sw('setSmartPoll', s.smartPoll?.enabled !== false, '智能轮询')}<span class="form-help" style="margin:0">白天短间隔轮询，夜间 3 倍长间隔，减少无效请求</span></div>
        </div>
      </div>
    </div>
    <!-- 区域 3：地理位置与网络 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">地理位置与网络</h3><p class="card-desc">位置签到坐标生成半径与出网代理；代理保存后立即生效，无需重启</p></div>
      </div>
      <div class="card-body form-grid">
        <div class="form-item">
          <label class="form-label" for="setRadius">位置半径（米）</label>
          <input class="field-input" id="setRadius" type="number" min="1" max="500" value="${Math.round(s.locationRadius || 10)}">
          <span class="form-help">以老师发布坐标为中心生成签到点（默认 10）</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="proxyInput">HTTP 代理</label>
          <div class="input-range-group">
            <input class="field-input" id="proxyInput" type="text" placeholder="http://127.0.0.1:7890（留空 = 直连）" spellcheck="false" style="flex:1;min-width:180px">
            <button class="btn btn-secondary" id="proxyTestBtn">测试连接</button>
            <button class="btn btn-primary" id="proxySaveBtn">保存</button>
            <span class="cfg-msg" id="proxyMsg"></span>
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">网络诊断</label>
          <div class="input-range-group">
            <button class="btn btn-secondary" id="diagBtn">${ICONS.refresh}<span>一键网络诊断</span></button>
            <span class="form-help" style="margin:0">依次检测公网 / 登录 / 课程 / 签到 / IM 通道，失败会给出原因与建议</span>
          </div>
          <div id="diagResult" class="diag-result" hidden></div>
        </div>
      </div>
    </div>
    <!-- 常用位置（Misaka 对齐）：手机上传页点一个即填入坐标显示区 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">常用位置</h3><p class="card-desc">常去的教室 / 教学楼存成快捷位置，手机上传页点一个即填入坐标；开源免费，无广告、无会员</p></div>
      </div>
      <div class="card-body">
        <div id="locList"><div class="cell-empty" style="padding:12px 0">正在加载常用位置…</div></div>
        <div class="form-grid" style="margin-top:var(--sp-3)">
          <div class="form-item"><label class="form-label" for="locName">位置名称</label><input class="field-input" id="locName" type="text" maxlength="32" placeholder="如：主教 301"></div>
          <div class="form-item"><label class="form-label" for="locLat">纬度</label><input class="field-input" id="locLat" type="number" step="any" min="-90" max="90" placeholder="如：27.718275"></div>
          <div class="form-item"><label class="form-label" for="locLon">经度</label><input class="field-input" id="locLon" type="number" step="any" min="-180" max="180" placeholder="如：112.006876"></div>
          <div class="form-item"><label class="form-label" for="locAddress">地址文字（选填）</label><input class="field-input" id="locAddress" type="text" maxlength="200" placeholder="如：湖南省娄底市娄星区长青街道学院路"></div>
        </div>
        <div class="input-range-group" style="margin-top:var(--sp-3)">
          <button class="btn btn-primary" id="locAddBtn">添加常用位置</button>
          <button class="btn btn-secondary" id="locMapBtn">🗺 地图选点</button>
          <span class="cfg-msg" id="locMsg"></span>
        </div>
        <div id="locMapWrap" hidden style="margin-top:var(--sp-3)">
          <div id="locMap" style="height:320px;border-radius:8px;overflow:hidden"></div>
          <p class="form-help">点地图取经纬度，自动填入上方新增表单；地图用 OpenStreetMap 瓦片（免 Key），无网时加载失败不影响手动输入。</p>
          <span class="cfg-msg" id="locMapMsg"></span>
        </div>
      </div>
    </div>
    </div>

    <div class="settings-pane" data-pane="notify">
    <!-- 桌面通知真实状态：Electron Notification.isSupported() + 系统级开关说明，不谎称已授权 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">桌面通知状态</h3><p class="card-desc">这里显示的是系统实际给出的状态，不是软件自己的开关</p></div>
        <span class="status-chip" id="notifyStatusChip">读取中…</span>
      </div>
      <div class="card-body">
        <p class="form-help" id="notifyStatusBody" style="font-size:var(--text-sm);color:var(--ink-secondary);line-height:1.7;margin:0">正在读取通知状态…</p>
        <p class="form-help" id="notifyStatusHint" style="margin-top:8px"></p>
      </div>
      <div class="card-foot">
        <button class="btn btn-secondary" id="notifyStatusRefresh">${ICONS.refresh}<span>重新读取状态</span></button>
        <span class="cfg-msg">测试通知在下方「推送通知与免打扰」卡片里发送。</span>
      </div>
    </div>
    <!-- 区域 2：钉钉群图通道 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">钉钉群图通道（Stream 模式）</h3><p class="card-desc">群里发二维码图片即自动签到，走长连接，无需公网地址与端口映射</p></div>
        <span class="status-chip ${s.dingtalkStreamConnected ? 'ok' : s.dingtalkStreamEnabled ? 'warn' : ''}" id="dingChip">${s.dingtalkStreamConnected ? '已连接' : s.dingtalkStreamEnabled ? '连接中' : '未启用'}</span>
      </div>
      <div class="card-body form-grid">
        <div class="form-item">
          <label class="form-label" for="dingKeyInput">AppKey</label>
          <input class="field-input" id="dingKeyInput" type="text" placeholder="钉钉企业内部应用的 ClientID(AppKey)" spellcheck="false">
          <span class="form-help">在钉钉开放平台创建企业内部应用 → 应用能力里添加机器人（接收模式选 Stream）→ 发布并拉进群</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="dingSecretInput">AppSecret</label>
          <input class="field-input" id="dingSecretInput" type="password" placeholder="钉钉企业内部应用的 ClientSecret(AppSecret)" spellcheck="false">
          <span class="form-help" id="dingStateHint"></span>
        </div>
        <div class="form-item">
          <label class="form-label">启用状态</label>
          <div class="input-range-group">
            <label class="check-line"><input type="checkbox" id="dingEnabledInput"> 启用钉钉图片通道</label>
            <button class="btn btn-primary" id="dingSaveBtn">保存钉钉设置</button>
            <span class="cfg-msg" id="dingMsg"></span>
          </div>
          <span class="form-help">保存后需重启软件建立连接</span>
        </div>
      </div>
    </div>

    <!-- 区域 4：推送通知与免打扰 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">推送通知与免打扰</h3><p class="card-desc">签到结果通知渠道与静默时段；免打扰期间不弹通知，签到照常进行</p></div>
      </div>
      <div class="card-body form-grid">
        <div class="form-item">
          <label class="form-label" for="setDesktop">桌面通知</label>
          <div class="input-range-group">${sw('setDesktop', s.notifyDesktop !== false, '桌面通知')}<span class="form-help" style="margin:0">签到成功 / 失败 / 二维码待签时弹出系统通知</span></div>
        </div>
        <div class="form-item">
          <label class="form-label" for="setRing">收到签到响铃</label>
          <div class="input-range-group">${sw('setRing', s.ringOnNewSignin === true, '收到签到响铃')}<span class="form-help" style="margin:0">发现新签到任务时多发一条桌面通知，系统提示音即为响铃；免打扰时段内不响</span></div>
        </div>
        <div class="form-item">
          <label class="form-label" for="setCollapseDetails">折叠签到信息</label>
          <div class="input-range-group">${sw('setCollapseDetails', s.collapseSigninDetails === true, '折叠签到信息')}<span class="form-help" style="margin:0">开启后历史记录页的日历详情默认折叠，点「展开详情」再看</span></div>
        </div>
        <div class="form-item">
          <label class="form-label" for="setQuietStart">免打扰时段</label>
          <div class="input-range-group">
            ${sw('setQuiet', !!quiet.enabled, '免打扰时段')}
            ${tpField('setQuietStart', 'hm', quiet.start, 'style="width:96px"')}
            <span class="range-sep">至</span>
            ${tpField('setQuietEnd', 'hm', quiet.end, 'style="width:96px"')}
          </div>
          <span class="form-help">期间不弹桌面通知，签到照常进行</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setReportHour">每日签到日报</label>
          <div class="input-range-group">
            ${sw('setReport', s.report?.enabled !== false, '每日签到日报')}
            ${tpField('setReportHour', 'h', String(s.report?.hour ?? 22), 'style="width:72px"')}
            <span class="range-sep">时推送当天签到总结</span>
          </div>
          <span class="form-help">点推送当天签到总结（成功 / 失败 / 未成功课程）</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setWeeklyReport">每周签到周报</label>
          <div class="input-range-group">${sw('setWeeklyReport', s.report?.weekly !== false, '每周签到周报')}<span class="form-help" style="margin:0">每周日推送本周签到统计与漏签课程名单</span></div>
        </div>
        <div class="form-item">
          <label class="form-label" for="setPreCheckHour">课前预检查</label>
          <div class="input-range-group">
            ${sw('setPreCheck', s.preCheck?.enabled !== false, '课前预检查')}
            ${tpField('setPreCheckHour', 'h', String(s.preCheck?.hour ?? 7), 'style="width:72px"')}
            <span class="range-sep">时</span>
          </div>
          <span class="form-help">每天指定时间检查账号登录和网络，有问题提前推送</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setAutoLaunch">开机自启</label>
          <div class="input-range-group">${sw('setAutoLaunch', false, '开机自启')}<span class="form-help" style="margin:0">开机后自动在后台运行，保证签到不中断</span></div>
        </div>
      </div>
      <div class="card-foot">
        <button class="btn btn-primary" id="settingsSaveBtn">保存设置</button>
        <button class="btn btn-secondary" id="notifyTestBtn">${ICONS.bell}<span>发送测试通知</span></button>
        <span class="cfg-msg" id="settingsMsg"></span>
      </div>
    </div>

    </div>

    <div class="settings-pane" data-pane="account">
    <!-- 区域 5：账号管理 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">账号管理</h3><p class="card-desc">支持多账号，全部账号都会自动签到；第一个账号（主账号）负责课程轮询监听</p></div>
      </div>
      <div id="accountList">${accountManageRows}</div>
      <div class="card-body" style="border-top:1px solid var(--line-dim)">
        <div class="form-grid">
          <div class="form-item"><label class="form-label" for="cfgUsername">学习通账号（手机号）</label><input class="field-input" id="cfgUsername" type="text" maxlength="64" placeholder="学习通账号（手机号）" autocomplete="off"></div>
          <div class="form-item"><label class="form-label" for="cfgPassword">密码</label><input class="field-input" id="cfgPassword" type="password" maxlength="128" placeholder="密码"></div>
        </div>
        <div class="input-range-group" style="margin-top:var(--sp-3)">
          <button class="btn btn-primary" id="cfgSaveBtn">添加账号</button>
          <span class="cfg-msg" id="accountMsg"></span>
        </div>
        <p class="form-help" style="margin-top:var(--sp-2)">添加 / 删除 / 切换主账号后需重启软件生效。账号保存在 config.yaml，密码使用 Windows DPAPI 加密，请妥善保管。</p>
      </div>
    </div>

    </div>

    <div class="settings-pane" data-pane="data">
    <!-- 区域 6：数据与维护（危险区） -->
    <div class="card settings-card is-danger-zone">
      <div class="card-head">
        <div><h3 class="card-title">数据与维护</h3><p class="card-desc">导出的配置文件已对密码使用 Windows DPAPI 脱敏保护；危险操作请谨慎执行</p></div>
      </div>
      <div class="card-body action-row">
        <button class="btn btn-secondary" id="cfgExportBtn">${ICONS.download}<span>导出当前配置</span></button>
        <button class="btn btn-secondary" id="cfgImportBtn">${ICONS.upload}<span>从文件恢复配置</span></button>
        <input type="file" id="cfgFileInput" accept=".json,.yaml,.yml" style="display:none">
        <button class="btn btn-danger" id="dangerResetCoursesBtn">重置所有课程为默认监听</button>
        <button class="btn btn-danger" id="dangerClearHistoryBtn">${ICONS.trash}<span>清空全部签到记录</span></button>
        <span class="cfg-msg" id="cfgMsg"></span>
      </div>
    </div>
    </div>

    <div class="settings-pane" data-pane="display">
    <!-- 显示：主题与教学周 -->
    <div class="card settings-card">
      <div class="card-head">
        <div><h3 class="card-title">显示</h3><p class="card-desc">主题立即生效；学期开始日期保存后，「今天」页顶部显示教学周</p></div>
      </div>
      <div class="card-body form-grid">
        <div class="form-item">
          <label class="form-label">主题</label>
          <div class="input-range-group" role="radiogroup" aria-label="主题">
            <button type="button" class="btn btn-secondary theme-opt" data-theme-opt="auto">跟随系统</button>
            <button type="button" class="btn btn-secondary theme-opt" data-theme-opt="light">浅色</button>
            <button type="button" class="btn btn-secondary theme-opt" data-theme-opt="dark">深色</button>
          </div>
          <span class="form-help">跟随系统时，随操作系统的浅色与深色切换。</span>
        </div>
        <div class="form-item">
          <label class="form-label" for="setSemesterStart">学期开始日期</label>
          <input class="field-input" id="setSemesterStart" type="date" value="${esc(status.semesterStart || '')}" style="max-width:220px">
          <span class="form-help">用于计算「今天」页顶部的教学周（周一为周首，开始那一周为第 1 周）。留空则不显示周数。</span>
        </div>
      </div>
      <div class="card-foot">
        <button class="btn btn-primary" id="displaySaveBtn">保存显示设置</button>
        <span class="cfg-msg" id="displayMsg"></span>
      </div>
    </div>
    </div>

    <div class="settings-pane" data-pane="logs">
    <!-- 日志：级别过滤 + 自动滚屏锁 -->
    <div class="card">
      <div class="log-toolbar">
        <div class="log-levels" role="tablist" aria-label="日志级别筛选">
          <button class="log-lvl-btn active" data-level="all">ALL</button>
          <button class="log-lvl-btn" data-level="debug">DEBUG</button>
          <button class="log-lvl-btn" data-level="info">INFO</button>
          <button class="log-lvl-btn" data-level="warn">WARN</button>
          <button class="log-lvl-btn" data-level="error">ERROR</button>
        </div>
        <div class="toolbar-actions">
          <span class="cell-sub" id="logFile">自动刷新 · 最近 200 行</span>
          <a class="btn btn-secondary btn-sm" href="/api/logs/export${qs}" download="app.log">${ICONS.download}<span>导出日志</span></a>
          <button class="btn btn-secondary btn-sm" id="logRefreshBtn">${ICONS.refresh}<span>刷新日志</span></button>
        </div>
      </div>
      <div class="log-scroll">
        <div class="log-box" id="logBox"><div class="log-empty">加载中…</div></div>
        <button class="log-pin" id="logPinBtn" type="button">↓ 滚动至最新</button>
      </div>
      <div class="card-foot"><span class="cfg-msg" id="logMsg"></span></div>
    </div>
    </div>`

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>学习通自动签到</title>
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#10151B">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="学习通签到">
<link rel="apple-touch-icon" href="/assets/app-icon-192.png">
<style>
/* ============================================================
   Design Tokens 见 voyra-ui.ts（本文件只写组件样式，不再定义第二份数值）
   ============================================================ */
*,*::before,*::after{box-sizing:border-box}
html,body{height:100%}
body{margin:0;font-family:var(--font-sans);background:var(--bg-canvas);color:var(--ink-primary);font-size:var(--text-base);line-height:1.55;overflow:hidden;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
button{font-family:inherit}

/* ===== 布局框架（模块 1） ===== */
.app-shell{display:flex;flex-direction:column;width:100vw;height:100vh;background:var(--bg-canvas);color:var(--ink-primary);overflow:hidden}
.app-titlebar{display:flex;align-items:center;height:38px;flex-shrink:0;background:var(--bg-surface);border-bottom:1px solid var(--line-dim);padding:0 var(--sp-2) 0 var(--sp-3);z-index:100}
.titlebar-drag{flex:1;display:flex;align-items:center;-webkit-app-region:drag;height:100%;min-width:0}
.app-branding{display:inline-flex;align-items:center;gap:var(--sp-2)}
.app-mark{width:16px;height:16px;flex-shrink:0;display:block}
.app-title{font-size:var(--text-xs);font-weight:600;color:var(--ink-primary);letter-spacing:-.01em;white-space:nowrap}
.app-ver{font-size:var(--text-2xs);color:var(--ink-tertiary);font-family:var(--font-mono);background:var(--bg-surface-sub);padding:1px 5px;border-radius:var(--r-xs)}
.titlebar-status-strip{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;overflow:hidden;margin-right:var(--sp-2);-webkit-app-region:no-drag}
.titlebar-controls{display:flex;align-items:center;gap:2px;-webkit-app-region:no-drag}
.win-btn{width:30px;height:24px;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:none;border-radius:var(--r-xs);color:var(--ink-secondary);cursor:pointer;transition:background var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out)}
.win-btn:hover{background:var(--bg-surface-sub);color:var(--ink-primary)}
.win-btn.win-close:hover{background:var(--status-err-dot);color:#FFF}

/* ===== 状态芯片（模块 10） ===== */
.status-chip{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:var(--r-full);font-size:var(--text-2xs);font-weight:600;white-space:nowrap;color:var(--status-idle-ink);background:var(--status-idle-bg);border:1px solid var(--status-idle-line);flex-shrink:0}
.chip-dot{width:6px;height:6px;border-radius:50%;background:var(--status-idle-dot);flex-shrink:0}
.status-chip.ok{background:var(--status-ok-bg);border-color:var(--status-ok-line);color:var(--status-ok-ink)}
.status-chip.ok .chip-dot{background:var(--status-ok-dot)}
.status-chip.warn{background:var(--status-warn-bg);border-color:var(--status-warn-line);color:var(--status-warn-ink)}
.status-chip.warn .chip-dot{background:var(--status-warn-dot)}
.status-chip.err{background:var(--status-err-bg);border-color:var(--status-err-line);color:var(--status-err-ink)}
.status-chip.err .chip-dot{background:var(--status-err-dot)}
.status-chip.subtle{color:var(--ink-tertiary)}
.status-chip.pulse-orange{background:var(--brand-100);border-color:var(--brand-500);color:var(--brand-700);cursor:pointer}
.status-chip.pulse-orange .chip-dot{background:var(--brand-600)}
.status-chip.chip-update{background:var(--brand-100);border-color:var(--brand-500);color:var(--brand-700);cursor:pointer}
.status-chip.chip-update:hover{background:var(--brand-50)}

/* ===== 侧栏（模块 1 · 三段式：品牌块 / 分组导航 / 底部状态块） ===== */
.app-body{display:flex;flex:1;overflow:hidden;min-height:0}
.app-sidebar{width:232px;flex-shrink:0;background:var(--bg-surface);border-right:1px solid var(--line-dim);display:flex;flex-direction:column;padding:var(--sp-4) var(--sp-3);gap:var(--sp-5);min-height:0}
.sidebar-brand{display:flex;align-items:center;gap:var(--sp-3);padding:0 var(--sp-3);min-height:44px;min-width:0}
.sidebar-brand .app-mark{width:22px;height:22px}
.sidebar-brand-name{min-width:0;display:flex;flex-direction:column;gap:1px}
.sidebar-brand-title{font-size:var(--text-sm);font-weight:600;color:var(--ink-primary);letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sidebar-brand-ver{font-size:var(--text-2xs);color:var(--ink-tertiary);font-family:var(--font-mono)}
.nav-groups{flex:1;display:flex;flex-direction:column;gap:var(--sp-5);overflow-y:auto;min-height:0;scrollbar-width:none}
.nav-groups::-webkit-scrollbar{display:none}
.nav-section{display:flex;flex-direction:column;gap:var(--sp-1)}
.nav-section-label{font-size:var(--text-2xs);color:var(--ink-tertiary);font-weight:600;padding:0 var(--sp-3);margin-bottom:var(--sp-1);letter-spacing:.02em}
.nav-item{display:flex;align-items:center;gap:var(--sp-3);min-height:44px;padding:10px var(--sp-3);border-radius:var(--r-xs);border:1px solid transparent;background:transparent;color:var(--ink-secondary);font-size:var(--text-sm);line-height:1.5;font-weight:500;cursor:pointer;transition:background var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out);text-align:left;width:100%}
.nav-item:hover{background:var(--bg-surface-hover);color:var(--ink-primary)}
.nav-item:focus-visible,.theme-toggle:focus-visible{outline:2px solid var(--brand-500);outline-offset:2px}
/* 激活态 = hover 级底色 + 主文字色（不加彩色左边条，参考图语言） */
.nav-item.active{background:var(--bg-surface-hover);color:var(--ink-primary);font-weight:600}
.nav-icon{width:12px;height:12px;flex-shrink:0}
.nav-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 底部状态块：引擎心跳一行 + 主题切换 + 版本 */
.sidebar-foot{display:flex;flex-direction:column;gap:var(--sp-3)}
.sidebar-foot-row{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);padding:0 var(--sp-3)}
.sidebar-ver{font-size:var(--text-2xs);color:var(--ink-tertiary);font-family:var(--font-mono);white-space:nowrap}
.theme-toggle{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 10px;border-radius:var(--r-full);border:1px solid var(--line-dim);background:transparent;color:var(--ink-secondary);font-size:var(--text-2xs);font-weight:600;cursor:pointer;transition:background var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out)}
.theme-toggle:hover{background:var(--bg-surface-hover);color:var(--ink-primary)}
.theme-toggle svg{width:14px;height:14px;flex-shrink:0}
/* 引擎心脏监视器 */
.sidebar-heartbeat{background:var(--bg-surface-sub);border:1px solid var(--line-dim);border-radius:var(--r-md);padding:var(--sp-3)}
.hb-status-row{display:flex;align-items:center;gap:var(--sp-2);margin-bottom:var(--sp-2)}
.hb-indicator{width:7px;height:7px;border-radius:50%;background:var(--status-idle-dot);flex-shrink:0}
/* 运行中的指示点与 is-warn 一样用静态 2px 环：原先的 hbPulse 无限呼吸环在深色底上就是块光晕，去掉 */
.hb-indicator.is-running{background:var(--status-ok-dot);box-shadow:0 0 0 2px var(--status-ok-line)}
.hb-indicator.is-warn{background:var(--status-warn-dot);box-shadow:0 0 0 2px var(--status-warn-line)}
.hb-indicator.is-idle{background:var(--status-idle-dot)}
.hb-state-text{font-size:var(--text-xs);font-weight:600;color:var(--ink-primary)}
.hb-meta-row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 8px;font-size:var(--text-2xs);color:var(--ink-tertiary);font-family:var(--font-mono)}
.hb-meta-item{display:inline-flex;align-items:center;gap:3px}
.hb-meta-item svg{width:12px;height:12px}

/* ===== 主区 ===== */
.app-main{flex:1;overflow-y:auto;overflow-x:hidden;padding:var(--sp-5) var(--sp-6);position:relative;min-width:0}
/* 页头四要素：面包屑 / 标题 + 一句描述 / 右侧操作区 */
.page-head{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--sp-4);margin-bottom:var(--sp-5)}
.page-crumb{display:flex;align-items:center;gap:6px;font-size:var(--text-2xs);color:var(--ink-tertiary);margin-bottom:4px}
.page-crumb .crumb-sep{color:var(--ink-tertiary);opacity:.7}
.page-crumb .crumb-page{color:var(--ink-secondary);font-weight:600}
.page-title{font-size:var(--text-lg);font-weight:600;letter-spacing:-.02em;line-height:1.2;text-wrap:balance}
.page-sub{font-size:var(--text-sm);color:var(--ink-tertiary);margin-top:3px}
.top-actions{display:flex;gap:var(--sp-2);flex-shrink:0}
.view{display:none}
.view.active{display:block;animation:fadeIn var(--dur-base) var(--ease-out)}
.view.is-leaving{display:block;position:fixed;z-index:3;pointer-events:none;overflow:hidden}
@keyframes fadeIn{from{opacity:.94;transform:translateY(3px)}to{opacity:1;transform:none}}
.view.active>.card,.view.active>.stats-grid,.view.active>#trendChart,.view.active>.overview-lower-grid{animation:contentIn var(--dur-slow) var(--ease-out) backwards}
.view.active>:is(.card,.stats-grid,#trendChart,.overview-lower-grid):nth-child(2){animation-delay:100ms}
.view.active>:is(.card,.stats-grid,#trendChart,.overview-lower-grid):nth-child(n+3){animation-delay:200ms}
@keyframes contentIn{from{opacity:.96;transform:translateY(3px)}to{opacity:1;transform:none}}

/* ===== 服务通告（模块 10） ===== */
.service-notice{display:flex;align-items:center;gap:var(--sp-4);padding:var(--sp-4) var(--sp-5);margin-bottom:var(--sp-5);border:1px solid var(--status-warn-line);border-radius:var(--r-lg);background:var(--status-warn-bg)}
.service-notice[hidden]{display:none}
.service-notice>div{flex:1;min-width:0}
.service-notice strong{font-size:var(--text-base);color:var(--ink-primary)}
.service-notice p{margin:5px 0 0;font-size:var(--text-sm);line-height:1.7;color:var(--ink-secondary);overflow-wrap:anywhere}
.service-notice[data-kind=offline]{border-color:var(--status-err-line);background:var(--status-err-bg)}
.service-notice :is(button,a){flex-shrink:0}

/* ===== 按钮 ===== */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:36px;padding:0 var(--sp-4);border-radius:var(--r-sm);border:1px solid transparent;font-size:var(--text-sm);font-weight:600;cursor:pointer;transition:transform var(--dur-fast) var(--ease-out),background var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out);text-decoration:none;white-space:nowrap}
.btn svg{width:15px;height:15px;flex-shrink:0}
.btn:active{transform:scale(.97)}
.btn:disabled{opacity:.55;cursor:not-allowed;transform:none}
.btn-primary{background:var(--brand-600);color:var(--ink-inverse);box-shadow:var(--shadow-sm)}
.btn-primary:hover{background:var(--brand-500)}
.btn-primary:active{background:var(--brand-700)}
.btn-secondary{background:var(--bg-surface);color:var(--ink-secondary);border-color:var(--line-strong)}
.btn-secondary:hover{background:var(--bg-surface-sub);color:var(--ink-primary);border-color:var(--ink-tertiary)}
.btn-danger{background:var(--bg-surface);color:var(--status-err-ink);border-color:var(--status-err-line)}
.btn-danger:hover{background:var(--status-err-bg);border-color:var(--status-err-dot)}
.btn-danger-hover:hover{background:var(--status-err-bg);color:var(--status-err-ink);border-color:var(--status-err-line)}
.btn-sm{height:30px;padding:0 var(--sp-3);font-size:var(--text-xs);border-radius:var(--r-xs)}
.btn-ghost{background:transparent;color:var(--ink-secondary);border-color:transparent}
.btn-ghost:hover{background:var(--bg-surface-sub);color:var(--ink-primary)}
.btn-subtle-icon{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:none;background:transparent;border-radius:var(--r-sm);color:var(--ink-tertiary);cursor:pointer;transition:background var(--dur-fast),color var(--dur-fast)}
.btn-subtle-icon:hover{background:var(--bg-surface-sub);color:var(--ink-primary)}
.btn-subtle-icon svg{width:15px;height:15px}

/* ===== 表单 ===== */
.field-input{height:36px;padding:0 var(--sp-3);border:1px solid var(--line-strong);border-radius:var(--r-sm);font-size:var(--text-sm);font-family:inherit;color:var(--ink-primary);background:var(--bg-surface);outline:none;transition:border-color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out);min-width:0}
.field-input:focus{border-color:var(--brand-500);box-shadow:var(--ring-focus)}
.field-input::placeholder{color:var(--ink-tertiary)}
.form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:var(--sp-4) var(--sp-5)}
.form-item{display:flex;flex-direction:column;gap:6px;min-width:0}
.form-label{font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary)}
.form-help{font-size:var(--text-xs);color:var(--ink-tertiary);line-height:1.6;margin:0}
.input-range-group{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.range-sep{font-size:var(--text-xs);color:var(--ink-tertiary);white-space:nowrap}
.check-line{display:inline-flex;align-items:center;gap:6px;font-size:var(--text-sm);color:var(--ink-secondary)}

/* ===== 设置页二级分类（下划线 Tab + 面板） ===== */
.settings-tabs{display:flex;gap:var(--sp-4);flex-wrap:wrap;border-bottom:1px solid var(--line-dim);margin-bottom:var(--sp-5)}
.settings-tab{border:none;background:transparent;color:var(--ink-secondary);font-size:var(--text-sm);font-weight:600;min-height:44px;padding:8px 2px;margin-bottom:-1px;border-bottom:2px solid transparent;cursor:pointer;transition:color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out)}
.settings-tab:hover{color:var(--ink-primary)}
.settings-tab:focus-visible{outline:2px solid var(--brand-500);outline-offset:-2px}
.settings-tab.active{color:var(--ink-primary);border-bottom-color:var(--brand-500)}
.settings-pane{display:none}
.settings-pane.active{display:block;animation:fadeIn var(--dur-base) var(--ease-out)}

/* ===== 开关 ===== */
.switch{width:40px;height:22px;border-radius:var(--r-full);border:1px solid var(--line-strong);background:var(--bg-surface-sub);position:relative;cursor:pointer;transition:background var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out);flex-shrink:0;padding:0}
.switch .knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#FFF;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:left var(--dur-fast) var(--ease-spring)}
.switch.on{background:var(--brand-600);border-color:var(--brand-600)}
.switch.on .knob{background:var(--ink-inverse)}
.switch.on .knob{left:20px}
/* 课程行开关（原生 checkbox + 轨道） */
.switch-control{position:relative;display:inline-block;width:36px;height:20px;flex-shrink:0}
.switch-control input{opacity:0;width:0;height:0;position:absolute}
.switch-track{position:absolute;inset:0;cursor:pointer;background-color:var(--line-strong);transition:background-color var(--dur-fast) var(--ease-out);border-radius:var(--r-full)}
.switch-track::before{position:absolute;content:"";height:16px;width:16px;left:2px;bottom:2px;background-color:#FFF;transition:transform var(--dur-fast) var(--ease-spring);border-radius:var(--r-full);box-shadow:0 1px 2px rgba(0,0,0,.2)}
.switch-control input:checked + .switch-track{background-color:var(--brand-600)}
.switch-control input:checked + .switch-track::before{background-color:var(--ink-inverse)}
.switch-control input:checked + .switch-track::before{transform:translateX(16px)}
.switch-control input:focus-visible + .switch-track{outline:2px solid var(--brand-500);outline-offset:2px}

/* ===== 卡片 / 面板（surface + 1px 发丝线 + r12，无阴影；阴影只归浮层） ===== */
.card{background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-lg);margin-bottom:var(--sp-5);overflow:hidden}
.card .stat-card,.card .course-card,.card .acct-stat-card{border-radius:var(--r-xs)}
.card-title,.card-desc{text-wrap:balance}
.status-chip,.hb-meta-row,.data-table,.stat-num,.stat-box-val,.sidebar-ver{font-variant-numeric:tabular-nums}
.card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-3);padding:var(--sp-4) var(--sp-5);border-bottom:1px solid var(--line-dim)}
.card-title{font-size:var(--text-base);font-weight:600;margin:0}
.card-desc{font-size:var(--text-xs);color:var(--ink-secondary);margin:3px 0 0}
.card-body{padding:var(--sp-4) var(--sp-5)}
.card-foot{display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-3) var(--sp-5);border-top:1px solid var(--line-dim)}
.action-row{display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap}
.is-danger-zone{border-color:var(--status-err-line)}
.is-danger-zone .card-title{color:var(--status-err-ink)}

/* ===== 统计卡行（模块 2 · 严格等高：标签 12 弱 / 数字 24·600 / 注 11 最弱） ===== */
.stats-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:var(--sp-4);margin-bottom:var(--sp-5)}
.stat-box{background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-lg);padding:var(--sp-4);display:flex;flex-direction:column;transition:border-color var(--dur-fast) var(--ease-out)}
.stat-box:hover{border-color:var(--line-strong)}
.stat-box-label{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-2);font-size:var(--text-xs);color:var(--ink-tertiary);font-weight:500}
.stat-box-ico{width:26px;height:26px;border-radius:var(--r-xs);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.stat-box-ico svg{width:14px;height:14px}
.stat-box-val{font-size:var(--text-xl);font-weight:600;font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:var(--ink-primary);margin-top:auto;padding-top:var(--sp-3);line-height:1}
.stat-box-sub{font-size:var(--text-2xs);color:var(--ink-tertiary);margin-top:6px}

/* ===== 趋势图（模块 2） ===== */
.trend-card{background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-lg);padding:var(--sp-5);margin-bottom:var(--sp-5)}
.trend-header{display:flex;justify-content:space-between;align-items:flex-start;gap:var(--sp-3);margin-bottom:var(--sp-3)}
.trend-title{font-size:var(--text-base);font-weight:600;margin:0}
.trend-sub{font-size:var(--text-xs);color:var(--ink-secondary);margin:2px 0 0}
.trend-legend{font-size:var(--text-xs);color:var(--ink-secondary);display:flex;align-items:center;gap:var(--sp-3);flex-shrink:0}
.trend-legend span{display:inline-flex;align-items:center;gap:5px}
.legend-dot{width:8px;height:8px;border-radius:2px;display:inline-block}
.legend-dot.ok{background:var(--status-ok-dot)}
.legend-dot.err{background:var(--status-err-dot)}
.svg-container{overflow:hidden}
.trend-svg{width:100%;height:auto;display:block;overflow:visible}

/* ===== 总览下半区（模块 2） ===== */
.overview-lower-grid{display:grid;grid-template-columns:340px 1fr;gap:var(--sp-5);align-items:start}
@media (max-width:1120px){.overview-lower-grid{grid-template-columns:1fr}}

/* ===== 账号行 ===== */
.acct-row{display:flex;align-items:center;gap:var(--sp-3);padding:var(--sp-3) var(--sp-5);border-bottom:1px solid var(--line-dim)}
.acct-row:last-child{border-bottom:none}
.acct-avatar{width:34px;height:34px;border-radius:var(--r-sm);background:var(--brand-100);color:var(--brand-700);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:var(--text-md);flex-shrink:0}
.acct-info{flex:1;min-width:0}
.acct-name{font-weight:600;font-size:var(--text-sm);display:flex;align-items:center;gap:6px}
.acct-sub{font-size:var(--text-xs);color:var(--ink-secondary);margin-top:1px}
.acct-stat-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:var(--sp-3);padding:0 var(--sp-5) var(--sp-4)}
.acct-stat-card{background:var(--bg-surface-sub);border:1px solid var(--line-dim);border-radius:var(--r-md);padding:var(--sp-3)}
.acct-stat-name{font-size:var(--text-sm);font-weight:600;margin-bottom:4px}
.acct-stat-meta{font-size:var(--text-2xs);color:var(--ink-tertiary);margin-bottom:6px}
.acct-stat-nums{display:flex;gap:var(--sp-3);font-size:var(--text-xs);flex-wrap:wrap}

/* ===== 表格 ===== */
.data-table{width:100%;border-collapse:collapse;font-size:var(--text-sm)}
/* 表格横向滚动容器：窄列里表内容再宽也不会把卡片撑出视口，列在容器内可滚到；
   表本身按容器宽排布（课程名可换行），只在最小内容宽仍超栏宽时才出现横向滚动。 */
.table-scroll{overflow-x:auto;min-width:0}
.data-table th{text-align:left;padding:10px var(--sp-5);font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary);border-bottom:1px solid var(--line-dim);background:var(--bg-surface-sub);letter-spacing:.02em;white-space:nowrap}
.data-table td{padding:11px var(--sp-5);border-bottom:1px solid var(--line-dim);vertical-align:middle}
.data-table tr:last-child td{border-bottom:none}
.data-table tbody tr:hover td{background:var(--bg-surface-sub)}
.cell-main{font-weight:500}
.cell-sub{color:var(--ink-secondary)}
.cell-mono{font-family:var(--font-mono);font-size:var(--text-xs);color:var(--ink-secondary);font-variant-numeric:tabular-nums}
.cell-empty{text-align:center;color:var(--ink-tertiary);padding:32px 0}

/* ===== 状态胶囊 ===== */
.status-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border-radius:var(--r-full);font-size:var(--text-xs);font-weight:500;line-height:1;border:1px solid transparent;white-space:nowrap}
.pill-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.status-pill.is-ok{background:var(--status-ok-bg);color:var(--status-ok-ink);border-color:var(--status-ok-line)}
.status-pill.is-ok .pill-dot{background:var(--status-ok-dot)}
.status-pill.is-warn{background:var(--status-warn-bg);color:var(--status-warn-ink);border-color:var(--status-warn-line)}
.status-pill.is-warn .pill-dot{background:var(--status-warn-dot)}
.status-pill.is-err{background:var(--status-err-bg);color:var(--status-err-ink);border-color:var(--status-err-line)}
.status-pill.is-err .pill-dot{background:var(--status-err-dot)}
.status-pill.is-idle{background:var(--status-idle-bg);color:var(--status-idle-ink);border-color:var(--status-idle-line)}
.status-pill.is-idle .pill-dot{background:var(--status-idle-dot)}

/* ===== 课程表（模块 3） ===== */
.watch-bar{display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-3) var(--sp-5);font-size:var(--text-sm);color:var(--ink-secondary);border-bottom:1px solid var(--line-dim)}
.watch-bar:last-of-type{border-bottom:none}
.course-name-line{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.course-title{font-weight:600;font-size:var(--text-base);color:var(--ink-primary)}
.course-sub-line{display:flex;gap:var(--sp-3);margin-top:3px;flex-wrap:wrap}
.mono-meta{border:none;background:transparent;padding:0;font-family:var(--font-mono);font-size:var(--text-2xs);color:var(--ink-tertiary);cursor:pointer;transition:color var(--dur-fast)}
.mono-meta:hover{color:var(--brand-600);text-decoration:underline}
.window-pill{display:inline-flex;align-items:center;gap:5px;font-size:var(--text-xs);color:var(--ink-secondary);background:var(--bg-surface-sub);border:1px solid var(--line-dim);border-radius:var(--r-full);padding:3px 9px;font-variant-numeric:tabular-nums}
.window-pill svg{width:12px;height:12px;flex-shrink:0}
.window-pill.is-soft{color:var(--ink-tertiary)}
.col-course-actions{display:flex;align-items:center;gap:var(--sp-2);justify-content:flex-end}

/* ===== 课表网格（模块 4） ===== */
.tt-toolbar{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-4) var(--sp-5);border-bottom:1px solid var(--line-dim)}
.tt-status-info{display:flex;flex-direction:column;gap:6px;min-width:240px;flex:1}
.tt-badge{font-size:var(--text-xs);color:var(--ink-secondary);font-weight:500}
.tt-progress{height:6px;border-radius:var(--r-full);background:var(--bg-surface-sub);overflow:hidden;border:1px solid var(--line-dim)}
.tt-progress>i{display:block;height:100%;background:var(--brand-600);transition:width var(--dur-base) var(--ease-out)}
.tt-progress.is-warn>i{background:var(--status-warn-dot)}
.tt-progress.is-ok>i{background:var(--status-ok-dot)}
.tt-btn-group{display:flex;gap:var(--sp-2);flex-wrap:wrap}
.tt-wrap{overflow-x:auto;padding:var(--sp-3) var(--sp-5) var(--sp-4)}
.tt-table{border-collapse:separate;border-spacing:6px;width:100%;min-width:720px}
.tt-table th{font-size:var(--text-xs);color:var(--ink-tertiary);font-weight:600;padding:6px 4px;text-align:center;white-space:nowrap;background:transparent;border:none}
.tt-table th.tt-slot-col{text-align:left;min-width:132px}
.tt-table td{padding:0;border:none}
.tt-slot{font-size:var(--text-xs);color:var(--ink-secondary);white-space:nowrap;padding:6px 8px}
.tt-slot b{display:block;font-size:var(--text-sm);color:var(--ink-primary)}
.tt-slot span{color:var(--ink-tertiary);font-size:var(--text-2xs)}
.tt-half td{background:var(--bg-surface-sub);font-size:var(--text-2xs);color:var(--ink-tertiary);font-weight:600;text-align:center;padding:5px;border-radius:var(--r-xs)}
.tt-cell{width:100%;box-sizing:border-box;font-family:var(--font-sans);font-size:var(--text-xs);height:34px;padding:0 6px;border:1px solid var(--line-strong);border-radius:var(--r-sm);background:var(--bg-surface);color:var(--ink-primary);cursor:pointer;transition:border-color var(--dur-fast),background var(--dur-fast)}
.tt-cell:focus{outline:none;box-shadow:var(--ring-focus);border-color:var(--brand-500)}
.tt-cell.tt-filled{border-color:var(--brand-500);background:var(--brand-50);color:var(--ink-primary)}
.tt-cell.tt-empty{border-color:var(--status-err-line);background:var(--status-err-bg);color:var(--status-err-ink)}
.tt-cell.tt-suggested{border-color:var(--status-warn-dot);background:var(--status-warn-bg);box-shadow:0 0 0 2px var(--status-warn-line)}
.tt-warn{background:var(--status-err-bg);border:1px solid var(--status-err-line);color:var(--status-err-ink);border-radius:var(--r-md);padding:var(--sp-3) var(--sp-4);margin:var(--sp-3) var(--sp-5) 0;font-size:var(--text-sm);line-height:1.7}
.tt-warn b{display:block;margin-bottom:4px}
.tt-ok{background:var(--status-ok-bg);border:1px solid var(--status-ok-line);color:var(--status-ok-ink);border-radius:var(--r-md);padding:var(--sp-3) var(--sp-4);margin:var(--sp-3) var(--sp-5) 0;font-size:var(--text-sm)}
.tt-legend{display:flex;gap:var(--sp-4);flex-wrap:wrap;font-size:var(--text-xs);color:var(--ink-tertiary);padding:var(--sp-3) var(--sp-5) 0}
.tt-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:5px;vertical-align:-1px;border:1px solid var(--line-dim)}

/* ===== 课表页统计卡 ===== */
.stat-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:var(--sp-3);padding:var(--sp-4) var(--sp-5)}
.stat-card{background:var(--bg-surface-sub);border-radius:var(--r-md);padding:var(--sp-3);text-align:center;border:1px solid var(--line-dim)}
.stat-num{font-size:var(--text-lg);font-weight:600;color:var(--brand-600);line-height:1.2;font-variant-numeric:tabular-nums}
.stat-label{font-size:var(--text-xs);color:var(--ink-tertiary);margin-top:4px}
.course-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:var(--sp-3);padding:var(--sp-4) var(--sp-5)}
.course-card{background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-md);padding:var(--sp-4);cursor:pointer;transition:border-color var(--dur-fast) var(--ease-out);position:relative}
.course-card:hover{border-color:var(--line-strong)}
.course-card.watching{border-left:3px solid var(--brand-600)}
.course-card.retired{opacity:.55;border-left:3px solid var(--ink-tertiary)}
.course-card-name{font-size:var(--text-sm);font-weight:600;margin-bottom:4px;line-height:1.3}
.course-card-teacher{font-size:var(--text-xs);color:var(--ink-tertiary);margin-bottom:10px}
.course-card-stats{display:flex;gap:var(--sp-3);font-size:var(--text-xs);align-items:center}
.course-card-stat-ok{color:var(--status-ok-ink);font-weight:600}
.course-card-stat-fail{color:var(--status-err-ink);font-weight:600}
.course-card-badge{position:absolute;top:10px;right:10px;font-size:var(--text-2xs);padding:2px 8px;border-radius:var(--r-sm);font-weight:600}
.badge-on{background:var(--brand-100);color:var(--brand-700)}
.badge-off{background:var(--status-idle-bg);color:var(--status-idle-ink)}
.badge-retired{background:var(--status-idle-bg);color:var(--status-idle-ink)}
.grid-empty{grid-column:1/-1;text-align:center;color:var(--ink-tertiary);padding:40px 0;font-size:var(--text-sm)}
.course-note{font-size:var(--text-2xs);color:var(--brand-700);background:var(--brand-50);padding:3px 8px;border-radius:var(--r-xs);margin:6px 0;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--brand-100)}
.course-note:hover{background:var(--brand-100)}

/* ===== 历史（模块 5） ===== */
.table-toolbar{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-3) var(--sp-5)}
/* 二级分类 = 下划线 Tab（激活项主文字色 + 2px 下划线），替代旧的胶囊分段 */
.filter-pills{display:flex;gap:var(--sp-4);flex-wrap:wrap;border-bottom:1px solid var(--line-dim)}
.filter-pill{border:none;background:transparent;color:var(--ink-secondary);font-size:var(--text-xs);font-weight:600;padding:6px 2px;margin-bottom:-1px;border-bottom:2px solid transparent;cursor:pointer;transition:color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out)}
.filter-pill:hover{color:var(--ink-primary)}
.filter-pill.active{color:var(--ink-primary);border-bottom-color:var(--brand-500)}
.toolbar-actions{display:flex;gap:var(--sp-2);flex-wrap:wrap;align-items:center}

/* ===== 日历 ===== */
.cal-week{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-bottom:6px}
.cal-week span{text-align:center;font-size:var(--text-2xs);color:var(--ink-tertiary);font-weight:600;padding:4px 0}
.cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
.cal-cell{min-height:56px;border:1px solid var(--line-dim);border-radius:var(--r-sm);padding:6px;background:var(--bg-surface);cursor:pointer;transition:border-color var(--dur-fast),background var(--dur-fast)}
.cal-cell:hover{border-color:var(--brand-500)}
.cal-other{opacity:.35;cursor:default;background:var(--bg-surface-sub)}
.cal-today{border-color:var(--brand-500);box-shadow:0 0 0 1px var(--brand-500) inset}
.cal-sel{background:var(--brand-50);border-color:var(--brand-500)}
.cal-day-num{font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary)}
.cal-badges{display:flex;flex-direction:column;gap:3px;margin-top:5px}
.cal-badges span{font-size:var(--text-2xs);font-weight:600;line-height:1.2}
.cal-ok{color:var(--status-ok-ink)}
.cal-err{color:var(--status-err-ink)}
.cal-detail-item{display:flex;gap:var(--sp-3);padding:8px 0;border-bottom:1px solid var(--line-dim);font-size:var(--text-sm);align-items:baseline}
.cal-detail-item:last-child{border-bottom:none}

/* ===== 日志（模块 6 · 级别筛选同为下划线 Tab） ===== */
.log-toolbar{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-3) var(--sp-5)}
.log-levels{display:flex;gap:var(--sp-4);flex-wrap:wrap;border-bottom:1px solid var(--line-dim)}
.log-lvl-btn{border:none;background:var(--bg-surface);color:var(--ink-secondary);font-size:var(--text-2xs);font-weight:600;padding:6px 2px;margin-bottom:-1px;border-bottom:2px solid transparent;cursor:pointer;font-family:var(--font-mono);transition:color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out)}
.log-lvl-btn:hover{color:var(--ink-primary)}
.log-lvl-btn.active{color:var(--ink-primary);border-bottom-color:var(--brand-500)}
.log-scroll{position:relative}
.log-box{background:#101820;color:#D4DFE6;font-family:var(--font-mono);font-size:var(--text-xs);line-height:1.75;padding:var(--sp-4) var(--sp-5);max-height:56vh;overflow-y:auto;white-space:pre-wrap;word-break:break-all}
.log-box::-webkit-scrollbar-thumb{background:#40505C;border-color:#101820}
.log-line{padding:1px 0}
.log-line .log-ts{color:#A0AFBA;margin-right:8px}
.log-line .log-lvl{font-weight:700;margin-right:8px}
.log-line.level-debug .log-lvl{color:#A0AFBA}
.log-line.level-info .log-lvl{color:#7FB3E8}
.log-line.level-warn .log-lvl{color:#F0C040}
.log-line.level-error .log-lvl{color:#FF8A80}
.log-line.level-warn .log-msg{color:#F3DFA8}
.log-line.level-error .log-msg{color:#FFB4AE}
.log-empty{color:#A0AFBA;text-align:center;padding:24px 0}
.log-pin{position:absolute;right:18px;bottom:18px;display:none;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:var(--r-full);border:1px solid var(--line-strong);background:var(--bg-surface);color:var(--ink-secondary);font-size:var(--text-xs);font-weight:600;cursor:pointer;box-shadow:var(--shadow-md);z-index:5}
.log-pin.show{display:inline-flex}
.log-pin:hover{color:var(--ink-primary)}

/* ===== 空态 ===== */
.empty{padding:36px var(--sp-5);text-align:center}
.empty p{color:var(--ink-secondary);font-size:var(--text-sm)}
.empty-sub{font-size:var(--text-xs);color:var(--ink-tertiary);margin-top:4px}
.empty .btn{margin-top:var(--sp-3)}

/* ===== 网络诊断 ===== */
.diag-result{margin-top:var(--sp-2);border:1px solid var(--line-dim);border-radius:var(--r-sm);overflow:hidden}
.diag-item{display:flex;align-items:center;gap:var(--sp-3);padding:10px var(--sp-4);font-size:var(--text-sm);border-bottom:1px solid var(--line-dim);flex-wrap:wrap}
.diag-item:last-child{border-bottom:none}
.diag-name{font-weight:600;width:104px;flex-shrink:0}
.diag-ms{font-size:var(--text-xs);color:var(--ink-tertiary);width:64px;text-align:right;flex-shrink:0;font-variant-numeric:tabular-nums}
.diag-detail{font-size:var(--text-xs);color:var(--ink-secondary);line-height:1.5;flex:1;min-width:120px}

/* ===== 功能总览 ===== */
.feature-grid{display:flex;flex-direction:column;padding:var(--sp-2) var(--sp-5)}
.feature-item{display:flex;align-items:center;gap:var(--sp-3);padding:var(--sp-3) 0}
.feature-item+.feature-item{border-top:1px solid var(--line-dim)}
.feature-ico{width:34px;height:34px;border-radius:var(--r-sm);background:var(--brand-100);color:var(--brand-700);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.feature-ico svg{width:16px;height:16px}
.feature-name{font-size:var(--text-sm);font-weight:600}
.feature-desc{font-size:var(--text-xs);color:var(--ink-secondary);margin-top:2px;line-height:1.6}

/* ===== 关于 ===== */
.about-box{padding:var(--sp-1) var(--sp-5)}
.about-line{display:flex;gap:var(--sp-3);padding:9px 0;font-size:var(--text-sm);border-bottom:1px solid var(--line-dim);line-height:1.6;align-items:center}
.about-line:last-child{border-bottom:none}
.about-key{width:56px;flex-shrink:0;color:var(--ink-tertiary);font-size:var(--text-xs)}

/* ===== 时刻滚轮选择器 ===== */
.tp-field{cursor:pointer;user-select:none;padding-right:28px;background-repeat:no-repeat;background-position:right 8px center;background-size:14px 14px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23EF7429' stroke-width='1.7' stroke-linecap='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7.5v5l3 2'/%3E%3C/svg%3E")}
.tp-mask{position:fixed;inset:0;z-index:1200;display:none;background:rgba(20,18,16,.06)}
.tp-mask.show{display:block}
.tp-pop{position:absolute;width:236px;background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-xl);box-shadow:var(--shadow-lg);padding:10px;animation:tpIn var(--dur-base) var(--ease-spring)}
@keyframes tpIn{from{opacity:0;transform:translateY(-6px) scale(.98)}to{opacity:1;transform:none}}
.tp-head{display:flex;align-items:baseline;justify-content:space-between;padding:2px 4px 8px;font-size:var(--text-xs);color:var(--ink-tertiary)}
.tp-head b{font-size:var(--text-md);color:var(--ink-primary);font-variant-numeric:tabular-nums}
.tp-cols{position:relative;display:flex;gap:6px;height:188px}
.tp-band{position:absolute;left:0;right:0;top:80px;height:28px;border-radius:var(--r-sm);background:var(--brand-50);pointer-events:none;border-top:1px solid var(--brand-100);border-bottom:1px solid var(--brand-100)}
.tp-col{flex:1;height:100%;overflow-y:auto;scroll-snap-type:y mandatory;scrollbar-width:none;padding:80px 0;-webkit-mask-image:linear-gradient(180deg,transparent,#000 24%,#000 76%,transparent);mask-image:linear-gradient(180deg,transparent,#000 24%,#000 76%,transparent)}
.tp-col:focus-visible{outline:none}
.tp-col::-webkit-scrollbar{display:none}
.tp-item{height:28px;line-height:28px;text-align:center;scroll-snap-align:center;font-size:var(--text-md);font-variant-numeric:tabular-nums;color:var(--ink-tertiary)}
.tp-item.sel{color:var(--brand-600);font-weight:600}
.tp-foot{display:flex;gap:var(--sp-2);margin-top:10px}
.tp-foot .btn{flex:1;height:32px;font-size:var(--text-xs);padding:0 8px}

/* ===== 弹窗 / 对话框 ===== */
.modal-mask{position:fixed;inset:0;z-index:990;display:none;align-items:center;justify-content:center;background:rgba(20,18,16,.46);backdrop-filter:blur(3px)}
.modal-mask.show{display:flex}
.modal{width:460px;max-width:92vw;max-height:86dvh;background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-xl);box-shadow:var(--shadow-modal);display:flex;flex-direction:column;overflow:hidden;animation:modalIn var(--dur-base) var(--ease-spring)}
@keyframes modalIn{from{opacity:0;transform:scale(.96) translateY(6px)}to{opacity:1;transform:none}}
.modal-head{display:flex;align-items:center;justify-content:space-between;padding:var(--sp-3) var(--sp-4);border-bottom:1px solid var(--line-dim);flex:none}
.modal-title{display:flex;align-items:center;gap:var(--sp-2);font-size:var(--text-md);font-weight:600}
.modal-title svg{width:17px;height:17px;color:var(--brand-600)}
.modal-close{width:30px;height:30px;display:flex;align-items:center;justify-content:center;border:none;background:none;border-radius:var(--r-sm);color:var(--ink-secondary);cursor:pointer}
.modal-close:hover{background:var(--bg-surface-sub);color:var(--ink-primary)}
.modal-close svg{width:16px;height:16px}
.modal-body{padding:var(--sp-5) var(--sp-4);overflow:auto;min-height:0}
.modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:var(--sp-3);padding:var(--sp-3) var(--sp-4);border-top:1px solid var(--line-dim);font-size:var(--text-xs);color:var(--ink-tertiary);flex:none}
.dlg-text{margin:0;font-size:var(--text-sm);color:var(--ink-secondary);line-height:1.7;white-space:pre-wrap}
.dlg .modal-body{display:flex;flex-direction:column;gap:var(--sp-3)}
.disclaimer-modal{max-width:680px;width:min(680px,92vw)}
.disclaimer-scroll{max-height:52vh;overflow-y:auto;padding-right:4px;line-height:1.8;font-size:var(--text-sm);color:var(--ink-primary)}
.disclaimer-scroll h3{font-size:var(--text-md);font-weight:700;margin:0 0 10px}
.disclaimer-scroll h4{font-size:var(--text-sm);font-weight:600;margin:14px 0 6px;color:var(--brand-700)}
.disclaimer-scroll p{margin:4px 0;text-align:justify}
.disclaimer-modal .modal-foot .btn{flex:1;justify-content:center}
.update-modal{max-width:540px;width:min(540px,92vw)}
.spinner{width:15px;height:15px;border:2px solid var(--line-strong);border-top-color:var(--brand-500);border-radius:50%;animation:spin .8s linear infinite;flex-shrink:0}
@keyframes spin{to{transform:rotate(360deg)}}
.detail-modal{position:fixed;inset:0;background:rgba(20,18,16,.46);backdrop-filter:blur(3px);z-index:1000;display:none;align-items:center;justify-content:center}
.detail-modal.show{display:flex}
.detail-modal-box{background:var(--bg-surface);border-radius:var(--r-xl);width:90%;max-width:620px;max-height:82dvh;overflow:hidden;box-shadow:var(--shadow-modal);display:flex;flex-direction:column}
.detail-modal-head{display:flex;align-items:center;justify-content:space-between;padding:var(--sp-3) var(--sp-4);border-bottom:1px solid var(--line-dim);flex:none}
.detail-modal-title{font-size:var(--text-md);font-weight:600}
.detail-modal-close{background:none;border:none;font-size:var(--text-xl);color:var(--ink-tertiary);cursor:pointer;padding:2px 8px;line-height:1}
.detail-modal-body{padding:var(--sp-4);overflow-y:auto;min-height:0}

/* ===== 二维码弹窗 ===== */
.qr-drop{border:2px dashed var(--brand-500);border-radius:var(--r-md);background:var(--brand-50);padding:32px 22px;text-align:center;color:var(--brand-700);transition:border-color var(--dur-base),background var(--dur-base),transform var(--dur-base)}
.qr-drop.drag{border-color:var(--brand-600);background:var(--brand-100);transform:scale(1.01)}
.qr-drop>svg{width:44px;height:44px;margin-bottom:10px}
.qr-drop-text{font-size:var(--text-sm);font-weight:600;color:var(--ink-primary)}
.qr-drop-sub{font-size:var(--text-xs);color:var(--ink-secondary);margin-top:5px}
.qr-status{margin-top:var(--sp-3);font-size:var(--text-sm);color:var(--ink-secondary);text-align:center;min-height:20px}
.qr-status.ok{color:var(--status-ok-ink);font-weight:600}
.qr-status.err{color:var(--status-err-ink);font-weight:600}
.qr-mobile{margin-top:var(--sp-4);padding:var(--sp-3);border:1px solid var(--line-dim);border-radius:var(--r-md);background:var(--bg-surface-sub)}
.qr-mobile-title{font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary);margin-bottom:var(--sp-2)}
.qr-mobile-url{display:flex;align-items:center;gap:var(--sp-2)}
.qr-mobile-url .cell-mono{flex:1;min-width:0;word-break:break-all;line-height:1.5}
.qr-mobile-hint{font-size:var(--text-xs);color:var(--ink-tertiary);margin-top:var(--sp-2);line-height:1.6}
.qr-mobile-warn{font-size:var(--text-xs);color:var(--status-warn-ink);background:var(--status-warn-bg);border-radius:var(--r-xs);padding:8px 10px;margin-top:var(--sp-2);line-height:1.65}
.qr-share{margin-top:var(--sp-4);padding:var(--sp-3);border:1px solid var(--line-dim);border-radius:var(--r-md);background:var(--bg-surface-sub)}
.qr-share-desc{font-size:var(--text-xs);color:var(--ink-secondary);margin:0 0 var(--sp-2);line-height:1.65}
.qr-share-actions{margin-top:var(--sp-2)}
.qr-share-empty{font-size:var(--text-xs);color:var(--ink-tertiary);line-height:1.6;margin-bottom:var(--sp-2)}
.share-row{display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-2) 0;border-top:1px solid var(--line-dim)}
.share-row:first-child{border-top:none}
.share-row-main{flex:1;min-width:0}
.share-row-name{font-size:var(--text-sm);font-weight:600;color:var(--ink-primary)}
.share-row-sub{font-size:var(--text-xs);color:var(--ink-secondary);margin-top:2px;word-break:break-all;line-height:1.5}

/* ===== 拖拽遮罩 ===== */
.drag-mask{position:fixed;inset:0;z-index:999;display:none;align-items:center;justify-content:center;background:rgba(87,129,160,.09);pointer-events:none}
.drag-mask.show{display:flex}
.drag-box{border:2px dashed var(--brand-600);border-radius:var(--r-lg);background:var(--bg-surface);padding:36px 60px;text-align:center;color:var(--brand-700);font-size:var(--text-lg);font-weight:600;box-shadow:var(--shadow-lg)}
.drag-box small{display:block;margin-top:6px;font-size:var(--text-sm);font-weight:400;color:var(--ink-secondary)}

/* ===== 更新小框（模块 10） ===== */
.upd-box{position:fixed;right:22px;bottom:22px;z-index:900;display:none;align-items:center;gap:10px;padding:10px 14px 10px 10px;border-radius:var(--r-xl);background:var(--bg-surface);border:1px solid var(--line-dim);box-shadow:var(--shadow-lg);cursor:pointer;transition:transform var(--dur-base) var(--ease-spring),box-shadow var(--dur-base)}
.upd-box.show{display:flex}
.upd-box:hover{transform:translateY(-2px)}
.upd-box.ready{border-color:var(--brand-500)}
.upd-ring{position:relative;width:42px;height:42px;flex-shrink:0}
.upd-ring svg{width:42px;height:42px;transform:rotate(-90deg);display:block}
.upd-ring .bg{fill:none;stroke:var(--brand-100);stroke-width:5}
.upd-ring .fg{fill:none;stroke:var(--brand-600);stroke-width:5;stroke-linecap:round;transition:stroke-dashoffset .3s ease}
.upd-ring .txt{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:var(--brand-700);font-variant-numeric:tabular-nums}
.upd-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.upd-title{font-size:var(--text-xs);font-weight:600;color:var(--ink-primary);white-space:nowrap}
.upd-sub{font-size:var(--text-2xs);color:var(--ink-tertiary);white-space:nowrap}
.upd-hover{position:fixed;z-index:901;width:330px;max-width:min(88vw,380px);display:none;padding:12px 14px;border-radius:var(--r-xl);background:var(--bg-surface);border:1px solid var(--line-dim);box-shadow:var(--shadow-lg);animation:tpIn var(--dur-fast) var(--ease-spring)}
.upd-hover.show{display:block}
.upd-hover h4{margin:0 0 6px;font-size:var(--text-sm);color:var(--ink-primary)}
.upd-hover .upd-hover-meta{font-size:var(--text-2xs);color:var(--ink-tertiary);margin:0 0 8px}
.upd-hover pre{margin:0;max-height:230px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:var(--text-xs);line-height:1.7;color:var(--ink-secondary)}

/* ===== Toast ===== */
.toast-wrap{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:1400;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
.toast{max-width:min(80vw,420px);padding:10px 16px;border-radius:var(--r-full);background:var(--ink-primary);color:var(--bg-surface);font-size:var(--text-sm);line-height:1.5;box-shadow:var(--shadow-lg);animation:toastIn var(--dur-base) var(--ease-spring)}
.toast-ok{background:var(--status-ok-ink)}
.toast-err{background:var(--status-err-ink)}
@keyframes toastIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}

/* ===== 移动端 FAB ===== */
.fab{display:none;position:fixed;right:18px;bottom:calc(78px + env(safe-area-inset-bottom,0px));z-index:70;width:54px;height:54px;border-radius:50%;border:none;background:var(--brand-600);color:var(--ink-inverse);align-items:center;justify-content:center;cursor:pointer;box-shadow:var(--shadow-lg);transition:transform var(--dur-fast) var(--ease-out)}
.fab svg{width:24px;height:24px}
.fab:active{transform:scale(.94)}

/* ===== 滚动条（浏览器表面） ===== */
.app-main::-webkit-scrollbar{width:10px}
.app-main::-webkit-scrollbar-thumb{background:var(--line-strong);border-radius:var(--r-full);border:2px solid var(--bg-canvas)}

/* ===== 窄桌面窗口：状态芯片按优先级收窄 ===== */
@media (max-width:1180px){.status-chip{font-size:var(--text-2xs);padding:0 7px}#chipMode{display:none}}
@media (max-width:1040px){#chipIm{display:none}}
@media (max-width:1240px){#chipDing{display:none}}

/* ============================================================
   移动端（模块 1 / 9）：侧栏 → 底部标签栏，表格 → 卡片列表
   ============================================================ */
@media (max-width:720px){
  .app-titlebar{display:none}
  .app-shell{height:100vh;height:100dvh}
  .app-body{flex-direction:column}
  .app-sidebar{position:fixed;left:0;right:0;bottom:0;top:auto;z-index:60;width:100%;flex-direction:row;align-items:stretch;padding:0 2px;padding-bottom:env(safe-area-inset-bottom,0px);border-right:0;border-top:1px solid var(--line-dim);background:var(--bg-surface);gap:0}
  .sidebar-brand{display:none}
  .sidebar-foot{display:none}
  .nav-groups{flex:1;flex-direction:row;gap:0;justify-content:space-around;align-items:stretch;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
  .nav-section{display:contents}
  .nav-section-label{display:none}
  .nav-item{flex:1 1 0;width:auto;flex-direction:column;gap:3px;justify-content:center;align-items:center;height:auto;min-width:48px;min-height:56px;padding:8px 2px 6px;font-size:var(--text-2xs);border-radius:0;text-align:center;border:none}
  .nav-item .nav-icon{width:20px;height:20px}
  .nav-item.active{background:none;color:var(--brand-600)}
  .settings-tabs{flex-wrap:nowrap;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin}
  .settings-tab{flex:0 0 auto;white-space:nowrap}
  .app-main{padding:var(--sp-4) var(--sp-4) calc(76px + env(safe-area-inset-bottom,0px))}
  .stats-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-3)}
  .stat-box-val{font-size:var(--text-xl)}
  /* 表格 → 卡片列表 */
  .data-table,.data-table thead,.data-table tbody,.data-table tr,.data-table td{display:block}
  .data-table thead{display:none}
  .data-table tr{background:var(--bg-surface);border:1px solid var(--line-dim);border-radius:var(--r-md);padding:var(--sp-3);margin-bottom:var(--sp-3);box-shadow:var(--shadow-sm)}
  .data-table td{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sp-3);padding:5px 0;border:0;text-align:right}
  .data-table td::before{content:attr(data-label);color:var(--ink-tertiary);font-size:var(--text-xs);text-align:left;flex:0 0 auto}
  .data-table td:first-child{justify-content:flex-start;font-size:var(--text-base);font-weight:600;padding-bottom:8px;margin-bottom:5px;border-bottom:1px solid var(--line-dim)}
  .data-table td:first-child::before{display:none}
  .data-table td[colspan]{justify-content:center;color:var(--ink-tertiary)}
  .data-table td[colspan]::before{display:none}
  .col-course-actions{justify-content:space-between}
  .btn{min-height:40px}
  .field-input{min-height:40px;font-size:16px}
  input,select,textarea{font-size:16px}
  .modal-mask.show,.detail-modal.show{align-items:flex-end;padding:0}
  .modal,.disclaimer-modal,.detail-modal-box,.update-modal{width:100%;max-width:100%;border-radius:var(--r-xl) var(--r-xl) 0 0;max-height:90dvh;animation:sheetIn .26s var(--ease-out)}
  @keyframes sheetIn{from{transform:translateY(100%);opacity:.6}to{transform:translateY(0);opacity:1}}
  .modal-head,.detail-modal-head{position:relative;padding-top:16px}
  .modal-head::before,.detail-modal-head::before{content:'';position:absolute;top:6px;left:50%;transform:translateX(-50%);width:36px;height:4px;border-radius:var(--r-full);background:var(--line-strong)}
  .modal-body{padding-bottom:calc(var(--sp-4) + env(safe-area-inset-bottom,0px))}
  .modal-foot{padding-bottom:calc(var(--sp-3) + env(safe-area-inset-bottom,0px))}
  .modal-close{min-width:44px;min-height:44px}
  .fab{display:inline-flex}
  .tp-mask.show{display:flex;align-items:flex-end;background:rgba(20,18,16,.32)}
  .tp-pop{position:relative!important;width:100%;border-radius:var(--r-xl) var(--r-xl) 0 0;padding:22px 16px calc(18px + env(safe-area-inset-bottom));animation:sheetIn .26s var(--ease-out)}
  .tp-field{min-height:44px;font-size:16px}
  .tp-cols{height:252px}
  .tp-band{top:108px;height:36px}
  .tp-col{padding:108px 0}
  .tp-item{height:36px;line-height:36px;font-size:17px}
  .upd-box{left:14px;right:auto;bottom:calc(78px + env(safe-area-inset-bottom,0px));padding:8px;border-radius:var(--r-md)}
  .upd-meta{display:none}
  .upd-hover{display:none!important}
  .log-box{max-height:50vh}
  .tt-toolbar,.table-toolbar,.log-toolbar{flex-direction:column;align-items:stretch}
  .service-notice{flex-direction:column;align-items:stretch}
}
/* 触屏（coarse 指针，真机判定而非窄窗口）：筛选 pill/日志级别按钮/开关的命中区
   实测只有 22–26px。pill 与日志按钮抬到 40px（与窄屏 .btn 的 min-height 同一档，
   交互材质统一；容器 gap 只有 4px，不能用伪元素横向扩区，会互相吃命中范围）；
   开关外观不变，用透明伪元素扩命中区 */
@media (pointer: coarse){
  .filter-pill{min-height:40px;display:inline-flex;align-items:center;padding:5px 14px}
  .log-lvl-btn{min-height:40px;display:inline-flex;align-items:center;padding:4px 12px}
  .switch::after,.switch-track::after{content:"";position:absolute;inset:-11px -6px}
  /* 原生复选框默认 13px，触屏上看不清也点不准 */
  .check-line{min-height:40px}
  .check-line input[type="checkbox"]{width:20px;height:20px}
}
@media (max-width:400px){
  .stats-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-2)}
  .stat-box-val{font-size:var(--text-lg)}
  .app-main{padding-left:var(--sp-3);padding-right:var(--sp-3)}
}
/* ===== 今天页（课程工作台首屏） ===== */
.today-date-bar{display:flex;align-items:center;gap:var(--sp-3);margin-bottom:var(--sp-5);flex-wrap:wrap}
.today-date{flex:1;min-width:0;text-align:center}
.today-date-main{display:block;font-size:var(--text-md);font-weight:600;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.today-date-sub{display:block;font-size:var(--text-xs);color:var(--ink-tertiary);margin-top:2px}
.today-date-sub a{color:var(--brand-600)}
.today-grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:var(--sp-5);align-items:start}
.today-main{min-width:0;display:flex;flex-direction:column}
.today-side{min-width:0;display:flex;flex-direction:column}
/* P2-1：1440px 下右栏只有 340px，四列表最小内容宽会把卡片撑出视口裁掉「核对」列；
   卡片允许收缩到栏宽，单元格横向内边距收窄（20px→8px），仍不够时表在容器内横向滚动。 */
.today-side .card{min-width:0}
.today-side .data-table th,.today-side .data-table td{padding-left:var(--sp-2);padding-right:var(--sp-2)}
@media (max-width:1120px){.today-grid{grid-template-columns:1fr}}
.next-class-card{border-color:var(--brand-100)}
.nc-kicker{font-size:var(--text-2xs);font-weight:600;color:var(--brand-600);letter-spacing:.04em;margin-bottom:6px}
.nc-name{font-size:var(--text-xl);font-weight:600;line-height:1.3;letter-spacing:-.01em;overflow-wrap:anywhere}
.nc-time{font-size:var(--text-lg);font-weight:600;font-variant-numeric:tabular-nums;margin-top:6px}
.nc-meta{font-size:var(--text-sm);color:var(--ink-secondary);margin-top:4px;overflow-wrap:anywhere}
.nc-actions{display:flex;gap:var(--sp-2);margin-top:var(--sp-4);flex-wrap:wrap}
.nc-empty{padding:var(--sp-5) 0;text-align:center}
.nc-empty .t{font-size:var(--text-md);font-weight:600}
.nc-empty .s{font-size:var(--text-sm);color:var(--ink-secondary);margin-top:6px;line-height:1.7}
.tl{list-style:none;margin:0;padding:0}
.tl-item{display:flex;gap:var(--sp-4);padding:var(--sp-3) 0;border-bottom:1px solid var(--line-dim);align-items:flex-start}
.tl-item:last-child{border-bottom:none}
.tl-time{flex:none;width:118px;font-size:var(--text-sm);font-variant-numeric:tabular-nums;color:var(--ink-secondary);line-height:1.5;padding-top:1px}
.tl-body{flex:1;min-width:0}
.tl-name{font-size:var(--text-base);font-weight:600;line-height:1.45;overflow-wrap:anywhere}
.tl-sub{font-size:var(--text-xs);color:var(--ink-secondary);margin-top:2px;overflow-wrap:anywhere}
.tl-item.is-now{background:var(--brand-50);margin:0 calc(var(--sp-4) * -1);padding-left:var(--sp-4);padding-right:var(--sp-4);border-radius:var(--r-md)}
.tl-item.is-next .tl-name{color:var(--brand-600)}
/* 核对状态：文字 + 语义色，不只靠颜色 */
.verify-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:var(--r-full);font-size:var(--text-2xs);font-weight:600;white-space:nowrap;background:var(--status-warn-bg);border:1px solid var(--status-warn-line);color:var(--status-warn-ink)}
.verify-pill.official{background:var(--status-ok-bg);border-color:var(--status-ok-line);color:var(--status-ok-ink)}
.verify-pill .pill-dot{width:6px;height:6px;border-radius:50%;background:var(--status-warn-dot);flex-shrink:0}
.verify-pill.official .pill-dot{background:var(--status-ok-dot)}
/* 诚实说明条（出勤记录页顶） */
.honesty-note{padding:var(--sp-4) var(--sp-5);margin-bottom:var(--sp-5);border:1px solid var(--status-warn-line);border-radius:var(--r-lg);background:var(--status-warn-bg);font-size:var(--text-sm);line-height:1.7;color:var(--ink-secondary)}
.honesty-note b{color:var(--ink-primary)}
/* 演示数据标记 */
.demo-chip{background:var(--status-warn-bg)!important;border-color:var(--status-warn-line)!important;color:var(--status-warn-ink)!important}
/* 主题三档按钮激活态 */
.theme-opt.active{background:var(--brand-100);border-color:var(--brand-600);color:var(--brand-600)}
/* 每门课的固定配色圆点（与名称一起出现，各处同一门课同一颜色） */
.course-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px;flex-shrink:0}
/* 出勤记录：日期 + 课程筛选行（筛选入口在没有记录时也保留） */
.hist-filters{display:flex;align-items:flex-end;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-3) var(--sp-5);border-bottom:1px solid var(--line-dim)}
.hist-filter-item{display:flex;flex-direction:column;gap:4px;font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary)}
.hist-filter-item .field-input{height:32px;min-width:170px}
/* 下一节课卡片：提醒状态行（文字 + 胶囊，不只靠颜色） */
.nc-status{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;margin-top:var(--sp-3);font-size:var(--text-sm);color:var(--ink-secondary)}
.nc-warn{margin-top:var(--sp-3);font-size:var(--text-xs);color:var(--status-warn-ink);background:var(--status-warn-bg);border:1px solid var(--status-warn-line);border-radius:var(--r-sm);padding:8px 10px;line-height:1.6}
/* 窄窗口：侧栏收窄为图标栏，保住课名、时间与主操作 */
@media (max-width:900px){
  .app-sidebar{width:64px;padding:var(--sp-4) var(--sp-2)}
  .sidebar-brand{padding:0;justify-content:center}
  .sidebar-brand-name{display:none}
  .nav-section-label{display:none}
  .nav-item{justify-content:center;padding:10px 0}
  .nav-label{display:none}
  .sidebar-foot-row{justify-content:center}
  .sidebar-ver{display:none}
  .theme-toggle span:last-child{display:none}
  .sidebar-heartbeat{padding:var(--sp-2)}
  .hb-meta-row{display:none}
  .hb-state-text{display:none}
  .hb-status-row{justify-content:center;margin-bottom:0}
  .app-main{padding:var(--sp-4)}
  .tl-time{width:96px}
}

${VOYRA_UI_CSS}
${VOYRA_COMPONENTS_CSS}
</style>
</head>
<body>
<div class="app-shell">
  <!-- 自绘无边框标题栏 -->
  <header class="app-titlebar">
    <div class="titlebar-drag">
      <div class="app-branding">
        ${ICONS.appMark}
        <span class="app-title">学习通自动签到</span>
        <span class="app-ver">v${esc(version)}</span>
      </div>
    </div>
    <div class="titlebar-status-strip" id="statusStrip" role="status" aria-live="polite">
      <span class="status-chip" id="chipMode">${esc(modeText(mode))}</span>
      <span class="status-chip ${accountsEmpty ? '' : cookieOk ? 'ok' : 'warn'}" id="chipCookie">${accountsEmpty ? '未配置账号' : cookieOk ? '账号已连接' : status.cookieValid === false ? '登录失效' : '待核验'}</span>
      <span class="status-chip ${status.imConnected ? 'ok' : status.imPlatformDown ? 'warn' : 'subtle'}" id="chipIm" title="${status.imPlatformDown && !status.imConnected && status.pollWorstDelaySec ? 'IM 未通，轮询兜底，最长延迟约 ' + status.pollWorstDelaySec + ' 秒' : ''}">${status.imConnected ? 'IM 实时' : status.imPlatformDown ? 'IM 未通 · 轮询兜底' : '轮询扫描'}</span>
      <span class="status-chip ${status.dingtalkStreamConnected ? 'ok' : status.dingtalkStreamEnabled ? 'warn' : ''}" id="chipDing"${status.dingtalkStreamEnabled ? '' : ' style="display:none"'}>${status.dingtalkStreamConnected ? '钉钉通道' : '钉钉连接中'}</span>
      <button type="button" class="status-chip pulse-orange" id="chipQr"${status.qrPending ? '' : ' style="display:none"'}>有二维码待签</button>
      <button type="button" class="status-chip chip-update" id="chipUpdate" style="display:none" title="有新版本可用，点击查看">有新版本</button>
      <span class="status-chip demo-chip" id="demoChip"${status.demo ? '' : ' style="display:none"'}>演示数据</span>
    </div>
    <div class="titlebar-controls no-drag">
      <button class="win-btn" id="btnMin" title="最小化" aria-label="最小化">${ICONS.winMin}</button>
      <button class="win-btn" id="btnMax" title="最大化/还原" aria-label="最大化">${ICONS.winMax}</button>
      <button class="win-btn win-close" id="btnClose" title="关闭（后台继续运行）" aria-label="关闭">${ICONS.winClose}</button>
    </div>
  </header>

  <div class="app-body">
    <!-- 左侧导航：三段式（品牌块 / 分组导航 / 底部状态块） -->
    <aside class="app-sidebar">
      <div class="sidebar-brand">
        ${ICONS.appMark}
        <span class="sidebar-brand-name">
          <span class="sidebar-brand-title">学习通自动签到</span>
          <span class="sidebar-brand-ver">v${esc(version)}</span>
        </span>
      </div>
      <nav class="nav-groups" id="nav" aria-label="主功能导航">
        <div class="nav-section">
          <button class="nav-item active" data-view="today" aria-current="page">${ICONS.calendar.replace('<svg', '<svg class="nav-icon"')}<span class="nav-label">今天</span></button>
          <button class="nav-item" data-view="schedule">${ICONS.courses.replace('<svg', '<svg class="nav-icon"')}<span class="nav-label">课表</span></button>
          <button class="nav-item" data-view="history">${ICONS.history.replace('<svg', '<svg class="nav-icon"')}<span class="nav-label">出勤记录</span></button>
          <button class="nav-item" data-view="settings">${ICONS.settings.replace('<svg', '<svg class="nav-icon"')}<span class="nav-label">设置</span></button>
        </div>
      </nav>

      <div class="sidebar-foot">
        <!-- 引擎心脏监视器 -->
        <div class="sidebar-heartbeat" id="sidebarHeartbeat" role="status" aria-live="polite">
          <div class="hb-status-row">
            <span class="hb-indicator ${engineTone}" id="footDot"></span>
            <span class="hb-state-text" id="footState">${esc(engineState)}</span>
          </div>
          <div class="hb-meta-row">
            <span class="hb-meta-item" title="有效账号数">${ICONS.user}<span id="footAccounts">${accounts.length} 账号</span></span>
            <span class="hb-meta-item" title="服务端口">${ICONS.server}<span id="footPort">:${esc(String(status.port || 3456))}</span></span>
            <span class="hb-meta-item" title="轮询周期">${ICONS.clock}<span id="hbCountdown">${Math.round((status.pollInterval || 30000) / 1000)}s</span></span>
          </div>
        </div>
        <div class="sidebar-foot-row">
          <button type="button" class="theme-toggle" id="themeToggle" aria-label="主题：深色（点击切换）" title="主题：深色（点击切换）"><span class="theme-toggle-ico" id="themeToggleIco">${ICONS.moon}</span><span id="themeToggleText">深色</span></button>
          <span class="sidebar-ver">v${esc(version)}</span>
        </div>
      </div>
    </aside>

    <!-- 主展示区 -->
    <main class="app-main" id="mainContentScroll">
      <div class="page-head">
        <div>
          <div class="page-crumb" aria-label="面包屑"><span id="crumbRoot">课程工作台</span><span class="crumb-sep">/</span><span class="crumb-page" id="crumbPage">今天</span></div>
          <div class="page-title" id="pageTitle">今天</div>
          <div class="page-sub" id="pageSub">下一节课、今日时间轴与待核对记录</div>
        </div>
        <div class="top-actions">
          <button type="button" class="btn btn-primary" id="btnQrModal" aria-label="打开二维码上传与签到">${ICONS.qr}<span>二维码签到</span></button>
        </div>
      </div>
      <section class="service-notice" id="serviceNotice" hidden aria-label="运行状态">
        <div><strong id="serviceNoticeTitle"></strong><p id="serviceNoticeText"></p></div>
        <button type="button" class="btn btn-secondary" id="serviceRetry">重新连接</button>
        <a class="btn btn-secondary" id="serviceSettings" href="#settings" hidden>查看账号设置</a>
        <span class="sr-only" id="serviceAnnouncement" role="status" aria-live="polite"></span>
      </section>

      <!-- ===== 今天：下一节课 + 今日时间轴 + 近期提醒与待核对 ===== -->
      <section class="view active" data-view="today" id="panel-today">
        <div class="today-date-bar">
          <button type="button" class="btn btn-secondary btn-sm" id="todayPrev" aria-label="前一天">‹ 前一天</button>
          <div class="today-date" id="todayDateLine"><span class="today-date-main" id="todayDateMain">—</span><span class="today-date-sub" id="todayDateSub"></span></div>
          <button type="button" class="btn btn-secondary btn-sm" id="todayNext" aria-label="后一天">后一天 ›</button>
          <button type="button" class="btn btn-ghost btn-sm" id="todayReset">回到今天</button>
        </div>
        <div class="today-grid">
          <div class="today-main">
            <div class="card next-class-card" id="nextClassCard">
              <div class="card-body" id="nextClassBody"><div class="cell-empty" style="padding:24px 0">正在读取今日课表…</div></div>
            </div>
            <div class="card">
              <div class="card-head"><div><h3 class="card-title">今日时间轴</h3><p class="card-desc" id="todayTimelineDesc">按时间列出当天课程</p></div></div>
              <div class="card-body" id="todayTimeline"><div class="cell-empty" style="padding:16px 0">正在读取今日课表…</div></div>
            </div>
          </div>
          <div class="today-side">
            <div class="card">
              <div class="card-head"><div><h3 class="card-title">今日统计</h3><p class="card-desc">按本地记录实时统计</p></div></div>
              <div class="stat-row" id="todayStatsRow">
                <div class="stat-card"><div class="stat-num" id="todayTotal">—</div><div class="stat-label">今日记录</div></div>
                <div class="stat-card"><div class="stat-num" id="todaySuccess">—</div><div class="stat-label">成功</div></div>
                <div class="stat-card"><div class="stat-num" id="todayFail">—</div><div class="stat-label">失败</div></div>
                <div class="stat-card"><div class="stat-num" id="weekPending">—</div><div class="stat-label">本周待核对</div></div>
              </div>
            </div>
            <div class="card">
              <div class="card-head"><div><h3 class="card-title">近期提醒与待核对记录</h3><p class="card-desc">本地记录尚未与官方出勤结果核对</p></div></div>
              <div class="table-scroll"><table class="data-table">
                <thead><tr><th>时间</th><th>课程</th><th>结果</th><th>核对</th></tr></thead>
                <tbody id="recentBody">${renderTodayRecentRows(recent)}</tbody>
              </table></div>
              <div class="card-foot"><a class="btn btn-secondary btn-sm" href="#history">查看全部出勤记录</a></div>
            </div>
          </div>
        </div>
      </section>

      <!-- ===== 课表（周视图 + 监听课程） ===== -->
      <section class="view" data-view="schedule" id="panel-schedule">
        <div class="card">
          <div class="tt-toolbar">
            <div class="tt-status-info">
              <span class="tt-badge" id="ttCompleteBadge">正在读取课表…</span>
              <div class="tt-progress" id="ttProgressWrap" role="progressbar" aria-label="课表填写完整度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="ttProgressBar" style="width:0%"></i></div>
            </div>
            <div class="tt-btn-group">
              <button class="btn btn-secondary" id="ttAutoBtn">${ICONS.spark}<span>智能推断填空</span></button>
              <button class="btn btn-primary" id="ttSaveBtn">保存课表</button>
              <button class="btn btn-secondary" id="ttClearBtn">清空重填</button>
            </div>
          </div>
          <div class="tt-warn" id="ttWarn" style="display:none"></div>
          <div class="tt-ok" id="ttOk" style="display:none"></div>
          <div class="tt-legend">
            <span><i style="background:var(--status-err-bg);border-color:var(--status-err-line)"></i>未填（必须填完）</span>
            <span><i style="background:var(--brand-50);border-color:var(--brand-500)"></i>已填</span>
            <span><i style="background:var(--status-warn-bg);border-color:var(--status-warn-dot)"></i>推断建议（请核对）</span>
          </div>
          <div class="tt-wrap">
            <table class="tt-table">
              <thead><tr><th class="tt-slot-col">节次 / 时间</th><th>周一</th><th>周二</th><th>周三</th><th>周四</th><th>周五</th></tr></thead>
              <tbody id="ttBody"><tr><td colspan="6" class="cell-empty">加载中…</td></tr></tbody>
            </table>
          </div>
          <div class="card-foot">
            <span class="cfg-msg tt-count" id="ttCount"></span>
            <span class="cfg-msg" id="ttMsg"></span>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">扫描时段说明</h3><p class="card-desc">软件只在这些时段扫描</p></div></div>
          <div class="tt-legend" style="padding-bottom:var(--sp-4)">
            <span>周一~周五 · 上午 <b>07:30–12:30</b>（4 节） · 下午 <b>14:00–21:00</b>（4 节）</span>
            <span>其余时间（含周末）不发送任何请求</span>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">本周课表概览</h3><p class="card-desc">课程监听状态与签到统计</p></div></div>
          <div class="stat-row" id="scheduleStats">
            <div class="stat-card"><div class="stat-num" id="schTotal">0</div><div class="stat-label">总课程</div></div>
            <div class="stat-card"><div class="stat-num" id="schWatching">0</div><div class="stat-label">监听中</div></div>
            <div class="stat-card"><div class="stat-num" id="schRetired">0</div><div class="stat-label">已结课</div></div>
            <div class="stat-card"><div class="stat-num" id="schSuccess">0</div><div class="stat-label">累计成功</div></div>
            <div class="stat-card"><div class="stat-num" id="schFail">0</div><div class="stat-label">累计失败</div></div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">课程列表</h3><p class="card-desc">点击卡片切换监听状态</p></div></div>
          <div class="course-grid" id="scheduleGrid"><div class="grid-empty">加载中...</div></div>
        </div>
        <div class="card">
          <div class="card-head">
            <div><h3 class="card-title">监控课程</h3><p class="card-desc" id="courseCount">${courses.length} 门 · 轮询发现签到活动</p></div>
          </div>
          <div class="watch-bar">
            <button class="btn ${listeningOn ? 'btn-secondary' : 'btn-primary'}" id="listenToggleBtn">${listeningOn ? '⏸ 停止监听' : '▶ 开启监听'}</button>
            <button class="btn btn-secondary" id="scanNowBtn">⚡ 立即扫描一次</button>
            <span id="listenState" class="cell-sub">${listeningOn ? `正在监听 ${status.listeningCount ?? courses.length} 门课程` : '已停止监听（不会发送任何轮询请求，二维码上传仍可用）'}</span>
          </div>
          <div class="watch-bar">
            扫描严格按课表进行（只在周一~周五 07:30–12:30、14:00–21:00 的对应节次查对应课程）。课表之外临时想确认有没有新签到，点「⚡ 立即扫描一次」——它会立刻查一遍全部课程，不受课表限制。
          </div>
          <table class="data-table">
            <thead><tr><th>课程</th><th>签到时段</th><th>状态</th><th style="text-align:right">监听</th></tr></thead>
            <tbody id="coursesBody">${courseRows}</tbody>
          </table>
          <div class="card-foot">
            <button class="btn btn-primary" id="watchSaveBtn">保存并立即生效</button>
            <button class="btn btn-secondary" id="coursesResetBtn">全部恢复监听</button>
            <button class="btn btn-secondary" id="refreshCoursesBtn">${ICONS.refresh}<span>重新拉取课程列表</span></button>
            <span class="cfg-msg" id="watchMsg"></span>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">课程签到统计</h3><p class="card-desc">按历史记录实时统计</p></div></div>
          <table class="data-table">
            <thead><tr><th>课程</th><th>签到成功</th><th>签到失败</th><th>成功率</th></tr></thead>
            <tbody id="courseStatsBody"></tbody>
          </table>
        </div>
      </section>

      <!-- ===== 出勤记录 ===== -->
      <section class="view" data-view="history" id="panel-history">
        <div class="honesty-note" role="note">本地记录不等于官方回执：这里的记录是本软件在本地保存的签到结果，尚未与学习通官方出勤结果核对；最终考勤请以学习通官方记录为准。<span id="weekPendingLine"></span></div>
        <div class="card">
          <div class="card-head">
            <div><h3 class="card-title">签到日历</h3><p class="card-desc" id="calTitle">—</p></div>
            <div class="tt-btn-group">
              <button class="btn btn-secondary btn-sm" id="calPrev">‹ 上月</button>
              <button class="btn btn-secondary btn-sm" id="calNext">下月 ›</button>
            </div>
          </div>
          <div class="card-body">
            <div class="cal-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
            <div class="cal-grid" id="calGrid"></div>
            <div id="calDetail" style="margin-top:var(--sp-4)"></div>
          </div>
        </div>
        <div class="card">
          <div class="table-toolbar">
            <div class="filter-pills" role="tablist" aria-label="签到记录筛选">
              <button class="filter-pill active" data-filter="all" role="tab">全部记录</button>
              <button class="filter-pill" data-filter="success" role="tab">成功</button>
              <button class="filter-pill" data-filter="fail" role="tab">异常/失败</button>
              <button class="filter-pill" data-filter="qr" role="tab">二维码</button>
              <button class="filter-pill" data-filter="pending" role="tab">待核对</button>
            </div>
            <div class="toolbar-actions">
              <span class="cell-sub" id="historyCount"></span>
              <button class="btn btn-ghost btn-sm" id="clearFilterBtn">清空筛选</button>
              <a class="btn btn-secondary btn-sm" id="historyExportBtn" href="/api/history/export${qs}" download="checkin-history.csv">${ICONS.download}<span>导出 CSV</span></a>
              <button class="btn btn-secondary btn-sm btn-danger-hover" id="clearHistoryBtn">${ICONS.trash}<span>清空记录</span></button>
            </div>
          </div>
          <div class="hist-filters" role="group" aria-label="按日期与课程筛选">
            <label class="hist-filter-item"><span>日期</span><input class="field-input" id="histDate" type="date" aria-label="按日期筛选"></label>
            <label class="hist-filter-item"><span>课程</span><select class="field-input" id="histCourse" aria-label="按课程筛选"><option value="">全部课程</option></select></label>
            <span class="form-help" id="histFilterHint">日期与课程可与上方状态筛选叠加使用</span>
          </div>
          <table class="data-table">
            <thead><tr><th>时间</th><th>课程</th><th>类型</th><th>结果</th><th>来源</th><th>核对</th></tr></thead>
            <tbody id="historyBody"><tr><td colspan="6" class="cell-empty">正在加载出勤记录…</td></tr></tbody>
          </table>
          <div class="card-foot"><span class="cfg-msg" id="historyMsg"></span></div>
        </div>
      </section>

      <!-- ===== 设置（二级分类用下划线 Tab） ===== -->
      <section class="view" data-view="settings" id="panel-settings">
        <div class="settings-tabs" role="tablist" aria-label="设置分类">
          <button type="button" class="settings-tab active" data-pane="guard" role="tab" aria-selected="true">监听与防风控</button>
          <button type="button" class="settings-tab" data-pane="notify" role="tab" aria-selected="false">通知与推送</button>
          <button type="button" class="settings-tab" data-pane="account" role="tab" aria-selected="false">账号管理</button>
          <button type="button" class="settings-tab" data-pane="data" role="tab" aria-selected="false">数据与维护</button>
          <button type="button" class="settings-tab" data-pane="display" role="tab" aria-selected="false">显示</button>
          <button type="button" class="settings-tab" data-pane="logs" role="tab" aria-selected="false">日志</button>
          <button type="button" class="settings-tab" data-pane="about" role="tab" aria-selected="false">关于</button>
        </div>
        ${settingsCards}

        <div class="settings-pane" data-pane="about">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">支持的签到方式</h3></div></div>
          <div class="feature-grid">
            <div class="feature-item">
              <div class="feature-ico">${ICONS.check}</div>
              <div><div class="feature-name">普通签到</div><div class="feature-desc">检测到老师发布签到后自动完成，无需任何操作</div></div>
            </div>
            <div class="feature-item">
              <div class="feature-ico">${ICONS.location}</div>
              <div><div class="feature-name">位置签到</div><div class="feature-desc">读取老师发布的位置坐标，在设定半径内自动生成签到点并完成</div></div>
            </div>
            <div class="feature-item">
              <div class="feature-ico">${ICONS.qr}</div>
              <div><div class="feature-name">二维码签到</div><div class="feature-desc">把任意签到二维码图片直接拖入本窗口即可自动识别签到，二维码更新后拖入新码即可</div></div>
            </div>
          </div>
          <div class="card-foot" style="border-top:1px solid var(--line-dim);color:var(--ink-tertiary);display:block;font-size:var(--text-xs);line-height:1.7">
            也可点击右上角「二维码签到」按钮，或手机在同一 Wi-Fi 下访问 <span class="cell-mono">${esc(mobileUploadUrl)}</span> 上传。签到失败会自动重试；检测到手势 / 拍照类签到会推送提醒（请在学习通 APP 手动完成）。
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3 class="card-title">关于</h3></div></div>
          <div class="about-box">
            <div class="about-line"><span class="about-key">版本</span><span>学习通自动签到 v${esc(version)}</span><button class="btn btn-secondary btn-sm" id="updateCheckBtn" style="margin-left:auto">${ICONS.refresh}<span>检查更新</span></button></div>
            <div class="about-line"><span class="about-key">仓库</span><span class="cell-mono">github.com/liixnglinb/superstar-checkin</span></div>
            <div class="about-line"><span class="about-key">说明</span><span>仅用于个人学习场景的自动签到辅助，请遵守学校考勤规定。</span></div>
            <div class="about-line"><span class="about-key">声明</span><button class="btn btn-secondary btn-sm" id="disclaimerView">${ICONS.shield}<span>查看免责声明</span></button></div>
          </div>
        </div>
        </div>
      </section>
    </main>
  </div>
</div>

<div class="drag-mask" id="dragMask"><div class="drag-box">松开即可上传二维码签到图片<small>支持任意签到二维码，识别后自动完成签到</small></div></div>

<!-- 更新小框：常驻界面，环形进度表示下载进度（刻意不用下载箭头图标） -->
<div class="upd-box" id="updBox" style="display:none" role="button" tabindex="0" aria-label="软件更新">
  <div class="upd-ring">
    <svg viewBox="0 0 44 44" aria-hidden="true"><circle class="bg" cx="22" cy="22" r="18"/><circle class="fg" id="updRing" cx="22" cy="22" r="18" stroke-dasharray="113.1" stroke-dashoffset="113.1"/></svg>
    <span class="txt" id="updPct">0%</span>
  </div>
  <div class="upd-meta">
    <span class="upd-title" id="updTitle">发现新版本</span>
    <span class="upd-sub" id="updSub">正在准备…</span>
  </div>
</div>
<div class="upd-hover" id="updHover" role="tooltip">
  <h4 id="updHoverTitle">更新内容</h4>
  <p class="upd-hover-meta" id="updHoverMeta"></p>
  <pre id="updHoverBody">—</pre>
</div>

<div class="modal-mask" id="updateModal" hidden>
  <div class="modal update-modal">
    <div class="modal-head"><span class="modal-title">${ICONS.update}<span>软件更新</span></span><button class="modal-close" id="updateClose" type="button" aria-label="关闭">${ICONS.x}</button></div>
    <div class="modal-body" style="min-height:110px">
      <div id="updateBody" style="font-size:var(--text-sm);color:var(--ink-primary);line-height:1.8"></div>
      <div id="updateBar" style="display:none;margin-top:14px">
        <div id="updateBarTrack" role="progressbar" aria-label="更新下载进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" style="height:8px;background:var(--line-dim);border-radius:4px;overflow:hidden"><div id="updateBarFill" style="height:100%;width:0%;background:var(--brand-600);transition:width .2s"></div></div>
        <div id="updateBarText" aria-live="polite" style="font-size:var(--text-xs);color:var(--ink-tertiary);margin-top:6px">正在下载安装包…</div>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-secondary" id="updateLater">以后再说</button>
      <button class="btn btn-primary" id="updateGo" style="display:none">立即下载安装</button>
    </div>
  </div>
</div>

<!-- 免责声明：首次进入软件时显示，同意后进入，不同意退出 -->
<div class="modal-mask" id="disclaimerModal" hidden>
  <div class="modal disclaimer-modal">
    <div class="modal-head"><span class="modal-title">${ICONS.shield}<span>免责声明</span></span></div>
    <div class="modal-body">
      <div class="disclaimer-scroll">
        <h3>学习通自动签到助手 免责声明</h3>
        <p>感谢使用学习通自动签到助手（以下简称"本软件"）。在使用本软件前，请仔细阅读并充分理解以下全部条款。您点击下方「同意并继续」按钮，即表示您已阅读、理解并自愿接受本声明的全部内容，并自愿承担使用本软件的全部风险与后果。</p>
        <h4>一、软件性质与使用范围</h4>
        <p>1. 本软件是一款免费、开源的个人学习辅助工具，用于协助使用者在本人已选课程中完成学习通平台的签到操作，以减轻重复性操作负担。</p>
        <p>2. 本软件不提供任何商业服务、不收取任何费用、不附带任何形式的技术支持承诺或可用性承诺。作者与使用者之间不构成任何服务合同关系。</p>
        <p>3. 本软件仅限使用者本人使用，不得转售、出租、出借，不得用于任何商业用途或任何违反法律法规、平台规则的目的。</p>
        <h4>二、合规与责任声明</h4>
        <p>1. 使用者所在学校、学院可能对课堂考勤、签到行为有明确管理规定（包括但不限于：使用第三方工具自动签到可能被认定为违反考勤纪律的情形）。使用者应在使用前了解并遵守所在学校、学院及任课教师的相关规定。</p>
        <p>2. <b>本软件不得用于代替本人到场、伪造出勤记录、规避学校考勤管理或任何形式的学术不端行为。</b>是否使用、如何使用本软件，完全由使用者自行判断并决定，使用者应对自己的行为及其全部后果独立负责。</p>
        <p>3. 因使用或无法使用本软件而导致的考勤记录异常、课程成绩影响、纪律处分、学业处理、账号受限或其他任何直接或间接后果，<b>均由使用者本人自行承担，本软件作者不承担任何责任</b>。</p>
        <p>4. 本软件仅辅助完成签到操作，不代替使用者对课程内容的学习与掌握，使用者仍应正常参与课堂学习，按时完成学习任务。</p>
        <h4>三、平台条款与账号安全</h4>
        <p>1. 使用者应遵守学习通平台（超星学习通）的用户协议、隐私政策及相关法律法规，不得利用本软件从事违反平台规则的操作，如账号共享、批量注册、恶意刷课等。</p>
        <p>2. 使用者应妥善保管自己的学习通账号与密码。本软件对账号密码采用本地加密存储（Windows DPAPI 加密，与当前系统用户绑定），不会明文保存；但使用者仍不得将账号出借给他人，并应对自己账号下的全部操作负责。</p>
        <p>3. 因账号保管不善、密码泄露或被他人冒用所导致的任何损失，由使用者自行承担；本软件及作者不对账号安全承担担保责任。</p>
        <p>4. 使用者理解并同意：使用自动化工具访问平台接口，存在被平台风控识别、限流或账号受限的可能性，该风险由使用者自行评估并承担。</p>
        <h4>四、服务可用性与技术限制</h4>
        <p>1. 本软件依赖学习通平台的公开接口与网络环境。平台接口变更、网络波动、服务器异常、登录状态失效、课程安排调整等情况均可能导致签到失败或功能异常，<b>本软件不保证签到 100% 成功，也不保证任何成功率</b>。</p>
        <p>2. 使用者应留意签到结果通知（建议配置至少一个推送渠道）。如发现签到失败或漏签，应及时通过学习通 APP 手动补签，避免影响考勤。<b>本软件不承担漏签导致的任何后果。</b></p>
        <p>3. 本软件按"现状"提供，不提供任何明示或默示的担保，包括但不限于适销性、特定用途适用性及不侵权担保。</p>
        <h4>五、数据与隐私</h4>
        <p>1. 本软件的所有配置数据、签到记录均存储于使用者本地设备，默认不会上传至任何第三方服务器；除使用者主动配置的通知通道（如钉钉、邮件、PushPlus、Bark 等）外，本软件不向外部发送任何数据。</p>
        <p>2. 使用者如将本软件安装包、配置文件或软件目录分享给他人，需自行评估风险；本软件及作者不对因分享造成的账号、密码或数据泄露承担任何责任。</p>
        <h4>六、开源与责任限制</h4>
        <p>1. 本软件以开源方式发布，使用者可自行审阅全部源代码。下载、安装、运行本软件的行为，即视为使用者已理解并接受其全部功能与风险。</p>
        <p>2. 在适用法律允许的最大范围内，作者对因本软件产生的任何索赔、损害或其他责任（无论基于合同、侵权或其他）概不负责。</p>
        <p>3. 若使用者所在地区的法律不允许上述部分免责内容，则该部分以法律规定为准，其余条款仍然有效。</p>
        <h4>七、其他</h4>
        <p>1. 本声明内容可能随软件功能更新而调整，更新后以软件内展示的最新版本为准。</p>
        <p>2. 如使用者不同意本声明的任何条款，请点击「不同意并退出」，停止使用并卸载本软件。</p>
      </div>
    </div>
    <div id="disclaimerError" role="alert" style="display:none;padding:0 20px 12px;color:var(--status-err-ink)"></div>
    <div class="modal-foot">
      <button class="btn btn-danger" id="disclaimerRefuse">不同意并退出</button>
      <button class="btn btn-primary" id="disclaimerAgree">同意并继续</button>
    </div>
  </div>
</div>

<!-- 课程签到记录详情 -->
<div class="detail-modal" id="courseDetailModal" role="dialog" aria-modal="true" aria-label="课程签到记录">
  <div class="detail-modal-box">
    <div class="detail-modal-head">
      <span class="detail-modal-title" id="detailTitle">签到记录</span>
      <button class="detail-modal-close" id="detailClose" type="button" aria-label="关闭">×</button>
    </div>
    <div class="detail-modal-body" id="detailBody"></div>
  </div>
</div>

<!-- 应用内确认/输入对话框（替代系统 confirm 与 prompt） -->
<div class="modal-mask" id="dialogMask" hidden>
  <div class="modal dlg" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="modal-head"><span id="dlgTitle">请确认</span><button class="modal-close" id="dlgClose" type="button" aria-label="关闭">${ICONS.x}</button></div>
    <div class="modal-body">
      <p class="dlg-text" id="dlgText"></p>
      <input class="field-input" id="dlgInput" style="width:100%;display:none" autocomplete="off">
    </div>
    <div class="modal-foot">
      <button class="btn btn-secondary" id="dlgCancel" type="button">取消</button>
      <button class="btn btn-primary" id="dlgOk" type="button">确定</button>
    </div>
  </div>
</div>
<div class="toast-wrap" id="toastWrap" aria-live="polite"></div>

<!-- 二维码签到弹窗 -->
<div class="modal-mask" id="qrModal" hidden>
  <div class="modal">
    <div class="modal-head">
      <span class="modal-title">${ICONS.qr}<span>二维码签到</span></span>
      <button class="modal-close" id="qrModalClose" aria-label="关闭">${ICONS.x}</button>
    </div>
    <div class="modal-body">
      <div class="qr-drop" id="qrDrop">
        ${ICONS.qr}
        <div class="qr-drop-text">把签到二维码图片拖到这里</div>
        <div class="qr-drop-sub">支持任意签到码，识别后自动完成签到</div>
        <div style="margin-top:14px"><button class="btn btn-secondary" id="btnPickFile">或选择图片文件</button></div>
        <input type="file" id="qrFileInput" accept="image/*" style="display:none">
      </div>
      <div class="qr-status" id="qrStatus"></div>
      <div class="qr-mobile">
        <div class="qr-mobile-title">用手机拍二维码？打开这个地址上传</div>
        <div class="qr-mobile-url">
          <span class="cell-mono" id="qrMobileUrl">${esc(mobileUploadUrl)}</span>
          <button class="btn btn-secondary btn-sm" id="qrCopyBtn" type="button">${ICONS.copy}<span id="qrCopyLabel">复制</span></button>
        </div>
        ${loopbackOnly
          ? `<div class="qr-mobile-warn">当前服务仅监听本机（config.yaml 中 <b>web.host: 127.0.0.1</b>），手机连不上。把该项改为 <b>0.0.0.0</b> 并重启软件后即可用手机访问（已开启 token 鉴权，仅同一 Wi-Fi 可见）。</div>`
          : `<div class="qr-mobile-hint">手机与电脑需连同一 Wi-Fi；地址含访问令牌，请勿发给他人。</div>`}
      </div>
      <div class="qr-share" id="qrShareSection">
        <div class="qr-mobile-title">分享给同学</div>
        <p class="qr-share-desc">只有先识别过的二维码才能分享：IM 检测到活动后，先拍下教室里的二维码完成识别，再创建分享链接发给同学。同学用他自己的超星账号登录签到，不会用到你的账号。链接 10 分钟有效，可随时撤销。</p>
        <div id="sharePendingList"></div>
        <div class="qr-share-actions">
          <button class="btn btn-secondary btn-sm" id="btnSharePickFile" type="button">选择二维码图片创建分享</button>
          <input type="file" id="shareFileInput" accept="image/*" style="display:none">
        </div>
        <div class="qr-status" id="shareStatus"></div>
        <div id="shareCreated"></div>
        <div id="shareList"></div>
        <div class="qr-mobile-hint" id="shareLanNote"></div>
      </div>
    </div>
    <div class="modal-foot" style="justify-content:flex-start">签到二维码会随时间更新，更新后拖入新码即可</div>
  </div>
</div>

<!-- 移动端主操作浮动按钮 -->
<button class="fab" id="fabQr" title="二维码签到" aria-label="二维码签到">${ICONS.qr}</button>

<script${scriptNonce ? ` nonce="${scriptNonce}"` : ''}>
(function(){
  'use strict'
  var API_TOKEN = ${JSON.stringify(token)}
  // 历史详情是否默认折叠（设置页开关，服务端渲染初始值，轮询 render() 再同步）
  var collapseDetails = ${s.collapseSigninDetails ? 'true' : 'false'}
  var VIEWS = ['today','schedule','history','settings']
  var TITLES = {today:'今天',schedule:'课表',history:'出勤记录',settings:'设置'}
  var SUBS = {today:'下一节课、今日时间轴与待核对记录',schedule:'课表是扫描的唯一依据，请务必填满',history:'本地签到记录 · 尚未与官方出勤结果核对',settings:'提醒、显示、本地数据与关于'}
  /* 面包屑根分组（与侧栏导航一致） */
  var CRUMB_ROOTS = {today:'课程工作台',schedule:'课程工作台',history:'课程工作台',settings:'课程工作台'}
  function $(id){return document.getElementById(id)}
  function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
  function fmtTime(ts){if(!ts)return '—';var d=new Date(ts),n=new Date();var hm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');if(d.toDateString()===n.toDateString())return '今天 '+hm;var y=new Date(n.getTime()-86400000);if(d.toDateString()===y.toDateString())return '昨天 '+hm;return (d.getMonth()+1)+'月'+d.getDate()+'日 '+hm}
  /* 每门课固定配色（与服务端 courseColorHex 同一映射，各处同一门课同一颜色） */
  var COURSE_COLORS=['var(--course-0)','var(--course-1)','var(--course-2)','var(--course-3)','var(--course-4)','var(--course-5)','var(--course-6)','var(--course-7)']
  function courseColor(id){var s=String(id==null?'':id),h=0;for(var i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return COURSE_COLORS[h%COURSE_COLORS.length]}
  function courseDot(id){return '<span class="course-dot" style="background:'+courseColor(id)+'" aria-hidden="true"></span>'}
  /* 核对胶囊：本地记录一律「待核对」——没有官方回查接口，「官方确认」只在有可信来源时才出现 */
  function verifyPill(){return '<span class="verify-pill"><span class="pill-dot"></span><span class="pill-text">待核对</span></span>'}
  function typeText(t){var m={normal:'普通',qr:'二维码',location:'位置'};return m[t]||t}
  function isOk(r){var t=String(r==null?'':r);return !/失败|未确认|未签到|unsuccessful|^failed\\b/i.test(t)&&(/^success(?:\\s|\\[|$)/i.test(t)||/签到成功|您已签到|✅/.test(t))}
  /**
   * 统一请求出口：超时 + 取消 + 有限重试。
   * · 没有超时的 fetch 在后端挂起时会永远 pending，按钮停在 busy 态只能刷新页面救回来；
   * · 只有幂等的 GET 才自动重试一次（退避 400ms），POST 有副作用（发通知/写配置）绝不重发；
   * · options.timeout 可按调用点放宽（扫描/诊断/代理测速要等外网）。
   */
  var API_TIMEOUT_DEFAULT = 20000
  function apiFetch(url, options){
    options=options||{}
    var timeout=(options.timeout===0)?0:(options.timeout||API_TIMEOUT_DEFAULT)
    var method=String(options.method||'GET').toUpperCase()
    var tries=(method==='GET')?2:1
    var opt=Object.assign({},options)
    delete opt.timeout
    opt.headers=Object.assign({},opt.headers||{},{Authorization:'Bearer '+API_TOKEN})
    function once(){
      return new Promise(function(resolve,reject){
        var ctl=(typeof AbortController!=='undefined')?new AbortController():null
        if(ctl)opt.signal=ctl.signal
        var timer=timeout?setTimeout(function(){
          if(ctl){try{ctl.abort(new DOMException('timeout','TimeoutError'))}catch(_){ctl.abort()}}
          else reject(new Error('请求超时'))
        },timeout):null
        fetch(url,opt).then(function(r){if(timer)clearTimeout(timer);resolve(r)},function(e){if(timer)clearTimeout(timer);reject(e)})
      })
    }
    function attempt(n){
      return once().catch(function(e){
        var timed=e&&(e.name==='AbortError'||e.name==='TimeoutError')
        if(n<tries)return new Promise(function(r){setTimeout(r,400*n)}).then(function(){return attempt(n+1)})
        if(timed)throw new Error('服务未在 '+Math.round(timeout/1000)+' 秒内响应，请重试或检查软件是否还在运行')
        throw new Error((e&&e.message)||'网络请求失败')
      })
    }
    return attempt(1)
  }

  /* ===== 视图切换 ===== */
  // 面板由 URL hash 恢复（reload 会带着 hash），但 .app-main 的滚动位置会丢——
  // 保存设置等操作会整页刷新，按视图记住滚动位置，刷新后回到原处。
  var appMain = document.querySelector('.app-main')
  var activeView = (location.hash || '').slice(1)
  if (VIEWS.indexOf(activeView) < 0) activeView = 'today'
  function saveScroll() {
    try { if (appMain) sessionStorage.setItem('cx-scroll-' + activeView, String(appMain.scrollTop || 0)) } catch (e) { }
  }
  function restoreScroll(v) {
    try { if (appMain) appMain.scrollTop = Number(sessionStorage.getItem('cx-scroll-' + v) || 0) } catch (e) { }
  }
  // 离开的面板只负责视觉过渡，不占布局，也不能接收输入；再次切换时立即取消。
  var leavingPanel = null
  var leavingAnimation = null
  var leavingTimer = null
  function clearLeavingPanel() {
    if(leavingTimer){clearTimeout(leavingTimer);leavingTimer=null}
    if(leavingAnimation){leavingAnimation.onfinish=null;leavingAnimation.cancel();leavingAnimation=null}
    if(!leavingPanel)return
    leavingPanel.classList.remove('is-leaving')
    leavingPanel.removeAttribute('aria-hidden')
    leavingPanel.removeAttribute('inert')
    ;['top','left','width','max-height'].forEach(function(prop){leavingPanel.style.removeProperty(prop)})
    leavingPanel=null
  }
  function show(v){
    if(VIEWS.indexOf(v)<0)v='today'
    if(v!==activeView)saveScroll()
    clearLeavingPanel()
    var previous=document.querySelector('.view.active')
    var shouldAnimate=previous && previous.dataset.view!==v && previous.animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    if(shouldAnimate){
      var rect=previous.getBoundingClientRect()
      leavingPanel=previous
      previous.style.top=rect.top+'px';previous.style.left=rect.left+'px';previous.style.width=rect.width+'px'
      previous.style.maxHeight=Math.max(0,window.innerHeight-Math.max(rect.top,0))+'px'
      previous.setAttribute('aria-hidden','true');previous.setAttribute('inert','')
      previous.classList.add('is-leaving')
    }
    activeView=v
    document.querySelectorAll('.view').forEach(function(el){el.classList.toggle('active',el.dataset.view===v)})
    if(shouldAnimate){
      leavingAnimation=previous.animate([{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(-3px)'}],{duration:130,easing:'ease-out'})
      leavingAnimation.onfinish=clearLeavingPanel
      // P3-1 兜底：隐藏窗口下 WAAPI 时钟不推进，onfinish 可能永远不触发，离场面板
      // 会以半透明态滞留成重叠帧；250ms（>130ms 动画时长）后强制清理一次。
      // 正常落定时 clearLeavingPanel 会先清掉本定时器，不会重复清理。
      leavingTimer=setTimeout(clearLeavingPanel,250)
    }
    document.querySelectorAll('.nav-item').forEach(function(el){el.classList.toggle('active',el.dataset.view===v);el.setAttribute('aria-current',el.dataset.view===v?'page':'false')})
    var pt=$('pageTitle');if(pt)pt.textContent=TITLES[v]
    var ps=$('pageSub');if(ps)ps.textContent=SUBS[v]||''
    var cr=$('crumbPage');if(cr)cr.textContent=TITLES[v]||''
    var crRoot=$('crumbRoot');if(crRoot)crRoot.textContent=CRUMB_ROOTS[v]||'工作台'
    if(v==='today')loadToday()
    if(v==='schedule')loadSchedule()
    if(v==='history')loadHistory()
    if(v==='settings'){loadNotifyStatus();if(currentSettingsPane()==='logs')loadLogs()}
    restoreScroll(v)
    // 历史/课表等面板数据是懒加载的，首次恢复时内容还没长高会被 clamp，
    // 渲染完成后再校准一次
    setTimeout(function(){if(activeView===v)restoreScroll(v)},350)
  }
  window.addEventListener('beforeunload', saveScroll)
  restoreScroll(activeView)
  var navEl=$('nav')
  if(navEl)navEl.addEventListener('click',function(e){
    var btn=e.target.closest('.nav-item');if(!btn)return
    show(btn.dataset.view)
    if(history.replaceState)history.replaceState(null,'','#'+btn.dataset.view)
  })
  // 注意：这里不要直接 show(hash 视图)——IIFE 此时尚未执行完，后面
  // 的 var 初始化（如 historyCache）还未完成，show('today') 会经
  // loadToday → getHistoryData 读到未初始化的 historyCache 而抛错，
  // 导致整个 IIFE 中断、poll/loadLogs 都不跑。activeView 已由 hash
  // 算出，底部 show(activeView) 会在初始化完成后渲染对应视图。
  window.addEventListener('hashchange',function(){var v=location.hash.slice(1);if(VIEWS.indexOf(v)>=0)show(v)})

  /* ===== 主题系统（模块 11 · 深空工作台：深色为默认主题） ===== */
  function applyTheme(pref){
    var dark = pref==='dark' || (pref==='auto' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.setAttribute('data-theme', dark?'dark':'light')
  }
  function initTheme(){
    var saved='dark'
    try{saved=localStorage.getItem('theme_preference')||'dark'}catch(e){}
    applyTheme(saved)
    try{window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',function(){if((localStorage.getItem('theme_preference')||'dark')==='auto')applyTheme('auto')})}catch(e){}
  }
  initTheme()

  /* ===== 主题切换（侧栏底部）：深色（默认）→ 浅色 → 跟随系统 循环 ===== */
  var ICON_MOON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
  var ICON_SUN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
  var THEME_ORDER=['dark','light','auto']
  var THEME_LABELS={dark:'深色',light:'浅色',auto:'跟随系统'}
  function themePref(){
    var p='dark'
    try{p=localStorage.getItem('theme_preference')||'dark'}catch(e){}
    return (p==='dark'||p==='light'||p==='auto')?p:'dark'
  }
  function syncThemeToggle(){
    var btn=$('themeToggle'),txt=$('themeToggleText'),ico=$('themeToggleIco')
    if(!btn)return
    var pref=themePref(),label=THEME_LABELS[pref]
    if(txt)txt.textContent=label
    if(ico)ico.innerHTML=pref==='light'?ICON_SUN:ICON_MOON
    var desc='主题：'+label+'（点击切换）'
    btn.setAttribute('aria-label',desc);btn.setAttribute('title',desc)
  }
  var themeToggleBtn=$('themeToggle')
  if(themeToggleBtn)themeToggleBtn.addEventListener('click',function(){
    var cur=themePref(),next=THEME_ORDER[(THEME_ORDER.indexOf(cur)+1)%THEME_ORDER.length]
    try{localStorage.setItem('theme_preference',next)}catch(e){}
    applyTheme(next)
    syncThemeToggle()
    syncThemeOpts()
  })
  syncThemeToggle()

  /* ===== 弹窗统一开关（P0-1）：四处硬编码 .modal-mask 与组件 CSS 的
     .modal-mask{display:flex}（components.ts）共用一条显示规则，只删 .show
     关不掉（.show 与否不影响 display:flex）；统一走这里——开 = 去 hidden +
     加 .show，关 = 加 hidden + 删 .show；X / 点遮罩 / Esc 三路都走同一关法。
     hidden 自带 [hidden]{display:none!important} 兜底，.show 仅作“正打开着”的状态位。 */

  /* ===== 免责声明 ===== */
  function ensureDisclaimer(){
    var box=$('disclaimerModal');if(!box)return
    apiFetch('/api/disclaimer').then(function(r){return r.json()}).then(function(d){if(!d.accepted)showMask(box)}).catch(function(){showMask(box)})
  }
  function closeDisclaimer(){var box=$('disclaimerModal');if(box)hideMask(box)}
  // showMask/hideMask 定义放在免责声明段内（而非段前），因为 disclaimer.test.js
  // 会把本段源码单独截出来 eval；函数声明在整段 IIFE 内提升，段外调用方照常可用。
  function showMask(el){if(!el)return;el.hidden=false;el.classList.add('show')}
  function hideMask(el){if(!el)return;el.hidden=true;el.classList.remove('show')}
  var disAgree=$('disclaimerAgree')
  if(disAgree)disAgree.addEventListener('click',function(){
    disAgree.disabled=true
    var err=$('disclaimerError');if(err){err.style.display='none';err.textContent=''}
    apiFetch('/api/disclaimer/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json()}).then(function(d){
      if(!d.ok||!d.accepted)throw new Error(d.message||'未能保存同意记录')
      closeDisclaimer()
    }).catch(function(e){if(err){err.textContent='保存失败：'+((e&&e.message)||'请重试');err.style.display=''}}).finally(function(){disAgree.disabled=false})
  })
  var disRefuse=$('disclaimerRefuse')
  if(disRefuse)disRefuse.addEventListener('click',function(){
    closeDisclaimer()
    if(window.appCtl&&window.appCtl.quit){window.appCtl.quit()}else{window.close()}
  })
  var disView=$('disclaimerView')
  if(disView)disView.addEventListener('click',function(){var box=$('disclaimerModal');if(box)showMask(box)})
  ensureDisclaimer()

  /* ===== 轻提示与应用内对话框 ===== */
  function toast(msg,kind){
    var wrap=$('toastWrap');if(!wrap)return
    var t=document.createElement('div')
    t.className='toast'+(kind==='ok'?' toast-ok':kind==='err'?' toast-err':'')
    t.textContent=msg
    wrap.appendChild(t)
    setTimeout(function(){t.style.transition='opacity .25s ease';t.style.opacity='0';setTimeout(function(){if(t.parentNode)t.parentNode.removeChild(t)},280)},kind==='err'?4200:2600)
  }
  function askDialog(o){
    return new Promise(function(resolve){
      var mask=$('dialogMask');if(!mask){resolve(null);return}
      var title=$('dlgTitle'),text=$('dlgText'),input=$('dlgInput'),ok=$('dlgOk'),cancel=$('dlgCancel'),close=$('dlgClose')
      title.textContent=o.title||'请确认'
      text.textContent=o.text||''
      text.style.display=o.text?'':'none'
      var wantInput=!!o.input
      input.style.display=wantInput?'':'none'
      if(wantInput){input.value=o.value||'';input.placeholder=o.placeholder||''}
      ok.textContent=o.okText||'确定'
      ok.className='btn '+(o.danger?'btn-danger':'btn-primary')
      cancel.style.display=o.cancel===false?'none':''
      showMask(mask)
      function done(v){hideMask(mask);mask.onkeydown=ok.onclick=cancel.onclick=close.onclick=mask.onclick=null;resolve(v)}
      ok.onclick=function(){done(wantInput?input.value:true)}
      cancel.onclick=function(){done(null)}
      close.onclick=function(){done(null)}
      mask.onclick=function(e){if(e.target===mask)done(null)}
      mask.onkeydown=function(e){if(wantInput&&e.key==='Enter'){e.preventDefault();done(input.value)}}
      setTimeout(function(){if(wantInput){input.focus();input.select()}else{ok.focus()}},60)
    })
  }
  function askConfirm(o){return askDialog(o).then(function(v){return v===true})}

  /* ===== 软件更新 ===== */
  var updBox=$('updBox'),updRing=$('updRing'),updPct=$('updPct'),updTitle=$('updTitle'),updSub=$('updSub')
  var updHover=$('updHover'),updHoverTitle=$('updHoverTitle'),updHoverMeta=$('updHoverMeta'),updHoverBody=$('updHoverBody')
  var chipUpdate=$('chipUpdate'),updateModal=$('updateModal'),updateBody=$('updateBody'),updateGo=$('updateGo'),updateLater=$('updateLater')
  var updateBar=$('updateBar'),updateBarFill=$('updateBarFill'),updateBarText=$('updateBarText'),updateBarTrack=$('updateBarTrack')
  var RING_LEN=113.1
  var upd={phase:'idle',current:'',latest:'',notes:'',source:'',pct:0,speedBps:0,transferred:0,total:0,message:'',lastResult:null}
  var updInstallIntent=false
  function fmtSize(b){if(!b||b<0)return '';if(b<1048576)return Math.round(b/1024)+'KB';return (b/1048576).toFixed(b<10485760?1:0)+'MB'}
  function hasNewVersion(s){return s.phase==='available'||s.phase==='downloading'||s.phase==='ready'}
  function updSubText(s){
    if(s.phase==='downloading'){var parts=[(s.pct||0)+'%'];if(s.speedBps)parts.push((s.speedBps/1048576).toFixed(1)+'MB/s');return parts.join(' · ')}
    if(s.phase==='ready')return '已下载完成，点击更新'
    if(s.phase==='available')return '准备下载…'
    if(s.phase==='error')return s.message||'更新失败，可重试'
    return '正在检查…'
  }
  function updateActionFor(s){
    if(s.phase==='downloading')return{label:'下载中…',disabled:true}
    if(s.phase==='ready')return{label:'安装并重启',disabled:false,act:'install'}
    if(s.phase==='error')return s.latest?{label:'重试下载',disabled:false,act:'download'}:{label:'重新检查',disabled:false,act:'check'}
    if(s.phase==='available')return{label:'更新并重启',disabled:false,act:'download'}
    return null
  }
  function updateBodyHtml(s){
    if(s.phase==='checking')return '<div style="display:flex;gap:10px;align-items:center"><span class="spinner"></span>正在检查更新，并实测各下载源速度…</div>'
    if(s.phase==='idle')return '<div class="cell-empty">尚未检查过更新</div>'
    if(s.phase==='uptodate')return '<div style="padding:6px 0">当前已是最新版本 <b>v'+esc(s.current||'')+'</b>，无需更新。</div>'
    var head=s.phase==='ready'?'<div style="font-size:var(--text-sm);font-weight:600;margin-bottom:8px">更新包已就绪</div>'
      :s.phase==='error'?'<div style="font-size:var(--text-sm);font-weight:600;margin-bottom:8px;color:var(--status-err-ink)">更新失败</div>'
      :'<div style="font-size:var(--text-sm);font-weight:600;margin-bottom:8px">发现新版本 <b>v'+esc(s.latest||'')+'</b>（当前 v'+esc(s.current||'')+'）</div>'
    var hint=s.phase==='ready'?'<div style="color:var(--ink-tertiary);font-size:var(--text-xs);margin-bottom:8px">点击「安装并重启」，软件会关闭并打开安装程序，按提示点「下一步」即可；装好会自动重新打开。</div>'
      :s.phase==='downloading'?'<div style="color:var(--ink-tertiary);font-size:var(--text-xs);margin-bottom:8px">正在后台下载（自动差分，只下载变化的块），可以关掉这个窗口，下载不会中断。</div>':''
    var msg=s.message?'<div style="color:'+(s.phase==='error'?'var(--status-err-ink)':'var(--ink-tertiary)')+';font-size:var(--text-xs);margin-bottom:8px">'+esc(s.message)+'</div>':''
    var notes='<div style="max-height:220px;overflow-y:auto;white-space:pre-wrap;background:var(--bg-surface-sub);border:1px solid var(--line-dim);border-radius:var(--r-sm);padding:10px 12px;font-size:var(--text-xs);color:var(--ink-secondary)">'+esc((s.notes||'').trim()||'暂无更新说明')+'</div>'
    /* 刻意不显示下载源：后台会实测直连与镜像谁快并自动选，但把「当前走的是哪个源」
       写出来只会让用户以为需要自己判断，属于噪音。用户只看进度与结果。 */
    return '<div style="padding:4px 0">'+head+msg+hint+notes+'</div>'
  }
  function renderUpdateModal(s){
    if(!updateModal||!updateModal.classList.contains('show'))return
    if(updateBar){
      var busy=s.phase==='downloading'
      updateBar.style.display=busy?'':'none'
      if(busy){
        updateBarFill.style.width=(s.pct||0)+'%'
        if(updateBarTrack)updateBarTrack.setAttribute('aria-valuenow',String(s.pct||0))
        var extra=[]
        if(s.transferred&&s.total)extra.push(fmtSize(s.transferred)+' / '+fmtSize(s.total))
        if(s.speedBps)extra.push((s.speedBps/1048576).toFixed(1)+'MB/s')
        updateBarText.textContent='正在下载更新… '+(s.pct||0)+'%'+(extra.length?'（'+extra.join(' · ')+'）':'')
      }
    }
    if(updateBody)updateBody.innerHTML=updateBodyHtml(s)
    if(!updateGo)return
    var a=updateActionFor(s)
    if(!a){updateGo.style.display='none';return}
    updateGo.style.display=''
    updateGo.disabled=!!a.disabled
    updateGo.textContent=a.label
    if(updateLater)updateLater.textContent=(s.phase==='ready'?'稍后再说':'关闭')
  }
  function renderUpd(s){
    if(!s)return
    upd=s
    var showBox=hasNewVersion(s)||s.phase==='error'
    if(chipUpdate){
      chipUpdate.style.display=hasNewVersion(s)?'':'none'
      if(hasNewVersion(s))chipUpdate.textContent=(s.phase==='ready'?'更新已就绪 v':'有新版本 v')+(s.latest||'')
    }
    if(updBox){
      updBox.style.display=showBox?'flex':'none'
      updBox.classList.toggle('ready',s.phase==='ready')
      var pct=s.phase==='ready'?100:(s.pct||0)
      if(updRing)updRing.setAttribute('stroke-dashoffset',String(RING_LEN*(1-pct/100)))
      if(updPct)updPct.textContent=s.phase==='ready'?'✓':(pct+'%')
      if(updTitle)updTitle.textContent=s.phase==='ready'?'更新已就绪':(s.phase==='error'?'更新失败':'正在下载 v'+(s.latest||''))
      if(updSub)updSub.textContent=updSubText(s)
    }
    if(updHoverBody){
      updHoverTitle.textContent='v'+(s.latest||'')+' 更新内容'
      updHoverMeta.textContent=(s.current?'当前 v'+s.current:'')
      updHoverBody.textContent=(s.notes||'').trim()||'本次更新没有附带说明。'
    }
    renderUpdateModal(s)
    if(s.phase==='ready'&&updInstallIntent){updInstallIntent=false;doInstallNow()}
  }
  function showUpdHover(){
    if(!updHover||!updBox||window.matchMedia('(pointer: coarse)').matches)return
    if(!hasNewVersion(upd))return
    updHover.classList.add('show')
    var r=updBox.getBoundingClientRect(),w=updHover.offsetWidth,h=updHover.offsetHeight
    var left=Math.max(8,Math.min(r.right-w,window.innerWidth-w-8))
    var top=r.top-h-10
    if(top<8)top=Math.min(r.bottom+10,window.innerHeight-h-8)
    updHover.style.left=left+'px';updHover.style.top=top+'px'
  }
  function hideUpdHover(){if(updHover)updHover.classList.remove('show')}
  function doInstallNow(){
    if(!window.updateCtl)return
    toast('正在打开安装程序…','ok')
    window.updateCtl.install().then(function(r){if(!r||!r.ok)toast('安装启动失败：'+((r&&r.message)||'未知错误'),'err')}).catch(function(){toast('安装启动失败，请稍后重试','err')})
  }
  function showUpdateConfirm(){
    if(!window.updateCtl){toast('自动更新只在安装版里可用（浏览器打开时无效）','err');return}
    if(upd.phase==='error'&&!upd.latest){openUpdateModal();return}
    if(!hasNewVersion(upd)&&upd.phase!=='error'){openUpdateModal();return}
    var size=upd.total?'（更新包约 '+fmtSize(upd.total)+'）':''
    var head=upd.phase==='ready'
      ? '新版本 v'+(upd.latest||'')+' 已下载完成'+size+'。\\n\\n是否现在安装？软件会先关闭，然后打开安装程序——按提示点「下一步」即可，装完会自动重新打开。'
      : '发现新版本 v'+(upd.latest||'')+'（当前 v'+(upd.current||'')+'）'+size+'。\\n\\n是否现在更新并重启？确认后先下载安装包，下载完会打开安装程序由你点「下一步」，装好自动重新打开。'
    var notes=(upd.notes||'').trim()
    if(notes)head+='\\n\\n更新内容：\\n'+notes.slice(0,600)+(notes.length>600?'…':'')
    if(upd.phase==='error'&&upd.message)head+='\\n\\n上次失败原因：'+upd.message
    askConfirm({title:upd.phase==='ready'?'安装更新并重启':'更新并重启',text:head,okText:upd.phase==='ready'?'安装并重启':'下载并重启'}).then(function(yes){
      if(!yes)return
      if(upd.phase==='ready'){doInstallNow();return}
      updInstallIntent=true
      openUpdateModal()
      window.updateCtl.download().then(function(r){if(r&&!r.ok){updInstallIntent=false;toast(r.message||'下载失败，请稍后重试','err')}}).catch(function(){updInstallIntent=false;toast('下载失败，请稍后重试','err')})
    })
  }
  function openUpdateModal(){if(!updateModal)return;showMask(updateModal);renderUpdateModal(upd)}
  function refreshUpdState(){if(window.updateCtl&&window.updateCtl.getState){window.updateCtl.getState().then(renderUpd).catch(function(){})}}
  if(updBox){
    updBox.addEventListener('click',function(){showUpdateConfirm()})
    updBox.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();updBox.click()}})
    updBox.addEventListener('mouseenter',showUpdHover)
    updBox.addEventListener('mouseleave',hideUpdHover)
    updBox.addEventListener('focus',showUpdHover)
    updBox.addEventListener('blur',hideUpdHover)
  }
  if(chipUpdate)chipUpdate.addEventListener('click',function(){showUpdateConfirm()})
  if(updateGo)updateGo.addEventListener('click',function(){var a=updateActionFor(upd);if(!a||a.disabled)return;if(a.act==='check'){requestUpdateCheck();return}showUpdateConfirm()})
  if(updateLater)updateLater.addEventListener('click',function(){if(updateModal)hideMask(updateModal);hideUpdHover()})
  var updateClose=$('updateClose')
  if(updateClose)updateClose.addEventListener('click',function(){if(updateModal)hideMask(updateModal);hideUpdHover()})
  var updateCheckBtn=$('updateCheckBtn')
  function requestUpdateCheck(){
    if(!window.updateCtl){toast('自动更新只在安装版里可用（浏览器打开时无效）','err');return}
    openUpdateModal()
    renderUpd({phase:'checking',current:upd.current,latest:upd.latest,notes:upd.notes,source:upd.source})
    window.updateCtl.check().then(function(){refreshUpdState()}).catch(function(){toast('检查更新失败，请检查网络后重试','err');refreshUpdState()})
  }
  if(updateCheckBtn)updateCheckBtn.addEventListener('click',requestUpdateCheck)
  if(window.updateCtl&&window.updateCtl.onState)window.updateCtl.onState(function(s){renderUpd(s)})
  refreshUpdState()
  setInterval(refreshUpdState,20000)
  setTimeout(function(){
    var lr=upd.lastResult
    if(!lr)return
    if(lr.ok)toast('已更新到 v'+lr.now,'ok')
    else toast('上次更新未生效（仍是 v'+lr.now+'，目标 v'+lr.to+'），可以再更新一次','err')
  },500)

  function courseRowHtml(c,s){
    var cid=String(c.courseId)
    var ws=(s.watchCourses||[]).map(String),wset={};ws.forEach(function(id){wset[id]=true})
    var dis={};(s.disabledCourses||[]).map(String).forEach(function(id){dis[id]=true})
    var allOn=ws.length===0
    var watching=watchLocal[cid]!==undefined?watchLocal[cid]:(!dis[cid]&&(allOn||wset[cid]))
    var fails=(s.courseHealth||{})[cid]||0
    var runtimeReady=(s.accounts||[]).length>0&&s.cookieValid!==false&&s.listening!==false
    var pill
    if(!watching)pill='<span class="status-pill is-idle"><span class="pill-dot"></span><span class="pill-text">已手动暂停</span></span>'
    else if(!runtimeReady)pill='<span class="status-pill is-warn"><span class="pill-dot"></span><span class="pill-text">'+(!(s.accounts||[]).length?'未配置账号':s.cookieValid===false?'登录需核验':'已暂停监听')+'</span></span>'
    else if(fails>=3)pill='<span class="status-pill is-err" title="近期轮询多次失败，多为瞬时网络或网关限流，已自动重试"><span class="pill-dot"></span><span class="pill-text">扫描异常 ('+fails+')</span></span>'
    else pill='<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">监控中</span></span>'
    var w=(s.signinWindows||{})[cid]
    var wc=w?(w.known?'<span class="window-pill"><span>'+esc(w.text)+'</span></span>':'<span class="window-pill is-soft"><span>'+esc(w.text)+'</span></span>'):'<span class="cell-sub">—</span>'
    return '<tr class="course-row" data-course-id="'+esc(cid)+'">'
      +'<td class="col-course-main"><div class="course-name-line"><span class="course-title">'+esc(c.courseName)+'</span></div>'
      +'<div class="course-sub-line"><button type="button" class="mono-meta" data-copy="'+esc(cid)+'" title="点击复制 CourseID">CID: '+esc(cid)+'</button>'
      +'<button type="button" class="mono-meta" data-copy="'+esc(String(c.classId))+'" title="点击复制 ClassID">班级: '+esc(String(c.classId))+'</button></div></td>'
      +'<td class="col-course-window" data-label="签到时段">'+wc+'</td>'
      +'<td class="col-course-status" data-label="状态">'+pill+'</td>'
      +'<td class="col-course-actions" data-label="监听"><label class="switch-control" title="切换此课程监听状态"><input type="checkbox" '+(watching?'checked':'')+' data-cid="'+esc(cid)+'" aria-label="切换课程监听"><span class="switch-track"></span></label>'
      +'<button type="button" class="btn-subtle-icon" data-detail="'+esc(c.courseName)+'" title="查看历史记录与备注" aria-label="查看课程详情">'+MORE_ICON+'</button></td></tr>'
  }
  var MORE_ICON='<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg>'

  /* ===== 主渲染 ===== */
  var lastServiceStatus=null,pollInFlight=null,serviceOnline=true
  /* 待处理二维码活动（/api/qr/pending）：Today Hero 的「分享给同学」按钮据此判断是否出现 */
  var pendingQrCache=[]
  var watchLocal={}
  function render(s){
    lastServiceStatus=s
    // 界面偏好随状态下发同步（开关在设置页保存后重载页面即生效，轮询也会同步）
    collapseDetails=s.collapseSigninDetails===true
    serviceConnection(true)
    var accs=s.accounts||[]
    var cs=s.courses||[]
    var ok=s.successCount||0, fail=s.failCount||0, tot=ok+fail
    var rate=tot>0?((ok/tot*100).toFixed(1)+'%'):'—'
    var today=s.todayStats||{total:0,success:0,fail:0}
    // 状态芯片
    var chipCookie=$('chipCookie')
    if(chipCookie){
      var hasAcc=accs.length>0, cOk=s.cookieValid===true
      chipCookie.textContent=!hasAcc?'未配置账号':cOk?'账号已连接':s.cookieValid===false?'登录失效':'待核验'
      chipCookie.className='status-chip '+(!hasAcc?'':cOk?'ok':s.cookieValid===false?'err':'warn')
    }
    var chipIm=$('chipIm')
    if(chipIm){var imDown=!s.imConnected&&!!s.imPlatformDown;chipIm.textContent=s.imConnected?'IM 实时':imDown?'IM 未通 · 轮询兜底':'轮询扫描';chipIm.className='status-chip '+(s.imConnected?'ok':imDown?'warn':'subtle');chipIm.title=imDown&&s.pollWorstDelaySec?('IM 未通，轮询兜底，最长延迟约 '+s.pollWorstDelaySec+' 秒'):''}
    var chipDing=$('chipDing')
    if(chipDing){
      if(s.dingtalkStreamConnected){chipDing.textContent='钉钉通道';chipDing.className='status-chip ok';chipDing.style.display=''}
      else if(s.dingtalkStreamEnabled){chipDing.textContent=s.dingtalkStreamConfigured?'钉钉连接中':'钉钉缺凭据';chipDing.className='status-chip warn';chipDing.style.display=''}
      else{chipDing.style.display='none'}
    }
    var chipQr=$('chipQr')
    if(chipQr)chipQr.style.display=s.qrPending?'':'none'
    // 侧栏心跳
    var fd=$('footDot')
    if(fd)fd.className='hb-indicator '+(accs.length===0||s.cookieValid===false?'is-warn':s.listening===false?'is-idle':'is-running')
    var fs=$('footState')
    if(fs)fs.textContent=accs.length===0?'未配置账号':s.cookieValid===false?'登录异常':s.listening===false?'已暂停监听':'后台监听运转中'
    var fa=$('footAccounts');if(fa)fa.textContent=accs.length+' 账号'
    var fp=$('footPort');if(fp)fp.textContent=':'+(s.port||3456)
    var hc=$('hbCountdown');if(hc)hc.textContent=Math.round(((s.pollEffectiveIntervalMs||s.pollInterval)||30000)/1000)+'s'
    // 监听按钮
    var lt=$('listenToggleBtn')
    if(lt&&lt.dataset.busy!=='true'){
      var on=s.listening!==false
      lt.dataset.listening=String(on)
      lt.setAttribute('aria-pressed',String(on))
      lt.textContent=on?'⏸ 停止监听':'▶ 开启监听'
      lt.className='btn '+(on?'btn-secondary':'btn-primary')
      var ls=$('listenState')
      if(ls&&!on)ls.textContent='已暂停监听；手动上传二维码仍可用。'
    }
    // 最近活动（今天页右侧：时间 / 课程 / 结果 / 核对，与表头对齐）
    var rows=(s.recent||[]).map(function(r){
      return '<tr><td class="cell-sub" data-label="时间">'+esc(fmtTime(r.timestamp))+'</td><td class="cell-main" data-label="课程">'+esc(r.courseName||'未知课程')+'</td><td class="cell-sub" data-label="结果">'+(isOk(r.result)?'<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">成功</span></span>':'<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">失败</span></span>')+'</td><td class="cell-sub" data-label="核对">'+verifyPill()+'</td></tr>'
    }).join('')||'<tr><td colspan="4" class="cell-empty">还没有签到记录</td></tr>'
    if($('recentBody'))$('recentBody').innerHTML=rows
    // 出勤记录表与计数由 loadHistory() 拥有（全量 + 筛选）；轮询只刷新今天页，不动它的行
    // 今日统计（今天页右侧）
    var tTot=$('todayTotal');if(tTot)tTot.textContent=String(today.total)
    var tSuc=$('todaySuccess');if(tSuc)tSuc.textContent=String(today.success)
    var tFai=$('todayFail');if(tFai)tFai.textContent=String(today.fail)
    // 教学周（今天页顶）：semesterStart 随 /api/status 下发，poll 到达后补写；
    // loadToday 可能跑在 poll 之前，只在算得出时覆盖（否则保留「未设置」入口）
    var ds2=$('todayDateSub')
    if(ds2&&s.semesterStart){
      var wk2=teachingWeekNum(s.semesterStart,todayViewDate())
      if(wk2)ds2.textContent='第 '+wk2+' 周'
      else ds2.textContent='学期未开始（开始日期 '+String(s.semesterStart)+'）'
    }
    // 账号区
    var ab=$('accountsBox')
    if(ab){
      ab.innerHTML=accs.length?accs.map(function(a,i){
        var nm=a.alias||a.name||a.username||'?'
        return '<div class="acct-row"><span class="acct-avatar">'+esc(nm.slice(0,1))+'</span><div class="acct-info"><div class="acct-name">'+esc(nm)+(i===0?' <span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">主账号</span></span>':'')+'</div><div class="acct-sub">'+esc(a.schoolname||'')+' · '+esc(String(a.username))+'</div></div></div>'
      }).join(''):'<div class="empty"><p>未配置账号</p><p class="empty-sub">首次使用请在"设置"页填写你的学习通账号</p><a class="btn btn-secondary" href="#settings">去配置账号</a></div>'
    }
    var asb=$('acctStatsBox')
    if(asb){
      var asts=s.accountStats||[]
      asb.innerHTML=asts.length?asts.map(function(a){
        var t2=(a.success||0)+(a.fail||0)
        var rt=t2>0?Math.round((a.success||0)/t2*100):0
        var lt2=a.lastTime?new Date(a.lastTime):null
        var ltStr=lt2?(lt2.getMonth()+1)+'/'+lt2.getDate()+' '+String(lt2.getHours()).padStart(2,'0')+':'+String(lt2.getMinutes()).padStart(2,'0'):'从未'
        return '<div class="acct-stat-card"><div class="acct-stat-name">'+esc(a.name||a.username||'?')+'</div><div class="acct-stat-meta">最近签到: '+ltStr+'</div><div class="acct-stat-nums"><span style="color:var(--status-ok-ink);font-weight:600">成功 '+(a.success||0)+'</span><span style="color:var(--status-err-ink);font-weight:600">失败 '+(a.fail||0)+'</span><span style="color:var(--ink-tertiary)">成功率 '+rt+'%</span></div></div>'
      }).join(''):'<div class="cell-empty" style="padding:16px 0">暂无签到记录</div>'
    }
    // 课程表
    var cb=$('coursesBody')
    if(cb)cb.innerHTML=cs.length?cs.map(function(c){return courseRowHtml(c,s)}).join(''):'<tr><td colspan="4" class="cell-empty">暂无课程数据</td></tr>'
    var cc=$('courseCount');if(cc)cc.textContent=cs.length+' 门 · 轮询发现签到活动'
    var csb=$('courseStatsBody')
    if(csb){
      var stats=s.courseStats||[]
      csb.innerHTML=stats.length?stats.map(function(st){
        var t3=st.success+st.fail, rt=Math.round(st.success/(t3||1)*100)
        return '<tr><td class="cell-main" data-label="课程">'+esc(st.course)+'</td><td class="cell-sub" data-label="签到成功" style="color:var(--status-ok-ink)">'+st.success+'</td><td class="cell-sub" data-label="签到失败" style="color:'+(st.fail?'var(--status-err-ink)':'var(--ink-tertiary)')+'">'+st.fail+'</td><td class="cell-sub" data-label="成功率" style="font-weight:600">'+rt+'%</td></tr>'
      }).join(''):'<tr><td colspan="4" class="cell-empty">暂无统计数据（产生签到记录后显示）</td></tr>'
    }
  }

  /* ===== 出勤记录：全量 + 日期 / 课程 / 状态筛选（模块 5） ===== */
  var historyCache = { at: 0, records: null, total: 0, error: '' }
  var historyFilter = 'all' // 状态 pill：all / success / fail / qr / pending
  var historyDate = '' // YYYY-MM-DD，空 = 全部日期
  var historyCourse = '' // 课程名，空 = 全部课程
  var historyLoading = null
  function getHistoryData(force) {
    var now = Date.now()
    if (!force && historyCache.records && now - historyCache.at < 30000) return Promise.resolve(historyCache)
    if (historyLoading) return historyLoading
    historyLoading = apiFetch('/api/history?limit=500').then(function (r) { return r.json() }).then(function (d) {
      if (!d.ok) throw new Error(d.message || '加载失败')
      historyCache = { at: Date.now(), records: d.records || [], total: d.total || 0, error: '' }
      return historyCache
    }).catch(function (e) {
      historyCache.error = (e && e.message) || '加载失败'
      throw e
    })
    historyLoading = historyLoading.finally ? historyLoading.finally(function () { historyLoading = null }) : historyLoading
    return historyLoading
  }
  function historyRowHtml(r) {
    var ok = isOk(r.result)
    return '<tr><td class="cell-sub" data-label="时间">' + esc(fmtTime(r.timestamp)) + '</td>'
      + '<td class="cell-main" data-label="课程">' + courseDot(r.courseName || '未知课程') + esc(r.courseName || '未知课程') + '</td>'
      + '<td class="cell-sub" data-label="类型">' + esc(typeText(r.type)) + '</td>'
      + '<td class="cell-sub" data-label="结果">' + (ok ? '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">成功</span></span>' : '<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">失败</span></span>') + '</td>'
      + '<td class="cell-sub" data-label="来源">本人记录</td>'
      + '<td class="cell-sub" data-label="核对">' + verifyPill() + '</td></tr>'
  }
  function historyFiltered() {
    var list = historyCache.records || []
    return list.filter(function (r) {
      var ok = isOk(r.result)
      if (historyFilter === 'success' && !ok) return false
      if (historyFilter === 'fail' && ok) return false
      if (historyFilter === 'qr' && String(r.type || '') !== 'qr') return false
      // 'pending' 不过滤：全部本地记录都是待核对（没有官方回查接口），筛了等于全部
      if (historyDate) {
        var d = r.timestamp ? new Date(r.timestamp) : null
        var key = d ? d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') : ''
        if (key !== historyDate) return false
      }
      if (historyCourse && String(r.courseName || '') !== historyCourse) return false
      return true
    })
  }
  function renderHistoryView() {
    var body = $('historyBody'); if (!body) return
    if (historyCache.error && !historyCache.records) {
      body.innerHTML = '<tr><td colspan="6" class="cell-empty">出勤记录加载失败：' + esc(historyCache.error) + ' <button type="button" class="btn btn-secondary btn-sm" data-history-retry>重试</button></td></tr>'
      return
    }
    var list = historyFiltered()
    var countEl = $('historyCount')
    if (countEl) countEl.textContent = '共 ' + (historyCache.total || 0) + ' 条' + (list.length !== (historyCache.records || []).length ? ' · 筛选出 ' + list.length + ' 条' : '')
    if (!historyCache.records) { body.innerHTML = '<tr><td colspan="6" class="cell-empty">正在加载出勤记录…</td></tr>'; return }
    if (!(historyCache.records || []).length) {
      body.innerHTML = '<tr><td colspan="6" class="cell-empty">还没有出勤记录<br><span style="font-size:var(--text-xs)">签到成功或失败后，记录会自动出现在这里；日期与课程筛选入口保留在上方。</span></td></tr>'
      return
    }
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="6" class="cell-empty">没有符合筛选条件的记录 <button type="button" class="btn btn-secondary btn-sm" data-history-clear>清空筛选</button></td></tr>'
      return
    }
    body.innerHTML = list.map(historyRowHtml).join('')
  }
  function fillHistoryCourseOptions() {
    var sel = $('histCourse'); if (!sel) return
    var names = []
    ;(historyCache.records || []).forEach(function (r) { var n = String(r.courseName || ''); if (n && names.indexOf(n) < 0) names.push(n) })
    ;((lastServiceStatus && lastServiceStatus.courses) || []).forEach(function (c) { var n = String(c.courseName || ''); if (n && names.indexOf(n) < 0) names.push(n) })
    names.sort()
    var cur = sel.value
    sel.innerHTML = '<option value="">全部课程</option>' + names.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>' }).join('')
    if (names.indexOf(cur) >= 0) sel.value = cur
  }
  function updateWeekPending() {
    var n = new Date(); n.setHours(0, 0, 0, 0)
    var from = n.getTime() - 6 * 86400000
    var count = (historyCache.records || []).filter(function (r) { return (r.timestamp || 0) >= from }).length
    var el = $('weekPending'); if (el) el.textContent = String(count)
    var line = $('weekPendingLine'); if (line) line.textContent = '过去 7 天共有 ' + count + ' 条记录待核对。'
  }
  function loadHistory(force) {
    var body = $('historyBody')
    if (body && !historyCache.records && !historyCache.error) body.innerHTML = '<tr><td colspan="6" class="cell-empty">正在加载出勤记录…</td></tr>'
    return getHistoryData(force).then(function () {
      fillHistoryCourseOptions()
      updateWeekPending()
      renderHistoryView()
    }).catch(function (e) {
      toast('出勤记录刷新失败：' + ((e && e.message) || '未知错误'), 'err')
      renderHistoryView()
    })
  }
  // 筛选控件：状态 pill / 日期 / 课程；清空筛选恢复全部
  document.querySelectorAll('.filter-pill').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.filter-pill').forEach(function (b) { b.classList.remove('active') })
      btn.classList.add('active')
      historyFilter = btn.getAttribute('data-filter') || 'all'
      renderHistoryView()
    })
  })
  var histDateEl = $('histDate'), histCourseEl = $('histCourse')
  if (histDateEl) histDateEl.addEventListener('change', function () { historyDate = histDateEl.value || ''; renderHistoryView() })
  if (histCourseEl) histCourseEl.addEventListener('change', function () { historyCourse = histCourseEl.value || ''; renderHistoryView() })
  function clearHistoryFilters() {
    historyFilter = 'all'; historyDate = ''; historyCourse = ''
    document.querySelectorAll('.filter-pill').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-filter') === 'all') })
    if (histDateEl) histDateEl.value = ''
    if (histCourseEl) histCourseEl.value = ''
    renderHistoryView()
  }
  var clearFilterBtn = $('clearFilterBtn')
  if (clearFilterBtn) clearFilterBtn.addEventListener('click', clearHistoryFilters)
  var historyBodyEl = $('historyBody')
  if (historyBodyEl) historyBodyEl.addEventListener('click', function (e) {
    if (e.target.closest('[data-history-retry]')) { loadHistory(true); return }
    if (e.target.closest('[data-history-clear]')) { clearHistoryFilters(); return }
  })
  /* ===== 出勤记录导出：显示实际进度、失败原因与重试入口 ===== */
  var historyExportBtn = $('historyExportBtn')
  if (historyExportBtn) historyExportBtn.addEventListener('click', function (e) {
    e.preventDefault()
    if (historyExportBtn.dataset.busy === 'true') return
    historyExportBtn.dataset.busy = 'true'
    var msg = $('historyMsg')
    if (msg) { msg.textContent = '正在导出 CSV…'; msg.style.color = 'var(--ink-tertiary)' }
    apiFetch('/api/history/export').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status)
      return r.blob()
    }).then(function (blob) {
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url; a.download = 'checkin-history.csv'
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 5000)
      if (msg) { msg.textContent = '✅ 已导出 CSV（共 ' + (historyCache.total || 0) + ' 条记录）'; msg.style.color = 'var(--status-ok-ink)' }
    }).catch(function (err) {
      if (msg) { msg.textContent = '❌ 导出失败：' + ((err && err.message) || '未知错误') + '，点「导出 CSV」重试'; msg.style.color = 'var(--status-err-ink)' }
    }).finally(function () { historyExportBtn.dataset.busy = 'false' })
  })

  /* ===== 今天页：下一节课 + 今日时间轴（模块 2） ===== */
  var todayOffset = 0
  var WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  var ttLoadFailed = false
  var courseNotesCache = null
  var courseNotesLoading = null
  function getCourseNotesData() {
    if (courseNotesCache) return Promise.resolve(courseNotesCache)
    if (courseNotesLoading) return courseNotesLoading
    courseNotesLoading = apiFetch('/api/course-notes').then(function (r) { return r.json() }).then(function (d) {
      courseNotesCache = (d && d.notes) || {}
      return courseNotesCache
    }).catch(function () { return {} })
    return courseNotesLoading
  }
  function todayViewDate() { var d = new Date(); d.setDate(d.getDate() + todayOffset); d.setHours(0, 0, 0, 0); return d }
  function mondayOfDate(d) { var o = new Date(d.getFullYear(), d.getMonth(), d.getDate()); var dow = o.getDay(); o.setDate(o.getDate() + (dow === 0 ? -6 : 1 - dow)); return o }
  /** 教学周（与 src/utils/teaching-week.ts 同规则：周一为周首，开始那周为第 1 周） */
  function teachingWeekNum(start, at) {
    if (!start) return null
    var m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(String(start).trim())
    if (!m) return null
    var s = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (Number.isNaN(s.getTime())) return null
    var diff = Math.round((mondayOfDate(at).getTime() - mondayOfDate(s).getTime()) / 86400000)
    if (diff < 0) return null
    return Math.floor(diff / 7) + 1
  }
  function courseIdByName(name) {
    var cs = (lastServiceStatus && lastServiceStatus.courses) || []
    for (var i = 0; i < cs.length; i++) if (String(cs[i].courseName) === String(name)) return String(cs[i].courseId)
    return ''
  }
  function isCourseWatching(courseId, s) {
    if (!courseId) return false
    var dis = (s.disabledCourses || []).map(String)
    if (dis.indexOf(String(courseId)) >= 0) return false
    if (s.listening === false) return false
    var w = (s.watchCourses || []).map(String)
    return w.length === 0 || w.indexOf(String(courseId)) >= 0
  }
  function todayHasRecord(courseName) {
    var n = new Date(); n.setHours(0, 0, 0, 0)
    return (historyCache.records || []).some(function (r) { return String(r.courseName || '') === String(courseName) && (r.timestamp || 0) >= n.getTime() })
  }
  function dayClassesOf(viewDate) {
    var dow = viewDate.getDay()
    if (dow < 1 || dow > 5) return []
    var row = ((ttState && ttState.table) || {})[String(dow)] || []
    var out = []
    ;((ttState && ttState.slots) || []).forEach(function (sl) {
      var id = row[sl.index]
      if (!id) return
      var name = ''
      ;((ttState && ttState.courses) || []).forEach(function (c) { if (String(c.courseId) === String(id)) name = c.courseName })
      out.push({ slot: sl.index, courseId: String(id), courseName: name || String(id), startMin: sl.startMin, endMin: sl.endMin, startText: sl.startText, endText: sl.endText, label: sl.label })
    })
    return out
  }
  function renderNextClass(viewDate) {
    var body = $('nextClassBody'); if (!body) return
    var s = lastServiceStatus || {}
    var isToday = todayOffset === 0
    var nowMin = new Date().getHours() * 60 + new Date().getMinutes()
    if (ttLoadFailed) {
      body.innerHTML = '<div class="nc-empty"><div class="t">今日课表加载失败</div><div class="s">没能读到本地课表，下一节课暂时算不出来。<br>请检查服务是否正常，或稍后重试。</div><div class="nc-actions" style="justify-content:center"><button type="button" class="btn btn-primary" data-today-retry>重试</button></div></div>'
      return
    }
    var filled = 0, total = 0
    Object.keys((ttState && ttState.table) || {}).forEach(function (k) { ((ttState.table || {})[k] || []).forEach(function (v) { total++; if (v) filled++ }) })
    var complete = !!((ttState || {}).savedComplete)
    var classes = dayClassesOf(viewDate)
    var warnHtml = ''
    if (!complete) {
      warnHtml = filled === 0
        ? '<div class="nc-warn">课表未导入：还没有填写任何课程，软件不知道你什么时候上课。先去课表页填好课表，下一节课才算得出来。</div>'
        : '<div class="nc-warn">课表未填完（已填 ' + filled + '/' + total + ' 格）：以下只按已填的部分推算，空白时段不会提醒。</div>'
    }
    if (!classes.length) {
      var weekend = viewDate.getDay() === 0 || viewDate.getDay() === 6
      body.innerHTML = '<div class="nc-empty"><div class="t">' + (weekend ? '今天没有课' : '这天没有课') + '</div><div class="s">' + (weekend ? '周末没有安排，好好休息。' : complete ? '课表里这天没有安排，好好休息。' : '先把课表填完，之后这里会显示下一节课。') + '</div><div class="nc-actions" style="justify-content:center"><button type="button" class="btn btn-primary" data-goto-schedule>查看课表</button>' + (isToday ? '' : '<button type="button" class="btn btn-secondary" data-today-reset>回到今天</button>') + '</div></div>' + warnHtml
      return
    }
    var current = null, next = null
    if (isToday) {
      classes.forEach(function (c) { if (nowMin >= c.startMin && nowMin < c.endMin) current = c; else if (!next && c.startMin > nowMin) next = c })
    } else {
      next = classes[0]
    }
    var target = current || next
    if (!target) {
      var last = classes[classes.length - 1]
      body.innerHTML = '<div class="nc-empty"><div class="t">今天的课都上完了</div><div class="s">最后一节 ' + esc(last.courseName) + ' ' + last.startText + '–' + last.endText + ' 已结束。</div><div class="nc-actions" style="justify-content:center"><button type="button" class="btn btn-primary" data-goto-schedule>查看课表</button></div></div>' + warnHtml
      return
    }
    var cid = courseIdByName(target.courseName) || target.courseId
    var watching = isCourseWatching(cid, s)
    var recorded = isToday && todayHasRecord(target.courseName)
    var inWindow = isToday && nowMin >= target.startMin - 30 && nowMin < target.endMin
    var kicker = current ? '正在上' : (isToday ? '下一节' : '当天第 1 节')
    var statusHtml = '', actionHtml = ''
    if (recorded) {
      statusHtml = '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">我已记录</span></span><span>今天已有这门课的本地签到记录</span>' + verifyPill()
      actionHtml = '<a class="btn btn-primary" href="https://www.chaoxing.com" target="_blank" rel="noopener">打开学习通</a>'
    } else if (watching && inWindow) {
      statusHtml = '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">已提醒</span></span><span>正在监听这门课，上课前 30 分钟起已提醒</span>'
      actionHtml = '<a class="btn btn-primary" href="https://www.chaoxing.com" target="_blank" rel="noopener">打开学习通</a>'
    } else if (watching) {
      statusHtml = '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">监听中</span></span><span>将在上课前 30 分钟提醒</span>'
      actionHtml = '<a class="btn btn-primary" href="https://www.chaoxing.com" target="_blank" rel="noopener">打开学习通</a>'
    } else {
      statusHtml = '<span class="status-pill is-warn"><span class="pill-dot"></span><span class="pill-text">未监听</span></span><span>这门课不在监听中，不会提醒</span>'
      actionHtml = '<button type="button" class="btn btn-primary" data-set-remind="' + esc(cid) + '">设置提醒</button>'
    }
    var note = (courseNotesCache || {})[cid] || ''
    /* 分享给同学：只在 IM 检测到的二维码签到活动上出现——待处理活动的课程名与这节课匹配时 */
    var shareable = pendingQrCache.some(function (p) { return p.courseName === target.courseName })
    body.innerHTML = '<div class="nc-kicker">' + kicker + ' · ' + esc(target.label) + '</div>'
      + '<div class="nc-name">' + courseDot(target.courseName) + esc(target.courseName) + '</div>'
      + '<div class="nc-time">' + esc(target.startText) + ' – ' + esc(target.endText) + '</div>'
      + (note ? '<div class="nc-meta">' + esc(note) + '</div>' : '')
      + '<div class="nc-status">' + statusHtml + '</div>'
      + warnHtml
      + '<div class="nc-actions">' + actionHtml + (shareable ? '<button type="button" class="btn btn-secondary" data-share-qr>分享给同学</button>' : '') + '<button type="button" class="btn btn-secondary" data-goto-schedule>查看课表</button></div>'
  }
  function renderTimeline(viewDate) {
    var box = $('todayTimeline'); if (!box) return
    var desc = $('todayTimelineDesc')
    var classes = dayClassesOf(viewDate)
    if (ttLoadFailed) { box.innerHTML = '<div class="cell-empty" style="padding:16px 0">课表加载失败，时间轴暂时不可用</div>'; return }
    if (!classes.length) {
      if (desc) desc.textContent = '这天没有课程安排'
      box.innerHTML = '<div class="cell-empty" style="padding:16px 0">' + (viewDate.getDay() === 0 || viewDate.getDay() === 6 ? '周末没有课' : '这天没有课') + '</div>'
      return
    }
    if (desc) desc.textContent = '按时间列出当天课程'
    var isToday = todayOffset === 0
    var nowMin = new Date().getHours() * 60 + new Date().getMinutes()
    var nextMarked = false
    box.innerHTML = '<ul class="tl">' + classes.map(function (c) {
      var isNow = isToday && nowMin >= c.startMin && nowMin < c.endMin
      var isNext = false
      if (isToday && !isNow && !nextMarked && c.startMin > nowMin) { isNext = true; nextMarked = true }
      var note = (courseNotesCache || {})[courseIdByName(c.courseName) || c.courseId] || ''
      var tag = isNow ? '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">正在上</span></span>'
        : isNext ? '<span class="status-pill is-warn"><span class="pill-dot"></span><span class="pill-text">下一节</span></span>' : ''
      return '<li class="tl-item' + (isNow ? ' is-now' : '') + (isNext ? ' is-next' : '') + '"><span class="tl-time">' + esc(c.startText) + ' – ' + esc(c.endText) + '</span><div class="tl-body"><div class="tl-name">' + courseDot(c.courseName) + esc(c.courseName) + '</div>' + (note ? '<div class="tl-sub">' + esc(note) + '</div>' : '') + '</div>' + tag + '</li>'
    }).join('') + '</ul>'
  }
  function renderToday() {
    var viewDate = todayViewDate()
    var dm = $('todayDateMain'), ds = $('todayDateSub')
    if (dm) dm.textContent = (viewDate.getMonth() + 1) + '月' + viewDate.getDate() + '日 ' + WEEKDAY_CN[viewDate.getDay()] + (todayOffset === 0 ? ' · 今天' : '')
    if (ds) {
      var wk = teachingWeekNum(lastServiceStatus && lastServiceStatus.semesterStart, viewDate)
      if (wk) ds.textContent = '第 ' + wk + ' 周'
      else if (lastServiceStatus && lastServiceStatus.semesterStart) ds.textContent = '学期未开始（开始日期 ' + lastServiceStatus.semesterStart + '）'
      else ds.innerHTML = '教学周未设置，<a href="#settings" data-settings-pane="display">去设置学期开始日期</a>'
    }
    var reset = $('todayReset'); if (reset) reset.style.display = todayOffset === 0 ? 'none' : ''
    renderNextClass(viewDate)
    renderTimeline(viewDate)
    updateWeekPending()
  }
  var todayLoading = null
  function loadToday(force) {
    var body = $('nextClassBody')
    if (body && !(ttState && ttState.table)) body.innerHTML = '<div class="cell-empty" style="padding:24px 0">正在读取今日课表…</div>'
    if (todayLoading && !force) return todayLoading
    // P1-1：memo 必须在本次加载落定后复位，否则首次加载后每次调用都直接 return，
    // todayOffset 变了也没人重渲染。用 p 捕获本次 Promise，避免后一次 force 加载
    // 被前一次的落定回调误清。
    var p = Promise.all([
      ttLoad(force).catch(function () { return null }),
      getHistoryData(force).catch(function () { return null }),
      getCourseNotesData().catch(function () { return {} }),
      apiFetch('/api/qr/pending').then(function (r) { return r.json() }).then(function (d) { pendingQrCache = (d && d.pending) || [] }).catch(function () { pendingQrCache = [] }),
    ]).then(function () { renderToday() })
    todayLoading = p
    p.then(function () { if (todayLoading === p) todayLoading = null }, function () { if (todayLoading === p) todayLoading = null })
    return p
  }
  function setRemindFor(courseId) {
    if (!courseId) return
    var btn = document.querySelector('[data-set-remind="' + courseId + '"]')
    if (btn) { btn.disabled = true; btn.textContent = '设置中…' }
    function enableCourse() {
      return apiFetch('/api/courses/toggle', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId: courseId, on: true }) }).then(function (r) { return r.json() })
    }
    var p = Promise.resolve()
    if (lastServiceStatus && lastServiceStatus.listening === false) {
      p = p.then(function () { return apiFetch('/api/listen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: true }) }).then(function (r) { return r.json() }) })
    }
    p.then(enableCourse).then(function (d) {
      if (!d.ok) throw new Error(d.message || '设置失败')
      toast('已设置提醒：上课前 30 分钟会提醒', 'ok')
      poll()
      loadToday(true)
    }).catch(function (e) { toast('设置提醒失败：' + ((e && e.message) || '未知错误'), 'err'); loadToday(true) })
  }
  var nextClassBodyEl = $('nextClassBody')
  if (nextClassBodyEl) nextClassBodyEl.addEventListener('click', function (e) {
    var go = e.target.closest('[data-goto-schedule]')
    if (go) { show('schedule'); if (history.replaceState) history.replaceState(null, '', '#schedule'); return }
    var sh = e.target.closest('[data-share-qr]')
    if (sh) { openQrModal(); var sec = $('qrShareSection'); if (sec && sec.scrollIntoView) sec.scrollIntoView(); return }
    var rt = e.target.closest('[data-today-retry]')
    if (rt) { loadToday(true); return }
    var rs = e.target.closest('[data-today-reset]')
    if (rs) { todayOffset = 0; loadToday(); return }
    var sr = e.target.closest('[data-set-remind]')
    if (sr) { setRemindFor(sr.getAttribute('data-set-remind')); return }
  })
  var todayPrevBtn = $('todayPrev'), todayNextBtn = $('todayNext'), todayResetBtn = $('todayReset')
  if (todayPrevBtn) todayPrevBtn.addEventListener('click', function () { todayOffset--; loadToday() })
  if (todayNextBtn) todayNextBtn.addEventListener('click', function () { todayOffset++; loadToday() })
  if (todayResetBtn) todayResetBtn.addEventListener('click', function () { todayOffset = 0; loadToday() })

  /* ===== 服务连接通告 ===== */
  function serviceConnection(online,message){
    serviceOnline=online
    var box=$('serviceNotice'),title='',detail=''
    var accs=(lastServiceStatus&&lastServiceStatus.accounts)||[]
    if(!online){title='无法连接本地服务';detail='当前展示上次读取的状态，不能确认监听仍在运行。请检查服务后重新连接。'+(message||'')}
    else if(lastServiceStatus&&!accs.length){title='尚未配置学习通账号';detail='先在设置中配置你有权使用的账号，再开启课程监听。'}
    else if(lastServiceStatus&&lastServiceStatus.cookieValid===false){title='登录状态已过期';detail='课程和记录已保留；请在设置中重新登录，必要时在官方 App 完成人工验证。'}
    else if(lastServiceStatus&&lastServiceStatus.imPlatformDown&&!lastServiceStatus.imConnected){title='IM 通道未通，正在用轮询兜底';detail='学习通服务端未开放 IM 通道（返回「系统维护中」），签到检测由轮询承担，最长延迟约 '+(lastServiceStatus.pollWorstDelaySec||'—')+' 秒；IM 恢复后自动接回，期间不会丢消息。'}
    if(!box)return
    box.hidden=!title
    box.dataset.kind=online?'account':'offline'
    $('serviceNoticeTitle').textContent=title
    $('serviceNoticeText').textContent=detail
    $('serviceRetry').hidden=online
    $('serviceSettings').hidden=!online
    var ann=$('serviceAnnouncement');if(ann.textContent!==title)ann.textContent=title
    var canListen=accs.length>0&&lastServiceStatus&&lastServiceStatus.cookieValid!==false
    ;['listenToggleBtn','scanNowBtn'].forEach(function(id){var b=$(id);if(!b)return;var canStop=id==='listenToggleBtn'&&lastServiceStatus&&lastServiceStatus.listening!==false;b.disabled=!online||b.dataset.busy==='true'||(!canListen&&!canStop)})
    if(!online){var foot=$('footState');if(foot)foot.textContent='服务连接中断'}
  }
  function poll(){
    if(pollInFlight)return pollInFlight
    pollInFlight=apiFetch('/api/status').then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(render).catch(function(e){serviceConnection(false,String(e.message))}).finally(function(){pollInFlight=null})
    return pollInFlight
  }
  var serviceRetry=$('serviceRetry')
  if(serviceRetry)serviceRetry.addEventListener('click',function(){poll()})

  /* ===== 二维码图片拖拽签到 ===== */
  var dragMask=$('dragMask')
  var qrModal=$('qrModal'),qrStatus=$('qrStatus')
  function showToast2(msg){
    var t=$('dragToast')
    if(!t){
      t=document.createElement('div');t.id='dragToast'
      t.style.cssText='position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:var(--ink-primary);color:var(--bg-surface);padding:10px 18px;border-radius:var(--r-sm);font-size:var(--text-sm);z-index:1400;box-shadow:var(--shadow-lg);max-width:70vw'
      document.body.appendChild(t)
    }
    t.textContent=msg;t.style.display='block'
    clearTimeout(showToast2._t);showToast2._t=setTimeout(function(){t.style.display='none'},5000)
  }
  window.addEventListener('dragover',function(e){e.preventDefault();if(qrModal&&qrModal.classList.contains('show'))return;if(dragMask&&!dragMask.classList.contains('show'))dragMask.classList.add('show')},{capture:true})
  window.addEventListener('dragleave',function(e){if(dragMask&&e.target===document.documentElement)dragMask.classList.remove('show')},{capture:true})
  window.addEventListener('drop',function(e){
    e.preventDefault()
    if(qrModal&&qrModal.classList.contains('show'))return
    if(dragMask)dragMask.classList.remove('show')
    var f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]
    if(!f)return
    if(f.type.indexOf('image/')!==0){showToast2('请拖入二维码图片文件');return}
    showToast2('二维码图片已接收，正在识别签到…')
    apiFetch('/upload/image?type=qr',{method:'POST',body:f,headers:{'Content-Type':f.type}}).then(function(r){return r.json()}).then(function(d){
      if(d.success){showToast2('✅ '+d.message);setTimeout(function(){location.reload()},1500)}
      else{showToast2('❌ '+(d.error||'处理失败'))}
    }).catch(function(err){showToast2('❌ 上传失败: '+err.message)})
  })

  /* ===== 添加账号 ===== */
  var saveBtn=$('cfgSaveBtn')
  if(saveBtn)saveBtn.addEventListener('click',function(){
    var u=$('cfgUsername').value.trim(),p=$('cfgPassword').value,msg=$('accountMsg')
    if(!u||!p){msg.textContent='账号和密码不能为空';msg.style.color='var(--status-err-ink)';return}
    saveBtn.disabled=true;saveBtn.textContent='保存中…'
    apiFetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})}).then(function(r){return r.json()}).then(function(d){
      msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||(d.ok?'已保存':'保存失败'))
      msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
      saveBtn.disabled=false;saveBtn.textContent='添加账号'
      if(d.ok)setTimeout(function(){location.reload()},1500)
    }).catch(function(e){msg.textContent='❌ 保存失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';saveBtn.disabled=false;saveBtn.textContent='添加账号'})
  })

  /* ===== 自绘标题栏窗口控制 ===== */
  var wc=window.winCtl
  if(wc){
    var btnMin=$('btnMin'),btnMax=$('btnMax'),btnClose=$('btnClose')
    var icoMax='<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><rect x="2.5" y="2.5" width="7" height="7"/></svg>'
    var icoRestore='<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><path d="M4.5 4.5V2.5h5v5h-2"/><rect x="2.5" y="4.5" width="5" height="5"/></svg>'
    if(btnMin)btnMin.addEventListener('click',function(){wc.minimize()})
    if(btnMax)btnMax.addEventListener('click',function(){wc.maximizeToggle()})
    if(btnClose)btnClose.addEventListener('click',function(){wc.close()})
    function syncMax(){wc.isMaximized().then(function(m){if(btnMax){btnMax.innerHTML=m?icoRestore:icoMax;btnMax.title=m?'还原':'最大化'}}).catch(function(){})}
    window.addEventListener('resize',syncMax);syncMax()
  } else {
    var tb=document.querySelector('.app-titlebar');if(tb)tb.style.display='none'
  }

  /* ===== 课程监听开关（乐观更新，模块 3） ===== */
  var coursesBody=$('coursesBody')
  if(coursesBody){
    coursesBody.addEventListener('change',function(e){
      var input=e.target.closest('input[type="checkbox"][data-cid]');if(!input)return
      var cid=input.getAttribute('data-cid')
      var next=input.checked
      watchLocal[cid]=next
      var msg=$('watchMsg')
      apiFetch('/api/courses/toggle',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({courseId:cid,on:next})}).then(function(r){return r.json()}).then(function(d){
        if(!d.ok){input.checked=!next;watchLocal[cid]=!next;toast(d.message||'切换失败','err');return}
        toast(next?'已启用该课程监听':'已暂停该课程监听','ok')
        if(lastServiceStatus){lastServiceStatus.listeningCount=d.listeningCount;render(lastServiceStatus)}
      }).catch(function(){input.checked=!next;watchLocal[cid]=!next;toast('网络异常，已回退','err')})
    })
    coursesBody.addEventListener('click',function(e){
      var copy=e.target.closest('[data-copy]')
      if(copy){copyText(copy.getAttribute('data-copy'));return}
      var det=e.target.closest('[data-detail]')
      if(det){showCourseDetail(det.getAttribute('data-detail'));return}
    })
  }
  function copyText(txt){
    function done(ok){toast(ok?'已复制：'+txt:'复制失败',ok?'ok':'err')}
    if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){done(true)},function(){done(false)})}
    else{try{var ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);done(true)}catch(e){done(false)}}
  }
  var watchSaveBtn=$('watchSaveBtn')
  if(watchSaveBtn)watchSaveBtn.addEventListener('click',function(){
    var rows=document.querySelectorAll('#coursesBody input[type="checkbox"][data-cid]')
    var onList=[],allOn=true
    rows.forEach(function(inp){var cid=inp.getAttribute('data-cid');if(inp.checked)onList.push(cid);else allOn=false})
    var msg=$('watchMsg')
    if(!allOn&&onList.length===0){msg.textContent='⚠️ 至少要保留一门监听的课程';msg.style.color='var(--status-warn-ink)';return}
    watchSaveBtn.disabled=true;watchSaveBtn.textContent='保存中…'
    apiFetch('/api/watch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({watchCourses:allOn?[]:onList})}).then(function(r){return r.json()}).then(function(d){
      msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'保存失败')
      msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
      watchSaveBtn.disabled=false;watchSaveBtn.textContent='保存并立即生效'
      if(d.ok){watchLocal={};var st=$('listenState');if(st&&d.listeningCount!==undefined)st.textContent='正在监听 '+d.listeningCount+' 门课程';setTimeout(function(){location.reload()},1200)}
    }).catch(function(e){msg.textContent='❌ 保存失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';watchSaveBtn.disabled=false;watchSaveBtn.textContent='保存并立即生效'})
  })

  /* ===== 立即扫描一次 ===== */
  var scanNowBtn=$('scanNowBtn')
  if(scanNowBtn)scanNowBtn.addEventListener('click',function(){
    var st=$('listenState')
    scanNowBtn.disabled=true;scanNowBtn.dataset.busy='true';scanNowBtn.setAttribute('aria-busy','true')
    var old=scanNowBtn.textContent
    scanNowBtn.textContent='⚡ 扫描中…'
    if(st)st.textContent='正在逐门课程查询签到活动，请稍候…'
    apiFetch('/api/scan-now',{method:'POST',timeout:60000,headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json()}).then(function(d){
      scanNowBtn.dataset.busy='false';scanNowBtn.setAttribute('aria-busy','false');scanNowBtn.disabled=!serviceOnline;scanNowBtn.textContent=old
      if(st){st.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'扫描完成');st.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
      if(d.ok&&d.found>0)poll()
    }).catch(function(){scanNowBtn.dataset.busy='false';scanNowBtn.setAttribute('aria-busy','false');scanNowBtn.disabled=!serviceOnline;scanNowBtn.textContent=old;if(st){st.textContent='❌ 扫描失败，请重试';st.style.color='var(--status-err-ink)'}})
  })

  /* ===== 监听总开关 ===== */
  var listenToggleBtn=$('listenToggleBtn')
  if(listenToggleBtn)listenToggleBtn.addEventListener('click',function(){
    var turningOff=listenToggleBtn.dataset.listening==='true'||listenToggleBtn.textContent.indexOf('停止')>=0
    var st=$('listenState')
    listenToggleBtn.disabled=true;listenToggleBtn.dataset.busy='true';listenToggleBtn.setAttribute('aria-busy','true')
    var prev=listenToggleBtn.textContent
    listenToggleBtn.textContent=turningOff?'正在停止监听…':'正在开启监听…'
    apiFetch('/api/listen',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({on:!turningOff})}).then(function(r){return r.json()}).then(function(d){
      listenToggleBtn.dataset.busy='false';listenToggleBtn.setAttribute('aria-busy','false');listenToggleBtn.disabled=!serviceOnline
      if(!d.ok){listenToggleBtn.textContent=prev;if(st)st.textContent='未能改变监听状态：'+(d.message||'请重试');return}
      listenToggleBtn.dataset.listening=String(d.listening);listenToggleBtn.setAttribute('aria-pressed',String(d.listening))
      if(lastServiceStatus)lastServiceStatus.listening=d.listening
      listenToggleBtn.textContent=d.listening?'⏸ 停止监听':'▶ 开启监听'
      listenToggleBtn.className='btn '+(d.listening?'btn-secondary':'btn-primary')
      if(st)st.textContent=d.listening?('正在监听 '+d.listeningCount+' 门课程'):'已停止监听（不会发送任何轮询请求，二维码上传仍可用）'
      serviceConnection(serviceOnline)
    }).catch(function(){listenToggleBtn.dataset.busy='false';listenToggleBtn.setAttribute('aria-busy','false');listenToggleBtn.disabled=!serviceOnline;listenToggleBtn.textContent=prev;if(st)st.textContent='无法确认监听状态，原显示已保留；请重新连接服务。';poll()})
  })

  /* ===== 全部恢复监听 ===== */
  var coursesResetBtn=$('coursesResetBtn')
  if(coursesResetBtn)coursesResetBtn.addEventListener('click',function(){
    var msg=$('watchMsg');coursesResetBtn.disabled=true
    apiFetch('/api/courses/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json()}).then(function(d){
      coursesResetBtn.disabled=false
      if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
      if(d.ok)setTimeout(function(){location.reload()},1200)
    }).catch(function(e){coursesResetBtn.disabled=false;if(msg)msg.textContent='❌ 操作失败：' + ((e&&e.message)||'未知错误')})
  })

  /* ===== 账号管理（设为主账号 / 删除） ===== */
  var accountList=$('accountList')
  if(accountList)accountList.addEventListener('click',function(e){
    var pBtn=e.target.closest('[data-primary]'),dBtn=e.target.closest('[data-remove]'),aBtn=e.target.closest('[data-alias-save]')
    var msg=$('accountMsg')
    if(aBtn){
      var un3=aBtn.getAttribute('data-alias-save')
      var input=accountList.querySelector('[data-alias-input="'+un3+'"]')
      var alias=input?input.value.trim():''
      aBtn.disabled=true
      apiFetch('/api/accounts/alias',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:un3,alias:alias})}).then(function(r){return r.json()}).then(function(d){
        msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'操作失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
        aBtn.disabled=false
        if(d.ok)setTimeout(function(){location.reload()},1200)
      }).catch(function(e){msg.textContent='❌ 操作失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';aBtn.disabled=false})
      return
    }
    if(pBtn){
      var un=pBtn.getAttribute('data-primary');pBtn.disabled=true
      apiFetch('/api/accounts/primary',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:un})}).then(function(r){return r.json()}).then(function(d){
        msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'操作失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
        if(d.ok)setTimeout(function(){location.reload()},1200)
      }).catch(function(e){msg.textContent='❌ 操作失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';pBtn.disabled=false})
      return
    }
    if(dBtn){
      var un2=dBtn.getAttribute('data-remove')
      askConfirm({title:'删除账号',text:'确定删除账号 '+un2+' 吗？该账号保存在本地的加密密码会一并移除。',okText:'删除',danger:true}).then(function(yes){
        if(!yes)return
        dBtn.disabled=true
        apiFetch('/api/accounts/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:un2})}).then(function(r){return r.json()}).then(function(d){
          msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'操作失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
          if(d.ok)setTimeout(function(){location.reload()},1200)
        }).catch(function(e){msg.textContent='❌ 操作失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';dBtn.disabled=false})
      })
    }
  })

  /* ===== 清空历史 / 危险区 ===== */
  function doClearHistory(btn,msgId){
    askConfirm({title:'清空签到记录',text:'确定清空全部签到记录吗？此操作不可恢复。',okText:'清空',danger:true}).then(function(yes){
      if(!yes)return
      var msg=$(msgId);if(btn)btn.disabled=true
      apiFetch('/api/history/clear',{method:'POST'}).then(function(r){return r.json()}).then(function(d){
        if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'操作失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
        if(d.ok)setTimeout(function(){location.reload()},800)
        else if(btn)btn.disabled=false
      }).catch(function(e){if(msg){msg.textContent='❌ 清空失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'}if(btn)btn.disabled=false})
    })
  }
  var clearHistoryBtn=$('clearHistoryBtn')
  if(clearHistoryBtn)clearHistoryBtn.addEventListener('click',function(){doClearHistory(clearHistoryBtn,'historyMsg')})
  var dangerClearHistoryBtn=$('dangerClearHistoryBtn')
  if(dangerClearHistoryBtn)dangerClearHistoryBtn.addEventListener('click',function(){doClearHistory(dangerClearHistoryBtn,'cfgMsg')})
  var dangerResetCoursesBtn=$('dangerResetCoursesBtn')
  if(dangerResetCoursesBtn)dangerResetCoursesBtn.addEventListener('click',function(){
    askConfirm({title:'重置课程监听',text:'确定把所有课程恢复为默认监听吗？（等于清空逐课暂停记录）',okText:'重置',danger:true}).then(function(yes){
      if(!yes)return
      var msg=$('cfgMsg');dangerResetCoursesBtn.disabled=true
      apiFetch('/api/courses/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json()}).then(function(d){
        dangerResetCoursesBtn.disabled=false
        if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
        if(d.ok)setTimeout(function(){location.reload()},1200)
      }).catch(function(e){dangerResetCoursesBtn.disabled=false;if(msg){msg.textContent='❌ 操作失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'}})
    })
  })

  /* ===== 钉钉图片通道设置 ===== */
  function dingLoad(){
    var keyEl=$('dingKeyInput'),enEl=$('dingEnabledInput'),hint=$('dingStateHint')
    if(!keyEl)return
    apiFetch('/api/dingtalk/settings').then(function(r){return r.json()}).then(function(d){
      if(!d.ok)return
      keyEl.value=d.appKey||''
      if(enEl)enEl.checked=!!d.enabled
      var sec=$('dingSecretInput')
      if(sec&&d.hasSecret)sec.placeholder='已保存（留空则不修改）'
      if(hint)hint.textContent=d.hasSecret?'已配置 AppSecret（出于安全不回显，留空即保持不变）':'尚未配置 AppSecret'
    }).catch(function(){})
  }
  dingLoad()
  var dingSaveBtn=$('dingSaveBtn')
  if(dingSaveBtn)dingSaveBtn.addEventListener('click',function(){
    var msg=$('dingMsg')
    var key=($('dingKeyInput')||{}).value||'',sec=($('dingSecretInput')||{}).value||'',en=!!($('dingEnabledInput')||{}).checked
    dingSaveBtn.disabled=true;dingSaveBtn.textContent='保存中…'
    apiFetch('/api/dingtalk/stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appKey:key,appSecret:sec,enabled:en})}).then(function(r){return r.json()}).then(function(d){
      dingSaveBtn.disabled=false;dingSaveBtn.textContent='保存钉钉设置'
      if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
      if(d.ok){var sx=$('dingSecretInput');if(sx)sx.value='';dingLoad()}
    }).catch(function(e){dingSaveBtn.disabled=false;dingSaveBtn.textContent='保存钉钉设置';if(msg){msg.textContent='❌ 保存失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'}})
  })

  /* ===== 运行设置保存 ===== */
  function swOn(id){var el=$(id);return el?el.classList.contains('on'):false}
  var settingsSaveBtn=$('settingsSaveBtn')
  if(settingsSaveBtn)settingsSaveBtn.addEventListener('click',function(){
    var msg=$('settingsMsg')
    settingsSaveBtn.disabled=true;settingsSaveBtn.textContent='保存中…'
    apiFetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      pollInterval:$('setPoll').value,pollJitter:$('setJitter').value,retryMaxAttempts:$('setRetry').value,
      retryDelayMs:$('setRetryDelay').value===''?'':Math.round(Number($('setRetryDelay').value)*1000),
      locationRadius:$('setRadius').value,desktop:swOn('setDesktop'),ringOnNewSignin:swOn('setRing'),collapseSigninDetails:swOn('setCollapseDetails'),quietEnabled:swOn('setQuiet'),quietStart:$('setQuietStart').value,quietEnd:$('setQuietEnd').value,
      reportEnabled:swOn('setReport'),reportHour:$('setReportHour').value,verifyEnabled:swOn('setVerify'),weeklyReport:swOn('setWeeklyReport'),
      preCheckEnabled:swOn('setPreCheck'),preCheckHour:$('setPreCheckHour').value,smartPollEnabled:swOn('setSmartPoll'),
      humanDelayEnabled:swOn('setHumanDelay'),humanDelayMin:$('setHumanDelayMin').value,humanDelayMax:$('setHumanDelayMax').value,
      confirmBeforeEnabled:swOn('setConfirmBefore'),confirmBeforeWait:$('setConfirmWait').value
    })}).then(function(r){return r.json()}).then(function(d){
      msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'保存失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
      settingsSaveBtn.disabled=false;settingsSaveBtn.textContent='保存设置'
      if(d.ok){
        // P1-3：不再整页刷新——刷新会清空刚显示的保存结果，且旧实现里刷新后开关
        // 会从过期状态回滚。通知开关服务端已即时生效，这里只按 /api/status 的最新值
        // 重同步桌面通知开关，并刷新通知状态区；表单其余项本就显示刚提交的值。
        apiFetch('/api/status').then(function(r){return r.json()}).then(function(st){
          var dsw=$('setDesktop');if(dsw){var on=st.notifyDesktop!==false;dsw.classList.toggle('on',on);dsw.setAttribute('aria-checked',String(on))}
        }).catch(function(){})
        loadNotifyStatus()
      }
    }).catch(function(e){msg.textContent='❌ 保存失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)';settingsSaveBtn.disabled=false;settingsSaveBtn.textContent='保存设置'})
  })
  function bindSwitch(id){var el=$(id);if(el)el.addEventListener('click',function(){var on=!el.classList.contains('on');el.classList.toggle('on',on);el.setAttribute('aria-checked',String(on))})}
  ;['setDesktop','setRing','setCollapseDetails','setQuiet','setReport','setVerify','setWeeklyReport','setPreCheck','setSmartPoll','setHumanDelay','setConfirmBefore'].forEach(bindSwitch)

  /* ===== 设置页二级分类（下划线 Tab 切面板） ===== */
  function currentSettingsPane(){var p=document.querySelector('#panel-settings .settings-pane.active');return p?p.getAttribute('data-pane')||'':''}
  function showSettingsPane(pane){
    var tabsEl=document.querySelector('.settings-tabs');if(!tabsEl)return
    tabsEl.querySelectorAll('.settings-tab').forEach(function(b){var on=b.getAttribute('data-pane')===pane;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on))})
    document.querySelectorAll('#panel-settings .settings-pane').forEach(function(p){p.classList.toggle('active',p.getAttribute('data-pane')===pane)})
    if(pane==='logs')loadLogs()
    if(pane==='notify')loadNotifyStatus()
  }
  var settingsTabsEl=document.querySelector('.settings-tabs')
  if(settingsTabsEl)settingsTabsEl.addEventListener('click',function(e){
    var tab=e.target.closest('.settings-tab');if(!tab)return
    showSettingsPane(tab.getAttribute('data-pane')||'')
  })
  // 今天页「教学周未设置」等入口：跳到设置页并打开指定页签
  document.addEventListener('click',function(e){
    var a=e.target.closest('[data-settings-pane]')
    if(!a)return
    e.preventDefault()
    show('settings')
    showSettingsPane(a.getAttribute('data-settings-pane')||'')
    if(history.replaceState)history.replaceState(null,'','#settings')
  })

  /* ===== 桌面通知真实状态（设置页「通知与推送」）=====
     只读 Electron Notification.isSupported()（/api/notify/status），取不到时如实写
     「无法确认」；桌面通知是否真的弹出取决于 Windows 系统级通知开关，这里只给开启路径，
     不谎称已授权。 */
  function loadNotifyStatus(){
    var chip=$('notifyStatusChip'),body=$('notifyStatusBody'),hint=$('notifyStatusHint')
    if(!chip||!body)return
    chip.textContent='读取中…';chip.className='status-chip'
    body.textContent='正在读取通知状态…'
    if(hint)hint.textContent=''
    apiFetch('/api/notify/status').then(function(r){return r.json()}).then(function(d){
      if(!d.ok)throw new Error(d.message||'读取失败')
      var s=d.supported
      if(s===true){chip.textContent='桌面通知可用';chip.className='status-chip ok'}
      else if(s===false){chip.textContent='系统不支持桌面通知';chip.className='status-chip err'}
      else{chip.textContent='无法确认';chip.className='status-chip warn'}
      var lines=[]
      if(s===true)lines.push('系统支持桌面通知。')
      else if(s===false)lines.push('当前系统不支持桌面通知，签到提醒不会以系统通知弹出。')
      else lines.push('当前无法读取 Electron 通知状态（用浏览器打开控制台时会出现这个提示）；桌面安装版里会显示真实状态。')
      lines.push('桌面通知是否真的弹出，取决于 Windows 系统级通知开关，不是本软件自己的开关。')
      if(d.desktopEnabled===false)lines.push('软件内的桌面通知开关目前是关闭的（见下方「推送通知与免打扰」），即使系统允许也不会弹出。')
      if(d.quiet&&d.quiet.enabled)lines.push('免打扰 '+d.quiet.start+'–'+d.quiet.end+' 期间不弹通知，签到照常进行。')
      body.textContent=lines.join('')
      if(hint)hint.textContent=d.hint||''
    }).catch(function(e){
      chip.textContent='读取失败';chip.className='status-chip err'
      body.textContent='通知状态读取失败：'+((e&&e.message)||'未知错误')
      if(hint)hint.textContent='点「重新读取状态」再试一次。'
    })
  }
  var notifyStatusRefresh=$('notifyStatusRefresh')
  if(notifyStatusRefresh)notifyStatusRefresh.addEventListener('click',loadNotifyStatus)

  /* ===== 显示：主题三档 + 学期开始日期 ===== */
  function syncThemeOpts(){
    var cur=themePref()
    document.querySelectorAll('.theme-opt').forEach(function(b){b.classList.toggle('active',b.getAttribute('data-theme-opt')===cur)})
  }
  document.querySelectorAll('.theme-opt').forEach(function(b){
    b.addEventListener('click',function(){
      var pref=b.getAttribute('data-theme-opt')||'dark'
      try{localStorage.setItem('theme_preference',pref)}catch(e){}
      applyTheme(pref)
      syncThemeToggle()
      syncThemeOpts()
    })
  })
  syncThemeOpts()
  var displaySaveBtn=$('displaySaveBtn')
  if(displaySaveBtn)displaySaveBtn.addEventListener('click',function(){
    var msg=$('displayMsg')
    var v=$('setSemesterStart').value||''
    displaySaveBtn.disabled=true;displaySaveBtn.textContent='保存中…'
    apiFetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({semesterStart:v})}).then(function(r){return r.json()}).then(function(d){
      if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'保存失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
      displaySaveBtn.disabled=false;displaySaveBtn.textContent='保存显示设置'
      if(d.ok)setTimeout(function(){location.reload()},1200)
    }).catch(function(e){if(msg){msg.textContent='❌ 保存失败：'+((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'}displaySaveBtn.disabled=false;displaySaveBtn.textContent='保存显示设置'})
  })

  /* ===== 时刻滚轮选择器 ===== */
  var tpState=null
  function tpPad(n){return (n<10?'0':'')+n}
  function tpIndex(col){var ih=col.__ih||28;return Math.max(0,Math.min((col.__n||24)-1,Math.round(col.scrollTop/ih)))}
  function tpSync(){
    var m=$('tpMask');if(!m||!tpState)return
    var cols=m.querySelectorAll('.tp-col'),idx=[]
    for(var i=0;i<cols.length;i++){var col=cols[i],sel=tpIndex(col),items=col.children;for(var j=0;j<items.length;j++)items[j].classList.toggle('sel',j===sel);idx.push(sel)}
    tpState.idx=idx
    var read=$('tpRead');if(read)read.textContent=tpState.mode==='hm'?tpPad(idx[0]||0)+':'+tpPad(idx[1]||0):tpPad(idx[0]||0)+' 时'
  }
  function tpSnap(col){var ih=col.__ih||28;col.scrollTo({top:tpIndex(col)*ih,behavior:'smooth'})}
  function tpStep(col,d){var ih=col.__ih||28;var i=Math.max(0,Math.min((col.__n||24)-1,tpIndex(col)+d));col.scrollTo({top:i*ih,behavior:'smooth'});tpSync()}
  function tpBindCol(col){
    var drag=false,sy=0,ss=0
    col.addEventListener('pointerdown',function(e){drag=true;sy=e.clientY;ss=col.scrollTop;try{col.setPointerCapture(e.pointerId)}catch(_){}col.style.scrollSnapType='none'})
    col.addEventListener('pointermove',function(e){if(drag)col.scrollTop=ss-(e.clientY-sy)})
    col.addEventListener('pointerup',function(){if(!drag)return;drag=false;col.style.scrollSnapType='';tpSnap(col);tpSync()})
    col.addEventListener('pointercancel',function(){drag=false;col.style.scrollSnapType=''})
    col.addEventListener('scroll',tpSync,{passive:true})
    col.addEventListener('keydown',function(e){var d=e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0;if(!d)return;e.preventDefault();tpStep(col,d)})
  }
  function tpCommit(){
    if(!tpState)return
    var f=tpState.field,idx=tpState.idx||[0,0]
    f.value=tpState.mode==='hm'?tpPad(idx[0])+':'+tpPad(idx[1]||0):String(idx[0])
    try{f.dispatchEvent(new Event('input',{bubbles:true}));f.dispatchEvent(new Event('change',{bubbles:true}))}catch(_){}
  }
  function tpClose(commit){
    var m=$('tpMask');if(!m)return
    if(commit)tpCommit()
    m.classList.remove('show')
    var f=tpState&&tpState.field;tpState=null
    if(f){try{f.focus({preventScroll:true})}catch(_){}}
  }
  function tpEl(){
    var m=$('tpMask');if(m)return m
    m=document.createElement('div');m.id='tpMask';m.className='tp-mask'
    m.innerHTML='<div class="tp-pop" role="dialog" aria-modal="true" aria-label="选择时间"><div class="tp-head"><span>选择时间</span><b id="tpRead">--:--</b></div><div class="tp-cols"><div class="tp-band"></div><div class="tp-col" tabindex="0" role="listbox" aria-label="时"></div><div class="tp-col" tabindex="0" role="listbox" aria-label="分"></div></div><div class="tp-foot"><button type="button" class="btn btn-secondary" id="tpNow">现在</button><button type="button" class="btn btn-secondary" id="tpCancel">取消</button><button type="button" class="btn btn-primary" id="tpOk">确定</button></div></div>'
    document.body.appendChild(m)
    var cols=m.querySelectorAll('.tp-col');tpBindCol(cols[0]);tpBindCol(cols[1])
    m.addEventListener('pointerdown',function(e){if(e.target===m)tpClose(false)})
    m.addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();tpClose(false)}else if(e.key==='Enter'){e.preventDefault();tpClose(true)}})
    $('tpOk').addEventListener('click',function(){tpClose(true)})
    $('tpCancel').addEventListener('click',function(){tpClose(false)})
    $('tpNow').addEventListener('click',function(){var d=new Date();cols[0].scrollTo({top:d.getHours()*(cols[0].__ih||28),behavior:'smooth'});cols[1].scrollTo({top:d.getMinutes()*(cols[1].__ih||28),behavior:'smooth'});setTimeout(tpSync,160)})
    return m
  }
  function tpColumn(col,n){var html='';for(var k=0;k<n;k++)html+='<div class="tp-item" role="option">'+tpPad(k)+'</div>';col.innerHTML=html;col.__n=n}
  function tpOpen(field){
    var mode=field.getAttribute('data-tp')==='h'?'h':'hm'
    var m=tpEl(),cols=m.querySelectorAll('.tp-col'),pop=m.querySelector('.tp-pop')
    tpColumn(cols[0],24);tpColumn(cols[1],60)
    cols[1].style.display=mode==='hm'?'':'none'
    $('tpNow').style.display=mode==='hm'?'':'none'
    var raw=String(field.value||'').trim(),h=0,mi=0
    if(mode==='hm'){var p=raw.split(':');h=Math.max(0,Math.min(23,parseInt(p[0],10)||0));mi=Math.max(0,Math.min(59,parseInt(p[1],10)||0))}
    else{h=Math.max(0,Math.min(23,parseInt(raw,10)||0))}
    tpState={field:field,mode:mode,idx:[h,mi]}
    m.classList.add('show')
    var ih=parseFloat(getComputedStyle(cols[0].firstChild).height)||28
    cols[0].__ih=ih;cols[1].__ih=ih
    cols[0].scrollTop=h*ih;cols[1].scrollTop=mi*ih
    if(window.matchMedia('(pointer: coarse)').matches){pop.style.left='';pop.style.top=''}
    else{var r=field.getBoundingClientRect(),pw=pop.offsetWidth,ph=pop.offsetHeight;var left=Math.max(8,Math.min(r.left,window.innerWidth-pw-8));var top=r.bottom+6;if(top+ph>window.innerHeight-8)top=Math.max(8,r.top-ph-6);pop.style.left=left+'px';pop.style.top=top+'px'}
    tpSync()
    try{cols[0].focus({preventScroll:true})}catch(_){}
    requestAnimationFrame(function(){if(!tpState||tpState.field!==field)return;cols[0].scrollTop=h*ih;cols[1].scrollTop=mi*ih;tpSync()})
  }
  function tpBindFields(){
    var list=document.querySelectorAll('.tp-field')
    for(var i=0;i<list.length;i++){(function(f){
      f.setAttribute('aria-haspopup','dialog')
      f.addEventListener('mousedown',function(e){e.preventDefault();tpOpen(f)})
      f.addEventListener('touchstart',function(e){e.preventDefault();tpOpen(f)},{passive:false})
      f.addEventListener('click',function(e){e.preventDefault()})
      f.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '||e.key==='ArrowDown'){e.preventDefault();tpOpen(f)}})
    })(list[i])}
  }
  tpBindFields()

  /* ===== 配置导出 / 导入 ===== */
  /* ===== 配置导出：显示实际进度、失败原因与重试入口（不用裸跳转，失败会静默 401） ===== */
  var cfgExportBtn=$('cfgExportBtn')
  if(cfgExportBtn)cfgExportBtn.addEventListener('click',function(){
    if(cfgExportBtn.dataset.busy==='true')return
    cfgExportBtn.dataset.busy='true'
    var msg=$('cfgMsg')
    if(msg){msg.textContent='正在导出配置…';msg.style.color='var(--ink-tertiary)'}
    apiFetch('/api/config/export').then(function(r){
      if(!r.ok)throw new Error('HTTP '+r.status)
      return r.blob()
    }).then(function(blob){
      var url=URL.createObjectURL(blob)
      var a=document.createElement('a')
      a.href=url;a.download='checkin-config.json'
      document.body.appendChild(a);a.click();a.remove()
      setTimeout(function(){URL.revokeObjectURL(url)},5000)
      if(msg){msg.textContent='✅ 配置已导出（密码等敏感字段已脱敏）';msg.style.color='var(--status-ok-ink)'}
    }).catch(function(err){
      if(msg){msg.textContent='❌ 导出失败：'+((err&&err.message)||'未知错误')+'，点「导出当前配置」重试';msg.style.color='var(--status-err-ink)'}
    }).finally(function(){cfgExportBtn.dataset.busy='false'})
  })
  var cfgImportBtn=$('cfgImportBtn'),cfgFileInput=$('cfgFileInput')
  if(cfgImportBtn&&cfgFileInput)cfgImportBtn.addEventListener('click',function(){cfgFileInput.click()})
  if(cfgFileInput)cfgFileInput.addEventListener('change',function(){
    var f=cfgFileInput.files[0];if(!f)return
    var reader=new FileReader()
    reader.onload=function(){
      apiFetch('/api/config/import',{method:'POST',headers:{'Content-Type':'application/json'},body:reader.result}).then(function(r){return r.json()}).then(function(d){
        var msg=$('cfgMsg');if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'操作失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
        if(d.ok)setTimeout(function(){location.reload()},1500)
      }).catch(function(){var msg=$('cfgMsg');if(msg){msg.textContent='❌ 导入失败';msg.style.color='var(--status-err-ink)'}})
    }
    reader.readAsText(f)
  })

  /* ===== 签到日历 ===== */
  var calState={y:0,m:0,sel:null,data:{},expanded:{}}
  function calInit(){var n=new Date();calState.y=n.getFullYear();calState.m=n.getMonth()+1}
  function renderCal(){
    var y=calState.y,m=calState.m
    var t=$('calTitle');if(t)t.textContent=y+' 年 '+m+' 月'
    apiFetch('/api/calendar?month='+y+'-'+String(m).padStart(2,'0')).then(function(r){return r.json()}).then(function(d){
      calState.data=d.days||{}
      var first=new Date(y,m-1,1)
      var startDay=(first.getDay()+6)%7
      var dim=new Date(y,m,0).getDate()
      var cells=''
      for(var i=0;i<startDay;i++)cells+='<div class="cal-cell cal-other"></div>'
      var today=new Date()
      for(var day=1;day<=dim;day++){
        var e=calState.data[String(day)]
        var isToday=today.getFullYear()===y&&today.getMonth()+1===m&&today.getDate()===day
        var cls='cal-cell'+(isToday?' cal-today':'')+(calState.sel===day?' cal-sel':'')
        var body='<div class="cal-day-num">'+day+'</div>'
        if(e&&(e.success||e.fail)){body+='<div class="cal-badges">';if(e.success)body+='<span class="cal-ok">'+e.success+' 成功</span>';if(e.fail)body+='<span class="cal-err">'+e.fail+' 失败</span>';body+='</div>'}
        cells+='<div class="'+cls+'" data-day="'+day+'" tabindex="0" role="button" aria-label="'+y+'年'+m+'月'+day+'日">'+body+'</div>'
      }
      var grid=$('calGrid');if(grid)grid.innerHTML=cells
      showCalDetail(calState.sel)
    }).catch(function(){})
  }
  function showCalDetail(day){
    var box=$('calDetail');if(!box)return
    if(!day){box.innerHTML='';return}
    var e=calState.data[String(day)]
    if(!e||!e.items||!e.items.length){box.innerHTML='<div class="cell-empty" style="padding:14px 0">当天暂无签到记录，点击有记录的日期查看详情</div>';return}
    var total=e.success+e.fail
    // 折叠签到信息（设置页开关）：默认只显示汇总 + 展开按钮，点开再看逐条
    if(collapseDetails&&!calState.expanded[day]){
      box.innerHTML='<div style="display:flex;align-items:center;gap:10px;font-size:var(--text-xs);color:var(--ink-secondary)">'+calState.y+' 年 '+calState.m+' 月 '+day+' 日 · 共 '+total+' 次签到<button type="button" class="btn btn-secondary btn-sm" data-expand-cal="'+day+'">展开详情</button></div>'
      return
    }
    var rows=e.items.map(function(it){
      return '<div class="cal-detail-item"><span class="cell-sub">'+esc(it.time||'')+'</span><span class="cell-main">'+esc(it.course)+'</span><span class="cell-sub">'+esc(typeText(it.type))+'</span>'+(isOk(it.result)?'<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">成功</span></span>':'<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">失败</span></span>')+'</div>'
    }).join('')
    box.innerHTML='<div style="font-size:var(--text-xs);font-weight:600;color:var(--ink-secondary);margin-bottom:6px">'+calState.y+' 年 '+calState.m+' 月 '+day+' 日 · 共 '+(e.success+e.fail)+' 次签到</div>'+rows
  }
  var calDetailEl=$('calDetail')
  if(calDetailEl)calDetailEl.addEventListener('click',function(ev){var b=ev.target.closest('[data-expand-cal]');if(!b)return;var day=Number(b.getAttribute('data-expand-cal'));calState.expanded[day]=true;showCalDetail(day)})
  var calGridEl=$('calGrid')
  if(calGridEl)calGridEl.addEventListener('click',function(ev){var cell=ev.target.closest('.cal-cell[data-day]');if(!cell)return;var day=Number(cell.getAttribute('data-day'));calState.sel=calState.sel===day?null:day;renderCal()})
  if(calGridEl)calGridEl.addEventListener('keydown',function(ev){if(ev.key!=='Enter'&&ev.key!==' ')return;var cell=ev.target.closest('.cal-cell[data-day]');if(!cell)return;ev.preventDefault();cell.click()})
  var calPrev=$('calPrev'),calNext=$('calNext')
  if(calPrev)calPrev.addEventListener('click',function(){calState.m--;if(calState.m<1){calState.m=12;calState.y--}calState.sel=null;calState.expanded={};renderCal()})
  if(calNext)calNext.addEventListener('click',function(){calState.m++;if(calState.m>12){calState.m=1;calState.y++}calState.sel=null;calState.expanded={};renderCal()})
  calInit();renderCal()

  /* ===== 网络与代理 ===== */
  var proxyInput=$('proxyInput'),proxyMsg=$('proxyMsg')
  if(proxyInput)apiFetch('/api/proxy').then(function(r){return r.json()}).then(function(d){proxyInput.value=d.proxy||''}).catch(function(){})
  var proxySaveBtn=$('proxySaveBtn')
  if(proxySaveBtn)proxySaveBtn.addEventListener('click',function(){
    proxySaveBtn.disabled=true;proxyMsg.textContent='保存中…';proxyMsg.style.color='var(--ink-tertiary)'
    apiFetch('/api/proxy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({proxy:proxyInput.value.trim()})}).then(function(r){return r.json()}).then(function(d){
      proxyMsg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'保存失败');proxyMsg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)';proxySaveBtn.disabled=false
    }).catch(function(){proxyMsg.textContent='❌ 保存失败';proxyMsg.style.color='var(--status-err-ink)';proxySaveBtn.disabled=false})
  })
  var proxyTestBtn=$('proxyTestBtn')
  if(proxyTestBtn)proxyTestBtn.addEventListener('click',function(){
    proxyTestBtn.disabled=true;proxyMsg.textContent='测试中…';proxyMsg.style.color='var(--ink-tertiary)'
    apiFetch('/api/proxy/test',{method:'POST',timeout:30000,headers:{'Content-Type':'application/json'},body:JSON.stringify({proxy:proxyInput.value.trim()})}).then(function(r){return r.json()}).then(function(d){
      proxyMsg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'测试失败');proxyMsg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)';proxyTestBtn.disabled=false
    }).catch(function(){proxyMsg.textContent='❌ 测试失败';proxyMsg.style.color='var(--status-err-ink)';proxyTestBtn.disabled=false})
  })
  var diagBtn=$('diagBtn'),diagResult=$('diagResult')
  if(diagBtn)diagBtn.addEventListener('click',function(){
    diagBtn.disabled=true;diagBtn.textContent='诊断中…'
    diagResult.hidden=false
    diagResult.innerHTML='<div class="cell-empty" style="padding:20px 0">正在逐项检测，约需 5~15 秒…</div>'
    apiFetch('/api/diag',{timeout:60000}).then(function(r){return r.json()}).then(function(d){
      var head=''
      if(d.cookie===false)head='<div class="diag-item"><span class="diag-name">提示</span><span class="diag-detail">未配置账号或 Cookie 为空，课程 / 签到接口检测结果仅供参考</span></div>'
      if(d.proxy)head+='<div class="diag-item"><span class="diag-name">当前代理</span><span class="diag-detail cell-mono">'+esc(d.proxy)+'</span></div>'
      var rows=(d.results||[]).map(function(r){
        return '<div class="diag-item"><span class="diag-name">'+esc(r.name)+'</span>'+(r.ok?'<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">正常</span></span>':'<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">异常</span></span>')+'<span class="diag-ms">'+(r.ms>0?r.ms+'ms':'')+'</span><span class="diag-detail">'+esc(r.detail)+'</span></div>'
      }).join('')
      diagResult.innerHTML=head+rows
      diagBtn.disabled=false;diagBtn.innerHTML='一键网络诊断'
    }).catch(function(){diagResult.innerHTML='<div class="cell-empty" style="padding:20px 0">诊断失败，请稍后重试</div>';diagBtn.disabled=false;diagBtn.innerHTML='一键网络诊断'})
  })

  /* ===== 常用位置（Misaka 对齐） ===== */
  var locListEl=$('locList'),locMsgEl=$('locMsg')
  function locMsg(text,ok){if(!locMsgEl)return;locMsgEl.textContent=text;locMsgEl.style.color=ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
  function renderLocList(list){
    if(!locListEl)return
    if(!list.length){locListEl.innerHTML='<div class="cell-empty" style="padding:12px 0">暂无常用位置，在下方添加（最多 50 条）</div>';return}
    locListEl.innerHTML=list.map(function(l){
      return '<div class="acct-row"><div class="acct-info"><div class="acct-name">'+esc(l.name)+'</div><div class="acct-sub">'+esc(l.lat)+', '+esc(l.lon)+(l.address?' · '+esc(l.address):'')+'</div></div><button type="button" class="btn btn-secondary btn-sm btn-danger-hover" data-loc-del="'+esc(l.id)+'">删除</button></div>'
    }).join('')
  }
  function loadLocList(){
    apiFetch('/api/locations').then(function(r){return r.json()}).then(function(d){
      if(d&&d.ok)renderLocList(d.locations||[])
      else if(locListEl)locListEl.innerHTML='<div class="cell-empty" style="padding:12px 0">常用位置加载失败：'+esc((d&&d.message)||'未知错误')+'</div>'
    }).catch(function(){if(locListEl)locListEl.innerHTML='<div class="cell-empty" style="padding:12px 0">常用位置加载失败，请检查服务是否正常</div>'})
  }
  if(locListEl)locListEl.addEventListener('click',function(e){
    var b=e.target.closest('[data-loc-del]');if(!b)return
    var id=b.getAttribute('data-loc-del')
    b.disabled=true
    apiFetch('/api/locations?id='+encodeURIComponent(id),{method:'DELETE'}).then(function(r){return r.json()}).then(function(d){
      locMsg((d.ok?'✅ ':'❌ ')+(d.message||''),!!d.ok)
      if(d.ok)loadLocList();else b.disabled=false
    }).catch(function(){locMsg('❌ 删除失败',false);b.disabled=false})
  })
  var locAddBtn=$('locAddBtn')
  if(locAddBtn)locAddBtn.addEventListener('click',function(){
    var name=$('locName').value.trim(),lat=Number($('locLat').value),lon=Number($('locLon').value),addr=$('locAddress').value.trim()
    if(!name){locMsg('❌ 请填写位置名称',false);return}
    locAddBtn.disabled=true;locMsg('保存中…',true)
    apiFetch('/api/locations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name,lat:lat,lon:lon,address:addr})}).then(function(r){return r.json()}).then(function(d){
      locAddBtn.disabled=false
      locMsg((d.ok?'✅ ':'❌ ')+(d.message||'保存失败'),!!d.ok)
      if(d.ok){$('locName').value='';$('locLat').value='';$('locLon').value='';$('locAddress').value='';loadLocList()}
    }).catch(function(){locAddBtn.disabled=false;locMsg('❌ 保存失败',false)})
  })
  // 地图选点（Leaflet + OpenStreetMap，免 Key）：按需懒加载；无网 / CDN 不可达时明确提示，
  // 不阻塞手动输入经纬度。CSP 已放行 unpkg.com（见 dingtalk-server.ts 控制台页 CSP）。
  var locMapLoaded=false,locMapLoading=false,locMap=null,locMarker=null
  function loadLeaflet(cb){
    if(window.L){cb(null);return}
    if(locMapLoading)return
    locMapLoading=true
    var link=document.createElement('link')
    link.rel='stylesheet';link.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
    document.head.appendChild(link)
    var sc=document.createElement('script')
    sc.src='https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
    sc.onload=function(){locMapLoading=false;cb(window.L?null:new Error('Leaflet 未加载'))}
    sc.onerror=function(){locMapLoading=false;cb(new Error('地图库加载失败（可能无网络），请手动输入经纬度'))}
    document.head.appendChild(sc)
  }
  var locMapBtn=$('locMapBtn'),locMapWrap=$('locMapWrap'),locMapMsgEl=$('locMapMsg')
  function locMapMsg(text,ok){if(!locMapMsgEl)return;locMapMsgEl.textContent=text;locMapMsgEl.style.color=ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
  if(locMapBtn)locMapBtn.addEventListener('click',function(){
    if(!locMapWrap)return
    var open=locMapWrap.hidden
    locMapWrap.hidden=!open
    locMapBtn.textContent=open?'收起地图':'🗺 地图选点'
    if(!open||locMapLoaded)return
    locMapMsg('正在加载地图…',true)
    loadLeaflet(function(err){
      if(err){locMapMsg('❌ '+err.message,false);return}
      try{
        locMap=L.map('locMap').setView([30.0,120.0],12)
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(locMap)
        locMap.on('click',function(ev){
          var lat=ev.latlng.lat,lon=ev.latlng.lng
          if(locMarker)locMarker.setLatLng(ev.latlng);else locMarker=L.marker(ev.latlng).addTo(locMap)
          $('locLat').value=lat.toFixed(6);$('locLon').value=lon.toFixed(6)
          locMapMsg('✅ 已取点 '+lat.toFixed(6)+','+lon.toFixed(6)+'，填入上方表单后点「添加常用位置」',true)
        })
        locMapLoaded=true
        locMapMsg('地图已加载：点地图取经纬度',true)
        setTimeout(function(){if(locMap)locMap.invalidateSize()},100)
      }catch(e){locMapMsg('❌ 地图初始化失败：'+(e&&e.message||'未知错误')+'，请手动输入经纬度',false)}
    })
  })
  loadLocList()

  /* ===== 测试通知 / 开机自启 ===== */
  var notifyTestBtn=$('notifyTestBtn')
  if(notifyTestBtn)notifyTestBtn.addEventListener('click',function(){
    // 不禁用就会连点重复发信（实测连点 3 次发出 3 次 POST，钉钉/PushPlus/邮件都会收到多条）
    if(notifyTestBtn.disabled)return
    var msg=$('settingsMsg');msg.textContent='正在发送…';msg.style.color='var(--ink-tertiary)'
    notifyTestBtn.disabled=true;notifyTestBtn.setAttribute('aria-busy','true')
    apiFetch('/api/notify/test',{method:'POST',timeout:60000}).then(function(r){return r.json()}).then(function(d){
      msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'发送失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
    }).catch(function(e){msg.textContent='❌ 发送失败：'+((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'})
    .finally(function(){notifyTestBtn.disabled=false;notifyTestBtn.removeAttribute('aria-busy')})
  })
  var alBtn=$('setAutoLaunch')
  if(alBtn&&!window.appCtl){
    // 浏览器/PWA 形态没有开机自启能力：明确禁用并说明原因，不能留一个静默失效的开关
    alBtn.disabled=true
    alBtn.setAttribute('aria-disabled','true')
    alBtn.title='仅桌面安装版可设置开机自启'
    var alHelp=alBtn.parentElement?alBtn.parentElement.querySelector('.form-help'):null
    if(alHelp)alHelp.textContent='当前为浏览器/PWA 形态，无此能力；安装桌面版后可设置'
  }else if(alBtn&&window.appCtl){
    window.appCtl.getAutoLaunch().then(function(v){alBtn.classList.toggle('on',!!v);alBtn.setAttribute('aria-checked',String(!!v))}).catch(function(){})
    alBtn.addEventListener('click',function(){
      var next=!alBtn.classList.contains('on')
      alBtn.classList.toggle('on',next);alBtn.setAttribute('aria-checked',String(next))
      window.appCtl.setAutoLaunch(next).then(function(r){
        if(!r||!r.ok){alBtn.classList.toggle('on',!next);var msg=$('settingsMsg');msg.textContent='❌ '+((r&&r.message)||'设置失败，请安装版重试');msg.style.color='var(--status-err-ink)'}
      }).catch(function(){alBtn.classList.toggle('on',!next)})
    })
  }

  /* ===== 重新拉取课程列表 ===== */
  var refreshCoursesBtn=$('refreshCoursesBtn')
  if(refreshCoursesBtn)refreshCoursesBtn.addEventListener('click',function(){
    var msg=$('watchMsg')
    refreshCoursesBtn.disabled=true
    var lbl=refreshCoursesBtn.innerHTML
    refreshCoursesBtn.textContent='正在拉取…'
    apiFetch('/api/courses/refresh',{method:'POST',timeout:60000}).then(function(r){return r.json()}).then(function(d){
      msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'刷新失败');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'
      refreshCoursesBtn.disabled=false;refreshCoursesBtn.innerHTML=lbl
      if(d.ok)setTimeout(function(){location.reload()},1500)
    }).catch(function(){msg.textContent='❌ 刷新失败';msg.style.color='var(--status-err-ink)';refreshCoursesBtn.disabled=false;refreshCoursesBtn.innerHTML=lbl})
  })

  /* ===== 填写课表（模块 4） ===== */
  var ttState={table:null,savedTable:null,savedComplete:false,slots:[],weekdays:[],courses:[],suggested:{}}
  function ttEsc(s){return esc(String(s==null?'':s))}
  function ttRender(){
    var body=$('ttBody');if(!body)return
    var slots=ttState.slots||[],days=ttState.weekdays||[]
    if(!slots.length||!days.length){body.innerHTML='<tr><td colspan="6" class="cell-empty">课表数据加载失败</td></tr>';return}
    var opts='<option value="">— 请选择课程 —</option>'+ttState.courses.map(function(c){return '<option value="'+ttEsc(c.courseId)+'">'+ttEsc(c.courseName)+'</option>'}).join('')
    var html='',lastHalf=''
    slots.forEach(function(s){
      if(s.half!==lastHalf){lastHalf=s.half;html+='<tr class="tt-half"><td colspan="6">'+(s.half==='morning'?'上午 07:30–12:30':'下午 14:00–21:00')+'</td></tr>'}
      html+='<tr><td class="tt-slot"><b>'+ttEsc(s.label)+'</b><span>'+ttEsc(s.startText)+'–'+ttEsc(s.endText)+'</span></td>'
      days.forEach(function(d){
        var cur=(ttState.table&&ttState.table[String(d.value)])?ttState.table[String(d.value)][s.index]:''
        var sug=ttState.suggested[String(d.value)+'-'+s.index]
        var cls='tt-cell '+(cur?'tt-filled':'tt-empty')+(sug&&String(sug)===String(cur)?' tt-suggested':'')
        var missing=cur&&!ttState.courses.some(function(c){return String(c.courseId)===String(cur)})
        html+='<td><select class="'+cls+'" data-dow="'+d.value+'" data-slot="'+s.index+'">'+opts+(missing?'<option value="'+ttEsc(cur)+'">'+ttEsc(cur)+'（课程已不在列表中）</option>':'')+'</select></td>'
      })
      html+='</tr>'
    })
    body.innerHTML=html
    body.querySelectorAll('select.tt-cell').forEach(function(sel){
      var d=sel.getAttribute('data-dow'),i=Number(sel.getAttribute('data-slot'))
      var v=(ttState.table&&ttState.table[d])?ttState.table[d][i]:''
      if(v)sel.value=v
    })
    ttUpdateCount()
  }
  function ttCollect(){
    var table={}
    var body=$('ttBody');if(!body)return table
    body.querySelectorAll('select.tt-cell').forEach(function(sel){
      var d=sel.getAttribute('data-dow'),i=Number(sel.getAttribute('data-slot'))
      if(!table[d])table[d]=[]
      table[d][i]=sel.value||null
    })
    return table
  }
  function ttUpdateCount(){
    var body=$('ttBody');if(!body)return
    var all=body.querySelectorAll('select.tt-cell'),filled=0
    all.forEach(function(s){if(s.value)filled++})
    var el=$('ttCount');if(el)el.innerHTML='已填 <b style="color:var(--brand-600)">'+filled+'</b> / '+all.length+' 格'
    var badge=$('ttCompleteBadge'),bar=$('ttProgressBar'),wrap=$('ttProgressWrap')
    var pct=all.length?Math.round(filled/all.length*100):0
    if(bar)bar.style.width=pct+'%'
    if(wrap)wrap.setAttribute('aria-valuenow',String(pct))
    if(wrap)wrap.className='tt-progress '+(filled===all.length&&all.length?'is-ok':pct>0?'is-warn':'')
    var draft=ttCollect(),dirty=ttState.weekdays.some(function(d){return ttState.slots.some(function(s){
      var day=String(d.value),saved=ttState.savedTable&&ttState.savedTable[day]
      return String((draft[day]||[])[s.index]||'')!==String((saved||[])[s.index]||'')
    })})
    var missingSaved=ttState.weekdays.some(function(d){return (ttState.savedTable&&ttState.savedTable[String(d.value)]||[]).some(function(id){return id&&!ttState.courses.some(function(c){return String(c.courseId)===String(id)})})})
    var mode=missingSaved?'已保存课表含失效课程，该时段兜底轮询':ttState.savedComplete?'当前按已保存课表扫描':'当前在扫描时段内兜底轮询'
    if(badge)badge.textContent=all.length?(filled===0?'课表未导入：还没有填写任何课程':filled+'/'+all.length+' 已填'+(dirty?' · 未保存 · ':' · ')+mode):'正在读取课表…'
    var warn=$('ttWarn'),ok=$('ttOk')
    if(warn){warn.style.display=(all.length&&(filled<all.length||dirty||missingSaved))?'':'none';warn.textContent=missingSaved?'已保存课表含失效课程，请重新选择并保存；'+mode+'。':dirty?'课表修改尚未保存；'+mode+'。请填满全部格子后保存。':('课表尚未填满；'+mode+'。请填满全部格子后保存。')}
    if(ok){ok.style.display=(all.length>0&&filled===all.length&&!dirty&&ttState.savedComplete&&!missingSaved)?'':'none';ok.textContent='课表已保存，扫描将按已保存的课表进行。'}
  }
  var ttLoadCache=null
  function ttLoad(force){
    if(ttLoadCache&&!force)return ttLoadCache
    ttLoadCache=apiFetch('/api/timetable').then(function(r){return r.json()}).then(function(d){
      if(!d.ok)throw new Error(d.message||'加载失败')
      ttLoadFailed=false
      ttState.table=d.table||{};ttState.savedTable=d.table||{};ttState.savedComplete=!!(d.status&&d.status.complete);ttState.slots=d.slots||[];ttState.weekdays=d.weekdays||[];ttState.courses=d.courses||[]
      ttState.suggested={}
      ttRender()
      return d
    }).catch(function(e){
      ttLoadFailed=true
      var msg=$('ttMsg')
      // 加载失败保留用户已输入的内容：已有格子不动，只提示错误与重试
      if(msg){msg.textContent='❌ 课表加载失败：'+((e&&e.message)||'未知错误')+'（已输入的内容已保留）';msg.style.color='var(--status-err-ink)'}
      var b=$('ttBody')
      if(b&&!b.querySelector('select.tt-cell')){
        b.innerHTML='<tr><td colspan="6" class="cell-empty">课表加载失败：'+ttEsc((e&&e.message)||'未知错误')+' <button type="button" class="btn btn-secondary btn-sm" data-tt-retry>重试</button></td></tr>'
      }
      throw e
    })
    return ttLoadCache
  }
  var ttBodyEl=$('ttBody')
  if(ttBodyEl){
    ttBodyEl.addEventListener('click',function(e){
      var rb=e.target.closest('[data-tt-retry]');if(!rb)return
      ttLoadCache=null;ttLoad(true)
    })
    ttBodyEl.addEventListener('change',function(e){
      var sel=e.target.closest('select.tt-cell');if(!sel)return
      delete ttState.suggested[String(sel.getAttribute('data-dow'))+'-'+sel.getAttribute('data-slot')]
      sel.className='tt-cell '+(sel.value?'tt-filled':'tt-empty')
      ttUpdateCount()
    })
    ttLoad()
  }
  var ttAutoBtn=$('ttAutoBtn')
  if(ttAutoBtn)ttAutoBtn.addEventListener('click',function(){
    var msg=$('ttMsg')
    ttAutoBtn.disabled=true
    apiFetch('/api/timetable/suggest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:ttCollect()})}).then(function(r){return r.json()}).then(function(d){
      ttAutoBtn.disabled=false
      if(!d.ok){if(msg){msg.textContent='❌ '+(d.message||'生成失败');msg.style.color='var(--status-err-ink)'}return}
      // 请求期间用户可能继续编辑；只向此刻仍为空的格子写入建议。
      ttState.table=ttCollect()
      var det=[]
      ;(d.details||[]).forEach(function(x){
        var day=String(x.weekday),slot=Number(x.slot),id=String(x.courseId||'')
        if(!ttState.table[day]||slot<0||slot>=ttState.slots.length||ttState.table[day][slot]||!ttState.courses.some(function(c){return String(c.courseId)===id}))return
        ttState.table[day][slot]=id;ttState.suggested[day+'-'+slot]=id;det.push(x)
      })
      ttRender()
      if(msg){
        msg.style.color='var(--status-ok-ink)'
        msg.textContent=det.length?('✅ 已按最近签到时间填了 '+det.length+' 格，新增格带金色描边，请核对并补全剩余空格后保存。'):'ℹ 没有可用的签到记录来推断课表（或对应格子已被占用）。请手动选择课程并填完所有格子。'
      }
    }).catch(function(){ttAutoBtn.disabled=false;if(msg){msg.textContent='❌ 生成失败';msg.style.color='var(--status-err-ink)'}})
  })
  var ttSaveBtn=$('ttSaveBtn')
  if(ttSaveBtn)ttSaveBtn.addEventListener('click',function(){
    var msg=$('ttMsg')
    var table=ttCollect()
    var all=0,filled=0
    Object.keys(table).forEach(function(k){table[k].forEach(function(v){all++;if(v)filled++})})
    function doSave(){
      ttSaveBtn.disabled=true;ttSaveBtn.textContent='保存中…'
      apiFetch('/api/timetable/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:table})}).then(function(r){return r.json()}).then(function(d){
        ttSaveBtn.disabled=false;ttSaveBtn.textContent='保存课表'
        if(msg){msg.textContent=(d.ok?'✅ ':'❌ ')+(d.message||'');msg.style.color=d.ok?'var(--status-ok-ink)':'var(--status-err-ink)'}
        if(d.ok){ttState.table=table;ttState.suggested={};ttLoadCache=null;ttLoad(true)}
      }).catch(function(e){ttSaveBtn.disabled=false;ttSaveBtn.textContent='保存课表';if(msg){msg.textContent='❌ 保存失败：' + ((e&&e.message)||'未知错误');msg.style.color='var(--status-err-ink)'}})
    }
    if(filled<all){if(msg){msg.textContent='❌ 还有 '+(all-filled)+' 个时段未选择课程，请填满后保存。';msg.style.color='var(--status-err-ink)'}return}
    // 保存前预览变更与冲突，用户确认后才保存（导入约定：预览 → 确认 → 落盘）；
    // 失败不刷新页面，已输入的内容原样保留。
    var changes=[]
    var conflicts=[]
    var saved=ttState.savedTable||{}
    var weekdayName=function(d){var w=(ttState.weekdays||[]).filter(function(x){return String(x.value)===String(d)})[0];return w?w.name:('周'+d)}
    var courseNameOf=function(id){var c=(ttState.courses||[]).filter(function(x){return String(x.courseId)===String(id)})[0];return c?c.courseName:String(id)}
    Object.keys(table).forEach(function(d){
      (table[d]||[]).forEach(function(v,i){
        var prev=(saved[d]||[])[i]||null
        var slot=(ttState.slots||[])[i]
        var label=slot?slot.label:('第'+(i+1)+'节')
        if(String(v||'')!==String(prev||'')){
          changes.push(weekdayName(d)+' '+label+'：'+(prev?courseNameOf(prev):'（空）')+' → '+(v?courseNameOf(v):'（空）'))
        }
        if(v&&!(ttState.courses||[]).some(function(c){return String(c.courseId)===String(v)})){
          conflicts.push(weekdayName(d)+' '+label+' 的课程已不在课程列表中')
        }
      })
    })
    if(!changes.length&&!conflicts.length){if(msg){msg.textContent='课表没有改动，无需保存。';msg.style.color='var(--ink-tertiary)'}return}
    if(conflicts.length){if(msg){msg.textContent='❌ 课表有 '+conflicts.length+' 处冲突：'+conflicts.slice(0,3).join('；')+'。请重新选择这些格子的课程后再保存。';msg.style.color='var(--status-err-ink)'}return}
    var previewText='将保存以下改动（共 '+changes.length+' 处）：\\n'+changes.slice(0,8).join('\\n')+(changes.length>8?'\\n…等 '+(changes.length-8)+' 处':'')
    askConfirm({title:'确认保存课表',text:previewText,okText:'确认保存'}).then(function(yes){if(yes)doSave()})
  })
  var ttClearBtn=$('ttClearBtn')
  if(ttClearBtn)ttClearBtn.addEventListener('click',function(){
    var body=$('ttBody');if(!body)return
    body.querySelectorAll('select.tt-cell').forEach(function(s){s.value='';s.className='tt-cell tt-empty'})
    ttState.suggested={}
    ttUpdateCount()
    var msg=$('ttMsg');if(msg){msg.textContent='已清空，请重新选择课程后点「保存课表」（必须全部填完）';msg.style.color='var(--status-err-ink)'}
  })

  /* ===== 课表页：课程网格 ===== */
  function loadSchedule(){
    var grid=$('scheduleGrid');if(!grid)return
    grid.innerHTML='<div class="grid-empty">加载中...</div>'
    Promise.all([apiFetch('/api/schedule').then(function(r){return r.json()}),apiFetch('/api/course-notes').then(function(r){return r.json()}).catch(function(){return{notes:{}}})]).then(function(results){
      var d=results[0],notesData=results[1]
      if(!d.ok||!d.schedule){grid.innerHTML='<div class="grid-empty">加载失败</div>';return}
      var list=d.schedule,notes=notesData.notes||{}
      var total2=list.length,watching=list.filter(function(c){return c.watching&&!c.isRetired}).length,retired=list.filter(function(c){return c.isRetired}).length
      var succ=list.reduce(function(a,c){return a+(c.success||0)},0),fail=list.reduce(function(a,c){return a+(c.fail||0)},0)
      var el
      el=$('schTotal');if(el)el.textContent=total2
      el=$('schWatching');if(el)el.textContent=watching
      el=$('schRetired');if(el)el.textContent=retired
      el=$('schSuccess');if(el)el.textContent=succ
      el=$('schFail');if(el)el.textContent=fail
      if(total2===0){grid.innerHTML='<div class="grid-empty">暂无课程，请先在设置页登录账号</div>';return}
      grid.innerHTML=list.map(function(c){
        var badge=c.isRetired?'<span class="course-card-badge badge-retired">已结课</span>':(c.watching?'<span class="course-card-badge badge-on">监听中</span>':'<span class="course-card-badge badge-off">已停用</span>')
        var cls='course-card'+(c.watching&&!c.isRetired?' watching':'')+(c.isRetired?' retired':'')
        var note=notes[c.courseId]?'<div class="course-note" title="点击编辑备注">📝 '+esc(notes[c.courseId])+'</div>':''
        return '<div class="'+cls+'" data-cid="'+esc(c.courseId)+'" data-cname="'+esc(c.courseName)+'">'+badge+'<div class="course-card-name">'+courseDot(c.courseName)+esc(c.courseName)+'</div><div class="course-card-teacher">'+esc(c.teacherName||'未知老师')+'</div>'+note+'<div class="course-card-stats"><span class="course-card-stat-ok">成功 '+(c.success||0)+'</span><span class="course-card-stat-fail">失败 '+(c.fail||0)+'</span><button class="btn btn-secondary btn-sm detail-btn" data-cid="'+esc(c.courseId)+'" data-cname="'+esc(c.courseName)+'" style="margin-left:auto">详情</button></div></div>'
      }).join('')
      grid.querySelectorAll('.course-note').forEach(function(el2){
        el2.addEventListener('click',function(e){
          e.stopPropagation()
          var card=el2.closest('.course-card'),cid=card.dataset.cid,cname=card.dataset.cname,cur=notes[cid]||''
          askDialog({title:cname+' 的备注',input:true,value:cur,placeholder:'例如：周三第 3 节，教学楼 B203',okText:'保存'}).then(function(val){
            if(val===null)return
            var text=String(val).trim()
            if(text.length>200){toast('❌ 备注最长 200 字（当前 '+text.length+' 字）','err');return}
            var payload={};payload[cid]=text
            // 旧写法只看请求是否发出去，不看 d.ok：服务端拒绝时界面毫无提示
            apiFetch('/api/course-notes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(function(r){return r.json()}).then(function(d){
              if(d.ok){courseNotesCache=null;courseNotesLoading=null;loadSchedule()}else{toast('❌ '+(d.message||'备注保存失败'),'err')}
            }).catch(function(){toast('❌ 备注保存失败','err')})
          })
        })
      })
      grid.querySelectorAll('.detail-btn').forEach(function(btn){btn.addEventListener('click',function(e){e.stopPropagation();showCourseDetail(btn.dataset.cname)})})
      grid.querySelectorAll('.course-card').forEach(function(card){
        card.style.cursor='pointer'
        card.setAttribute('tabindex','0')
        card.setAttribute('role','button')
        card.setAttribute('aria-label',card.dataset.cname+'（回车切换监听，详情按钮查看记录）')
        card.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();card.click()}})
        card.addEventListener('click',function(){
          var cid=card.dataset.cid;if(!cid)return
          var list2=[],allOn=true
          grid.querySelectorAll('.course-card').forEach(function(c2){
            var id2=c2.dataset.cid,on2=c2.classList.contains('watching')&&!c2.classList.contains('retired')
            if(id2===cid)on2=!on2
            if(on2)list2.push(id2);else allOn=false
          })
          if(!allOn&&list2.length===0){toast('至少要保留一门监听的课程','err');return}
          apiFetch('/api/watch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({watchCourses:allOn?[]:list2})}).then(function(r){return r.json()}).then(function(dd){
            toast((dd.ok?'✅ ':'❌ ')+(dd.message||'保存失败'),dd.ok?'ok':'err')
            if(dd.ok)loadSchedule()
          }).catch(function(){toast('❌ 保存失败，请检查网络','err')})
        })
      })
    }).catch(function(){grid.innerHTML='<div class="grid-empty">加载失败，请检查服务状态</div>'})
  }

  /* ===== 课程签到详情弹窗：时间 / 地点·备注 / 提醒 + 记录（与课表页、今天页同一份数据） ===== */
  function showCourseDetail(courseName){
    var modal=$('courseDetailModal');if(!modal)return
    modal.classList.add('show')
    $('detailTitle').textContent=courseName+' - 签到记录'
    $('detailBody').innerHTML='<div style="text-align:center;padding:30px;color:var(--ink-tertiary)">加载中...</div>'
    var cid=courseIdByName(courseName)
    function infoHtml(){
      var parts=[]
      var times=[]
      Object.keys(((ttState&&ttState.table)||{})).forEach(function(d){
        var wname='周'+d
        ;(ttState.weekdays||[]).forEach(function(w){if(String(w.value)===String(d))wname=w.name})
        ;(((ttState&&ttState.table)||{})[d]||[]).forEach(function(v,i){
          if(String(v||'')===String(cid)){
            var sl=(ttState.slots||[])[i]
            times.push(wname+' '+((sl&&sl.label)||('第'+(i+1)+'节'))+' '+((sl&&sl.startText)||'')+'–'+((sl&&sl.endText)||''))
          }
        })
      })
      parts.push('<div><b>时间：</b>'+(times.length?esc(times.join('、')):'课表里没有这门课（可能未填课表）')+'</div>')
      var note=(courseNotesCache||{})[cid]||''
      parts.push('<div><b>地点 / 备注：</b>'+(note?esc(note):'未填写（在课表页点课程卡片的备注可添加）')+'</div>')
      var s=lastServiceStatus||{}
      var watching=isCourseWatching(cid,s)
      var win=((s.signinWindows||{})[cid]||{}).text||''
      parts.push('<div><b>提醒：</b>'+(watching?'监听中'+(win?' · 常在 '+esc(win)+' 有签到':'' ):'未监听，不会提醒')+'</div>')
      return '<div style="font-size:var(--text-sm);line-height:1.9;margin-bottom:12px;padding:10px 12px;background:var(--bg-surface-sub);border:1px solid var(--line-dim);border-radius:var(--r-sm)">'+parts.join('')+'</div>'
    }
    Promise.all([ttLoad().catch(function(){return null}),getCourseNotesData().catch(function(){return{}})]).then(function(){
      var head=infoHtml()
      apiFetch('/api/course-detail?course='+encodeURIComponent(courseName)).then(function(r){return r.json()}).then(function(d){
        if(!d.ok||!d.records||d.records.length===0){$('detailBody').innerHTML=head+'<div style="text-align:center;padding:30px;color:var(--ink-tertiary)">暂无签到记录</div>';return}
        var rows=d.records.map(function(r){
          var ok2=isOk(r.result||'')
          return '<tr><td class="cell-mono" data-label="时间">'+esc(r.time||'')+'</td><td data-label="类型">'+esc(r.type||'普通')+'</td><td data-label="账号">'+esc(r.account||'')+'</td><td data-label="结果">'+(ok2?'<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">'+esc(r.result||'')+'</span></span>':'<span class="status-pill is-idle"><span class="pill-dot"></span><span class="pill-text">'+esc(r.result||'')+'</span></span>')+'</td><td data-label="核对">'+verifyPill()+'</td></tr>'
        }).join('')
        $('detailBody').innerHTML=head+'<div style="margin-bottom:10px;font-size:var(--text-xs);color:var(--ink-tertiary)">共 '+d.total+' 条记录（最近100条）</div><table class="data-table"><thead><tr><th>时间</th><th>类型</th><th>账号</th><th>结果</th><th>核对</th></tr></thead><tbody>'+rows+'</tbody></table>'
      }).catch(function(){$('detailBody').innerHTML=head+'<div style="text-align:center;padding:30px;color:var(--ink-tertiary)">加载失败</div>'})
    })
  }

  /* ===== 日志（模块 6） ===== */
  var logAutoScroll=true,logLines=[]
  function logLevelOf(line){
    if(/\\[ERROR\\]/.test(line))return 'error'
    if(/\\[WARN\\]/.test(line))return 'warn'
    if(/\\[DEBUG\\]/.test(line))return 'debug'
    return 'info'
  }
  var logLevel='all'
  function renderLogLines(){
    var box=$('logBox');if(!box)return
    var filtered=logLines.filter(function(line){return logLevel==='all'?true:logLevelOf(line)===logLevel})
    if(!filtered.length){box.innerHTML='<div class="log-empty">'+(logLines.length?'当前级别没有日志':'暂无日志')+'</div>';return}
    box.innerHTML=filtered.map(function(line){
      var lv=logLevelOf(line)
      // 按第一个 [LEVEL] 标记切分：前为时间戳、中为级别、后为正文
      var open=line.indexOf('[')
      var close=open>=0?line.indexOf(']',open):-1
      var ts=(open>0?line.slice(0,open):'').trim()
      var lvl=(open>=0&&close>open)?line.slice(open,close+1):'['+lv.toUpperCase()+']'
      var msg=(close>=0?line.slice(close+1):line).trim()
      return '<div class="log-line level-'+lv+'"><span class="log-ts">'+esc(ts)+'</span><span class="log-lvl">'+esc(lvl)+'</span><span class="log-msg">'+esc(msg)+'</span></div>'
    }).join('')
    if(logAutoScroll)box.scrollTop=box.scrollHeight
  }
  function loadLogs(){
    var box=$('logBox');if(!box)return
    apiFetch('/api/logs?lines=200').then(function(r){return r.json()}).then(function(d){
      if(!d.ok||!d.lines){logLines=[];box.innerHTML='<div class="log-empty">'+esc(d.message||'暂无日志')+'</div>';return}
      var lf=$('logFile');if(lf)lf.textContent=(d.file||'')+' · 最近 '+d.lines.length+' 行'
      logLines=d.lines||[]
      renderLogLines()
    }).catch(function(){box.innerHTML='<div class="log-empty">日志读取失败</div>'})
  }
  var logBoxEl=$('logBox')
  if(logBoxEl)logBoxEl.addEventListener('scroll',function(){
    var atBottom=logBoxEl.scrollHeight-logBoxEl.scrollTop-logBoxEl.clientHeight<40
    logAutoScroll=atBottom
    var pin=$('logPinBtn');if(pin)pin.classList.toggle('show',!atBottom)
  })
  var logPinBtn=$('logPinBtn')
  if(logPinBtn)logPinBtn.addEventListener('click',function(){logAutoScroll=true;if(logBoxEl)logBoxEl.scrollTop=logBoxEl.scrollHeight;logPinBtn.classList.remove('show')})
  document.querySelectorAll('.log-lvl-btn').forEach(function(btn){
    btn.addEventListener('click',function(){
      document.querySelectorAll('.log-lvl-btn').forEach(function(b){b.classList.remove('active')})
      btn.classList.add('active')
      logLevel=btn.getAttribute('data-level')||'all'
      renderLogLines()
    })
  })
  var logRefreshBtn=$('logRefreshBtn')
  if(logRefreshBtn)logRefreshBtn.addEventListener('click',loadLogs)
  loadLogs()

  /* ===== 二维码弹窗 ===== */
  function openQrModal(){if(dragMask)dragMask.classList.remove('show');if(qrModal)showMask(qrModal);if(qrStatus){qrStatus.textContent='';qrStatus.className='qr-status'}loadSharePanel()}
  function closeQrModal(){if(qrModal)hideMask(qrModal)}
  var btnQrModal=$('btnQrModal')
  if(btnQrModal)btnQrModal.addEventListener('click',openQrModal)
  var fabQr=$('fabQr')
  if(fabQr)fabQr.addEventListener('click',openQrModal)
  var chipQrBtn=$('chipQr')
  if(chipQrBtn)chipQrBtn.addEventListener('click',openQrModal)
  var qrCopyBtn=$('qrCopyBtn')
  if(qrCopyBtn)qrCopyBtn.addEventListener('click',function(){
    var el=$('qrMobileUrl'),label=$('qrCopyLabel'),txt=el?el.textContent:''
    function done(ok){if(label){label.textContent=ok?'已复制':'复制失败';setTimeout(function(){label.textContent='复制'},1800)}}
    if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){done(true)},function(){done(false)})}
    else{try{var ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);done(true)}catch(e){done(false)}}
  })
  var qrModalClose=$('qrModalClose')
  if(qrModalClose)qrModalClose.addEventListener('click',closeQrModal)
  if(qrModal)qrModal.addEventListener('click',function(e){if(e.target===qrModal)closeQrModal()})
  function uploadQrFile(file){
    if(!file)return
    if(file.type.indexOf('image/')!==0){qrStatus.textContent='请选择图片文件';qrStatus.className='qr-status err';return}
    qrStatus.textContent='正在识别签到…';qrStatus.className='qr-status'
    apiFetch('/upload/image?type=qr',{method:'POST',body:file,headers:{'Content-Type':file.type}}).then(function(r){return r.json()}).then(function(d){
      if(d.success){qrStatus.textContent='✅ '+d.message;qrStatus.className='qr-status ok'}
      else{qrStatus.textContent='❌ '+(d.error||'处理失败');qrStatus.className='qr-status err'}
    }).catch(function(err){qrStatus.textContent='❌ 上传失败: '+err.message;qrStatus.className='qr-status err'})
  }
  var qrDrop=$('qrDrop')
  if(qrDrop){
    qrDrop.addEventListener('dragover',function(e){e.preventDefault();e.stopPropagation();qrDrop.classList.add('drag')})
    qrDrop.addEventListener('dragleave',function(){qrDrop.classList.remove('drag')})
    qrDrop.addEventListener('drop',function(e){e.preventDefault();e.stopPropagation();qrDrop.classList.remove('drag');var f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];if(f)uploadQrFile(f)})
  }
  var btnPickFile=$('btnPickFile'),qrFileInput=$('qrFileInput')
  if(btnPickFile&&qrFileInput){
    btnPickFile.addEventListener('click',function(){qrFileInput.click()})
    qrFileInput.addEventListener('change',function(){if(qrFileInput.files&&qrFileInput.files[0])uploadQrFile(qrFileInput.files[0]);qrFileInput.value=''})
  }

  /* ===== 分享给同学（feat/share-qr） =====
   * 分享面板在二维码弹窗里：待识别活动列表 + 上传图片创建分享 +
   * 有效分享列表（复制链接 / 撤销）+ 局域网说明。
   * 只有先识别过的码才能分享：创建走 POST /api/share/create，
   * 入参是已解码的 qrToken（手机端）或当场上传的图片（桌面拖拽流程没有 qrToken 暂存）。
   * 链接分享的是活动引用（aid + enc），不是分享者的账号；enc 绝不下发前端。
   */
  var shareStatus=$('shareStatus'),shareCreatedEl=$('shareCreated'),shareListEl=$('shareList'),sharePendingEl=$('sharePendingList'),shareLanEl=$('shareLanNote')
  function fmtRemain(ms){
    if(ms<=0)return '已过期'
    var s=Math.floor(ms/1000),m=Math.floor(s/60)
    return m>0?('剩余 '+m+' 分 '+String(s%60).padStart(2,'0')+' 秒'):('剩余 '+s+' 秒')
  }
  function renderSharePanel(pending,shares,lanReachable){
    if(sharePendingEl){
      if(!pending.length)sharePendingEl.innerHTML='<div class="qr-share-empty">当前没有检测到的二维码签到活动。IM 检测到二维码签到后，这里会列出课程名；先拍下教室里的二维码完成识别，才能创建分享。</div>'
      else sharePendingEl.innerHTML=pending.map(function(p){
        return '<div class="share-row"><div class="share-row-main"><div class="share-row-name">'+esc(p.courseName)+'</div><div class="share-row-sub">IM 已检测到二维码签到 · 待识别：先拍下教室里的二维码完成识别，再创建分享</div></div></div>'
      }).join('')
    }
    if(shareListEl){
      if(!shares.length)shareListEl.innerHTML=''
      else shareListEl.innerHTML=shares.map(function(sh){
        return '<div class="share-row"><div class="share-row-main"><div class="share-row-name">'+esc(sh.courseName)+'</div><div class="share-row-sub">分享 '+esc(sh.tokenPreview)+'… · '+fmtRemain(sh.remainingMs)+'</div></div><button type="button" class="btn btn-secondary btn-sm" data-share-copy="'+esc(sh.shareUrl)+'">复制链接</button><button type="button" class="btn btn-secondary btn-sm" data-share-revoke="'+esc(sh.shareToken)+'">撤销</button></div>'
      }).join('')
    }
    if(shareLanEl){
      shareLanEl.textContent=lanReachable
        ? '同一 Wi-Fi 下的同学可以直接打开分享链接；不在同一局域网时打不开（默认只做局域网，不会把服务暴露到公网）。'
        : '这个链接同学的手机打不开：当前服务只监听本机。先把 config.yaml 里 web.host 改成 0.0.0.0 并重启软件。'
      shareLanEl.className=lanReachable?'qr-mobile-hint':'qr-mobile-warn'
    }
  }
  var sharePanelLoading=null
  function loadSharePanel(){
    if(sharePanelLoading)return sharePanelLoading
    sharePanelLoading=Promise.all([
      apiFetch('/api/qr/pending').then(function(r){return r.json()}).catch(function(){return {pending:[]}}),
      apiFetch('/api/share').then(function(r){return r.json()}).catch(function(){return {shares:[],lanReachable:false}})
    ]).then(function(res){
      var pending=(res[0]&&res[0].pending)||[]
      var shares=(res[1]&&res[1].shares)||[]
      pendingQrCache=pending
      renderSharePanel(pending,shares,!!(res[1]&&res[1].lanReachable))
      /* Today Hero 可能正显示这门课：缓存更新后重渲染一次，按钮随之出现/消失 */
      try{renderToday()}catch(e){}
    }).finally(function(){sharePanelLoading=null})
    return sharePanelLoading
  }
  function createShareFromFile(file){
    if(!file)return
    if(!shareStatus)return
    if(file.type.indexOf('image/')!==0){shareStatus.textContent='请选择图片文件';shareStatus.className='qr-status err';return}
    shareStatus.textContent='正在识别二维码并创建分享…';shareStatus.className='qr-status'
    apiFetch('/api/share/create',{method:'POST',body:file,headers:{'Content-Type':file.type}}).then(function(r){return r.json()}).then(function(d){
      if(d.ok){
        shareStatus.textContent='✅ 分享已创建（'+d.courseName+'，10 分钟有效）';shareStatus.className='qr-status ok'
        if(shareCreatedEl)shareCreatedEl.innerHTML='<div class="share-row"><div class="share-row-main"><div class="share-row-name">分享链接已生成</div><div class="share-row-sub cell-mono">'+esc(d.shareUrl)+'</div></div><button type="button" class="btn btn-secondary btn-sm" data-share-copy="'+esc(d.shareUrl)+'">复制链接</button></div>'
        loadSharePanel()
      }else{
        shareStatus.textContent='❌ '+((d&&d.message)||'创建失败');shareStatus.className='qr-status err'
      }
    }).catch(function(err){shareStatus.textContent='❌ 创建失败: '+err.message;shareStatus.className='qr-status err'})
  }
  function revokeShare(token){
    if(!token)return
    apiFetch('/api/share/'+encodeURIComponent(token)+'/revoke',{method:'POST'}).then(function(r){return r.json()}).then(function(d){
      if(d.ok){toast('分享已撤销，链接立即失效','ok');loadSharePanel()}
      else toast(d.message||'撤销失败','err')
    }).catch(function(e){toast('撤销失败：'+((e&&e.message)||'未知错误'),'err')})
  }
  var shareSection=$('qrShareSection')
  if(shareSection)shareSection.addEventListener('click',function(e){
    var cp=e.target.closest('[data-share-copy]')
    if(cp){copyText(cp.getAttribute('data-share-copy'));return}
    var rv=e.target.closest('[data-share-revoke]')
    if(rv){revokeShare(rv.getAttribute('data-share-revoke'));return}
  })
  var btnSharePick=$('btnSharePickFile'),shareFileInput=$('shareFileInput')
  if(btnSharePick&&shareFileInput){
    btnSharePick.addEventListener('click',function(){shareFileInput.click()})
    shareFileInput.addEventListener('change',function(){if(shareFileInput.files&&shareFileInput.files[0])createShareFromFile(shareFileInput.files[0]);shareFileInput.value=''})
  }

  /* ===== 浮层统一关闭 ===== */
  var detailModal=$('courseDetailModal'),detailClose=$('detailClose')
  if(detailClose)detailClose.addEventListener('click',function(){detailModal.classList.remove('show')})
  if(detailModal)detailModal.addEventListener('click',function(e){if(e.target===detailModal)detailModal.classList.remove('show')})
  if(updateModal)updateModal.addEventListener('click',function(e){if(e.target===updateModal)hideMask(updateModal)})
  function closeTopOverlay(){
    var uhp=$('updHover');if(uhp&&uhp.classList.contains('show')){uhp.classList.remove('show');return true}
    var tp=$('tpMask');if(tp&&tp.classList.contains('show')){tpClose(false);return true}
    var dlg=$('dialogMask');if(dlg&&dlg.classList.contains('show')){var b=$('dlgCancel');if(b)b.click();return true}
    if(detailModal&&detailModal.classList.contains('show')){detailModal.classList.remove('show');return true}
    if(qrModal&&qrModal.classList.contains('show')){closeQrModal();return true}
    if(updateModal&&updateModal.classList.contains('show')){hideMask(updateModal);return true}
    if(dragMask&&dragMask.classList.contains('show')){dragMask.classList.remove('show');return true}
    return false
  }
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&closeTopOverlay())e.preventDefault()})
  window.addEventListener('unhandledrejection',function(e){toast('操作失败：'+((e.reason&&e.reason.message)||e.reason||'未知错误'),'err')})

  poll()
  setInterval(function(){if(!document.hidden)poll()},5000)
  document.addEventListener('visibilitychange',function(){if(!document.hidden)poll()})
  // 首次进入即渲染当前视图（今天页 / 出勤记录页 / 设置页的懒加载不能只靠导航点击触发）
  show(activeView)
})();
</script>
<script${scriptNonce ? ` nonce="${scriptNonce}"` : ''}>
/* PWA：注册 Service Worker，让手机浏览器可「添加到主屏幕」并以独立 App 形态打开。
   注册失败静默忽略，不影响控制台任何功能。 */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  });
}
</script>
<script nonce="${esc(scriptNonce)}">${VOYRA_UI_JS}</script>
</body>
</html>`
}
