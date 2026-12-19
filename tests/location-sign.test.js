/**
 * 位置签到定位结果签名（locationResult）的纯逻辑回归。
 *
 *   npm run build && node --test tests/
 *
 * 2026-12-14 实测：服务端按 signToken = md5("cxcid"+cid + "cxtime"+cxtime + "data"+data + sc)
 * 重算比对，data 的键序与数字写法必须和客户端一致；UA 里的 schild 也必须按同一套公式算。
 * 这几样一旦走样，表现是「服务端只回 locationAuthError_LCR004」，排查成本很高，所以钉死在这里。
 */
const test = require('node:test')
const assert = require('node:assert')
const crypto = require('node:crypto')

const {
  md5Hex,
  rsaEncrypt,
  rsaPublicDecrypt,
  buildAppUserAgent,
  buildDeviceInfo,
  buildLocationPayload,
  mergeSetCookie,
  readSetCookie,
  splitSetCookie,
} = require('../build/core/location-sign.js')

test('md5Hex：与 Node crypto 逐字节一致（含中文与超长输入）', () => {
  for (const s of ['', 'abc', '中文地址测试', 'a'.repeat(1000), '{"latitude":27.718318,"longitude":112.006932,"address":"湖南省娄底市"}']) {
    assert.equal(md5Hex(s), crypto.createHash('md5').update(s, 'utf8').digest('hex'))
  }
})

test('buildAppUserAgent：schild 按 md5("(schild:" + 盐 + ")" + suffix) 算', () => {
  const uniqueId = 'a'.repeat(32)
  const ua = buildAppUserAgent({ model: 'Pixel 8', versionName: '6.7.2', versionCode: '10936', agentCode: '311', uniqueId })
  const suffix = ` (device:Pixel 8) Language/zh_CN com.chaoxing.mobile/ChaoXingStudy_3_6.7.2_android_phone_10936_311 (@Kalimdor)_${uniqueId}`
  const expected = crypto.createHash('md5').update(`(schild:ipL$TkeiEmfy1gTXb2XHrdLN0a@7c^vu)${suffix}`, 'utf8').digest('hex')
  assert.ok(ua.includes(`(schild:${expected})${suffix}`), 'UA 里的 schild 口径不对')
  assert.ok(ua.startsWith('Dalvik/2.1.0'), 'UA 前缀应是系统 http.agent')
})

test('buildLocationPayload：签名串的键序与 data 口径固定', () => {
  const { location, locationResult } = buildLocationPayload({
    address: '湖南省娄底市娄星区',
    lat: 27.718318,
    lon: 112.006932,
    cid: 'CID123',
    sc: 'SC456',
    now: 1797262882082,
  })
  const lr = JSON.parse(locationResult)
  const data = '{"latitude":27.718318,"longitude":112.006932,"address":"湖南省娄底市娄星区"}'
  const expected = crypto.createHash('md5')
    .update(`cxcidCID123cxtime1797262882082data${data}SC456`, 'utf8')
    .digest('hex')
  assert.equal(lr.signConfig.signToken, expected, 'signToken 口径变了')
  assert.equal(lr.signConfig.cxcid, 'CID123')
  assert.equal(lr.signConfig.cxtime, '1797262882082')
  assert.equal(lr.result, 1, 'result 必须是数字 1（字符串 success 会被 LCR002 拦下）')
  assert.equal(lr.locType, 161)
  assert.deepEqual(lr.mockData, { strategy: 0, probability: -1 })
  assert.equal(lr.address, '湖南省娄底市娄星区')

  // location 是不带签名的纯坐标版本
  const basic = JSON.parse(location)
  assert.deepEqual(basic, { result: 1, address: '湖南省娄底市娄星区', longitude: 112.006932, latitude: 27.718318 })
})

test('buildLocationPayload：经纬度收成 6 位小数（服务端重算签名时写法必须一致）', () => {
  const { locationResult } = buildLocationPayload({
    address: 'A', lat: 27.7183181234, lon: 112.0069329876, cid: 'C', sc: 'S', now: 1,
  })
  const lr = JSON.parse(locationResult)
  assert.equal(lr.latitude, 27.718318)
  assert.equal(lr.longitude, 112.006933)
})

test('rsaEncrypt：按 117 字节分块，每次填充随机（PKCS#1 v1.5）', () => {
  const out = rsaEncrypt('x'.repeat(300))
  const buf = Buffer.from(out, 'base64')
  assert.equal(buf.length, 384, '300 字节应分 3 块（每块 128 字节）')
  assert.equal(buf.length % 128, 0)
  // 短输入只有一块
  assert.equal(Buffer.from(rsaEncrypt('abc'), 'base64').length, 128)
  // 填充是随机的：同一段明文两次加密结果不同
  assert.notEqual(rsaEncrypt('abc'), rsaEncrypt('abc'))
})

test('rsaPublicDecrypt：非法填充要抛错，不能静默返回乱码', () => {
  assert.throws(() => rsaPublicDecrypt(Buffer.alloc(128, 0x11).toString('base64')), /填充非法|解密失败/)
})

test('buildDeviceInfo：字段与官方 App 一致，device_id 每次随机', () => {
  const a = buildDeviceInfo(1700000000000)
  const b = buildDeviceInfo(1700000000000)
  assert.equal(a.app_name, 'com.chaoxing.mobile')
  assert.equal(a.platform, 'android')
  assert.equal(a.time_stamp, 1700000000000)
  assert.notEqual(a.device_id, b.device_id, 'device_id 应每次随机')
  assert.equal(a.cdid, a.device_id)
})

test('mergeSetCookie：同名以后者为准，不丢原有 cookie', () => {
  const merged = mergeSetCookie('a=1; b=2', ['b=3; Path=/', 'c=4; HttpOnly'])
  const map = new Map(merged.split('; ').map((kv) => kv.split('=')))
  assert.equal(map.get('a'), '1')
  assert.equal(map.get('b'), '3')
  assert.equal(map.get('c'), '4')
  // 没有 Set-Cookie 时原样返回
  assert.equal(mergeSetCookie('a=1', undefined), 'a=1')
})

test('readSetCookie / splitSetCookie：原生 HTTP 把多条 Set-Cookie 拼成一条、键名还可能大写', () => {
  const joined = 'JSESSIONID=ABC; Path=/; HttpOnly, route_mobilelearn=xyz; Path=/'
  assert.deepEqual(splitSetCookie(joined), ['JSESSIONID=ABC; Path=/; HttpOnly', 'route_mobilelearn=xyz; Path=/'])
  // Expires 里的逗号不能被切开
  const withExpires = 'a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT; Path=/, b=2; Path=/'
  assert.equal(splitSetCookie(withExpires).length, 2)
  assert.ok(splitSetCookie(withExpires)[0].includes('21 Oct 2015'))

  // 键名大小写不敏感；数组与字符串都要认
  assert.deepEqual(readSetCookie({ 'Set-Cookie': joined }), splitSetCookie(joined))
  assert.deepEqual(readSetCookie({ 'set-cookie': ['a=1', 'b=2'] }), ['a=1', 'b=2'])
  assert.deepEqual(readSetCookie({}), [])
  assert.deepEqual(readSetCookie(undefined), [])

  // mergeSetCookie 直接吃拼起来的一条
  const merged = mergeSetCookie('x=0', joined)
  assert.ok(merged.includes('JSESSIONID=ABC'))
  assert.ok(merged.includes('route_mobilelearn=xyz'))
  assert.ok(merged.includes('x=0'))
})
