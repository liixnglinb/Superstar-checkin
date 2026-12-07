/**
 * 手机端二维码签到 + 多账号热添加（feat/mobile-qr-multi-account）的测试。
 *
 * 覆盖的三条底线：
 *   1. enc 完整值绝不发给前端：识别只回 qrToken + 掩码 encPreview；签到凭 qrToken 在服务端取回。
 *   2. 二维码签到能只签指定账号（帮别人扫码），未知账号单独报失败、不炸掉整批；空列表 = 全部账号（旧行为不变）。
 *   3. 新接口全部走 web.token 鉴权；上传页含相机直拍入口、账号选择与添加账号入口；旧 /upload/image 行为不变。
 *
 * 全部测试都不依赖真实账号与网络（登录/解码/签到引擎全部用桩）。
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const os = require('os')

// CONFIG_FILE_PATH 在模块加载时固化，必须在 require 之前设置
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-mobile-qr-'))
const cfgFile = path.join(tmpDir, 'config.yaml')
fs.writeFileSync(cfgFile, [
  'accounts: []', 'listener: { mode: poll, pollInterval: 30000 }',
  'notify: { channels: [], desktop: false }',
  'web: { port: 0, token: test-token-123 }',
].join('\n'), 'utf8')
process.env.CONFIG_FILE = cfgFile

const { PendingQrStore, maskEnc } = require('../build/server/mobile-qr.js')
const { initStorage } = require('../build/providers/storage.js')
const { AccountManager } = require('../build/providers/account-manager.js')
const { CheckinHandler } = require('../build/handlers/checkin-handler.js')
const { CheckinEngine } = require('../build/core/checkin-engine.js')
const { DingTalkServer } = require('../build/server/dingtalk-server.js')
const { before, after } = require('node:test')

/* ---------- PendingQrStore：暂存与掩码 ---------- */

test('PendingQrStore：存入后可取回，全部成功后删除', () => {
  const store = new PendingQrStore()
  const token = store.create('12345', 'ABCDEF0123456789')
  assert.equal(typeof token, 'string')
  assert.ok(token.length >= 32)
  assert.deepEqual(store.peek(token), { aid: '12345', enc: 'ABCDEF0123456789', createdAt: store.peek(token).createdAt })
  assert.equal(store.size, 1)
  store.remove(token)
  assert.equal(store.peek(token), null)
  assert.equal(store.size, 0)
})

test('PendingQrStore：过期取回为 null（TTL 到就失效，不留长期凭证）', async () => {
  const store = new PendingQrStore(20)
  const token = store.create('1', 'ENC')
  assert.ok(store.peek(token))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(store.peek(token), null)
})

test('maskEnc：只露头尾，短值也不全露', () => {
  assert.equal(maskEnc('ABCDEF0123456789'), 'ABCD…6789')
  assert.equal(maskEnc('ABC'), 'AB…')
  assert.equal(maskEnc(''), '')
})

/* ---------- CheckinHandler.handleQrForAccounts：只签指定账号 ---------- */

const handlerCfg = {
  checkin: {
    verify: { enabled: false },
    retry: { maxAttempts: 1, delayMs: 100 },
    antiDetect: { enabled: false },
  },
  geo: { locations: [], providers: [], locationRadius: 10 },
}

function makeHandler() {
  initStorage(tmpDir)
  const am = new AccountManager([
    { username: '13800000001', password: 'pw1' },
    { username: '13800000002', password: 'pw2' },
  ])
  return { am, handler: new CheckinHandler(handlerCfg, am) }
}

// 桩签到引擎：01 成功、02 抛错（模拟已过期/失败），不碰网络
const realQrCheckin = CheckinEngine.qrCheckin
CheckinEngine.qrCheckin = async (meta, aid, enc) => {
  assert.equal(aid, '777')
  assert.equal(enc, 'ENC777')
  if (meta.name === '13800000002' || meta.cookie === undefined) {
    // 按账号区分：用 username 判定（getMeta 未存名字时 name 即 username）
  }
  if (String(meta.name).endsWith('02')) throw new Error('签到已过期')
  return '签到成功'
}

test('handleQrForAccounts：只签指定账号，逐账号给结果', async () => {
  const { handler } = makeHandler()
  const results = await handler.handleQrForAccounts('777', 'ENC777', ['13800000001'])
  assert.equal(results.length, 1)
  assert.equal(results[0].account, '13800000001')
  assert.equal(results[0].success, true)
  assert.equal(results[0].type, 'qr')
})

test('handleQrForAccounts：空列表 = 全部账号（旧 handleQr 行为不变）', async () => {
  const { handler } = makeHandler()
  const results = await handler.handleQrForAccounts('777', 'ENC777', [])
  assert.equal(results.length, 2)
  assert.equal(results.filter((r) => r.success).length, 1)
  assert.equal(results.filter((r) => !r.success).length, 1)
  assert.match(results.find((r) => !r.success).message, /已过期/)
})

test('handleQrForAccounts：不存在的账号单独失败，不炸整批', async () => {
  const { handler } = makeHandler()
  const results = await handler.handleQrForAccounts('777', 'ENC777', ['13800000001', '19999999999'])
  assert.equal(results.length, 2)
  assert.equal(results[0].success, true)
  assert.equal(results[1].account, '19999999999')
  assert.equal(results[1].success, false)
  assert.match(results[1].message, /不存在/)
})

test('AccountManager.addAccount：热添加去重', () => {
  const { am } = makeHandler()
  assert.equal(am.hasAccount('13800000001'), true)
  assert.equal(am.addAccount({ username: '13800000003', password: 'pw3' }), true)
  assert.equal(am.getAccounts().length, 3)
  assert.equal(am.addAccount({ username: '13800000003', password: 'pw3' }), false)
  assert.equal(am.getAccounts().length, 3)
})

/* ---------- HTTP 契约：新接口 + 上传页 ---------- */

let decodeResult = { aid: '12345', enc: 'ABCDEF0123456789' }
let signStub = async (aid, enc, usernames) => {
  assert.equal(aid, '12345')
  assert.equal(enc, 'ABCDEF0123456789')
  const list = usernames.length ? usernames : ['13800000001', '13800000002']
  return list.map((u) => ({
    account: u,
    accountName: u === '13800000001' ? '张三' : '李四',
    success: u !== '13800000002',
    message: u === '13800000002' ? '签到已过期' : '签到成功',
  }))
}
let addedAccounts = []
const srv = new DingTalkServer(0, '', {
  token: 'test-token-123',
  listAccounts: () => [
    { username: '13800000001', name: '张三', schoolname: '测试大学', primary: true, cookieState: 'valid' },
    { username: '13800000002', name: '李四', schoolname: '测试大学', primary: false, cookieState: 'unknown' },
  ],
  addAccount: async (username, password) => {
    addedAccounts.push({ username, password })
    return { ok: true, message: `账号 ${username} 已添加并登录成功，无需重启`, account: { username, name: username, schoolname: '', primary: false, cookieState: 'valid' } }
  },
  decodeQr: async () => decodeResult,
  signQrForAccounts: (...args) => signStub(...args),
})
let base = ''

before(async () => {
  srv.start()
  await new Promise((r) => setTimeout(r, 300))
  base = `http://127.0.0.1:${srv.server.address().port}`
}, { timeout: 10000 })

after(() => {
  srv.stop()
  CheckinEngine.qrCheckin = realQrCheckin
})

const call = async (method, p, body, rawHeaders) => {
  const res = await fetch(base + p + (p.includes('?') ? '&' : '?') + 'token=test-token-123', {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', ...(rawHeaders || {}) },
    body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text }
}

const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const notImage = Buffer.from('hello world!')

test('GET /api/accounts：只返回展示字段，不含密码与 Cookie', async () => {
  const r = await call('GET', '/api/accounts')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.accounts.length, 2)
  assert.equal(r.json.accounts[0].username, '13800000001')
  assert.equal(r.json.accounts[0].primary, true)
  // 摘要只含这 5 个展示字段：cookieState 是状态（valid/invalid/unknown），不是 Cookie 值；
  // password / cookie 这两个键本身绝不能出现
  for (const a of r.json.accounts) {
    assert.deepEqual(Object.keys(a).sort(), ['cookieState', 'name', 'primary', 'schoolname', 'username'])
  }
})

test('POST /api/accounts/add：缺密码 400；成功后不回显密码', async () => {
  const bad = await call('POST', '/api/accounts/add', { username: '13800000009' })
  assert.equal(bad.status, 400)
  const ok = await call('POST', '/api/accounts/add', { username: '13800000009', password: 's3cret-pw' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.ok(!ok.text.includes('s3cret-pw'), '响应不得回显密码')
  assert.equal(addedAccounts.length, 1)
})

test('POST /api/qr/decode：非图片 415；识别失败给原因；成功只回掩码 enc', async () => {
  const bad = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: notImage, headers: { 'Content-Type': 'image/png' },
  })
  assert.equal(bad.status, 415)

  decodeResult = null
  const fail = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const failJson = await fail.json()
  assert.equal(fail.status, 200)
  assert.equal(failJson.ok, false)
  assert.match(failJson.message, /未能识别/)

  decodeResult = { aid: '12345', enc: 'ABCDEF0123456789' }
  const res = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const json = await res.json()
  assert.equal(res.status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.aid, '12345')
  assert.equal(json.encPreview, 'ABCD…6789')
  assert.ok(json.qrToken)
  assert.ok(!JSON.stringify(json).includes('ABCDEF0123456789'), '完整 enc 不得出前端')
})

test('POST /api/qr/sign：坏凭证 410；部分失败保留凭证可重试；全成功后凭证失效', async () => {
  const bad = await call('POST', '/api/qr/sign', { qrToken: 'no-such-token', usernames: ['13800000001'] })
  assert.equal(bad.status, 410)
  assert.equal(bad.json.expired, true)

  const dec = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const { qrToken } = await dec.json()

  // 部分失败：李四过期 → 凭证保留
  const partial = await call('POST', '/api/qr/sign', { qrToken, usernames: ['13800000001', '13800000002'] })
  assert.equal(partial.status, 200)
  assert.equal(partial.json.allSuccess, false)
  assert.equal(partial.json.results.length, 2)
  assert.equal(partial.json.results[0].success, true)
  assert.equal(partial.json.results[1].success, false)

  // 换账号重试：只签张三 → 全成功 → 凭证失效
  const retry = await call('POST', '/api/qr/sign', { qrToken, usernames: ['13800000001'] })
  assert.equal(retry.json.allSuccess, true)
  const gone = await call('POST', '/api/qr/sign', { qrToken, usernames: ['13800000001'] })
  assert.equal(gone.status, 410)
})

test('POST /api/qr/sign：不传 usernames = 全部账号', async () => {
  const dec = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const { qrToken } = await dec.json()
  const r = await call('POST', '/api/qr/sign', { qrToken })
  assert.equal(r.json.results.length, 2)
})

test('新接口未带 token：401（fail-closed）', async () => {
  assert.equal((await fetch(base + '/api/accounts')).status, 401)
  assert.equal((await fetch(base + '/api/qr/sign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401)
})

test('GET /upload：有相机直拍入口、账号区、两步流程入口', async () => {
  const r = await call('GET', '/upload')
  assert.equal(r.status, 200)
  assert.ok(r.text.includes('capture="environment"'), '应有相机直拍入口')
  assert.ok(r.text.includes('/api/qr/decode'), '应走先识别接口')
  assert.ok(r.text.includes('/api/qr/sign'), '应走确认签到接口')
  assert.ok(r.text.includes('/api/accounts'), '应拉取账号列表')
  assert.ok(r.text.includes('添加账号'), '应有添加账号入口')
  assert.ok(r.text.includes('确认签到'), '应有确认签到按钮')
})

test('旧 POST /upload/image：行为不变（非图片 415；无处理器时回「正在处理」）', async () => {
  const bad = await fetch(base + '/upload/image?token=test-token-123', {
    method: 'POST', body: notImage, headers: { 'Content-Type': 'image/png' },
  })
  assert.equal(bad.status, 415)
  const res = await fetch(base + '/upload/image?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const json = await res.json()
  assert.equal(res.status, 200)
  assert.equal(json.success, true)
  assert.match(json.message, /正在处理/)
})
