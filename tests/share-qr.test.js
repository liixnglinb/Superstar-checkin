/**
 * 「分享给同学」（feat/share-qr）的测试。
 *
 * 覆盖的底线：
 *   1. enc 完整值绝不离开服务端内存：创建/列表/分享页的响应里都没有完整 enc
 *      （分享页连掩码也不输出）；同学密码不出现在任何响应里。
 *   2. 分享链接分享的是活动引用（aid + enc），不是分享者的账号：同学用注入的
 *      假 login/qrCheckin，以自己的账号完成签到；一次性 AccountMetaData 不落盘。
 *   3. TTL 10 分钟、最多 20 个、撤销后立即失效；过期/撤销后打开与签到都被拒绝。
 *   4. 限流：创建 5/分钟、同学签到 5/分钟/IP。
 *   5. 分享页与同学签到接口是公开路径（不带控制台 token 也能用），
 *      控制台侧接口（创建/列表/撤销）未带 token 时 401。
 *
 * 全部测试都不依赖真实账号与网络（登录/解码/签到引擎全部用桩）。
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const os = require('os')

// CONFIG_FILE_PATH 在模块加载时固化，必须在 require 之前设置
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-share-qr-'))
const cfgFile = path.join(tmpDir, 'config.yaml')
fs.writeFileSync(cfgFile, [
  'accounts: []', 'listener: { mode: poll, pollInterval: 30000 }',
  'notify: { channels: [], desktop: false }',
  'web: { port: 0, token: test-token-123 }',
].join('\n'), 'utf8')
process.env.CONFIG_FILE = cfgFile

const { ShareQrStore } = require('../build/server/share-qr.js')
const { setPendingQr } = require('../build/providers/sign-state.js')
const { DingTalkServer } = require('../build/server/dingtalk-server.js')
const { before, after } = require('node:test')

/* ---------- ShareQrStore：暂存、TTL、撤销、上限 ---------- */

test('ShareQrStore：创建后可取回，课程名跟着走', () => {
  const store = new ShareQrStore()
  const token = store.create('12345', 'ABCDEF0123456789', '高等数学')
  assert.equal(typeof token, 'string')
  assert.ok(token.length >= 32)
  const item = store.peek(token)
  assert.equal(item.aid, '12345')
  assert.equal(item.enc, 'ABCDEF0123456789')
  assert.equal(item.courseName, '高等数学')
  assert.equal(store.size, 1)
  assert.deepEqual(store.list(), [{ token, courseName: '高等数学', createdAt: item.createdAt, expiresAt: item.expiresAt }])
  assert.ok(!JSON.stringify(store.list()).includes('ABCDEF0123456789'), '列表里绝不能含 enc')
})

test('ShareQrStore：过期取回为 null（TTL 到就失效）', async () => {
  const store = new ShareQrStore(20, 20)
  const token = store.create('1', 'ENC', '课')
  assert.ok(store.peek(token))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(store.peek(token), null)
  assert.equal(store.size, 0)
})

test('ShareQrStore：撤销后立即失效，不存在的撤销返回 false', () => {
  const store = new ShareQrStore()
  const token = store.create('1', 'ENC', '课')
  assert.equal(store.revoke(token), true)
  assert.equal(store.peek(token), null)
  assert.equal(store.revoke(token), false)
  assert.equal(store.revoke('no-such-token'), false)
})

test('ShareQrStore：最多 20 个，满了淘汰最旧的一条', () => {
  const store = new ShareQrStore(10 * 60 * 1000, 3)
  const t1 = store.create('1', 'E1', '课1')
  store.create('2', 'E2', '课2')
  store.create('3', 'E3', '课3')
  assert.equal(store.size, 3)
  store.create('4', 'E4', '课4')
  assert.equal(store.size, 3)
  assert.equal(store.peek(t1), null)
  assert.ok(store.peek(store.list()[0].token))
})

/* ---------- HTTP 契约：创建 / 列表 / 分享页 / 同学签到 ---------- */

const SECRET_ENC = 'ABCDEF0123456789'
const CLASSMATE_PW = 'classmate-secret-pw'

// IM 检测登记的待处理活动：分享创建时据此取课程名
setPendingQr('12345', { courseName: '高等数学' })

let loginCalls = []
let qrCheckinCalls = []
const srv = new DingTalkServer(0, '', {
  token: 'test-token-123',
  decodeQr: async () => ({ aid: '12345', enc: SECRET_ENC }),
  loginForShare: async (username, password) => {
    loginCalls.push({ username, password })
    if (password !== CLASSMATE_PW) throw new Error('账号或密码错误')
    return { cookie: 'COOKIE-FAKE', uid: 101, fid: 202 }
  },
  getUserInfoForShare: async (cookie) => {
    assert.equal(cookie, 'COOKIE-FAKE')
    return { name: '王五', schoolname: '测试大学' }
  },
  qrCheckinForShare: async (meta, aid, enc) => {
    qrCheckinCalls.push({ meta, aid, enc })
    assert.equal(aid, '12345')
    assert.equal(enc, SECRET_ENC)
    return '签到成功'
  },
})
let base = ''

before(async () => {
  srv.start()
  await new Promise((r) => setTimeout(r, 300))
  base = `http://127.0.0.1:${srv.server.address().port}`
}, { timeout: 10000 })

after(() => {
  srv.stop()
})

const call = async (method, p, body) => {
  const res = await fetch(base + p + (p.includes('?') ? '&' : '?') + 'token=test-token-123', {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text }
}

const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

async function decodeOnce() {
  const res = await fetch(base + '/api/qr/decode?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const json = await res.json()
  assert.equal(json.ok, true)
  return json.qrToken
}

test('POST /api/share/create（qrToken）：成功回 shareUrl，响应里没有完整 enc', async () => {
  const qrToken = await decodeOnce()
  const r = await call('POST', '/api/share/create', { qrToken })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.courseName, '高等数学')
  assert.match(r.json.shareUrl, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/share/${r.json.shareToken}$`))
  assert.ok(r.json.expiresAt > Date.now())
  assert.equal(r.json.lanReachable, false)
  assert.ok(!r.text.includes(SECRET_ENC), '完整 enc 不得出服务端')
  assert.ok(!r.json.shareUrl.includes('test-token-123'), '分享链接不带控制台 token')
  assert.ok(!r.json.shareUrl.includes('12345'), '分享链接不带 aid')
})

test('POST /api/share/create（图片）：桌面拖拽流程当场解码创建，不替分享者签到', async () => {
  const res = await fetch(base + '/api/share/create?token=test-token-123', {
    method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
  })
  const json = await res.json()
  assert.equal(res.status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.courseName, '高等数学')
  assert.ok(json.shareToken)
  assert.ok(!JSON.stringify(json).includes(SECRET_ENC))
  assert.equal(qrCheckinCalls.length, 0, '创建分享绝不能顺手签到')
})

test('POST /api/share/create：坏凭证 410', async () => {
  const r = await call('POST', '/api/share/create', { qrToken: 'no-such-token' })
  assert.equal(r.status, 410)
  assert.equal(r.json.expired, true)
})

test('GET /api/share：列出有效分享，响应里没有 enc；界面只显示前 8 位', async () => {
  const r = await call('GET', '/api/share')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(Array.isArray(r.json.shares))
  assert.ok(r.json.shares.length >= 2)
  for (const s of r.json.shares) {
    assert.equal(s.tokenPreview, s.shareToken.slice(0, 8))
    assert.equal(s.courseName, '高等数学')
    assert.ok(s.expiresAt > Date.now())
    assert.ok(s.remainingMs > 0)
    assert.ok(s.shareUrl.endsWith('/share/' + s.shareToken))
  }
  assert.ok(!r.text.includes(SECRET_ENC), '列表响应里绝不能含 enc')
})

test('GET /share/:token：公开路径（不带控制台 token），含课程名、倒计时与登录表单，不含 enc', async () => {
  const list = await call('GET', '/api/share')
  const token = list.json.shares[0].shareToken
  const res = await fetch(base + '/share/' + token)
  const html = await res.text()
  assert.equal(res.status, 200)
  assert.ok(html.includes('高等数学'), '应展示课程名')
  assert.ok(html.includes('countdown'), '应有剩余有效期倒计时')
  assert.ok(html.includes('用我的账号签到'), '应有登录签到表单')
  assert.ok(html.includes('只发给提供分享的这台电脑'), '应有密码处理说明')
  assert.ok(html.includes('不信任分享者就不要用这个链接登录'), '应有不信任提醒')
  assert.ok(!html.includes(SECRET_ENC), '分享页绝不能含完整 enc')
  assert.ok(!html.includes('ABCD…6789'), '分享页连掩码也不输出')
})

test('GET /share/:token：无效 token 显示分享已过期', async () => {
  const res = await fetch(base + '/share/no-such-token')
  const html = await res.text()
  assert.equal(res.status, 200)
  assert.ok(html.includes('分享已过期，请让同学重新分享'))
})

test('POST /share/:token/sign：同学用自己的账号签到走通，密码不进响应', async () => {
  const list = await call('GET', '/api/share')
  const token = list.json.shares[0].shareToken
  const before = qrCheckinCalls.length
  const res = await fetch(base + '/share/' + token + '/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
  })
  const json = await res.json()
  assert.equal(res.status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.success, true)
  assert.equal(json.accountName, '王五')
  assert.equal(json.message, '签到成功')
  assert.equal(loginCalls.length, 1)
  assert.equal(loginCalls[0].username, '13800000001')
  assert.equal(qrCheckinCalls.length, before + 1)
  // 一次性 AccountMetaData：登录拿到的 cookie/uid/fid + 查到的姓名，不写 config
  assert.equal(qrCheckinCalls[before].meta.cookie, 'COOKIE-FAKE')
  assert.equal(qrCheckinCalls[before].meta.name, '王五')
  assert.equal(qrCheckinCalls[before].meta.uid, 101)
  assert.equal(qrCheckinCalls[before].meta.fid, 202)
  const text = await fetch(base + '/share/' + token + '/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
  }).then((r) => r.text())
  assert.ok(!text.includes(CLASSMATE_PW), '响应里绝不能出现同学密码')
})

test('POST /share/:token/sign：密码错误只回登录失败，不回显密码', async () => {
  const list = await call('GET', '/api/share')
  const token = list.json.shares[0].shareToken
  const res = await fetch(base + '/share/' + token + '/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '13800000001', password: 'wrong-pw-123' }),
  })
  const json = await res.json()
  assert.equal(res.status, 200)
  assert.equal(json.ok, false)
  assert.equal(json.success, false)
  assert.match(json.message, /登录失败/)
  assert.ok(!JSON.stringify(json).includes('wrong-pw-123'))
})

test('POST /share/:token/sign：未知 token 410', async () => {
  const res = await fetch(base + '/share/no-such-token/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
  })
  const json = await res.json()
  assert.equal(res.status, 410)
  assert.equal(json.expired, true)
})

test('POST /share/:token/sign：限流 5/分钟/IP（第 6 次 429）', async () => {
  const qrToken = await decodeOnce()
  const created = await call('POST', '/api/share/create', { qrToken })
  assert.equal(created.status, 200)
  const token = created.json.shareToken
  const statuses = []
  for (let i = 0; i < 6; i++) {
    const res = await fetch(base + '/share/' + token + '/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
    })
    statuses.push(res.status)
  }
  assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200])
  assert.equal(statuses[5], 429)
})

test('POST /api/share/:token/revoke：撤销后分享页与签到都拒绝', async () => {
  const qrToken = await decodeOnce()
  const created = await call('POST', '/api/share/create', { qrToken })
  assert.equal(created.status, 200)
  const token = created.json.shareToken
  const revoked = await call('POST', `/api/share/${token}/revoke`)
  assert.equal(revoked.status, 200)
  assert.equal(revoked.json.ok, true)
  const page = await fetch(base + '/share/' + token)
  assert.ok((await page.text()).includes('分享已过期，请让同学重新分享'))
  const sign = await fetch(base + '/share/' + token + '/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
  })
  assert.equal(sign.status, 410)
  const again = await call('POST', `/api/share/${token}/revoke`)
  assert.equal(again.status, 404)
})

test('GET /api/qr/pending：只含 aid 与课程名，不含 enc', async () => {
  const r = await call('GET', '/api/qr/pending')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(r.json.pending.some((p) => p.aid === '12345' && p.courseName === '高等数学'))
  assert.ok(!r.text.includes(SECRET_ENC))
})

test('控制台侧接口未带 token：401；分享页与同学签到是公开路径', async () => {
  assert.equal((await fetch(base + '/api/share')).status, 401)
  assert.equal((await fetch(base + '/api/share/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401)
  assert.equal((await fetch(base + '/api/qr/pending')).status, 401)
})

test('POST /share/:token/sign：未注入登录依赖时 503', async () => {
  const srv2 = new DingTalkServer(0, '', {
    token: 'test-token-123',
    decodeQr: async () => ({ aid: '12345', enc: SECRET_ENC }),
  })
  try {
    srv2.start()
    await new Promise((r) => setTimeout(r, 200))
    const base2 = `http://127.0.0.1:${srv2.server.address().port}`
    const created = await fetch(base2 + '/api/share/create?token=test-token-123', {
      method: 'POST', body: pngMagic, headers: { 'Content-Type': 'image/png' },
    }).then((r) => r.json())
    assert.equal(created.ok, true)
    const sign = await fetch(base2 + '/share/' + created.shareToken + '/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '13800000001', password: CLASSMATE_PW }),
    })
    assert.equal(sign.status, 503)
  } finally {
    srv2.stop()
  }
})

test('POST /api/share/create：限流 5/分钟（第 6 次创建 429）', async () => {
  // 注意：本文件前面已有 5 次创建调用（3 次成功 + 1 次 410 + 1 次签到限流用，
  // 410 也计数），这里再创建 3 次，全部都应是 429。
  const statuses = []
  for (let i = 0; i < 3; i++) {
    const qrToken = await decodeOnce()
    const r = await call('POST', '/api/share/create', { qrToken })
    statuses.push(r.status)
  }
  assert.deepEqual(statuses, [429, 429, 429])
})
