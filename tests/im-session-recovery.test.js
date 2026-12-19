/**
 * IM 报错翻译 / 失败判定 / 会话失效恢复的回归测试。
 *
 * 背景（2026-12-10，真实账号连不上 IM 时查出来的三个 bug）：
 *  1) 界面把任何含 “token” 的报错都翻译成「登录态失效」，而环信换 token 被拒的报错本身就带 token；
 *  2) 引擎把 password-format（每次换 token 都会发的过程信息）当失败原因，握手超时后界面
 *     显示的是「IM 口令格式：hex，长度 32 字符……」；
 *  3) 会话失效后没有恢复路径：重新拉 IM 口令时的错误被吞成 null，监听器拿死会话一直重试，
 *     「重新连接」也只是拿同一个死会话再握手一次。
 */
const test = require('node:test')
const assert = require('node:assert')

const {
  humanizeImError,
  isImFailureDiagnostic,
  isSessionInvalidError,
} = require('../build/utils/im-status.js')

// —— 1. 报错翻译 ——

test('humanizeImError：环信拒绝 IM 口令不再被说成「登录态失效」', () => {
  const rejected =
    '环信拒绝了这个账号的 token：环信 token 换取被拒（HTTP 400：invalid_grant）：IM 口令可能已失效，请重启软件重新登录一次'
  const out = humanizeImError(rejected)
  assert.ok(!out.includes('登录态失效'), `还是被翻译成登录态失效：${out}`)
  assert.ok(out.includes('环信'), `没有指出是环信拒绝：${out}`)
})

test('humanizeImError：真正的会话失效仍然报「登录态失效」', () => {
  for (const s of [
    '本地没有这个账号的登录态，请重新登录一次',
    '拉取 IM 口令失败：获取用户信息失败: 0',
    'Request failed with status code 401',
    'cookie 已失效',
  ]) {
    assert.strictEqual(humanizeImError(s), '登录态失效，请重新登录该账号', `输入：${s}`)
  }
})

test('humanizeImError：超时 / 网络 / 口令格式 / 兜底保持原行为', () => {
  assert.strictEqual(humanizeImError('timeout of 10000ms exceeded'), '连接超时，请点「重新连接」重试')
  assert.strictEqual(humanizeImError('fetch failed'), '网络不通，请检查网络后重试')
  assert.strictEqual(
    humanizeImError('IM 口令格式：non-hex，长度 6 字符'),
    '签到推送通道暂时连不上，正在自动重试',
  )
  assert.strictEqual(humanizeImError(''), '')
  assert.strictEqual(humanizeImError('ETIMEDOUT'), '连接超时，请点「重新连接」重试')
})

test('humanizeImError：换 token 接口本身没通，不说成口令被拒', () => {
  const out = humanizeImError('换取环信 token 失败：Request failed with status code 500')
  assert.ok(out.includes('换取 IM 凭证失败'), out)
  assert.ok(!out.includes('登录态失效'), out)
})

// —— 2. 哪些诊断算失败 ——

test('isImFailureDiagnostic：过程信息不算失败，其余都算', () => {
  for (const code of ['password-format', 'token-ok', 'open-called', 'opened', 'reconnect']) {
    assert.strictEqual(isImFailureDiagnostic(code), false, `${code} 不该算失败`)
  }
  for (const code of [
    'no-password',
    'token-rejected',
    'token-error',
    'session-invalid',
    'closed',
    'error',
    'handshake-timeout',
  ]) {
    assert.strictEqual(isImFailureDiagnostic(code), true, `${code} 应该算失败`)
  }
})

// —— 3. 会话失效判定 ——

test('isSessionInvalidError：只有会话真的死了才算，超时 / 断网不算', () => {
  assert.strictEqual(isSessionInvalidError('获取用户信息失败: 0'), true)
  assert.strictEqual(isSessionInvalidError('登录态失效'), true)
  assert.strictEqual(isSessionInvalidError('timeout of 10000ms exceeded'), false)
  assert.strictEqual(isSessionInvalidError('fetch failed'), false)
  assert.strictEqual(isSessionInvalidError(''), false)
})

// —— 4. 监听器级：会话死 → session-invalid；超时 → 不发 session-invalid ——

const { ImListener } = require('../build/listeners/im-listener.js')

test('监听器：重新拉口令时会话已死 → 发 session-invalid，失败原因取得到', async () => {
  const listener = new ImListener()
  const diags = []
  listener.onDiagnostic = (d) => diags.push(d)
  listener['refreshImPassword'] = async () => {
    throw new Error('获取用户信息失败: 0')
  }

  await assert.rejects(() => listener['fetchToken'](), /登录态已失效/)
  assert.ok(
    diags.some((d) => d.code === 'session-invalid'),
    '没有发出 session-invalid 诊断',
  )
  assert.strictEqual(listener.getLastFailureDiagnostic()?.code, 'session-invalid')
  listener.dispose()
})

test('监听器：重新拉口令时只是超时 → 走 no-password，不报 session-invalid', async () => {
  const listener = new ImListener()
  const diags = []
  listener.onDiagnostic = (d) => diags.push(d)
  listener['refreshImPassword'] = async () => {
    throw new Error('timeout of 10000ms exceeded')
  }

  await assert.rejects(() => listener['fetchToken'](), /未拿到 IM 加密口令/)
  assert.ok(!diags.some((d) => d.code === 'session-invalid'), '超时不该报会话失效')
  assert.ok(diags.some((d) => d.code === 'no-password'), '应该走 no-password')
  listener.dispose()
})

test('监听器：过程信息不会覆盖失败原因', async () => {
  const listener = new ImListener()
  listener.onDiagnostic = () => {}
  listener['refreshImPassword'] = async () => {
    throw new Error('获取用户信息失败: 0')
  }
  await assert.rejects(() => listener['fetchToken']())

  // 之后如果又发了一条过程信息，失败原因不能被它顶掉
  listener['diag']('password-format', 'IM 口令格式：hex，长度 32 字符')
  assert.strictEqual(listener.getLastFailureDiagnostic()?.code, 'session-invalid')
  listener.dispose()
})

// —— 5. 引擎接线（读源码断言）——
// 2026-12-16：巡检 / 定时校验都写好过却没接线（死代码），IM 断开通知一封都没发过。回归必须卡住「有调用点」。

const fs = require('node:fs')
const path = require('node:path')
const engineSrc = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'src', 'engine.ts'), 'utf-8')

test('引擎：IM 断开 / 待处理过期巡检必须在启动时启动（否则通知一封都不会发）', () => {
  assert.ok(engineSrc.includes('function startHousekeeping()'), '没有巡检入口')
  assert.ok(/booted = true[\s\S]{0,400}startHousekeeping\(\)/.test(engineSrc), '启动流程没有调用 startHousekeeping()')
  assert.ok(engineSrc.includes('checkImDown()') && engineSrc.includes('checkPendingExpiring()'), '巡检没跑 IM 断开与过期提醒')
  assert.ok(engineSrc.includes('IM_DOWN_NOTIFY_MS = 150_000'), 'IM 断开提醒窗口不是 2.5 分钟')
})

test('引擎：IM 推送缺课程 / 班级 ID 时只展示不自动签', () => {
  assert.ok(engineSrc.includes("recordDiag('im:missing-course'"), '缺课程 ID 没有记诊断')
  assert.ok(/if \(!courseId \|\| !classId\) \{[\s\S]{0,200}return/.test(engineSrc), '缺课程 / 班级 ID 时没有直接返回')
})

test('引擎：单账号会话失效只重起这个账号的 IM，不拆其它账号的连接', () => {
  assert.ok(engineSrc.includes('async function restartImForAccount(username: string)'), '没有单账号重连入口')
  assert.ok(engineSrc.includes('await startImForAccount(acc, imGeneration)'), '单账号重连没有沿用全局代次')
  assert.ok(
    /recoverSession[\s\S]{0,600}accountManager\.refreshOne\(username\)/.test(engineSrc),
    '会话恢复没有只刷新这一个账号',
  )
  assert.ok(engineSrc.includes('imAccountGeneration.get(username) !== acctGen'), '账号代次没有挡住旧监听器的回调')
})

test('引擎：定时校验登录态只校验不重登，确实失效才提醒', () => {
  assert.ok(engineSrc.includes('startAutoRefresh(undefined, { checkOnly: true'), '没接上定时校验（或不是只校验不重登）')
  assert.ok(engineSrc.includes("getCookieState(username) !== 'invalid'"), '三态判断没接：请求失败也会提醒')
})
