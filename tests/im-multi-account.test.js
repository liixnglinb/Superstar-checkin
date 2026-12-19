/**
 * 多账号 IM 回归测试：环信 SDK 的连接是「假多实例」。
 *
 * 2026-12-10 逐行核对 src/sdk/Easemob-chat-3.6.3.js：
 *   connection.prototype._login = function (e, t) {
 *     e && (y = v(t), connection.prototype.sock = y, ...)   // 模块级 y + 原型属性
 *   }
 * socket 存在模块级变量 y 与 **原型属性** connection.prototype.sock 上，所有实例共享：
 *   - login() 里 `if (!this.isOpened())` 读到别人的 socket 就跳过 _login —— 该账号永远
 *     停在「已换到 token」等不到 onOpened（GitHub 用户 FENG5643142 反馈的现象）；
 *   - close() / reconnect() / sendMSync() 读到的也是别人的 socket；
 *   - _base64transform 直接用模块级 y 发送（provision / 心跳 / 消息都走它）。
 *
 * 这里用最小复刻（FakeConnection，行为与上面逐条对应）验证 isolateConnectionSockets()
 * 的补丁确实把 socket 落到实例上、发送走自己的 socket；不加载真实 SDK、不发网络请求。
 */
const test = require('node:test')
const assert = require('node:assert')

/** 模块级 y：最后一个创建的 socket（原实现的发送通道） */
let moduleY = null

class FakeConnection {
  open() {
    if (!this.isOpened()) this._login({}, this)
  }
  isOpened() {
    return !!(this.sock && this.sock.readyState === 1)
  }
  /** 原实现：socket 写到原型上 + 模块级 y */
  _login() {
    const sock = {
      readyState: 0,
      sent: [],
      closed: false,
      send(data) {
        this.sent.push(data)
      },
      close() {
        this.closed = true
        this.readyState = 3
      },
    }
    moduleY = sock
    FakeConnection.prototype.sock = sock
    return sock
  }
  /** 原实现：用模块级 y 发送 */
  _base64transform(payload, _conn, onlyTransform) {
    const b64 = 'b64:' + payload
    if (onlyTransform) return b64
    moduleY.send(b64)
  }
  close() {
    if (this.sock) this.sock.close()
  }
}

const { isolateConnectionSockets } = require('../build/listeners/im-listener.js')

function installFakeSdk() {
  delete FakeConnection.prototype.sock
  delete FakeConnection.prototype.__voyraSocketIsolated
  moduleY = null
  global.window.WebIM = { connection: FakeConnection }
}

test('不打补丁时：第二个账号被 isOpened 判定跳过，拿到的是别人的 socket（复现 BUG）', () => {
  installFakeSdk()
  const c1 = new FakeConnection()
  c1.open()
  c1.sock.readyState = 1 // 第一个账号已连接

  const c2 = new FakeConnection()
  c2.open()
  assert.strictEqual(c2.sock, c1.sock, '补丁前应该复现「共享同一个 socket」')
})

test('打补丁后：两个账号各拿各的 socket，第二个账号不会被跳过', () => {
  installFakeSdk()
  isolateConnectionSockets()
  assert.strictEqual(FakeConnection.prototype.__voyraSocketIsolated, true, '补丁没有打上')

  const c1 = new FakeConnection()
  c1.open()
  c1.sock.readyState = 1

  const c2 = new FakeConnection()
  c2.open()
  assert.notStrictEqual(c2.sock, c1.sock, '第二个账号没有建立自己的 socket')
  assert.strictEqual(FakeConnection.prototype.sock, undefined, '原型上仍留着共享 socket')
})

test('打补丁后：关掉一个账号不会关掉另一个账号的 socket', () => {
  installFakeSdk()
  isolateConnectionSockets()
  const c1 = new FakeConnection()
  const c2 = new FakeConnection()
  c1.open()
  c2.open()
  c1.sock.readyState = 1
  c2.sock.readyState = 1

  c1.close()
  assert.strictEqual(c1.sock.closed, true, '自己的 socket 没关')
  assert.strictEqual(c2.sock.closed, false, '关 c1 把 c2 的 socket 也关了')
})

test('打补丁后：消息发到自己的 socket 上（原实现用模块级 y，会发到最后一个）', () => {
  installFakeSdk()
  isolateConnectionSockets()
  const c1 = new FakeConnection()
  const c2 = new FakeConnection()
  c1.open()
  c2.open()

  c1._base64transform('hello', c1)
  assert.deepStrictEqual(c1.sock.sent, ['b64:hello'], '消息没发到自己的 socket 上')
  assert.deepStrictEqual(c2.sock.sent, [], '消息发到了别人的 socket 上')
})
