/**
 * 安卓-only 与 v3.23.19 UI/UX 修复回归测试：
 * - iOS 发行面下线（无 iOS 工程 / 工作流 / 分享入口 / 依赖）
 * - 位置签到入口、状态卡、通知权限与告警拆分、对比度、文案、无障碍、多账号、时间、TTL 等修复钉住
 *
 * 不联网：直接读源码 / 产物断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8').replace(/\r\n/g, '\n')
const app = read('mobile', 'src', 'app.ts')
const engine = read('mobile', 'src', 'engine.ts')
const html = read('mobile', 'src', 'index.html')
const layout = read('mobile', 'src', 'styles', 'layout.css')
const cards = read('mobile', 'src', 'styles', 'components', 'cards.css')
const tokens = read('mobile', 'src', 'styles', 'tokens.css')
const themes = read('mobile', 'src', 'styles', 'themes.css')
const overlays = read('mobile', 'src', 'styles', 'components', 'overlays.css')
const mine = read('mobile', 'src', 'styles', 'components', 'mine.css')

test('只保留安卓正式版与安卓预览版：iOS 工程 / 工作流 / 依赖 / 分享入口已移除', () => {
  assert.ok(!fs.existsSync(path.join(repoRoot, 'mobile', 'ios')), 'mobile/ios 目录应已删除')
  assert.ok(!fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'build-ios.yml')), 'iOS 工作流应已删除')
  assert.ok(!fs.existsSync(path.join(repoRoot, 'tests', 'mobile-ios.test.js')), 'iOS 专属测试应已删除')
  const pkg = JSON.parse(read('mobile', 'package.json'))
  assert.ok(!pkg.devDependencies?.['@capacitor/ios'], 'mobile/package.json 不应再有 @capacitor/ios')
  assert.ok(!app.includes('iOS 版'), '分享弹窗 / 文案不应再出现 iOS 版')
  assert.ok(!app.includes('IOS_GUIDE_URL'), '不应再保留 iOS 安装向导地址')
  assert.ok(!app.includes('ALTSTORE_SOURCE_URL'), '不应再保留 AltStore 源地址')
  assert.ok(!app.includes('requestScreenWakeLock'), '不应再保留 iOS 屏幕常亮逻辑')
  assert.ok(app.includes("name: '安卓正式版'") && app.includes("name: '安卓预览版'"), '分享面板应保留安卓正式版与预览版')
  assert.ok(!read('scripts', 'release.mjs').includes('mobile/ios'), '发版脚本不应再改 iOS 工程版本号')
  const config = read('mobile', 'capacitor.config.ts')
  assert.ok(!/\bios:\s*\{/.test(config), 'Capacitor 配置不应再有 ios 段')
})

test('P1：位置签到入口 / 通知不再指向不生效的常用位置', () => {
  assert.ok(html.includes('课程签到位置'), '首页入口应改名为课程签到位置')
  assert.ok(app.includes("switchTab('courses')"), '点入口应跳到课程页')
  assert.ok(!app.includes("byId('btnModeLocation')?.addEventListener('click', () => openSheet({ kind: 'locations' }))"))
  assert.ok(engine.includes('请在「课程」页给这门课点「设置位置」'), '位置通知应指引课程页 / 卡片')
  assert.ok(!engine.includes('签到 → 位置签到'), '通知不应再指向首页旧入口')
  assert.ok(app.includes('常用位置仅作选点参考，不会直接用于自动签到'), '常用位置表单应说明用途')
})

test('P1：状态卡不遮断连、反映自动完成/预设数量、通知关闭可见', () => {
  assert.ok(app.includes('const imIssue = !st.imConnected || failedIm > 0'), '有待处理时也要判断通道异常')
  assert.ok(app.includes('另有签到通道异常'), '有待处理时应同时提示通道异常')
  assert.ok(app.includes('const autoOn = cfg?.geo?.autoSign !== false'), '状态卡要读取自动完成开关')
  assert.ok(app.includes('presetCount'), '状态卡要统计已设位置课程数')
  assert.ok(app.includes('普通/拍照/手势等不代签'), '状态卡应说明不代签的类型（含手势）')
  assert.ok(app.includes('系统通知未开启'), '状态卡应提示通知权限未开启')
})

test('P1：语义色对比度 token 与派生', () => {
  for (const t of ['--emerald-ink', '--amber-ink', '--danger-ink']) {
    assert.ok(tokens.includes(t), `浅色 tokens 缺少 ${t}`)
    assert.ok(themes.includes(t), `深色主题缺少 ${t}`)
  }
  assert.ok(cards.includes('.pill-ok { background: var(--emerald-soft); color: var(--emerald-ink); }'))
  assert.ok(cards.includes('.pill-bad { background: var(--danger-soft); color: var(--danger-ink); }'))
  assert.ok(cards.includes('.pill-warn { background: var(--amber-soft); color: var(--amber-ink); }'))
})

test('P1：免责声明 / 关于页 / 签退说明与实际功能一致', () => {
  assert.ok(!app.includes('只做三件事'), '免责声明不能再说只做三件事')
  assert.ok(app.includes('位置签到可按课程预设位置自动提交'), '免责声明应写明位置签到自动提交')
  assert.ok(app.includes('二维码签到需你扫码确认后提交'), '免责声明应写明二维码签到')
  assert.ok(!app.includes('手势签到会在检测到后'), '免责声明不应再宣称手势签到会自动完成')
  assert.ok(app.includes('普通 / 拍照 / 手势等暂不支持的签到不代签'), '免责声明应写明手势等暂不支持类型不代签')
  assert.ok(app.includes("confirmLabel: '打开网页版'"), '签退确认按钮应明确打开的是网页版')
})

test('P1：通知权限按结果判断、异常告警独立开关、失败不静默吞', () => {
  assert.ok(engine.includes("notifGranted = r?.display === 'granted'"), '通知权限必须按 display 判断')
  assert.ok(engine.includes('export async function requestNotificationPermission()'), '应提供重新申请通知权限入口')
  assert.ok(engine.includes("if (opts?.alert)") && engine.includes('config?.notify?.alerts === false'), '异常告警应独立开关')
  assert.ok(engine.includes('系统通知发送失败'), '通知发送失败应写日志而不是空 catch')
  assert.ok(app.includes('data-notify-alerts') && app.includes('异常告警'), '设置页应有异常告警开关')
  assert.ok(app.includes('btn-notify-perm') && app.includes('系统通知权限'), '设置页应显示通知权限与开启入口')
  assert.ok(app.includes('btn-keepalive-open'), '设置页应提供后台运行权限常驻入口')
  assert.ok(app.includes('后台运行权限'), '设置页应显示后台运行权限')
})

test('P1：可交互行 / 弹窗 / Toast / 底栏无障碍语义与焦点', () => {
  assert.ok(app.includes('role="button" tabindex="0"'), '可点行应有 role/tabindex')
  assert.ok(app.includes("role=\"dialog\" aria-modal=\"true\""), '弹窗应有 dialog 语义')
  assert.ok(app.includes("modalState.ariaLabel || modalState.title"), '弹窗应有 aria-label')
  assert.ok(app.includes("t.setAttribute('role', 'status')"), 'Toast 应有 status 语义')
  assert.ok(app.includes("n.setAttribute('aria-current', 'page')"), '底栏应有 aria-current')
  assert.ok(app.includes('function trapFocusIn('), '应有焦点陷阱')
  assert.ok(app.includes('syncBackgroundInert'), '弹层打开时背景应 inert')
  assert.ok(app.includes('restoreFocus('), '关闭弹层应还原焦点')
  assert.ok(app.includes('查看连接状态：'), '状态胶囊 aria-label 应包含可见文字')
  assert.ok(overlays.includes('-webkit-user-select: text') && overlays.includes('user-select: text'), '详情正文应允许复制')
  assert.ok(!html.includes('user-scalable=no'), '不应禁用页面缩放')
})

test('P2：课程失败可感知、空态区分与 CTA、lastScanError 真实赋值', () => {
  assert.ok(engine.includes('lastScanError = courseErrorText(e)'), '课程拉取失败要写入 lastScanError')
  assert.ok(engine.includes('lastScanError = null'), '课程刷新成功要清空错误')
  assert.ok(app.includes("action: '' | 'retry' | 'add' | 'start' | 'refresh'"), '状态卡应支持刷新课程动作')
  assert.ok(app.includes('课程列表同步失败'), '首页应显示课程同步失败状态')
  assert.ok(app.includes('去课程页设置签到位置'), '空态应有 CTA')
  assert.ok(app.includes('还没有签到记录'), '保留空态文案')
})

test('P2：多账号汇总、时间不截断、最近 5 条提示、过期入口与二维码 TTL', () => {
  assert.ok(app.includes('function summarizeAidHistory('), '应按活动汇总多账号结果')
  assert.ok(app.includes('accountsSummaryHtml('), '详情应逐账号展示结果')
  assert.ok(cards.includes('-webkit-line-clamp: 2'), '记录副文案允许两行，时间不再被截断')
  assert.ok(app.includes('仅显示最近 5 个签到活动'), '最近签到被截断时应提示')
  assert.ok(app.includes('expired || allOk ? chev : action'), '过期/成功卡片应有可点击提示箭头')
  assert.ok(read('src', 'providers', 'sign-state.ts').includes('export const PENDING_TTL = 10 * 60 * 1000'), '二维码待处理 TTL 应改为 10 分钟')
  assert.ok(app.includes('约 10 分钟有效'), '二维码卡片应说明有效期')
})

test('P2：删除降权、我的页设置与重新登录、错误中文化、输入失焦补渲染', () => {
  assert.ok(app.includes('data-relogin-acc') && app.includes("kind: 'addAccount', prefill: username, relogin: true"), '账号信息应有重新登录')
  assert.ok(!app.includes('id="btn-mine-settings"'), '我的页设置入口只保留右上角一处，不再重复放「更多」设置行')
  assert.ok(app.includes('acct-status') && app.includes('stateText'), '账号状态应有文字标签')
  assert.ok(app.includes('function humanizeLoginError('), '登录 / 刷新错误应中文化')
  assert.ok(app.includes('renderDeferred') && app.includes("addEventListener('focusout'"), '输入期间跳过的渲染应在失焦后补一次')
  assert.ok(app.includes('btn-danger-soft'), '详情删除按钮应降权')
  assert.ok(app.includes('class="form-hint"') && app.includes('不会上传到任何服务器'), '添加账号应有隐私说明')
  assert.ok(!app.includes('inputmode="numeric"'), '账号输入不应限制数字键盘')
})

test('P3：小字号 / 主题预览 / 分享触控 / Toast 停留 / 分享入口收敛', () => {
  assert.ok(cards.includes('font-size: max(0.75rem, 11.5px)'), '胶囊小字应提升到 12px 基准')
  assert.ok(layout.includes('font-size: max(0.75rem, 11.5px)'), '底栏标签应提升到 12px 基准')
  assert.ok(overlays.includes('min-height: 44px') && overlays.includes('height: 44px'), '分享弹窗按钮应为 44px')
  assert.ok(overlays.includes('gap: 12px'), '分享底部按钮间距应加大')
  assert.ok(layout.includes('.engine-status::after'), '状态胶囊应扩大热区')
  assert.ok(app.includes('tone === \'error\' ? 4200 : 2600'), '错误 Toast 应停留更久')
  assert.ok(app.includes('el.onclick = () =>'), 'Toast 应支持点击收起')
  assert.ok(app.includes("setHeaderVisible(shareBtn, next === 'checkin')"), '分享按钮只保留在签到页')
  assert.ok(app.includes("aria-pressed"), '色板应同步 aria-pressed')
  // 右上角分享：每次打开实时同步最新安卓正式版链接，分享文案去掉「纯开源无广告」
  assert.ok(app.includes('fetchLatestStableApk()'), '分享弹窗每次打开应实时拉取最新正式版安卓包直链')
  assert.ok(app.includes('data-share-stable="1"'), '分享弹窗应就地更新安卓正式版下载链接')
  assert.ok(!app.includes('纯开源无广告'), '复制分享文案不应再包含「纯开源无广告」')
  const updateTs = read('mobile/src/update.ts')
  assert.ok(updateTs.includes('export async function fetchLatestStableApk'), 'update.ts 应导出最新安卓包链接拉取方法')
  assert.ok(updateTs.includes('VERSION_JSON_URL'), '拉取最新安卓包链接应支持 version.json 限流兜底')
})

test('排版复查：分组页切回不串内容、签到时间不拆行、长说明不省略', () => {
  assert.ok(app.includes("setHtmlIfChanged(body, 'sectionBody'"), '分组页共用容器应使用固定缓存键，避免切回旧分组时保留上一页内容')
  assert.ok(!app.includes('section:${id}'), '不能按分组 id 做缓存键')
  assert.ok(app.includes('<span class="nowrap">${fmtTime(r.timestamp)}</span>'), '签到时间应整体不换行，避免日期与时间被拆到两行')
  assert.ok(app.includes('<span class="nowrap">${fmtTime(rec.timestamp)}</span>'), '待处理结果卡的时间也要整体不换行')
  assert.ok(layout.includes('.nowrap { white-space: nowrap; }'), '应有通用 .nowrap 工具类')
  assert.ok(mine.includes('.history-main .nowrap'), '样式里应有 .history-main .nowrap')
  assert.ok(app.includes('grow-s is-wrap') && app.includes('异常告警') && app.includes('位置签到自动完成'), '长说明副标题应允许折行，不能被省略号截断')
  assert.ok(app.includes('另有签到通道异常') && !app.includes('另有签到通道异常，请点「重新连接」'), '有待处理 + 通道异常时文案应收紧，避免被状态卡两行截断')
})
