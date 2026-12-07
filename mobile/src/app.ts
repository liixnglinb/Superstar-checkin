/**
 * 移动端 UI 入口（4 个 Tab：签到 / 课程 / 扫码 / 我的）。
 *
 * 设计：FlClash 式深色卡片首页 + 底部 Tab；启动不再是死板的“启动中”——
 * 首屏先出骨架屏，引擎在后台分步初始化并显示真实进度（加载本地数据 →
 * 检查登录 → 拉课程 → 起监听），哪步失败只标错、不黑屏。
 *
 * 2026-12-06 教训：app.js 曾在浏览器加载阶段就崩掉（im-listener 顶层
 * 引用裸 `global`、util 包顶层读 `process.env`），导致首页永远黑屏只剩
 * “启动中…”。本文件加了 window.onerror 兜底：任何启动期异常都会变成
 * 一张可读的错误卡 + 重试按钮，不再无声黑屏。回归测试见
 * tests/mobile-web-boot.test.js。
 *
 * beta.4（黑屏修复 D1–D5）：看门狗与错误兜底移到 boot() 第一行；8 秒
 * 只打横幅、30 秒才判卡住（记一次 stuck 死亡，错误卡给“重试启动 /
 * 进入安全模式”两个按钮）；markRunning 提前到本地段完成 + 首次 render()
 * 成功；安全模式清理时旧快照改名备份不删除；「我的」页加版本水印与
 * 诊断信息复制入口。
 */
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import * as engine from './engine'
import { Preferences } from '@capacitor/preferences'
import {
  beginBoot,
  markRunning,
  remainingHold,
  recordStuckDeath,
  heartbeat,
  BOOT_KEY,
} from './boot-guard'
import { backupFsSnapshot } from './mobile-fs'
import { APP_VERSION } from './version'
import {
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
  suggestFromObservations,
} from '../../src/providers/timetable'
import { getObservations } from '../../src/providers/signin-window'

type Tab = 'sign' | 'courses' | 'qr' | 'mine'

/** 版本号唯一来源见 mobile/src/version.ts（build-meta.json / Android versionName 也读它） */

const VIA_LABEL: Record<string, string> = {
  im: 'IM 推送',
  poll: '轮询',
  timetable: '课表触发',
  manual: '手动扫描',
}

let tab: Tab = 'sign'
let qrToken: string | null = null
let qrAid = ''
let qrEncMasked = ''
let qrImageUrl = ''
let qrSelected = new Set<string>()
let busy = false
/** 启动期致命错误（JS 加载异常 / 本地初始化失败 / 启动超时）：有值时首页只显示错误卡 */
let fatalError: string | null = null
/** 安全模式（BootGuard）：连续 2 次死在 starting 后触发，已清可疑缓存 */
let safeMode = false
/** 安全模式清理时旧快照的备份键名（null = 本次没有可备份的快照） */
let fsBackupKey: string | null = null
/** 8 秒看门狗：本地初始化还没完成，只打横幅、不打断启动 */
let slowBoot = false
/** 打包时注入的构建信息（build-meta.json）：版本 + 构建时间 + app.js 哈希 */
let buildMeta: { version?: string; builtAt?: string; appJsHash?: string; bundleBytes?: number } | null = null

/** 空状态图标：64px 线性 SVG（不许用 ✓/○ 字符凑合） */
const ICON_EMPTY_HISTORY =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22h40l-3.5 24a4 4 0 0 1-4 3.5h-25a4 4 0 0 1-4-3.5z"/><path d="M12 22l5.5-8h29l5.5 8"/><path d="M26 32h12"/></svg>'
const ICON_EMPTY_COURSES =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M32 14c-5-4-13-5-19-3v38c6-2 14-1 19 3 5-4 13-5 19-3V11c-6-2-14-1-19 3z"/><path d="M32 14v38"/></svg>'
/** 正在设置预设位置的课程（课程页内联表单用） */
let presetEdit: { courseId: string; courseName: string } | null = null

const $ = (sel: string) => document.querySelector(sel) as HTMLElement
const page = () => $('#page') as HTMLElement

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function toast(msg: string): void {
  const el = $('#toast') as HTMLElement
  el.textContent = msg
  el.hidden = false
  setTimeout(() => {
    el.hidden = true
  }, 2600)
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** 启动期降级提示横幅（超时/失败但继续启动时留下的说明，首页和「我的」页都展示） */
function renderBootWarnings(): string {
  const warnings = engine.getBootWarnings()
  if (!warnings.length) return ''
  return warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join('')
}

/** 读打包时注入的构建信息（build-meta.json，供「我的」页版本水印用）。读不到就用默认版本，不阻塞。 */
async function loadBuildMeta(): Promise<void> {
  if (typeof fetch !== 'function') return
  try {
    const res = await fetch('build-meta.json', { cache: 'no-store' })
    if (!res.ok) return
    const meta = await res.json()
    if (meta && typeof meta === 'object') {
      buildMeta = meta
      render()
    }
  } catch {
    /* 没有 build-meta.json（开发/旧包）：只显示版本号，不报错 */
  }
}

function fmtBuildMeta(): string {
  if (!buildMeta) return `版本 ${APP_VERSION}`
  const parts = [`版本 ${buildMeta.version || APP_VERSION}`]
  if (buildMeta.builtAt) parts.push(`构建于 ${buildMeta.builtAt.replace('T', ' ').slice(0, 19)}`)
  if (buildMeta.appJsHash) parts.push(`app.js ${buildMeta.appJsHash}`)
  return parts.join(' · ')
}

// —— 状态栏 ——
function renderStatus(): void {
  const st = engine.getStatus()
  const dot = $('#status-dot')
  const text = $('#status-text')
  if (!st.booted) {
    const prog = engine.getBootProgress()
    const active = prog.steps.find((s) => s.state === 'active')
    const failed = prog.steps.find((s) => s.state === 'error')
    dot.className = 'dot ' + (failed ? 'dot-warn' : 'dot-off')
    text.textContent = failed
      ? `启动遇到问题：${failed.label}`
      : active
        ? `正在${active.label}…`
        : '正在准备…'
    return
  }
  const parts: string[] = [`${engine.MODE_LABEL[st.mode]}`]
  if (st.mode === 'hybrid' || st.mode === 'im') {
    parts.push(st.imConnected ? 'IM 已连接' : 'IM 未连接')
  }
  if (st.pollRunning) parts.push('轮询运行中')
  parts.push(`${st.accounts} 个账号 · ${st.courses} 门课`)
  text.textContent = parts.join(' · ')
  dot.className = 'dot ' + (st.imConnected || st.pollRunning ? 'dot-on' : 'dot-warn')
}

// —— 启动期骨架 + 进度 ——
function renderBoot(): string {
  const prog = engine.getBootProgress()
  const icon: Record<string, string> = { done: '✓', error: '!', active: '', pending: '' }
  return `
  ${slowBoot ? `<div class="warn-box">启动缓慢，仍在尝试…（已超过 8 秒）本地数据好了就能用；如果一直卡在这里，点下面「重试启动」，或等 30 秒看门狗给结论。</div>` : ''}
  ${renderBootWarnings()}
  <div class="card">
    <h3>正在启动</h3>
    ${prog.steps.map((s) => `
      <div class="boot-step ${s.state}">
        <div class="boot-ico">${icon[s.state] || ''}</div>
        <div><div>${esc(s.label)}</div>${s.detail ? `<div class="d">${esc(s.detail)}</div>` : ''}</div>
      </div>`).join('')}
    ${prog.error ? `<div class="danger-box" style="margin-top:12px">${esc(prog.error)}</div>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>` : ''}
    <p>本地数据好了就能用；登录检查、拉课程、起监听在后台继续，哪步失败会在这里标出来，不用干等。</p>
  </div>
  <div class="hero"><div class="skel skel-title"></div><div class="skel skel-line" style="width:80%"></div><div class="skel skel-line" style="width:60%"></div></div>
  <div class="card"><div class="skel skel-title"></div><div class="skel skel-line"></div><div class="skel skel-line" style="width:70%"></div><div class="skel skel-btn"></div></div>`
}

function renderFatal(): string {
  return `
  <div class="card">
    <h3>启动失败</h3>
    <div class="danger-box">${esc(fatalError || '未知错误')}</div>
    <p>这不是“一直启动中”：App 明确知道自己卡住了。常见原因：系统 WebView 太旧、存储被清理后首次初始化异常。点下面重试，或进安全模式（清理可疑缓存、旧数据会先备份，不删除账号）。</p>
    <button class="btn btn-primary btn-block" id="btn-boot-retry">重试启动</button>
    <button class="btn btn-block" id="btn-boot-safe">进入安全模式</button>
  </div>`
}

// —— 签到页（首页） ——
function renderSign(): string {
  const st = engine.getStatus()
  const cfg = engine.getConfig()
  const history = engine.getHistory().slice(0, 10)
  const logs = engine.getLogs().slice(0, 30)
  const modes: engine.DetectionMode[] = ['hybrid', 'poll', 'im', 'timetable']
  const running = st.imConnected || st.pollRunning
  const heroState = st.accounts === 0
    ? { cls: 'off', title: '还没添加账号', sub: '先去「我的」页添加学习通账号，添加后自动开始监听签到。' }
    : running
      ? { cls: '', title: '监听运行中', sub: '有新签到会立刻处理并通知你。App 切到后台后系统会挂起定时器，首版只保证前台可靠。' }
      : { cls: 'warn', title: '监听未启动', sub: 'IM 和轮询都没跑起来：检查账号登录状态，或点下面“立即扫描”手动试一次。' }
  return `
  ${safeMode ? `<div class="warn-box">安全模式：连续两次启动失败，已清理可疑缓存并把检测方式重置为「混合」${fsBackupKey ? `；旧数据已备份（${esc(fsBackupKey)}），未删除账号` : '；账号与配置已保留，未删除'}。监听没有自动启动，请检查没问题后点“立即扫描”手动试一次；确认正常后，下次启动会自动恢复。</div>` : ''}
  ${renderBootWarnings()}
  ${st.mode === 'im' ? `<div class="warn-box">仅 IM 推送模式：环信直连刚恢复、未经真实账号验证。若收不到签到，请切回「混合」或「仅轮询」。</div>` : ''}
  ${st.hasPendingQr ? `<div class="warn-box">有二维码签到待处理，请到「扫码」页拍照。</div>` : ''}
  <div class="hero">
    <div class="hero-state"><span class="hero-dot ${heroState.cls}"></span><span class="hero-title">${heroState.title}</span></div>
    <div class="hero-sub">${heroState.sub}</div>
    <div class="chips">
      <span class="chip ${st.imConnected ? 'ok' : (st.mode === 'hybrid' || st.mode === 'im') ? 'warn' : ''}"><span class="cdot"></span>IM ${st.imConnected ? '已连接' : st.imAvailable ? '未连接' : '不可用'}${(st.mode === 'hybrid' || st.mode === 'im') && !st.imConnected ? ' · 未验证' : ''}</span>
      <span class="chip ${st.pollRunning ? 'ok' : ''}"><span class="cdot"></span>轮询 ${st.pollRunning ? '运行中' : '未运行'}</span>
      <span class="chip">${st.accounts} 个账号</span>
      <span class="chip">${st.courses} 门课</span>
      <span class="chip ${st.lastFoundVia ? 'accent' : ''}">最近发现：${st.lastFoundVia ? `${VIA_LABEL[st.lastFoundVia]} · ${st.lastFoundAt ? fmtTime(st.lastFoundAt) : ''}` : '暂无'}</span>
    </div>
  </div>
  <div class="card">
    <h3>检测方式</h3>
    ${modes.map((m) => `
      <div class="mode-row ${st.mode === m ? 'on' : ''}" data-mode="${m}">
        <div class="mode-radio"></div>
        <div><div class="t">${engine.MODE_LABEL[m]}</div><div class="s">${engine.MODE_DESC[m]}</div></div>
      </div>`).join('')}
    <p>IM 是首选实时通道；轮询是兜底，不会删——IM 未经真实课堂验证通过前，轮询是唯一已验证通道。等真实课堂验证 IM 成功后，下一步再删轮询。</p>
  </div>
  <div class="card">
    <h3>状态</h3>
    <div class="kv"><span>IM 连接</span><span>${st.imConnected ? '已连接' : st.imAvailable ? '未连接' : '不可用'}</span></div>
    <div class="kv"><span>轮询</span><span>${st.pollRunning ? '运行中' : '未运行'}</span></div>
    <div class="kv"><span>上次扫描</span><span>${st.lastScanAt ? fmtTime(st.lastScanAt) : '—'}</span></div>
    ${st.lastScanError ? `<div class="kv"><span>扫描异常</span><span>${esc(st.lastScanError)}</span></div>` : ''}
    <button class="btn btn-primary btn-block" id="btn-scan" ${busy ? 'disabled' : ''}>立即扫描全部课程</button>
    <button class="btn btn-block" id="btn-refresh-courses">刷新课程列表</button>
  </div>
  <div class="card">
    <h3>最近签到</h3>
    ${history.length ? history.map((r) => `
      <div class="list-item">
        <div class="t">${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>
        <div class="s">${esc(r.accountName || r.account)} · ${esc(r.message || '')} · ${r.timestamp ? fmtTime(r.timestamp) : ''}</div>
      </div>`).join('') : `<div class="empty">${ICON_EMPTY_HISTORY}<div class="t">暂无签到记录</div><div class="s">有签到被发现并处理后，这里会显示结果。<br/>也可以点“立即扫描”手动试一次。</div></div>`}
  </div>
  <div class="card">
    <h3>运行日志</h3>
    <div class="log">${logs.map((l) => `<div><b>${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div>
  </div>
  <div class="card"><p>版本 ${APP_VERSION} · 账号 ${cfg?.accounts?.length || 0} 个 · 监听 ${st.courses} 门课</p></div>`
}

// —— 课程页（含每课预设位置） ——
function renderCourses(): string {
  const courses = engine.getCourses()
  const cfg = engine.getConfig()
  const windows = engine.getWindowSummaryInfo()
  const watch = new Set(cfg?.watchCourses || [])
  return `
  <div class="card">
    <h3>课程（${courses.length} 门）</h3>
    <p>取消勾选 = 不监听该课。每门课可以提前设一个预设位置：位置签到时，活动本身没带教师坐标就用这个位置签到（教师发了坐标就用教师的，那个最准）。</p>
    ${courses.length ? courses.map((c) => {
      const w = (windows as any)[String(c.courseId)]
      const preset = engine.getCourseLocation(c.courseId)
      const editing = presetEdit && String(presetEdit.courseId) === String(c.courseId)
      return `
      <div class="list-item">
        <div class="row">
          <div>
            <div class="t">${esc(c.courseName)}</div>
            <div class="s">${esc(c.teacherName || '')} · ${esc(c.courseId)} / ${esc(c.classId)}${w?.text ? ` · ${esc(w.text)}` : ''}</div>
            <div class="s">预设位置：${preset ? `${esc(preset.address || '已设位置')}（${preset.lat}, ${preset.lon}）` : '未设置'}</div>
          </div>
          <input type="checkbox" data-watch="${esc(c.courseId)}" ${watch.size === 0 || watch.has(c.courseId) ? 'checked' : ''} style="width:20px;height:20px" />
        </div>
        <div class="row" style="margin-top:8px">
          <button class="btn btn-ghost" data-preset-edit="${esc(c.courseId)}" data-preset-name="${esc(c.courseName)}">${preset ? '更换位置' : '设置位置'}</button>
          ${preset ? `<button class="btn btn-danger" data-preset-del="${esc(c.courseId)}">删除位置</button>` : ''}
        </div>
        ${editing ? `
        <div style="margin-top:10px">
          <label>从常用位置选</label>
          <select id="preset-loc-select">
            <option value="">手动输入…</option>
            ${engine.getCommonLocations().map((l) => `<option value="${esc(l.id)}">${esc(l.name)}（${l.lat}, ${l.lon}）</option>`).join('')}
          </select>
          <div class="row">
            <div style="flex:1"><label>纬度</label><input id="preset-lat" placeholder="lat" inputmode="decimal" value="${preset ? preset.lat : ''}" /></div>
            <div style="flex:1"><label>经度</label><input id="preset-lon" placeholder="lon" inputmode="decimal" value="${preset ? preset.lon : ''}" /></div>
          </div>
          <label>地址文字</label><input id="preset-addr" placeholder="如：XX大学XX教学楼" value="${preset ? esc(preset.address || '') : ''}" />
          <button class="btn btn-block" id="btn-preset-gps">用本机 GPS 填充经纬度</button>
          <div class="row" style="margin-top:8px">
            <button class="btn btn-primary" style="flex:1" id="btn-preset-save">保存预设位置</button>
            <button class="btn" id="btn-preset-cancel">取消</button>
          </div>
          <p>保存后会替换这门课原有的全部配置坐标。签到时优先用教师发布坐标，预设只在活动没带坐标时生效。</p>
        </div>` : ''}
      </div>`
    }).join('') : `<div class="empty">${ICON_EMPTY_COURSES}<div class="t">暂无课程</div><div class="s">请先在「我的」添加账号，<br/>然后点「刷新课程列表」。</div></div>`}
    <button class="btn btn-block" id="btn-refresh-courses">刷新课程列表</button>
  </div>`
}

// —— 扫码页 ——
function renderQr(): string {
  const cfg = engine.getConfig()
  const accounts = cfg?.accounts || []
  return `
  <div class="card">
    <h3>二维码签到</h3>
    <p>拍教室里的学习通签到码：先识别（只显示活动编号，不直接签），确认账号后点「确认签到」。二维码会话只放内存，10 分钟过期。</p>
    <button class="btn btn-primary btn-block" id="btn-qr-camera">拍照签到</button>
    <button class="btn btn-block" id="btn-qr-album">从相册选择</button>
    ${qrImageUrl ? `<img class="qr-preview" src="${qrImageUrl}" />` : ''}
    ${qrToken ? `
      <div class="kv"><span>活动编号</span><span>${esc(qrAid || '（码里没有 aid，按待处理签到匹配）')}</span></div>
      <div class="kv"><span>会话密钥</span><span>${esc(qrEncMasked)}</span></div>
      <label>用以下账号签到</label>
      ${accounts.map((a) => `
        <label class="check"><input type="checkbox" data-qr-acc="${esc(a.username)}" ${qrSelected.has(a.username) ? 'checked' : ''} /> ${esc((a as any).name || a.username)}（${esc(a.username)}）</label>`).join('')}
      <button class="btn btn-primary btn-block" id="btn-qr-confirm">确认签到</button>
    ` : ''}
    <div id="qr-result"></div>
  </div>
  <div class="card">
    <h3>说明</h3>
    <p>位置签到、手势签到不在扫码页处理：位置签到由检测到活动后自动按教师坐标 + 漂移提交（活动没带坐标时用该课的预设位置）；手势/拍照签到请在学习通 App 里手动完成。</p>
  </div>`
}

// —— 我的页 ——
function renderMine(): string {
  const cfg = engine.getConfig()
  const accounts = cfg?.accounts || []
  const locs = engine.getCommonLocations()
  const tt = engine.getTimetableInfo()
  const ttStatus = engine.getTimetableStatusInfo()
  const courses = engine.getCourses()
  return `
  ${renderBootWarnings()}
  <div class="card">
    <h3>账号</h3>
    ${accounts.map((a) => `
      <div class="list-item">
        <div class="row">
          <div><div class="t">${esc((a as any).name || a.username)}</div><div class="s">${esc(a.username)}${(a as any).schoolname ? ` · ${esc((a as any).schoolname)}` : ''}</div></div>
          <button class="btn btn-danger" data-del-acc="${esc(a.username)}">删除</button>
        </div>
      </div>`).join('') || '<p>尚未添加账号</p>'}
    <label>手机号 / 学号</label>
    <input id="acc-user" placeholder="学习通账号" autocomplete="off" />
    <label>密码</label>
    <input id="acc-pass" type="password" placeholder="学习通密码（加密存储，不上传）" />
    <button class="btn btn-primary btn-block" id="btn-add-acc">添加账号并登录</button>
    <p>密码经 AES 加密后存 config.yaml，密钥在系统安全存储（Keychain / Keystore）。桌面 DPAPI 密文在手机上读不出来，需重新输入一次密码。</p>
  </div>
  <div class="card">
    <h3>常用位置（位置签到优先用）</h3>
    ${locs.map((l) => `
      <div class="list-item"><div class="row">
        <div><div class="t">${esc(l.name)}</div><div class="s">${esc(l.address || '')} · ${l.lat}, ${l.lon}</div></div>
        <button class="btn btn-danger" data-del-loc="${esc(l.id)}">删除</button>
      </div></div>`).join('') || '<p>暂无常用位置</p>'}
    <label>名称</label><input id="loc-name" placeholder="如：教学楼 A101" />
    <label>地址</label><input id="loc-addr" placeholder="地址（可空）" />
    <div class="row">
      <div style="flex:1"><label>纬度</label><input id="loc-lat" placeholder="lat" inputmode="decimal" /></div>
      <div style="flex:1"><label>经度</label><input id="loc-lon" placeholder="lon" inputmode="decimal" /></div>
    </div>
    <button class="btn btn-block" id="btn-loc-gps">用本机 GPS 填充经纬度</button>
    <button class="btn btn-primary btn-block" id="btn-add-loc">添加常用位置</button>
  </div>
  <div class="card">
    <h3>课表（课表模式用）</h3>
    <p>已填 ${ttStatus.filled}/${ttStatus.total} 格${ttStatus.complete ? '（已填满）' : `，还差 ${ttStatus.total - ttStatus.filled} 格；未填满的课表不会保存（填一半比没填更危险）`}</p>
    <div class="tt-grid">
      <div class="h"></div>${WEEKDAYS.map((d) => `<div class="h">${WEEKDAY_NAMES[d]}</div>`).join('')}
      ${SLOTS.map((s) => `
        <div class="tt-slot">${s.label}<br/>${s.startText}</div>
        ${WEEKDAYS.map((d) => {
          const cur = (tt[String(d)] || [])[s.index] || ''
          return `<select data-tt="${d}:${s.index}">
            <option value="">—</option>
            ${courses.map((c) => `<option value="${esc(c.courseId)}" ${String(cur) === String(c.courseId) ? 'selected' : ''}>${esc(c.courseName)}</option>`).join('')}
          </select>`
        }).join('')}
      `).join('')}
    </div>
    <button class="btn btn-block" id="btn-tt-save">保存课表</button>
    <button class="btn btn-block" id="btn-tt-autofill">按签到观测自动填充剩余空格</button>
  </div>
  <div class="card">
    <h3>设置</h3>
    <label>轮询间隔（秒，默认 30）</label>
    <input id="set-poll" type="number" min="10" value="${Math.round(((cfg?.listener as any)?.pollInterval || 30000) / 1000)}" />
    <label>位置签到漂移半径（米，5–30，默认 10）</label>
    <input id="set-radius" type="number" min="5" max="30" value="${(cfg?.geo as any)?.locationRadius || 10}" />
    <label class="check"><input type="checkbox" id="set-drift" ${(cfg?.checkin as any)?.antiDetect?.gpsDrift ? 'checked' : ''} /> 位置签到 GPS 漂移（防检测）</label>
    <button class="btn btn-block" id="btn-save-settings">保存设置（重启监听生效）</button>
    <div class="info-box" style="margin-top:12px">位置签到怎么报上去：优先用教师发布的坐标，在它周围 10 米内随机取一个点提交（漂移），多人签到不会撞在同一个点上；活动没带坐标时用该课的预设位置。实话：超星的虚拟定位判定是事后抽查式的，教师端会直接标红提示，签到当时显示成功不等于没被发现；不要关漂移、不要把半径设得过大、不要用云服务器 IP 提交。</div>
    <p>移动端不支持代理：config 里的代理设置会被忽略。</p>
  </div>
  <div class="card">
    <h3>关于</h3>
    <p>学习通自动签到 ${APP_VERSION} · 纯开源，无广告、无会员、无付费墙。</p>
    <p>${esc(fmtBuildMeta())}</p>
    <p>签到引擎与桌面版共用同一份代码；检测不到签到时请先确认：账号 Cookie 有效、课程在监听列表、检测模式正确。</p>
  </div>
  <div class="card">
    <h3>诊断信息</h3>
    <p>启动步骤耗时和看门狗事件存在本机（最多 50 条），发给开发者排查启动问题时用，不含账号密码。</p>
    <div class="kv"><span>诊断记录</span><span>${engine.getDiagnostics().length} 条</span></div>
    <button class="btn btn-block" id="btn-copy-diag">复制诊断信息</button>
    <details style="margin-top:8px"><summary>查看诊断原文</summary><pre id="diag-text" style="white-space:pre-wrap;word-break:break-all;font-size:12px">${esc(engine.getDiagnosticsText())}</pre></details>
  </div>`
}

function render(): void {
  // 正在输入时不重绘，避免焦点丢失
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return
  renderStatus()
  const el = page()
  if (fatalError) {
    el.innerHTML = renderFatal()
  } else if (!engine.getStatus().booted) {
    el.innerHTML = renderBoot()
  } else {
    el.innerHTML =
      tab === 'sign' ? renderSign() : tab === 'courses' ? renderCourses() : tab === 'qr' ? renderQr() : renderMine()
  }
  bindPage()
}

function bindPage(): void {
  // 启动重试（骨架页 / 错误卡）
  const retryBtn = $('#btn-boot-retry')
  if (retryBtn) retryBtn.addEventListener('click', () => location.reload())
  // 错误卡：进入安全模式（下次启动强制安全模式：清可疑缓存、旧快照先备份）
  const safeBtn = $('#btn-boot-safe')
  if (safeBtn) {
    safeBtn.addEventListener('click', () => {
      try {
        localStorage.setItem('bootguard-force-safe', '1')
      } catch {
        /* 存储不可用：退化成普通重试 */
      }
      location.reload()
    })
  }
  // 我的：复制诊断信息（剪贴板不可用时退化为选中原文手动复制）
  const copyDiagBtn = $('#btn-copy-diag')
  if (copyDiagBtn) {
    copyDiagBtn.addEventListener('click', async () => {
      const text = engine.getDiagnosticsText()
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text)
          toast('诊断信息已复制')
          return
        }
        throw new Error('clipboard unavailable')
      } catch {
        const pre = $('#diag-text') as HTMLElement | null
        if (pre) {
          const range = document.createRange()
          range.selectNodeContents(pre)
          const sel = window.getSelection()
          if (sel) {
            sel.removeAllRanges()
            sel.addRange(range)
          }
          toast('已选中诊断原文，长按复制')
        } else {
          toast('复制失败：请展开“查看诊断原文”手动复制')
        }
      }
    })
  }
  // 检测模式切换
  page().querySelectorAll('[data-mode]').forEach((b) => {
    b.addEventListener('click', async () => {
      const m = (b as HTMLElement).dataset['mode'] as engine.DetectionMode
      busy = true
      render()
      try {
        await engine.setMode(m)
        toast(`已切换：${engine.MODE_LABEL[m]}`)
      } catch (e: any) {
        toast(`切换失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  })
  // 立即扫描
  const scanBtn = $('#btn-scan')
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      busy = true
      render()
      try {
        await engine.scanOnce('手动扫描')
        toast('扫描完成')
      } catch (e: any) {
        toast(`扫描失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 刷新课程
  page().querySelectorAll('#btn-refresh-courses').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await engine.refreshCourses()
        toast('课程列表已刷新')
      } catch (e: any) {
        toast(`刷新失败：${e.message}`)
      }
      render()
    })
  })
  // 课程监听开关
  page().querySelectorAll('[data-watch]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const id = (cb as HTMLElement).dataset['watch']!
      const checked = (cb as HTMLInputElement).checked
      const set = new Set(cfg.watchCourses || [])
      if (checked) set.add(id)
      else set.delete(id)
      cfg.watchCourses = [...set]
      engine.saveConfig()
      toast(checked ? '已加入监听' : '已取消监听')
    })
  })
  // 每课预设位置：打开编辑表单
  page().querySelectorAll('[data-preset-edit]').forEach((b) => {
    b.addEventListener('click', () => {
      presetEdit = {
        courseId: (b as HTMLElement).dataset['preset-edit']!,
        courseName: (b as HTMLElement).dataset['preset-name'] || '',
      }
      render()
    })
  })
  // 每课预设位置：删除
  page().querySelectorAll('[data-preset-del]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset['preset-del']!
      if (engine.removeCourseLocation(id)) toast('预设位置已删除')
      else toast('删除失败')
      render()
    })
  })
  // 预设位置表单：从常用位置选一个，自动填经纬度/地址
  const presetSelect = $('#preset-loc-select') as HTMLSelectElement | null
  if (presetSelect) {
    presetSelect.addEventListener('change', () => {
      const id = presetSelect.value
      if (!id) return
      const loc = engine.getCommonLocations().find((l) => l.id === id)
      if (!loc) return
      ;($('#preset-lat') as HTMLInputElement).value = String(loc.lat)
      ;($('#preset-lon') as HTMLInputElement).value = String(loc.lon)
      ;($('#preset-addr') as HTMLInputElement).value = loc.address || loc.name
    })
  }
  // 预设位置表单：GPS 填充
  const presetGps = $('#btn-preset-gps')
  if (presetGps) {
    presetGps.addEventListener('click', async () => {
      const pos = await engine.getDevicePosition()
      if (!pos) {
        toast('定位失败：请检查定位权限')
        return
      }
      ;($('#preset-lat') as HTMLInputElement).value = String(pos.lat)
      ;($('#preset-lon') as HTMLInputElement).value = String(pos.lon)
      toast('已填入本机 GPS')
    })
  }
  // 预设位置表单：保存 / 取消
  const presetSave = $('#btn-preset-save')
  if (presetSave) {
    presetSave.addEventListener('click', () => {
      if (!presetEdit) return
      const lat = parseFloat(($('#preset-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#preset-lon') as HTMLInputElement).value)
      const address = ($('#preset-addr') as HTMLInputElement).value.trim()
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        toast('请填写正确的经纬度')
        return
      }
      const r = engine.setCourseLocation(presetEdit.courseId, { lat, lon, address })
      toast(r.message)
      if (r.ok) presetEdit = null
      render()
    })
  }
  const presetCancel = $('#btn-preset-cancel')
  if (presetCancel) {
    presetCancel.addEventListener('click', () => {
      presetEdit = null
      render()
    })
  }
  // 扫码
  const camBtn = $('#btn-qr-camera')
  if (camBtn) camBtn.addEventListener('click', () => void pickQr(CameraSource.Camera))
  const albumBtn = $('#btn-qr-album')
  if (albumBtn) albumBtn.addEventListener('click', () => void pickQr(CameraSource.Photos))
  page().querySelectorAll('[data-qr-acc]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const u = (cb as HTMLElement).dataset['qr-acc']!
      if ((cb as HTMLInputElement).checked) qrSelected.add(u)
      else qrSelected.delete(u)
    })
  })
  const confirmBtn = $('#btn-qr-confirm')
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      if (!qrToken) return
      const users = [...qrSelected]
      if (!users.length) {
        toast('请至少选一个账号')
        return
      }
      busy = true
      render()
      try {
        const results = await engine.confirmQrSign(qrToken, users)
        const box = $('#qr-result')
        if (box) {
          box.innerHTML = results.map((r) => `<div class="list-item"><div class="t">${esc(r.accountName)} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div><div class="s">${esc(r.message)}</div></div>`).join('')
        }
        if (results.every((r) => r.success)) {
          qrToken = null
          qrAid = ''
          qrEncMasked = ''
        }
      } catch (e: any) {
        toast(`签到失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 我的：账号
  const addAcc = $('#btn-add-acc')
  if (addAcc) {
    addAcc.addEventListener('click', async () => {
      const u = ($('#acc-user') as HTMLInputElement).value.trim()
      const p = ($('#acc-pass') as HTMLInputElement).value
      if (!u || !p) {
        toast('请填写账号和密码')
        return
      }
      busy = true
      render()
      try {
        const name = await engine.addAccount(u, p)
        toast(`已添加：${name}`)
      } catch (e: any) {
        toast(`登录失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  page().querySelectorAll('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', async () => {
      await engine.removeAccount((b as HTMLElement).dataset['del-acc']!)
      toast('账号已删除')
      render()
    })
  })
  // 我的：常用位置
  const gpsBtn = $('#btn-loc-gps')
  if (gpsBtn) {
    gpsBtn.addEventListener('click', async () => {
      const pos = await engine.getDevicePosition()
      if (!pos) {
        toast('定位失败：请检查定位权限')
        return
      }
      ;($('#loc-lat') as HTMLInputElement).value = String(pos.lat)
      ;($('#loc-lon') as HTMLInputElement).value = String(pos.lon)
      toast('已填入本机 GPS')
    })
  }
  const addLoc = $('#btn-add-loc')
  if (addLoc) {
    addLoc.addEventListener('click', () => {
      const name = ($('#loc-name') as HTMLInputElement).value.trim()
      const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
      const address = ($('#loc-addr') as HTMLInputElement).value.trim()
      if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
        toast('请填写名称和正确的经纬度')
        return
      }
      engine.addCommonLocationInput({ name, address, lat, lon })
      toast('常用位置已添加')
      render()
    })
  }
  page().querySelectorAll('[data-del-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      engine.removeCommonLocation((b as HTMLElement).dataset['del-loc']!)
      toast('已删除')
      render()
    })
  })
  // 我的：课表
  const ttSave = $('#btn-tt-save')
  if (ttSave) {
    ttSave.addEventListener('click', () => {
      const input: Record<string, (string | null)[]> = {}
      for (const d of WEEKDAYS) input[String(d)] = SLOTS.map(() => null)
      page().querySelectorAll('[data-tt]').forEach((sel) => {
        const [d, s] = (sel as HTMLElement).dataset['tt']!.split(':')
        const v = (sel as HTMLSelectElement).value || null
        input[d][Number(s)] = v
      })
      const r = engine.saveTimetableInput(input)
      toast(r.message || (r.ok ? '课表已保存' : '保存失败'))
      render()
    })
  }
  const ttAuto = $('#btn-tt-autofill')
  if (ttAuto) {
    ttAuto.addEventListener('click', () => {
      const courses = engine.getCourses()
      const nameOf = (id: string) => courses.find((c) => String(c.courseId) === id)?.courseName || id
      const r = suggestFromObservations(getObservations(), nameOf)
      const res = engine.saveTimetableInput(r.table)
      toast(`${res.message || ''}（本次填了 ${r.filled} 格）`)
      render()
    })
  }
  // 我的：设置
  const saveSet = $('#btn-save-settings')
  if (saveSet) {
    saveSet.addEventListener('click', async () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const sec = parseInt(($('#set-poll') as HTMLInputElement).value, 10)
      if (!Number.isNaN(sec) && sec >= 10) (cfg.listener as any).pollInterval = sec * 1000
      const radius = parseInt(($('#set-radius') as HTMLInputElement).value, 10)
      if (!Number.isNaN(radius)) {
        const v = engine.setLocationRadius(radius)
        ;($('#set-radius') as HTMLInputElement).value = String(v)
      }
      ;(cfg.checkin as any).antiDetect.gpsDrift = ($('#set-drift') as HTMLInputElement).checked
      engine.saveConfig()
      await engine.setMode(engine.getStatus().mode)
      toast('设置已保存')
      render()
    })
  }
}

async function pickQr(source: CameraSource): Promise<void> {
  try {
    const photo = await Camera.getPhoto({
      quality: 85,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source,
    })
    if (!photo.base64String) {
      toast('未拿到图片')
      return
    }
    const bin = atob(photo.base64String)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    qrImageUrl = `data:image/${photo.format || 'jpeg'};base64,${photo.base64String}`
    const prev = await engine.decodeQrImage(bytes.buffer)
    qrToken = prev.token
    qrAid = prev.aid || ''
    qrEncMasked = prev.encMasked
    const cfg = engine.getConfig()
    qrSelected = new Set((cfg?.accounts || []).map((a) => a.username))
    render()
  } catch (e: any) {
    if (String(e?.message || '').includes('cancel')) return
    toast(`识别失败：${e.message}`)
    render()
  }
}

async function boot(): Promise<void> {
  const bootStartedAt = Date.now()

  // —— D1：看门狗与错误兜底是 boot() 的第一行，在任何 await 之前 ——
  // 兜底：启动期任何未捕获异常都变成可读的错误卡，不再无声黑屏
  window.addEventListener('error', (ev) => {
    if (engine.getStatus().booted) return
    fatalError = `启动异常：${ev.message || '未知错误'}`
    render()
  })
  window.addEventListener('unhandledrejection', (ev) => {
    if (engine.getStatus().booted) return
    fatalError = `启动异常：${String((ev as any).reason?.message || (ev as any).reason || '未知错误')}`
    render()
  })
  // 8 秒看门狗：只打横幅、不打断（启动慢≠启动死）
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      slowBoot = true
      try { engine.recordDiag('watchdog-slow', '8s 未完成本地初始化') } catch { /* ignore */ }
      render()
    }
  }, 8000)
  // 30 秒看门狗：判定卡住——记一次 stuck 死亡，显示错误卡 + 两个按钮
  setTimeout(() => {
    if (!engine.getStatus().booted && !fatalError) {
      try { recordStuckDeath(localStorage, Date.now()) } catch { /* ignore */ }
      try { engine.recordDiag('watchdog-fatal', '30s 未完成本地初始化') } catch { /* ignore */ }
      fatalError = '启动超时（30 秒）：本地初始化没有完成。请点“重试启动”，或进“安全模式”清理可疑缓存再试（旧数据会先备份，不删除账号）。'
      render()
    }
  }, 30000)
  // 启动中心跳：每 30 秒刷新一次，慢但活着的启动不被误判成卡住死亡
  const hbTimer = setInterval(() => {
    try { heartbeat(localStorage, Date.now()) } catch { /* ignore */ }
  }, 30000)

  // BootGuard：启动开始先记一条 starting；连续 2 次死在 starting，
  // 本次自动进安全模式（清可疑缓存、重置检测方式），而不是无限重试黑屏
  let guard: { safeMode: boolean; deaths: number }
  try {
    guard = beginBoot(localStorage, bootStartedAt)
  } catch {
    guard = { safeMode: false, deaths: 0 }
  }
  // 错误卡上的“进入安全模式”按钮：强制本次安全模式（下次启动恢复正常判断）
  let forceSafe = false
  try {
    forceSafe = localStorage.getItem('bootguard-force-safe') === '1'
    if (forceSafe) localStorage.removeItem('bootguard-force-safe')
  } catch {
    forceSafe = false
  }
  if (guard.safeMode || forceSafe) {
    safeMode = true
    // 清可疑缓存：WebView 会话存储 + Cache API + 检测方式重置回混合；
    // localStorage 只清杂项，保留 BootGuard 记录和启动诊断日志。
    // 账号与 config.yaml 不动——那是用户数据，绝不能因为启动失败就删掉。
    // 旧 fs 快照改名备份（mobile-fs-v1.bak.<时间戳>），本次用默认配置冷启动。
    try {
      const keep = new Set([BOOT_KEY, engine.DIAG_KEY])
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k) keys.push(k)
      }
      for (const k of keys) if (!keep.has(k)) localStorage.removeItem(k)
    } catch { /* 存储不可用就跳过 */ }
    try { sessionStorage.clear() } catch { /* ignore */ }
    try {
      await engine.withTimeout(
        (async () => {
          if (typeof caches !== 'undefined') {
            const keys = await caches.keys()
            await Promise.all(keys.map((k) => caches.delete(k)))
          }
        })(),
        5000,
        '清理缓存',
      )
    } catch { /* ignore */ }
    try {
      fsBackupKey = await engine.withTimeout(backupFsSnapshot(), 5000, '备份旧快照')
    } catch {
      fsBackupKey = null
    }
    try { await engine.withTimeout(Preferences.remove({ key: engine.MODE_KEY }), 5000, '重置检测方式') } catch { /* ignore */ }
    try { engine.recordDiag('safe-mode', `force=${forceSafe} fsBackup=${fsBackupKey || 'none'}`) } catch { /* ignore */ }
    // 注意：上面只清了杂项、没动 BootGuard 记录，所以不用像以前那样
    // 清完再 beginBoot 一次——beginBoot 记的 starting 还在。
  }
  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => {
      tab = (b as HTMLElement).dataset['tab'] as Tab
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b))
      render()
    })
  })
  engine.onEngineChange(() => render())
  // 构建信息后台读，不阻塞启动（「我的」页版本水印用）
  void loadBuildMeta()
  // 先渲染骨架屏 + 进度，再后台启动引擎
  render()
  try {
    await engine.bootEngine({ autoStartListeners: !safeMode })
  } catch (e: any) {
    fatalError = e.message || '启动失败'
  }
  // D3：booted 判定点 = 本地段完成 + 首次 render() 成功；markRunning 同步提前，
  // 不再等网络段、也不再等 1500ms 防闪烁等待。
  if (!fatalError && engine.getStatus().booted) {
    try {
      render()
      try { markRunning(localStorage, Date.now()) } catch { /* ignore */ }
      try { engine.recordDiag('first-render', `${Date.now() - bootStartedAt}ms`) } catch { /* ignore */ }
    } catch (e: any) {
      fatalError = `首屏渲染失败：${e.message || '未知错误'}，请点“重试启动”。`
      render()
    }
  }
  clearInterval(hbTimer)
  // 核心状态最短保持 1500ms，防启动闪烁
  const wait = remainingHold(bootStartedAt, Date.now())
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  render()
  if (safeMode && !fatalError) {
    toast('安全模式：已清理可疑缓存，旧数据已备份、账号未删；监听未自动启动，请手动扫描一次')
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void boot()
})
