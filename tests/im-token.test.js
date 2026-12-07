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
