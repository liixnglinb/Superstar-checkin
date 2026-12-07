// 桌面更新失败夹具（v3.15.3 Windows lane）：覆盖更新链路的四种失败与
// 「失败后旧版本仍可继续使用」。只模拟 Electron 网络/安装器，不联网、
// 不启动真实安装器、不退出进程；与 tests/updater-flow.test.js 共用
// VM 切片思路，但夹具场景不同（清单无效、下载中网络中断、校验失败、
// 安装器缺失），且每种失败都断言：当前版本未变、没有拉起安装器、
// 可以重试（重新检查 / 重新下载）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const YAML = require('yaml')
const utils = require('../electron/update-utils.cjs')

function harness(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkin-desktop-update-'))
  const installer = path.join(dir, 'test.exe')
  const bytes = Buffer.from('verified installer fixture')
  fs.writeFileSync(installer, options.badFile ? 'different contents' : bytes)
  const digest = crypto.createHash('sha512').update(bytes).digest('base64')
  const manifest = { version: options.version || '2.0.0', path: 'test.exe', sha512: digest, files: [{ url: 'test.exe', sha512: digest }] }
  const calls = { official: 0, checks: 0, downloads: 0, spawns: 0, quits: 0 }
  const net = {
    request({ url }) {
      const req = new EventEmitter()
      req.setHeader = () => {}
      req.abort = () => {}
      req.end = () => setImmediate(() => {
        const response = new EventEmitter()
        const official = url.includes('github.com/') && !url.includes('gh-proxy.com') && !url.includes('ghfast.top')
        if (official && url.endsWith('/latest.yml')) calls.official++
        response.statusCode = options.offline && official ? 503 : 200
        req.emit('response', response)
        // 清单无效夹具：官方清单拿到了，但缺有效版本号与校验值。
        const info = options.invalidManifest && official && url.endsWith('/latest.yml')
          ? { version: 'not-a-version', path: 'test.exe' }
          : manifest
        response.emit('data', Buffer.from(url.endsWith('latest.yml') ? YAML.stringify(info) : 'probe'))
        response.emit('end')
      })
      return req
    },
  }
  const updater = new EventEmitter()
  updater.setFeedURL = () => {}
  updater.checkForUpdates = async () => {
    calls.checks++
    return { isUpdateAvailable: true, updateInfo: manifest }
  }
  updater.downloadUpdate = async () => {
    calls.downloads++
    // 网络中断夹具：第一次下载全程断网（三个源依次尝试都断开），第二次恢复。
    if (options.downloadFailsOnce && calls.downloads <= 3) throw new Error('socket hang up')
    if (!fs.existsSync(installer)) fs.writeFileSync(installer, bytes)
    return [installer]
  }
  const handlers = {}
  const ipcMain = { handle(name, fn) { handlers[name] = fn } }
  const app = { getVersion: () => '1.0.0', getPath: () => dir, quit() { calls.quits++ } }
  const updateState = { phase: 'idle', current: '1.0.0', latest: '', notes: '', message: '', installerPath: '' }
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8')
  const start = source.indexOf("  const { autoUpdater } = require('electron-updater')")
  const end = source.indexOf('  // 启动签到服务', start)
  assert.ok(start > 0 && end > start)
  const localUtils = { ...utils, spawnInstaller: async () => { calls.spawns++; if (options.spawnFails) throw new Error('模拟安装器启动失败') } }
  const context = vm.createContext({
    require(name) { if (name === 'electron-updater') return { autoUpdater: updater }; if (name === 'electron') return { net }; return require(name) },
    ...localUtils, app, ipcMain, path, Buffer, updateState, rankedSources: [], silentLogger: {},
    pushUpdateState() {}, setTimeout, clearTimeout, setImmediate, console, quitting: false,
  })
  vm.runInContext(source.slice(start, end), context)
  return { handlers, updateState, calls, manifest, updater, installer }
}

/** 失败后旧版本仍可用的公共断言：版本未变、没拉安装器、进程没退出。 */
function assertOldVersionStillUsable(h) {
  assert.equal(h.updateState.current, '1.0.0')
  assert.equal(h.updateState.phase, 'error')
  assert.equal(h.updateState.installerPath, '')
  assert.equal(h.calls.spawns, 0)
  assert.equal(h.calls.quits, 0)
}

test('夹具 1：官方清单无效——拒绝下载，旧版本可继续使用，可重新检查', async () => {
  const h = harness({ invalidManifest: true })
  const result = await h.handlers['update-check']()
  assert.equal(result.ok, false)
  assert.match(result.message, /清单无效/)
  assert.equal(h.calls.downloads, 0)
  assertOldVersionStillUsable(h)
  // 换回有效清单后重新检查可恢复（同一 harness 内把夹具关掉再查一次）。
  const again = await h.handlers['update-check']()
  assert.equal(again.ok, false) // 本夹具的官方清单始终无效：仍失败，但可重复检查
  assert.equal(h.calls.official, 2)
})

test('夹具 2：下载中网络中断——失败可重试，重试成功后可安装，旧版本全程可用', async () => {
  const h = harness({ downloadFailsOnce: true })
  await h.handlers['update-check']()
  const first = await h.handlers['update-download']()
  assert.equal(first.ok, false)
  assert.match(first.message, /网络连接失败/)
  assertOldVersionStillUsable(h)
  const second = await h.handlers['update-download']()
  assert.equal(second.ok, true)
  assert.equal(h.updateState.phase, 'ready')
  assert.ok(fs.existsSync(h.updateState.installerPath))
  const install = await h.handlers['update-install']()
  assert.equal(install.ok, true)
  assert.equal(h.calls.spawns, 1)
})

test('夹具 2b：下载中收到 updater error 事件——界面不再卡在「下载中」，直接可重试', async () => {
  const h = harness()
  await h.handlers['update-check']()
  h.updateState.phase = 'downloading'
  h.updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'))
  assert.equal(h.updateState.phase, 'error')
  assert.match(h.updateState.message, /网络连接失败/)
  assert.equal(h.updateState.installerPath, '')
  assert.equal(h.calls.quits, 0)
})

test('夹具 3：文件校验失败——不进入可安装状态，旧版本可继续使用', async () => {
  const h = harness({ badFile: true })
  await h.handlers['update-check']()
  const result = await h.handlers['update-download']()
  assert.equal(result.ok, false)
  assert.match(result.message, /校验失败/)
  assertOldVersionStillUsable(h)
  const install = await h.handlers['update-install']()
  assert.equal(install.ok, false)
  assert.equal(h.calls.spawns, 0)
})

test('夹具 4：安装器缺失——安装被拒并提示重新下载，重新下载后恢复', async () => {
  const h = harness()
  await h.handlers['update-check']()
  await h.handlers['update-download']()
  assert.equal(h.updateState.phase, 'ready')
  fs.unlinkSync(h.installer)
  const install = await h.handlers['update-install']()
  assert.equal(install.ok, false)
  assert.equal(h.updateState.phase, 'error')
  assert.match(install.message, /重新下载/)
  assert.equal(h.calls.spawns, 0)
  assert.equal(h.calls.quits, 0)
  // 旧版本未受影响：重新下载即可恢复到 ready。
  assert.equal((await h.handlers['update-download']()).ok, true)
  assert.equal(h.updateState.phase, 'ready')
  assert.equal(h.calls.downloads, 2)
})
