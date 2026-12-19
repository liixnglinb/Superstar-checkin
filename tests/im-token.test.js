/**
 * IM token 直连（feat/im-easemob-token）的回归测试。
 *
 * 背景：/webim/me 已下线（2026-07 前后；2026-09-19 实测返回「系统维护中」页；
 * aquamarine5/ChaoxingSignFaker issue #188 确认废弃）。新路径：
 * userLogin4Uname.do 取 DES 加密口令 → DES/ECB/PKCS5Padding 解密（密钥 'SL2(M/eD'）
 * → POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token 换 access_token。
 *
 * 全部测试都不依赖真实账号与网络（token 请求用注入的假 fetch）。
 * DES 向量用本机 OpenSSL（legacy provider）独立生成，与 crypto-js 实现交叉验证：
 *   明文 'TestPass'（8 字节），密钥 'SL2(M/eD' → 密文 9c2035c18f0b0ebb83ac3cd53827a633
 */
const test = require('node:test')
const assert = require('node:assert')
const CryptoJS = require('crypto-js')

const {
  decryptImPassword,
  describeImPasswordFormat,
  resolveImPassword,
  fetchEasemobToken,
  IM_DES_KEY,
} = require('../build/providers/im-token.js')
const { extractImEncryptedPassword } = require('../build/core/login.js')

test('DES 解密：独立 OpenSSL 向量（明文 TestPass）', () => {
  assert.strictEqual(IM_DES_KEY, 'SL2(M/eD')
  assert.strictEqual(decryptImPassword('9c2035c18f0b0ebb83ac3cd53827a633'), 'TestPass')
})

test('DES 加解密往返：crypto-js 加密后本函数能解回', () => {
  const plain = 'Abc123!@#XYZ'
  const ct = CryptoJS.DES.encrypt(
    CryptoJS.enc.Utf8.parse(plain),
    CryptoJS.enc.Utf8.parse(IM_DES_KEY),
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 },
  )
  assert.strictEqual(decryptImPassword(ct.ciphertext.toString(CryptoJS.enc.Hex)), plain)
})

test('DES 解密：空口令与非法十六进制均抛错（不静默返回空串）', () => {
  assert.throws(() => decryptImPassword(''), /IM 加密口令为空/)
  assert.throws(() => decryptImPassword('zzzz'), /解密失败/)
})

test('describeImPasswordFormat：只分 empty/hex/non-hex，给类别与长度，不含原文', () => {
  assert.deepStrictEqual(describeImPasswordFormat(''), { category: 'empty', length: 0, bytes: 0 })
  assert.deepStrictEqual(describeImPasswordFormat('   '), { category: 'empty', length: 0, bytes: 0 })
  assert.deepStrictEqual(describeImPasswordFormat('9c2035c18f0b0ebb83ac3cd53827a633'), {
    category: 'hex',
    length: 32,
    bytes: 16,
  })
  // 含非十六进制字符：只能是原文口令
  assert.deepStrictEqual(describeImPasswordFormat('Kai#12'), { category: 'non-hex', length: 6, bytes: 0 })
  // 奇数长度十六进制：凑不成完整字节，按非 DES 形状处理
  assert.deepStrictEqual(describeImPasswordFormat('abc'), { category: 'non-hex', length: 3, bytes: 0 })
  // 形状描述里绝不出现口令原文
  assert.ok(!JSON.stringify(describeImPasswordFormat('Kai#12')).includes('Kai#12'))
})

test('resolveImPassword：DES 密文正常解密时来源为 des', () => {
  const r = resolveImPassword('9c2035c18f0b0ebb83ac3cd53827a633')
  assert.strictEqual(r.password, 'TestPass')
  assert.strictEqual(r.source, 'des')
  assert.strictEqual(r.format.category, 'hex')
})

test('resolveImPassword：非 DES 形状的口令原文透传，来源为 raw', () => {
  const r = resolveImPassword('Kai#12')
  assert.strictEqual(r.password, 'Kai#12')
  assert.strictEqual(r.source, 'raw')
  assert.strictEqual(r.format.category, 'non-hex')
})

test('resolveImPassword：形状像密文但解不出时回落原文口令', () => {
  const r = resolveImPassword('0011223344556677')
  assert.strictEqual(r.password, '0011223344556677')
  assert.strictEqual(r.source, 'raw')
  assert.strictEqual(r.format.category, 'hex')
  // 严格解密仍然抛错，并说明是密钥不匹配
  assert.throws(() => decryptImPassword('0011223344556677'), /密钥不匹配/)
})

test('resolveImPassword：空口令仍抛错', () => {
  assert.throws(() => resolveImPassword(''), /IM 加密口令为空/)
  assert.throws(() => resolveImPassword('  '), /IM 加密口令为空/)
})

test('fetchEasemobToken：原文口令直接用于换 token，并给出不含原文的诊断', async () => {
  const diags = []
  const fakeFetch = async (url, body) => {
    assert.strictEqual(body.password, 'Kai#12')
    return { access_token: 'tok-raw', user: { uuid: 'u-2', username: '123456' } }
  }
  const tok = await fetchEasemobToken(123456, 'Kai#12', fakeFetch, (d) => diags.push(d))
  assert.deepStrictEqual(tok, { accessToken: 'tok-raw', uuid: 'u-2', username: '123456' })
  assert.strictEqual(diags.length, 1)
  assert.strictEqual(diags[0].source, 'raw')
  assert.strictEqual(diags[0].format.category, 'non-hex')
  assert.strictEqual(diags[0].format.length, 6)
  assert.ok(!JSON.stringify(diags[0]).includes('Kai#12'))
})

test('fetchEasemobToken：DES 解密失败时回落原文口令换 token', async () => {
  const diags = []
  const fakeFetch = async (url, body) => {
    assert.strictEqual(body.password, '0011223344556677')
    return { access_token: 'tok-fallback', user: { uuid: 'u-3', username: '1' } }
  }
  const tok = await fetchEasemobToken(1, '0011223344556677', fakeFetch, (d) => diags.push(d))
  assert.strictEqual(tok.accessToken, 'tok-fallback')
  assert.strictEqual(diags[0].source, 'raw')
  assert.strictEqual(diags[0].format.category, 'hex')
})

test('extractImEncryptedPassword：正常 msg 取出 imAccount.password，缺失返回 undefined', () => {
  assert.strictEqual(
    extractImEncryptedPassword({ accountInfo: { imAccount: { password: 'aabbccdd' } } }),
    'aabbccdd',
  )
  assert.strictEqual(extractImEncryptedPassword({}), undefined)
  assert.strictEqual(extractImEncryptedPassword({ accountInfo: {} }), undefined)
  assert.strictEqual(extractImEncryptedPassword(null), undefined)
})

test('fetchEasemobToken：假 fetch 返回 token 时解析 access_token/uuid/username', async () => {
  const fakeFetch = async (url, body) => {
    assert.strictEqual(url, 'https://a1-vip6.easemob.com/cx-dev/cxstudy/token')
    assert.strictEqual(body.grant_type, 'password')
    assert.strictEqual(body.username, '123456')
    assert.strictEqual(body.password, 'TestPass')
    return { access_token: 'tok-abc', user: { uuid: 'u-1', username: '123456' } }
  }
  const tok = await fetchEasemobToken(123456, '9c2035c18f0b0ebb83ac3cd53827a633', fakeFetch)
  assert.deepStrictEqual(tok, { accessToken: 'tok-abc', uuid: 'u-1', username: '123456' })
})

test('fetchEasemobToken：无 access_token 时抛错；401 被拒时提示重登', async () => {
  await assert.rejects(
    fetchEasemobToken(1, '9c2035c18f0b0ebb83ac3cd53827a633', async () => ({})),
    /未返回 access_token/,
  )
  const err401 = new Error('Request failed with status code 401')
  err401.response = { status: 401 }
  await assert.rejects(
    fetchEasemobToken(1, '9c2035c18f0b0ebb83ac3cd53827a633', async () => { throw err401 }),
    /被拒.*重新登录/,
  )
})
