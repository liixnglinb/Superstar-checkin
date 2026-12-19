/**
 * 冒烟测试入口（仅本地验证用，不进 App 包）。
 *
 * 在 Node 里用 jsdom 造 window/document/localStorage，然后跑引擎：
 * 1. fs 镜像 + 密码加密后端往返
 * 2. bootEngine()（无账号）能完成启动
 * 3. axios shim 对本地 HTTP 服务：Cookie 存取、JSON 解析、非 2xx 错误形状
 * 4. login() 走真实学习通接口（错账号应返回业务失败，不是网络/代码异常）
 * 5. decodeQrImage() 对无码图片应报“未识别到二维码”（pngjs/jsQR 链路能跑）
 *
 * 第 4 步依赖外网与学习通接口，不通时记为跳过（不判失败）。
 */
import { JSDOM } from 'jsdom'
import * as http from 'node:http'

// ---- jsdom 全局（Capacitor 插件与 Easemob SDK 需要 window/document）----
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://localhost/',
  pretendToBeVisual: true,
})
console.log('[smoke] direct dom.window.localStorage:', typeof dom.window.localStorage)
const g: any = globalThis as any
const setGlobal = (k: string, v: any) => {
  try {
    Object.defineProperty(g, k, { value: v, writable: true, configurable: true })
  } catch {
    g[k] = v
  }
}
setGlobal('window', dom.window)
setGlobal('document', dom.window.document)
setGlobal('navigator', dom.window.navigator)
setGlobal('location', dom.window.location)
setGlobal('localStorage', dom.window.localStorage)
setGlobal('XMLHttpRequest', dom.window.XMLHttpRequest)
setGlobal('WebSocket', dom.window.WebSocket)

const { bootEngine, getStatus, decodeQrImage } = await import('./engine')
const { encryptPassword, decryptPassword, isEncrypted } = await import(
  '../../src/utils/crypto'
)
const axios = (await import('./shims/axios')).default
const { login } = await import('../../src/core/login')

let passed = 0
let failed = 0
let skipped = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`  PASS ${name}`)
  } else {
    failed++
    console.log(`  FAIL ${name} ${detail}`)
  }
}

console.log('[smoke] 0. 环境自检')
console.log('  typeof window:', typeof (globalThis as any).window, '| window.localStorage:', typeof (globalThis as any).window?.localStorage)
console.log('  typeof localStorage:', typeof (globalThis as any).localStorage)

console.log('[smoke] 1. 密码加密后端往返')
await bootEngine()
check('引擎启动完成', getStatus().booted)
// beta.4：网络段是后台 fire-and-forget——等它跑完，再断言启动步骤状态
const { getBootProgress } = await import('./engine')
const deadline = Date.now() + 10000
let prog = getBootProgress()
while (Date.now() < deadline) {
  prog = getBootProgress()
  const listeners = prog.steps.find((s) => s.id === 'listeners')
  if (listeners && listeners.state !== 'pending' && listeners.state !== 'active') break
  await new Promise((r) => setTimeout(r, 200))
}
console.log('[smoke] 启动步骤:', JSON.stringify(prog.steps.map((s) => `${s.id}:${s.state}`)))
for (const id of ['local-fs', 'local-crypto', 'local-config', 'local-engine']) {
  const s = prog.steps.find((x) => x.id === id)
  check(`本地子步 ${id} 完成`, !!s && s.state === 'done', s ? `${s.state} ${s.detail || ''}` : '缺失')
}
const cookies = prog.steps.find((s) => s.id === 'cookies')
check('无账号时登录检查跳过', !!cookies && cookies.state === 'done' && (cookies.detail || '').includes('未添加账号'), cookies ? `${cookies.state} ${cookies.detail || ''}` : '缺失')
const enc = encryptPassword('test-password-123')
console.log('[smoke-debug] enc =', JSON.stringify(enc)?.slice(0, 30))
check('加密产出 MOB-AES: 前缀', !!enc && enc.startsWith('MOB-AES:'), String(enc || '').slice(0, 20))
check('isEncrypted 识别 MOB-AES:', !!enc && isEncrypted(enc))
check('解密往返一致', !!enc && decryptPassword(enc) === 'test-password-123')

console.log('[smoke] 2. axios shim 对本地 HTTP 服务')
const server = http.createServer((req, res) => {
  if (req.url === '/set') {
    res.setHeader('Set-Cookie', ['UID=12345; Path=/', 'fid=99; Path=/'])
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ ok: true, echoCookie: req.headers.cookie || '' }))
  } else if (req.url === '/echo') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ ok: true, echoCookie: req.headers.cookie || '' }))
  } else if (req.url === '/bad') {
    res.statusCode = 502
    res.end('bad gateway')
  } else {
    res.statusCode = 404
    res.end('not found')
  }
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const port = (server.address() as any).port
const { CookieJar } = await import('./shims/tough-cookie')
const jar = new CookieJar()
const { wrapper } = await import('./shims/axios-cookiejar-support')
const client: any = wrapper((axios as any).create({ jar, timeout: 5000 }))
const r1 = await client.get(`http://127.0.0.1:${port}/set`)
check('JSON 响应解析为对象', r1.data && r1.data.ok === true)
console.log('[smoke-debug] jar after /set:', JSON.stringify(jar.toJSON()))
console.log('[smoke-debug] r1 headers:', JSON.stringify(r1.headers))
check('jar 存下 UID', (jar.toJSON().cookies as any[]).some((c) => c.key === 'UID' && c.value === '12345'))
const r2 = await client.get(`http://127.0.0.1:${port}/echo`)
check('第二请求自动带上 Cookie', typeof r2.data.echoCookie === 'string' && r2.data.echoCookie.includes('UID=12345'), r2.data.echoCookie)
let threw502 = false
try {
  await client.get(`http://127.0.0.1:${port}/bad`)
} catch (e: any) {
  threw502 = e?.response?.status === 502
}
check('非 2xx 抛带 .response 的错误', threw502)
server.close()

console.log('[smoke] 3. 二维码解码链路（无码图片应报未识别）')
const onePxPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let qrErr = ''
try {
  await decodeQrImage(onePxPng.buffer.slice(onePxPng.byteOffset, onePxPng.byteOffset + onePxPng.byteLength) as ArrayBuffer)
} catch (e: any) {
  qrErr = e.message
}
check('无码图片报未识别（pngjs/jsQR 链路通）', qrErr.includes('未识别到二维码'), qrErr)

console.log('[smoke] 4. 真实登录接口（错账号应业务失败）')
try {
  await login('13800000000', 'wrong-password-for-smoke-test')
  check('错账号登录应失败', false, '居然登录成功了')
} catch (e: any) {
  const msg = String(e?.message || '')
  const businessFail = msg.includes('登录失败')
  const netFail = /timeout|ECONN|ENOTFOUND|fetch failed|Network/i.test(msg)
  if (businessFail) check('错账号返回登录失败（接口链路通）', true)
  else if (netFail) {
    skipped++
    console.log(`  SKIP 真实登录接口不通（网络/接口原因）: ${msg.slice(0, 120)}`)
  } else {
    check('错账号返回登录失败（接口链路通）', false, msg.slice(0, 200))
  }
}

console.log(`[smoke] 结果：通过 ${passed}，失败 ${failed}，跳过 ${skipped}`)
if (failed > 0) process.exit(1)
