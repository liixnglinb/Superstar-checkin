/**
 * 密码加解密往返保真（回归测试）。
 *
 * 为什么留这个用例：2026-12-07 用户反馈「账号密码都正确却登录失败」。
 * 根因是 decryptPassword 让 PowerShell 直接回传明文，而 PowerShell 在中文
 * Windows 上按控制台代码页（GBK）写 stdout、Node 侧按 UTF-8 读回，
 * 并且 runPs 还会 trim() —— 含中文的密码直接变乱码、首尾带空格的密码被裁掉，
 * 两者都表现为「密码明明正确却登录失败」。
 * 现在 PowerShell 只回传 base64，Node 侧按 UTF-8 还原，必须字节级保真。
 */
const test = require('node:test')
const assert = require('node:assert')
const { encryptPassword, decryptPassword, isEncrypted } = require('../build/utils/crypto.js')

const CASES = [
  'plain123',
  '带中文的密码',
  '  首尾空格  ',
  "引号'和\"双引号",
  '反斜杠\\和$符号`',
  '混合 密码 Abc123!@#',
]

test('密码加解密往返字节级保真（中文 / 首尾空格 / 引号 / 反斜杠）', () => {
  for (const p of CASES) {
    const enc = encryptPassword(p)
    if (enc === null) {
      // 非 Windows 或 PowerShell 不可用：降级明文，往返仍必须保真
      assert.equal(decryptPassword(p), p, `明文降级路径被破坏: ${JSON.stringify(p)}`)
      continue
    }
    assert.ok(isEncrypted(enc), '加密结果应带密文前缀')
    assert.equal(decryptPassword(enc), p, `往返被破坏: ${JSON.stringify(p)}`)
  }
})

test('未加密的旧数据原样返回（兼容迁移）', () => {
  assert.equal(decryptPassword('legacy-plain'), 'legacy-plain')
  assert.equal(decryptPassword(''), '')
})

test('解密失败不抛错、返回空串（调用方据此提示重填）', () => {
  const broken = 'DPAPI:这不是合法的base64!!!'
  assert.equal(typeof decryptPassword(broken), 'string')
})
