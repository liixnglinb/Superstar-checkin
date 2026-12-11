/**
 * v3.17.1 follow-up 回归测试（桌面 IM atype 74 / GPS 漂移常开 / 头像字段兼容 /
 * 二维码课名取回 / 移动端引擎接线）。
 *
 * 全部不联网、不碰真实账号：行为类用注入或纯函数，源码类直接读 src 断言
 * （与 tests/desktop-home.test.js、tests/timetable-ui.test.js 同一做法）。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const build = (...p) => path.join(repoRoot, 'build', ...p)
const src = (...p) => path.join(repoRoot, 'src', ...p)
const mobileSrc = (...p) => path.join(repoRoot, 'mobile', 'src', ...p)

/** 读源码并把换行统一成 LF（仓库里文件可能是 CRLF） */
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

const { CheckinHandler } = require(build('handlers', 'checkin-handler.js'))
const { CheckinEngine } = require(build('core', 'checkin-engine.js'))
const { AccountManager } = require(build('providers', 'account-manager.js'))
const { addGpsDrift } = require(build('utils', 'anti-detect.js'))
const { extractAvatarUrl } = require(build('core', 'login.js'))
const state = require(build('providers', 'sign-state.js'))

function makeConfig(antiDetect = {}) {
  return {
    checkin: {
      antiDetect: { enabled: false, randomDelay: false, useragentRotation: false, gpsDrift: false, ...antiDetect },
      delay: { min: 0, max: 0 },
      retry: { maxAttempts: 1, delayMs: 0 },
      verify: { enabled: false },
    },
    geo: { locations: [], providers: {}, locationRadius: 10 },
    storage: { dataDir: path.join(repoRoot, 'data') },
    notify: { channels: [], desktop: false },
  }
}

// ===================== 任务一：桌面端 IM 漏 atype 74 =====================

test('src/index.ts：IM 回调复用 isImCheckinActivity，不再内联只认 atype 2 的判断', () => {
  const source = readSource(src('index.ts'))
  assert.ok(
    source.includes('isImCheckinActivity'),
    '应从 listeners/im-listener 引入并调用 isImCheckinActivity',
  )
  assert.ok(
    source.includes('const isCheckin = isImCheckinActivity(att)'),
    '签到判定应直接复用共用函数',
  )
  assert.ok(
    !/att\.atype === 2 \|\|/.test(source),
    '不应再保留只认 atype 2 的内联判断（会漏掉 atype 74）',
  )
})

// ===================== 任务三：位置漂移无条件常开 =====================

test('位置签到：不再向 geoCheckin 传 gpsDrift 门控参数（配置全关也照常漂移）', async () => {
  const am = new AccountManager([{ username: 'u1', password: 'p' }])
  const handler = new CheckinHandler(makeConfig({ enabled: false, gpsDrift: false }), am)

  const calls = []
  const orig = CheckinEngine.geoCheckin
  CheckinEngine.geoCheckin = async (...args) => {
    calls.push(args)
    return '签到成功'
  }
  try {
    await handler.executeCheckin(
      { cookie: '', name: 'u1', uid: 1, fid: 0 },
      'aid-1',
      1,
      2,
      { type: 'location', location: { address: '某教学楼', lat: 30, lon: 120, range: '', courseId: '*' } },
    )
  } finally {
    CheckinEngine.geoCheckin = orig
  }

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].length, 8, 'geoCheckin 只应收到 8 个参数（不含第 9 个 gpsDrift 门控）')
  assert.ok(!calls[0].some((a) => a && typeof a === 'object' && 'gpsDrift' in a), '不应再出现 gpsDrift 选项')
})

test('src/core/checkin-engine.ts：geoCheckin 里没有 gpsDrift 关闭分支', () => {
  const source = readSource(src('core', 'checkin-engine.ts'))
  assert.ok(!source.includes('gpsDrift'), 'checkin-engine 不应再有 gpsDrift 开关')
  assert.ok(source.includes('addGpsDrift(lat, lon, radiusM)'), '首次提交应无条件漂移')
  // 三角定位保留不动
  assert.ok(source.includes('private static async triangulate'), '三角定位应保留')
})

test('addGpsDrift：指定半径时偏移落在 1~radius 米，且不等于原坐标', () => {
  const lat = 30
  const lon = 120
  const radius = 10
  for (let i = 0; i < 300; i++) {
    const d = addGpsDrift(lat, lon, radius)
    assert.notStrictEqual(d.lat, lat)
    const dLat = (d.lat - lat) * 111320
    const dLon = (d.lon - lon) * 111320 * Math.cos((lat * Math.PI) / 180)
    const meters = Math.sqrt(dLat * dLat + dLon * dLon)
    assert.ok(meters > 0.9 && meters < radius + 0.1, `偏移 ${meters.toFixed(2)} 米应落在 1~${radius} 米`)
  }
})

// ===================== 任务四：头像字段兼容 =====================

test('extractAvatarUrl：按多候选键名读取，只认 http(s) 绝对地址', () => {
  assert.strictEqual(extractAvatarUrl({ pic: 'https://x/a.jpg' }), 'https://x/a.jpg')
  assert.strictEqual(extractAvatarUrl({ headPic: ' http://x/b.png ' }), 'http://x/b.png')
  assert.strictEqual(extractAvatarUrl({ avatar_url: 'https://x/c.jpg' }), 'https://x/c.jpg')
  assert.strictEqual(extractAvatarUrl({ accountInfo: { faceUrl: 'https://x/d.jpg' } }), 'https://x/d.jpg')
  assert.strictEqual(extractAvatarUrl({ userInfo: { img: 'https://x/e.jpg' } }), 'https://x/e.jpg')
  // 非 URL / 缺失 → undefined
  assert.strictEqual(extractAvatarUrl({ pic: '/relative/a.jpg' }), undefined)
  assert.strictEqual(extractAvatarUrl({ pic: 123 }), undefined)
  assert.strictEqual(extractAvatarUrl({}), undefined)
  assert.strictEqual(extractAvatarUrl(undefined), undefined)
})

test('src/core/course.ts：课程图与班级群 ID 都按多候选键名兼容读取', () => {
  const source = readSource(src('core', 'course.ts'))
  assert.ok(source.includes('data.imageUrl'), '课程图应兼容 imageUrl')
  assert.ok(source.includes('data.imageURL'), '课程图应兼容 imageURL')
  assert.ok(source.includes('data.image_url'), '课程图应兼容 image_url')
  assert.ok(source.includes('data.imageurl'), '课程图应保留原有小写 imageurl')
  assert.ok(source.includes('chatid'), '应读取 clazz 的 chatid')
  assert.ok(source.includes('bbsid'), '应读取 clazz 的 bbsid')
})

test('AccountManager.getMeta：返回头像存储键', () => {
  const am = new AccountManager([{ username: 'u-avatar', password: 'p' }])
  assert.strictEqual(am.getMeta('u-avatar').avatar, undefined)
  am.setAvatar('u-avatar', 'https://x/a.jpg')
  assert.strictEqual(am.getMeta('u-avatar').avatar, 'https://x/a.jpg')
})

// ===================== 任务四：二维码待处理项只读取回课名 =====================

test('peekPendingQr：只读取回 courseName，不移除待处理项', () => {
  state.setPendingQr('aid-peek-1', { courseName: '高等数学' })
  const info = state.peekPendingQr('aid-peek-1')
  assert.ok(info)
  assert.strictEqual(info.courseName, '高等数学')
  assert.strictEqual(state.peekPendingQr('aid-peek-1').courseName, '高等数学', '不应被移除')
  assert.strictEqual(state.hasPendingQr(), true)
  assert.strictEqual(state.peekPendingQr('aid-not-exist'), null)
  state.flushSignState()
})

// ===================== 任务四 / 任务二：移动端引擎接线（源码断言） =====================

test('mobile/src/engine.ts：成功日志行带课程名', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(
    source.includes("pushLog(`${courseName} ${r.accountName}: ${r.success ? '签到成功' : '失败'} ${r.message}`)"),
    '主路径成功日志应补课程名',
  )
})

test('mobile/src/engine.ts：confirmQrSign 取回真实课名、成功补通知与课名日志', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('peekPendingQr(p.aid)?.courseName'), '应从 pending 取回真实课名')
  assert.ok(
    source.includes('handler.handleQrForAccounts(p.aid, p.enc, usernames, courseName)'),
    '应把真实课名传给 handleQrForAccounts',
  )
  assert.ok(source.includes("await notify(\n      '签到成功',"), '成功应补一次系统通知')
  assert.ok(source.includes("`${courseName} 二维码 ${r.accountName}:"), '二维码成功日志应带课名')
  // 二维码 10 分钟过期判断保留
  assert.ok(source.includes("throw new Error('二维码已过期（10 分钟），请重新拍照')"))
})

test('mobile/src/engine.ts：通用设置关掉「签到通知」后一条都不发', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('config?.notify?.desktop === false'), '应读 config.notify.desktop 并在关掉时直接返回')
  // 原来的「收到签到响铃」在 Android 8+ 上是空开关（通知声音由 channel 决定），已随设置项一起去掉
  assert.ok(!source.includes('n.sound ='), '还在给通知体塞 sound 字段（Android 8+ 会被忽略）')
})

test('mobile/src/engine.ts：账号别名与班级群接口已暴露', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('export async function setAccountAlias(username: string, alias: string): Promise<void>'))
  assert.ok(source.includes("if (v.length > 32) throw new Error('别名最多 32 个字')"))
  assert.ok(source.includes('export function getClassGroups(): ClassGroup[]'))
  // 2026-12-10：加了并发控制（正在扫就复用同一次），导出改成普通函数返回 Promise
  assert.ok(source.includes('export function scanClassGroups(): Promise<ClassGroup[]>'))
})

