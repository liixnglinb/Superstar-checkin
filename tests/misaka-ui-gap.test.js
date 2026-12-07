/**
 * Misaka 竞品功能对齐 · UI 缺口（第二部分）的测试。
 *
 * 覆盖的底线：
 *   1. 常用位置：增删（纯函数/文件存储）+ 校验 + 损坏文件不丢原文件；
 *      新接口 GET/POST/DELETE /api/locations 全部走 web.token 鉴权。
 *   2. 连续扫码开关默认关闭（上传页 checkbox 无 checked，localStorage 缺失时为关）。
 *   3. ring 配置默认 false：旧 config 缺失 notify.ringOnNewSignin 时 /api/status 下发 false；
 *      设置接口能保存它，折叠开关同理。
 *   4. 上传页含手机定位 / 复制坐标 / 常用位置快捷选择入口；别名接口只改展示字段。
 *
 * 全部测试都不依赖真实账号与网络（Leaflet 地图是控制台懒加载的 CDN 资源，不测）。
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const os = require('os')

// CONFIG_FILE_PATH 在模块加载时固化，必须在 require 之前设置
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-misaka-ui-'))
const dataDir = path.join(tmpDir, 'data')
const cfgFile = path.join(tmpDir, 'config.yaml')
fs.writeFileSync(cfgFile, [
  'accounts:',
  '  - username: "13800000001"',
  '    password: pw1',
  'listener: { mode: poll, pollInterval: 30000 }',
  'notify: { channels: [], desktop: false }',
  'web: { port: 0, token: test-token-123 }',
  `storage: { dataDir: ${JSON.stringify(dataDir)} }`,
].join('\n'), 'utf8')
process.env.CONFIG_FILE = cfgFile

const {
  listCommonLocations,
  addCommonLocation,
  deleteCommonLocation,
  MAX_COMMON_LOCATIONS,
} = require('../build/providers/common-locations.js')
const { DingTalkServer } = require('../build/server/dingtalk-server.js')
const { before, after } = require('node:test')

/* ---------- 常用位置：纯函数/文件存储 ---------- */

test('常用位置：新增后能列出，重启（重新读文件）后仍在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-loc-'))
  const r = addCommonLocation(dir, { name: '主教 301', lat: 27.718275, lon: 112.006876, address: '湖南省娄底市娄星区长青街道学院路' })
  assert.equal(r.ok, true)
  assert.equal(typeof r.location.id, 'string')
  assert.equal(r.location.name, '主教 301')
  assert.equal(r.location.lat, 27.718275)
  assert.equal(r.location.lon, 112.006876)
  const list = listCommonLocations(dir)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, r.location.id)
  assert.ok(fs.existsSync(path.join(dir, 'common-locations.json')))
})

test('常用位置：删除按 id 删，不存在的 id 返回 false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-loc-'))
  const a = addCommonLocation(dir, { name: 'A', lat: 30, lon: 120 })
  const b = addCommonLocation(dir, { name: 'B', lat: 31, lon: 121 })
  assert.equal(deleteCommonLocation(dir, a.location.id), true)
  assert.equal(deleteCommonLocation(dir, a.location.id), false)
  const list = listCommonLocations(dir)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, b.location.id)
})

test('常用位置：校验不过不落盘（空名/越界经纬度/超长地址）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-loc-'))
  assert.equal(addCommonLocation(dir, { name: '', lat: 30, lon: 120 }).ok, false)
  assert.equal(addCommonLocation(dir, { name: 'A', lat: 91, lon: 120 }).ok, false)
  assert.equal(addCommonLocation(dir, { name: 'A', lat: 30, lon: 181 }).ok, false)
  assert.equal(addCommonLocation(dir, { name: 'A', lat: 30, lon: 120, address: 'x'.repeat(201) }).ok, false)
  assert.equal(addCommonLocation(dir, { name: 'x'.repeat(33), lat: 30, lon: 120 }).ok, false)
  assert.equal(listCommonLocations(dir).length, 0)
  assert.equal(fs.existsSync(path.join(dir, 'common-locations.json')), false)
})

test('常用位置：损坏文件备份后从空列表开始，不丢原文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-loc-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'common-locations.json'), '{ 不是 json', 'utf8')
  assert.deepEqual(listCommonLocations(dir), [])
  const backups = fs.readdirSync(dir).filter((f) => f.startsWith('common-locations.json.corrupt-'))
  assert.equal(backups.length, 1)
  assert.equal(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), '{ 不是 json')
})

test('常用位置：超过上限拒绝新增', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-loc-'))
  for (let i = 0; i < MAX_COMMON_LOCATIONS; i++) {
    assert.equal(addCommonLocation(dir, { name: `教室 ${i}`, lat: 30, lon: 120 }).ok, true)
  }
  const r = addCommonLocation(dir, { name: '再多一个', lat: 30, lon: 120 })
  assert.equal(r.ok, false)
  assert.match(r.message, /最多保存/)
})

/* ---------- HTTP 契约：新接口 + 上传页 + 设置 ---------- */

const srv = new DingTalkServer(0, '', {
  token: 'test-token-123',
  statusProvider: () => ({}),
  listAccounts: () => [
    { username: '13800000001', name: '张三', schoolname: '测试大学', primary: true, cookieState: 'valid' },
  ],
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

const call = async (method, p, body, withToken = true) => {
  const sep = p.includes('?') ? '&' : '?'
  const res = await fetch(base + p + (withToken ? sep + 'token=test-token-123' : ''), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch (_) { /* 非 JSON 响应（如上传页 HTML） */ }
  return { status: res.status, json, text }
}

test('常用位置接口：未带 token 一律 401（GET/POST/DELETE）', async () => {
  assert.equal((await call('GET', '/api/locations', null, false)).status, 401)
  assert.equal((await call('POST', '/api/locations', { name: 'A', lat: 30, lon: 120 }, false)).status, 401)
  assert.equal((await call('DELETE', '/api/locations?id=x', null, false)).status, 401)
})

test('常用位置接口：增删查走通，非法坐标回 400，不存在的 id 回 404', async () => {
  const empty = await call('GET', '/api/locations')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.json.locations, [])

  const bad = await call('POST', '/api/locations', { name: 'A', lat: 999, lon: 120 })
  assert.equal(bad.status, 400)
  assert.match(bad.json.message, /纬度/)

  const added = await call('POST', '/api/locations', { name: '主教 301', lat: 27.718275, lon: 112.006876, address: '学院路' })
  assert.equal(added.status, 200)
  assert.equal(added.json.ok, true)
  const id = added.json.location.id

  const listed = await call('GET', '/api/locations')
  assert.equal(listed.json.locations.length, 1)
  assert.equal(listed.json.locations[0].name, '主教 301')

  const missing = await call('DELETE', '/api/locations?id=does-not-exist')
  assert.equal(missing.status, 404)

  const removed = await call('DELETE', `/api/locations?id=${encodeURIComponent(id)}`)
  assert.equal(removed.status, 200)
  assert.equal(removed.json.ok, true)
  assert.deepEqual((await call('GET', '/api/locations')).json.locations, [])
})

test('响铃与折叠配置：旧 config 缺失时 /api/status 默认 false，设置接口可保存', async () => {
  const beforeSave = await call('GET', '/api/status')
  assert.equal(beforeSave.status, 200)
  assert.equal(beforeSave.json.ringOnNewSignin, false)
  assert.equal(beforeSave.json.collapseSigninDetails, false)

  const saved = await call('POST', '/api/settings', { ringOnNewSignin: true, collapseSigninDetails: true })
  assert.equal(saved.status, 200)
  assert.equal(saved.json.ok, true)

  const afterSave = await call('GET', '/api/status')
  assert.equal(afterSave.json.ringOnNewSignin, true)
  assert.equal(afterSave.json.collapseSigninDetails, true)

  // 设置接口只改这两个字段，不应丢其它配置
  const cfgText = fs.readFileSync(cfgFile, 'utf8')
  assert.match(cfgText, /ringOnNewSignin: true/)
  assert.match(cfgText, /collapseSigninDetails: true/)
  assert.match(cfgText, /13800000001/)
})

test('账号别名：保存后 /api/accounts 优先下发别名，未找到账号回 404', async () => {
  const beforeSave = await call('GET', '/api/accounts')
  assert.equal(beforeSave.json.accounts[0].alias, undefined)

  const missing = await call('POST', '/api/accounts/alias', { username: '19999999999', alias: '路人' })
  assert.equal(missing.status, 404)

  const saved = await call('POST', '/api/accounts/alias', { username: '13800000001', alias: '本人' })
  assert.equal(saved.status, 200)
  assert.equal(saved.json.ok, true)

  const afterSave = await call('GET', '/api/accounts')
  assert.equal(afterSave.json.accounts[0].alias, '本人')
  // 只改展示字段：密码与 Cookie 永不下发
  assert.equal(afterSave.json.accounts[0].password, undefined)
  assert.equal(afterSave.json.accounts[0].cookie, undefined)

  const cleared = await call('POST', '/api/accounts/alias', { username: '13800000001', alias: '' })
  assert.equal(cleared.json.ok, true)
  assert.equal((await call('GET', '/api/accounts')).json.accounts[0].alias, undefined)
})

test('上传页：连续扫码开关默认关闭，含定位/复制坐标/常用位置入口', async () => {
  const page = await call('GET', '/upload')
  assert.equal(page.status, 200)
  const html = page.text
  // 连续扫码：checkbox 无 checked 属性；JS 以 localStorage === '1' 才开启，缺失 = 关闭
  assert.ok(html.includes('<input type="checkbox" id="continuousScan">'))
  assert.ok(html.includes("localStorage.getItem(CONT_KEY) === '1'"))
  assert.ok(html.includes('id="continueScanBtn"'))
  // 手机定位 + 复制坐标
  assert.ok(html.includes('id="geoBtn"'))
  assert.ok(html.includes('id="copyCoordBtn"'))
  assert.ok(html.includes('id="coordText"'))
  // 常用位置快捷选择
  assert.ok(html.includes('id="locChips"'))
  assert.ok(html.includes("api('/api/locations')"))
  // 定位失败有明确提示（三种错误码各有文案）
  assert.ok(html.includes('未获得定位权限'))
  assert.ok(html.includes('无 GPS 信号'))
  assert.ok(html.includes('定位超时'))
})
