/**
 * 位置签到交互回归测试：
 * 1. 选完位置后卡片不撤、先显示「正在签到」，签上了才撤；
 * 2. 位置签到失败回到「等用户重新选位置」，不再自动重试；
 * 3. 新增「位置签到自动完成」开关（关 = 每次手动选位置，开 = 只自动签预设好位置的课程）。
 *
 * 不联网、不碰真实账号：行为类用 sign-state 的本地接口，引擎与界面用源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const build = (...p) => path.join(repoRoot, 'build', ...p)
const src = (...p) => path.join(repoRoot, 'src', ...p)
const mobileSrc = (...p) => path.join(repoRoot, 'mobile', 'src', ...p)

/** 读源码并把换行统一成 LF（仓库里文件可能是 CRLF） */
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

/** 截出某个函数源码（从声明行到收尾的 `}` 为止） */
function fnBody(source, signature, closer = '\n}\n') {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, `源码里找不到 ${signature}`)
  const end = source.indexOf(closer, start)
  assert.ok(end > start, `${signature} 没有收尾`)
  return source.slice(start, end)
}

const state = require(build('providers', 'sign-state.js'))
const { defaultConfig } = require(build('providers', 'config.js'))

test('sign-state：peekPendingLocation 只读不删（签到期间卡片要一直在）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-geo-'))
  state.initSignState(dir)
  state.setPendingLocation('9001', { courseId: 1, classId: 2, courseName: '位置课' })

  const info = state.peekPendingLocation('9001')
  assert.ok(info)
  assert.equal(info.courseName, '位置课')
  // 只读：还在待处理列表里，再读一次拿得到
  assert.equal(state.listPendingLocation().length, 1)
  assert.ok(state.peekPendingLocation('9001'))
  // 不存在的 aid 返回 null，且不影响已有项
  assert.equal(state.peekPendingLocation('不存在的活动'), null)
  assert.equal(state.listPendingLocation().length, 1)

  state.removePendingLocation('9001')
  assert.equal(state.peekPendingLocation('9001'), null)
  assert.equal(state.listPendingLocation().length, 0)
})

test('已过期的待处理签到不计入顶部待处理提示', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-expired-pending-'))
  const old = Date.now() - state.PENDING_TTL - 60 * 1000
  fs.writeFileSync(
    path.join(dir, 'sign-state.json'),
    JSON.stringify({
      processedAids: [],
      failCounts: {},
      pendingQr: { 'expired-qr-1': { courseName: '已过期二维码课', createdAt: old } },
      pendingLocation: {
        'expired-loc-1': {
          courseId: 1,
          classId: 2,
          courseName: '已过期位置课',
          createdAt: Date.now() - state.PENDING_LOCATION_TTL - 60 * 1000,
        },
      },
    }),
  )
  state.initSignState(dir)
  const qr = state.listPendingQr().find((x) => x.aid === 'expired-qr-1')
  const loc = state.listPendingLocation().find((x) => x.aid === 'expired-loc-1')
  assert.ok(qr?.info?.expired, '过期的二维码卡片仍应保留在列表里')
  assert.ok(loc?.info?.expired, '过期的位置卡片仍应保留在列表里')
  assert.equal(state.hasPendingQr(), false, '过期二维码不能再算有待处理签到')
  state.resolvePendingQr('expired-qr-1')
  state.removePendingLocation('expired-loc-1')

  const app = readSource(mobileSrc('app.ts'))
  const status = fnBody(app, 'function renderStatus(): void {')
  assert.ok(status.includes('pendingList().filter((p: any) => !p.expired)'), '顶部状态要先过滤掉已过期签到')
  assert.ok(status.includes('activePending.length > 0'), '待处理数量只看未过期签到')
  assert.ok(!status.includes('pendingList().length > 0'), '不能把所有待处理项（含过期）都算进顶部提示')
  assert.ok(!status.includes('st.hasPendingQr'), '顶部提示不能直接用包含过期的 hasPendingQr 兜底')
})

test('默认配置：位置签到自动完成默认开启', () => {
  assert.equal(defaultConfig().geo.autoSign, true)
})

test('src/types/index.ts：geo.autoSign 开关字段', () => {
  const source = readSource(src('types', 'index.ts'))
  assert.ok(source.includes('autoSign?: boolean'), '配置类型里应有 geo.autoSign')
})

test('mobile/src/engine.ts：选完位置先显示「正在签到」，签上才撤卡片', () => {
  const source = readSource(mobileSrc('engine.ts'))
  const fn = fnBody(source, 'export async function signPendingLocation(')
  assert.ok(fn.includes('peekPendingLocation(aid)'), '应先只读待处理项')
  assert.ok(!fn.includes('const info = removePendingLocation(aid)'), '不能在签到前就把卡片撤掉')
  assert.ok(fn.includes('signingAids.add(aid)'), '签到期间要标记为正在签到')
  assert.ok(fn.includes('signingAids.delete(aid)'), '结束后要清掉正在签到标记')
  assert.ok(
    fn.includes('results.length > 0 && results.every((r) => r.success)') && fn.includes('removePendingLocation(aid)'),
    '全部账号都签上才撤卡片（2026-12-16：部分成功时失败账号要能重新选位置重签）',
  )
  assert.ok(fn.includes('retryFailedOnly: true'), '重选位置 / 再试一次时只补签上次失败的账号')
  // 界面能拿到「正在签到 / 已排队 / 上次没签上」三种状态
  assert.ok(source.includes('signing: signingAids.has(aid)'))
  assert.ok(source.includes('queued: queuedLocationTimers.has(aid)'))
  assert.ok(source.includes('failed: failedLocationAids.has(aid)'))
})

test('mobile/src/engine.ts：位置签到失败回到待选位置，不再自动重试', () => {
  const source = readSource(mobileSrc('engine.ts'))
  const runSign = fnBody(source, 'const runSign = async (): Promise<CheckinResult[]> => {', '\n    }\n')
  assert.ok(runSign.includes('requeueNeedLocation(aid, courseId, classId, courseName)'), '失败应重新登记为待选位置')
  assert.ok(!runSign.includes('allowRetryOnFailure'), '位置签到失败不能再自动重试')
  assert.ok(source.includes('activityType === \'location\' || opts?.immediate'), '异常路径同样不自动重试')
  assert.ok(
    source.includes('function requeueNeedLocation(') && source.includes('failedLocationAids.add(aid)'),
    '失败要标记成「可重新选择位置」',
  )
})

test('mobile/src/engine.ts：位置签到自动完成开关（关 = 每次手动选位置）', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('export function locationAutoSign(): boolean'))
  assert.ok(source.includes('return config?.geo?.autoSign !== false'), '默认开启')
  assert.ok(
    source.includes('if (!opts?.immediate && (!locationAutoSign() || !hasLocation))'),
    '关掉开关或没有预设位置都要让用户手动选；手动选了位置则直接签',
  )
  const retryFn = fnBody(source, 'export async function retryPendingLocationSignins(')
  assert.ok(retryFn.includes('if (!locationAutoSign()) return'), '关掉开关后保存位置不再自动重放')
  assert.ok(!retryFn.includes('removePendingLocation(aid)'), '重放时不能先把卡片撤掉')
})

test('mobile/src/app.ts：卡片显示「正在签到」，签完后原地变成结果卡', () => {
  const source = readSource(mobileSrc('app.ts'))
  const fn = fnBody(source, 'function pendingHtml(): string {')
  assert.ok(fn.includes('正在签到'), '签到期间卡片要显示正在签到')
  assert.ok(fn.includes("${signing ? ' disabled' : ''}"), '签到期间按钮禁用')
  assert.ok(fn.includes('重新选择位置'), '失败后按钮改成重新选择位置')
  // 卡片尺寸与签到完成后的记录卡一致：同一套 .activity-list + .list-item.history-row 结构
  assert.ok(fn.includes('class="list-item history-row is-tappable"'), '卡片结构要和签到记录一致')
  assert.ok(fn.includes('<div class="activity-list">'), '容器要和签到记录一致')
  // 签完后原地变成结果卡：状态写进 data-pending-state，头像从课程头像换成账号头像
  assert.ok(fn.includes('data-pending-state'), '卡片要带状态，供切换动画与结果卡使用')
  assert.ok(fn.includes('avatarHtml({ avatar: acc?.avatar'), '签完后头像换成账号头像')
  // 老师指定的地址 / 可签到范围放进详情，不占卡片外面
  assert.ok(!fn.includes('老师指定：'), '老师地址不要显示在卡片外面')
})

test('mobile/src/app.ts：签完的卡片留在原位，不在「最近签到」里重复出现', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes('const pendingSnapshots = new Map<string, any>()'), '要记住待处理卡片快照')
  assert.ok(source.includes('function pendingCards(): any[]'), '要有「待处理 + 已签完留在原位」的卡片列表')
  assert.ok(source.includes('function latestRecordOf('), '要能按活动编号找到签到记录')
  assert.ok(source.includes('function settledCardAids(): Set<string>'), '要能算出已经原地变成结果卡的 aid')
  assert.ok(source.includes('const inPlace = settledCardAids()'), '最近签到里要排除已经原地显示的记录')
  assert.ok(source.includes('function animatePendingCards(): void'), '状态切换要有入场动画')
  assert.ok(source.includes('animatePendingCards()'), '重绘后要触发入场动画')
  assert.ok(source.includes("kind: 'pendingDetail'; aid: string"), '卡片要能点开详情')
  assert.ok(source.includes("if (s.kind === 'pendingDetail')"), '详情弹层要能渲染')
  assert.ok(source.includes('老师指定'), '详情里要有老师指定的地址')
  assert.ok(source.includes('可签到范围'), '详情里要有可签到范围')
})

test('mobile/src/app.ts：签完的卡片不会卡在「正在签到」（2026-12-16 真机实测）', () => {
  const source = readSource(mobileSrc('app.ts'))
  const fn = fnBody(source, 'function pendingCards(): any[] {')
  assert.ok(
    fn.includes('pendingSnapshots.set(String(p.aid), { ...p, signing: false, queued: false })'),
    '快照不能带上「正在签到 / 已排队」',
  )
  assert.ok(
    fn.includes('items.push({ ...snap, settled: true, record: rec, signing: false, queued: false })'),
    '留在原位的卡片不能是签到中',
  )
})

test('取消长按删除，改为详情底部「关闭 / 删除」并弹确认', () => {
  const app = readSource(mobileSrc('app.ts'))
  assert.ok(!app.includes('function bindLongPress('), '不应再保留长按删除绑定')
  assert.ok(!app.includes('bindCardLongPress'), '不应再绑定卡片长按删除')
  assert.ok(app.includes('function confirmDeleteCard('), '删除前要弹确认')
  const engine = readSource(mobileSrc('engine.ts'))
  assert.ok(engine.includes('export function deleteHistoryByAid('), '引擎要能按活动删记录')
  assert.ok(engine.includes('export function deleteHistoryAt('), '引擎要能删单条记录')
  assert.ok(engine.includes('export function dismissPendingLocation('), '未签到的卡片删除时要撤掉待处理项')
  const handler = readSource(src('handlers', 'checkin-handler.ts'))
  assert.ok(handler.includes('deleteHistoryByAid(aid: string): number'), '处理器要能按活动删记录')
  assert.ok(handler.includes('deleteHistoryAt(timestamp: number, account: string): boolean'), '处理器要能删单条记录')
  // 点「删除」先让确认框收起来，删除与重绘延后一帧：点下去那一下不卡
  const del = fnBody(app, 'function confirmDeleteCard(')
  assert.ok(del.includes('window.setTimeout'), '删除与重绘要延后，别卡住点击')
  // 两种详情弹层底部都固定两个按钮：关闭 + 删除
  const historyStart = app.indexOf("if (s.kind === 'historyDetail') {")
  const pendingStart = app.indexOf("if (s.kind === 'pendingDetail') {", historyStart)
  const courseStart = app.indexOf('// 课程详情', pendingStart)
  const history = app.slice(historyStart, pendingStart)
  const pending = app.slice(pendingStart, courseStart)
  for (const [name, sheet] of [['签到记录详情', history], ['待处理签到详情', pending]]) {
    assert.ok(sheet.includes('sheet-detail-actions'), `${name} 底部要有两个并排按钮`)
    assert.ok(sheet.includes('data-sheet-close'), `${name} 底部要有「关闭」`)
    assert.ok(sheet.includes('data-sheet-delete-card'), `${name} 底部要有「删除」`)
  }
  assert.ok(app.includes("root.querySelectorAll('[data-sheet-delete-card]')"), '删除按钮要绑定点击事件')
  assert.ok(app.includes('confirmDeleteCard({'), '点删除后要调用确认删除')
  // 签到成功的卡片详情里不再给「重新选择位置」
  assert.ok(pending.includes('expired || allOk'), '成功卡片的详情不给重签按钮')
})

test('顶栏随页面滚动；底栏滚动时不再切换透明度', () => {
  const html = readSource(path.join(repoRoot, 'mobile', 'src', 'index.html'))
  const mainStart = html.indexOf('<main class="app-main" id="appMain">')
  const headerStart = html.indexOf('<header class="app-header">')
  const panelStart = html.indexOf('<section class="tab-panel is-active" data-tab="checkin"')
  assert.ok(mainStart >= 0 && headerStart > mainStart, '顶栏要放进主滚动区里，跟页面内容一起滚动')
  assert.ok(headerStart < panelStart, '顶栏要在主滚动区的最上面')
  assert.ok(!html.includes('home-fold'), '不再需要顶部折叠容器')
  const css = readSource(path.join(repoRoot, 'mobile', 'src', 'styles', 'layout.css'))
  const headerRule = css.slice(css.indexOf('.app-header {'), css.indexOf('.header-left {'))
  assert.ok(!/position:\s*(absolute|fixed|sticky)/.test(headerRule), '顶栏不能再固定 / 悬浮在顶部')
  assert.ok(!css.includes('.app-header.is-collapsed'), '顶栏不应再有收起态')
  assert.ok(!css.includes('.app-main.is-fold-collapsed'), '主区不应再随顶栏折叠改变留白')
  const glass = readSource(path.join(repoRoot, 'mobile', 'src', 'styles', 'glass.css'))
  assert.ok(!glass.includes('html.is-scrolling'), '滚动时不能再切换底栏 / 顶栏的透明度与模糊')
  const app = readSource(mobileSrc('app.ts'))
  assert.ok(!app.includes('is-scrolling'), '不再挂滚动状态类切换玻璃样式')
  assert.ok(!app.includes('bindHomeFold'), '不再绑定顶部折叠逻辑')
  assert.ok(app.includes('m.scrollTop = 0'), '切 Tab 要回到顶部，让顶栏和页面开头可见')
})

test('签到提示不再是黑底：浅色胶囊 + 状态图标', () => {
  const app = readSource(mobileSrc('app.ts'))
  const fn = fnBody(app, "function toast(msg: string, tone: 'info' | 'error' = 'info'): void {")
  assert.ok(fn.includes('toast-ico'), '提示要带状态图标')
  assert.ok(fn.includes('is-error'), '失败提示要有自己的样式')
  const css = readSource(path.join(repoRoot, 'mobile', 'src', 'styles', 'components', 'overlays.css'))
  assert.ok(css.includes('.toast-ico'), '要有图标样式')
  assert.ok(!css.includes('var(--glass-toast-bg)'), '不再用黑底')
})

test('mobile/src/app.ts：设置里新增「位置签到自动完成」开关', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes('data-geo-auto'), '设置页应有开关')
  assert.ok(source.includes('位置签到自动完成'), '开关要有标题')
  assert.ok(source.includes('geo.autoSign = geo.autoSign === false'), '点按切换开关并写回配置')
})

test('排队中的自动签到落盘，重启后接着跑（不再吞活动）', () => {
  const engine = readSource(mobileSrc('engine.ts'))
  assert.ok(
    engine.includes('setPendingLocation(aid, { courseId, classId, courseName, auto: true })'),
    '排队等自动签时要把待处理项落盘',
  )
  assert.ok(
    engine.includes('export async function retryPendingLocationSignins(opts?: { onlyQueued?: boolean })'),
    '重放要能只挑「排了队但没提交过」的',
  )
  assert.ok(engine.includes('if (opts?.onlyQueued && !info.auto) continue'), '启动时不该重放上次没签上的')
  assert.ok(engine.includes('queuedLocationTimers.has(aid)) continue'), '已经在排队的不能重复重放')
  assert.ok(
    engine.includes('void retryPendingLocationSignins({ onlyQueued: true })'),
    '启动监听后要接着跑排队中的自动签到',
  )
  const state = readSource(path.join(repoRoot, 'src', 'providers', 'sign-state.ts'))
  assert.ok(state.includes('auto?: boolean'), '待处理项要能标记「排队等自动签」')
})
