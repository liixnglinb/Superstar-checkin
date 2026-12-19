/**
 * 回归测试：只覆盖纯逻辑（无需网络与账号），用 Node 内置 test runner 跑。
 *
 *   npm run build && node --test tests/
 *
 * 为什么要留这些用例：
 * - shouldPollActivity 是 2026-09-19 修复「classId 取错导致轮询全量失效」时的配套闸门，
 *   它一旦回归失效，修好 classId 后会一次性把 42 个历史签到当成新签到触发。
 * - decodeQrContent 的正则是二维码签到的唯一入口，编码大小写/参数顺序变过就会静默漏签。
 */
const test = require('node:test')
const assert = require('node:assert')

const { shouldPollActivity } = require('../build/core/course.js')
const { QR_REGEX } = require('../build/constants.js')

test('shouldPollActivity：进行中的签到要处理', () => {
  const now = Date.now()
  assert.equal(shouldPollActivity({ endTime: now + 600000, status: 1 }, now), true)
  assert.equal(shouldPollActivity({ endTime: now + 600000, status: 3 }, now), true)
})

test('shouldPollActivity：已结束的签到要跳过（不应重签历史活动）', () => {
  const now = Date.now()
  assert.equal(shouldPollActivity({ endTime: now - 1000, status: 2 }, now), false)
  assert.equal(shouldPollActivity({ endTime: now - 86400000, status: 2 }, now), false)
})

test('shouldPollActivity：缺 endTime 时用 status 兜底', () => {
  const now = Date.now()
  assert.equal(shouldPollActivity({ endTime: 0, status: 2 }, now), false)
  // status 未知时不误杀，交给后续流程判断
  assert.equal(shouldPollActivity({ endTime: 0, status: 0 }, now), true)
  assert.equal(shouldPollActivity({ endTime: 0, status: 1 }, now), true)
})

test('shouldPollActivity：endTime 恰为当前时刻视为已结束', () => {
  const now = Date.now()
  assert.equal(shouldPollActivity({ endTime: now, status: 1 }, now), false)
})

test('QR_REGEX：能解出学习通签到码的 aid 与 enc', () => {
  const url = 'https://mobilelearn.chaoxing.com/newsign/preSign?SIGNIN:e?aid=1234567&enc=ABCDEF0123'
  const m = url.match(QR_REGEX)
  assert.ok(m, '应匹配签到码')
  assert.equal(m[3], '1234567')
  assert.equal(m[5], 'ABCDEF0123')
})

test('QR_REGEX：enc 为小写 hex 时也要匹配', () => {
  const url = 'SIGNIN:e?aid=7654321&enc=abcdef0123'
  const m = url.match(QR_REGEX)
  assert.ok(m, '小写 hex 应匹配')
  assert.equal(m[5], 'abcdef0123')
})

const { CheckinEngine, humanizeSignResult, extractAnalysisCode, buildDeviceCode } = require('../build/core/checkin-engine.js')

test('手势签到已下线：不再代签手势，也不保留手势引擎/待处理入口', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const engineSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'checkin-engine.ts'), 'utf8')
  const mobileEngine = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'src', 'engine.ts'), 'utf8')
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'src', 'app.ts'), 'utf8')
  assert.equal(CheckinEngine.gestureCheckin, undefined, '手势签到引擎方法应已移除')
  assert.equal(CheckinEngine.checkGestureSignCode, undefined, '手势预校验方法应已移除')
  assert.ok(!/case 3:/.test(engineSrc), 'getDetail 不应再单独处理手势(otherId=3)')
  assert.ok(!engineSrc.includes('gestureCode'), '核心引擎不应残留手势签到字段')
  assert.ok(!mobileEngine.includes('signPendingGesture'), '移动端引擎不应残留手势签到入口')
  assert.ok(!appSrc.includes('data-pending-gesture'), '界面不应残留手势签到按钮')
  assert.ok(!appSrc.includes('gesture-pad'), '界面不应残留手势九宫格')
  assert.ok(appSrc.includes('普通/拍照/手势等不代签'), '状态卡应说明手势等类型不代签')
})

test('qrCheckin：要求位置但无课程预设位置时直接提示未签到，不发无效提交', async () => {
  const account = { username: 'u', name: '测试', uid: 1, fid: 0, cookie: 'x' }
  const qMsg = await CheckinEngine.qrCheckin(account, '1', 'abcdef', {
    courseId: 1001,
    requireLocation: true,
    configLocations: [],
  })
  assert.ok(qMsg.includes('本次二维码签到要求位置'), '二维码要求位置且缺预设时应明确提示')
})

test('UI 与性能/资源泄漏回归闸门：storage 保护、扫码清理、glass 级联、历史快照、空弹层防锁死', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n')

  const { AccountManager } = require('../build/providers/account-manager.js')
  const am = new AccountManager([])
  assert.equal(typeof am.stopAutoRefresh, 'function', 'AccountManager 应提供 stopAutoRefresh 释放定时器')
  am.startAutoRefresh(60000, { initialDelayMs: 60000, checkOnly: true })
  am.stopAutoRefresh()

  const mobileFs = read('mobile', 'src', 'mobile-fs.ts')
  const catchPart = mobileFs.slice(mobileFs.indexOf('} catch (e: any) {'), mobileFs.indexOf('export async function backupFsSnapshot'))
  assert.ok(!catchPart.includes('__onWrite(scheduleFlush)'), 'initMobileFs 失败分支不能挂回存钩子，防止覆盖旧快照')
  assert.ok(mobileFs.includes('visibilitychange') && mobileFs.includes('flushInFlight'), '应支持切后台落盘与串行回存')

  const scanner = read('mobile', 'src', 'scanner.ts')
  assert.ok(scanner.includes('activeScannerClose'), '重入 openScanner 必须先关闭旧扫码实例')
  assert.ok(scanner.includes('const mySession = ++session'), 'startCamera 必须在 await 前捕获 session 代次')

  const glassCss = read('mobile', 'src', 'styles', 'glass.css')
  assert.ok(glassCss.includes('--glass-filter: none;'), 'data-glass="none" 必须把 backdrop-filter 置为 none')
  assert.ok(
    glassCss.indexOf('@supports not (color: color-mix') > glassCss.indexOf('[data-glass="ultra"] {'),
    '@supports not 兜底必须排在 [data-glass="ultra"] 之后，避免旧内核下被覆盖',
  )

  const tileMap = read('mobile', 'src', 'tile-map.ts')
  assert.ok(tileMap.includes('hasPointerCapture'), 'tile-map 释放指针捕获前应做异常与状态保护')

  const app = read('mobile', 'src', 'app.ts')
  assert.ok(app.includes('historySheetSnapshot'), '全部签到记录弹层应锁定列表快照防止索引偏移')
  assert.ok(app.includes('if (sheetState && !html)'), '空 sheetHtml 时必须清掉 sheetState，防止 inert 锁死')
  assert.ok(app.includes('diag-log-list'), '诊断日志刷新应就地更新节点，不再重建折叠面板')
})

test('extractAnalysisCode：从 analysis 页里抠出 analysis2 需要的 code', () => {
  // 实测页面格式：code='+'<hex>'
  assert.equal(extractAnalysisCode(`<script>var code='+'a1b2c3d4';</script>`), 'a1b2c3d4')
  // 兼容不带内层引号的旧格式
  assert.equal(extractAnalysisCode(`code='+9f8e7d6c'`), '9f8e7d6c')
  assert.equal(extractAnalysisCode('<html>无分析码</html>'), '')
})

test('buildDeviceCode：同一账号稳定、不同账号不同且非空', () => {
  const a = buildDeviceCode('1001|42')
  const b = buildDeviceCode('1002|42')
  assert.ok(a.length >= 32, '设备码长度不能太短')
  assert.equal(a, buildDeviceCode('1001|42'), '同一账号设备码应稳定')
  assert.notEqual(a, b, '不同账号设备码应不同')
})

test('humanizeSignResult：定位校验 / 环境异常要翻成人话，成功与范围提示原样返回', () => {
  const blocked = humanizeSignResult('locationAuthError_LCR001')
  assert.ok(blocked.includes('locationAuthError_LCR001'), '要保留平台原始返回码')
  assert.ok(blocked.includes('学习通 App'), '要告诉用户去哪里签')
  const env = humanizeSignResult('签到环境异常，请重新进入签到页')
  assert.ok(env.includes('签到环境异常'), '要保留平台原话')
  assert.ok(humanizeSignResult('validate').includes('验证码'))
  assert.ok(humanizeSignResult('faceFail_2').includes('人脸'))
  // 成功与「不在范围内」不能被改写，否则三角定位与成功判定会失灵
  assert.equal(humanizeSignResult('success'), 'success')
  assert.equal(
    humanizeSignResult('不在可签到范围内，距教师指定签到地点 356 米'),
    '不在可签到范围内，距教师指定签到地点 356 米',
  )
})
