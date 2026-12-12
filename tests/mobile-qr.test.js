/**
 * 二维码签到核心（PendingQrStore + 多账号只签指定账号）的测试。
 *
 * 覆盖的底线：
 *   1. enc 完整值绝不外泄：暂存只给 qrToken，取回凭 qrToken；对外只露掩码 encPreview。
 *   2. 二维码签到能只签指定账号（帮别人扫码），未知账号单独报失败、不炸掉整批；空列表 = 全部账号。
 *
 * 全部测试都不依赖真实账号与网络（登录/解码/签到引擎全部用桩）。
 * 2026-12-12 桌面端下线：原先走桌面 HTTP 接口（/api/qr/*、/upload 页）的契约测试已随桌面服务端一起删除。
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
  'accounts: []',
  'notify: { channels: [], desktop: false }',
].join('\n'), 'utf8')
process.env.CONFIG_FILE = cfgFile

const { PendingQrStore, maskEnc } = require('../build/server/mobile-qr.js')
const { initStorage } = require('../build/providers/storage.js')
const { AccountManager } = require('../build/providers/account-manager.js')
const { CheckinHandler } = require('../build/handlers/checkin-handler.js')
const { CheckinEngine } = require('../build/core/checkin-engine.js')
const { after } = require('node:test')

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

after(() => {
  CheckinEngine.qrCheckin = realQrCheckin
})
