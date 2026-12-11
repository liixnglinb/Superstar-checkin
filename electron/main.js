// Electron 主进程：启动签到服务 + 桌面窗口 + 系统托盘
// 打包为软件安装形式，界面为内置窗口（不依赖浏览器）
process.env.NO_OPEN_BROWSER = '1' // 禁止服务层调用系统浏览器

const path = require('path')
const fs = require('fs')
const { updateNotesToPlainText, parseUpdateManifest, sameUpdateManifest, sha512File, spawnInstaller } = require('./update-utils.cjs')
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, clipboard } = require('electron')

// 单实例：防止重复启动
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const ICON = path.join(__dirname, '..', 'assets', 'app-icon.ico')

/**
 * 崩溃留痕与可见反馈。
 * 服务层 src/index.ts 里已有 uncaughtException → process.exit(1)，
 * 用户看到的效果是"双击图标后软件无声消失"（v3.9.x 闪退就是这么表现的）。
 * 这里先于它注册：把原因写进 userData/crash.log 并弹窗告知，再让原逻辑退出。
 * 配置与签到记录都是落盘存储，重开软件即回到原状态。
 */
function logCrash(kind, detail) {
  try {
    const fs = require('fs')
    const file = path.join(app.getPath('userData'), 'crash.log')
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${kind}: ${detail}\n`)
    return file
  } catch (_) {
    return '(无法写崩溃日志)'
  }
}

process.on('uncaughtException', (err) => {
  const file = logCrash('uncaughtException', (err && err.stack) || String(err))
  try {
    require('electron').dialog.showErrorBox(
      '学习通签到助手 出现异常',
      `${(err && err.message) || err}\n\n详细日志：${file}\n软件即将退出。重新打开即可继续使用，配置与签到记录都已保存在本地。`
    )
  } catch (_) { /* 弹窗失败不影响日志 */ }
})

process.on('unhandledRejection', (reason) => {
  logCrash('unhandledRejection', String((reason && reason.stack) || reason))
})

function consoleUrl() {
  const service = serviceConfig()
  const base = `http://${service.host}:${service.port}/`
  return service.token ? `${base}?token=${encodeURIComponent(service.token)}` : base
}

function serviceConfig() {
  try {
    const fs = require('fs')
    const YAML = require('yaml')
    const file = process.env.CONFIG_FILE || path.join(process.cwd(), 'config.yaml')
    const web = YAML.parse(fs.readFileSync(file, 'utf8'))?.web || {}
    const host = String(web.host || '127.0.0.1')
    return {
      host: host === '0.0.0.0' ? '127.0.0.1' : host,
      port: Number(web.port || 3456),
      token: String(web.token || ''),
    }
  } catch (_) {
    return { host: '127.0.0.1', port: 3456, token: '' }
  }
}

function apiUrl(pathname) {
  const service = serviceConfig()
  const token = service.token
  return `http://${service.host}:${service.port}${pathname}${token ? (pathname.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : ''}`
}

let clipboardWatcher = null
let trayStatsTimer = null
let updateCheckTimer = null
let lastClipboardImageHash = ''

/** 统一的剪贴板发图入口：上传 + 把服务端返回的真实结果显示出来。
 *  @returns 结果文案（客户端会直接显示，无需再去翻日志） */
async function uploadClipboardImage(buffer) {
  const service = serviceConfig()
  if (!service.token) return '未获取到本地服务 token，无法上传'
  try {
    // 走 apiUrl 统一拼 token（此前这里引用了未定义的 token 变量，剪贴板识别路径整体 500/未授权）
    const res = await fetch(apiUrl('/upload/image?type=qr'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${service.token}`, 'Content-Type': 'image/png' },
      body: buffer,
    })
    let msg = ''
    let ok = res.ok
    try {
      const data = await res.json()
      msg = data?.message || data?.error || ''
      if (data && data.success === false) ok = false
    } catch { /* 非 JSON 响应 */ }
    if (!ok) return msg || `上传失败（HTTP ${res.status}）`
    return msg || '已提交，等待识别结果'
  } catch (e) {
    console.warn('剪贴板二维码上传失败:', e.message)
    return `上传失败: ${e.message}`
  }
}

/** 桌面通知：热键/剪贴板识别结果要立刻让用户看到 */
function notifyResult(title, body) {
  try {
    const { Notification } = require('electron')
    if (Notification.isSupported()) new Notification({ title, body }).show()
  } catch { /* 通知不可用则忽略 */ }
}

function startClipboardWatcher() {
  try {
    const fs = require('fs')
    const YAML = require('yaml')
    const file = process.env.CONFIG_FILE || path.join(process.cwd(), 'config.yaml')
    const cfg = YAML.parse(fs.readFileSync(file, 'utf8'))
    if (!cfg?.web?.watchClipboard) return
  } catch (_) { return }
  if (clipboardWatcher) return
  clipboardWatcher = setInterval(async () => {
    try {
      const image = clipboard.readImage()
      if (image.isEmpty()) return
      const buffer = image.toPNG()
      const hash = require('crypto').createHash('sha256').update(buffer).digest('hex')
      if (hash === lastClipboardImageHash) return
      lastClipboardImageHash = hash
      const r = await uploadClipboardImage(buffer)
      // 只在有结果时提示，避免复制无关图片时静默无感（上传失败/识别失败都会给出原因）
      if (r && !/已提交/.test(r)) notifyResult('二维码识别', r)
    } catch (_) { /* 剪贴板可能暂不可读 */ }
  }, 2000)
}

/**
 * 全局热键：按下即把剪贴板里的图当作签到二维码提交。
 *
 * 这是钉钉图片通道的**备用入口** —— 图不是从钉钉来的（同学微信发你、或钉钉通道没连上）时用。
 * 相比剪贴板自动监听，热键的好处是"你说了才算"，不会拿你复制的任意图片去瞎试。
 * 快捷键可在 config.yaml 的 web.hotkey 配置，设为空字符串即关闭。
 */
function registerSignHotkey() {
  let accel = 'Control+Alt+Q'
  try {
    const fs = require('fs')
    const YAML = require('yaml')
    const file = process.env.CONFIG_FILE || path.join(process.cwd(), 'config.yaml')
    const cfg = YAML.parse(fs.readFileSync(file, 'utf8'))
    if (typeof cfg?.web?.hotkey === 'string') accel = cfg.web.hotkey.trim()
  } catch { /* 用默认值 */ }

  if (!accel) { console.log('签到热键已在配置中关闭'); return }
  try {
    const { globalShortcut } = require('electron')
    const ok = globalShortcut.register(accel, async () => {
      try {
        const image = clipboard.readImage()
        if (image.isEmpty()) {
          notifyResult('未识别到图片', `请先复制签到二维码图片，再按 ${accel}`)
          return
        }
        const r = await uploadClipboardImage(image.toPNG())
        notifyResult(/成功/.test(String(r)) ? '签到成功' : '签到结果', String(r || '已提交'))
      } catch (e) {
        notifyResult('签到失败', e.message)
      }
    })
    console.log(ok
      ? `已注册签到热键 ${accel}（复制二维码图片后按下即签到）`
      : `签到热键 ${accel} 注册失败：可能已被其它软件占用，可在 config.yaml 的 web.hotkey 改一个`)
  } catch (e) {
    console.warn('注册签到热键失败:', e.message)
  }
}

let mainWindow = null
let tray = null
let quitting = false
let serviceReady = false

/** 更新状态：主进程是唯一真源，界面只管渲染（避免关掉面板就丢「已下载好」这种状态）
 *  必须在模块作用域：openWindow() 要在窗口加载完成后同步一次状态，
 *  原先声明在 app.whenReady() 回调里，openWindow 引用不到 → did-finish-load 直接 ReferenceError 退出。 */
const updateState = {
  phase: 'idle',   // idle | checking | available | downloading | ready | installing | error | uptodate
  current: app.getVersion(),
  latest: '',
  notes: '',
  source: '',
  // 下载完成后 electron-updater 返回的安装包绝对路径；拉起安装向导用。
  // 空串表示没有可安装文件，不能启动安装程序。
  installerPath: '',
  pct: 0, transferred: 0, total: 0, speedBps: 0,
  message: '',
  checkedAt: 0,
  lastResult: null, // { ok, from, to, now, at }：上次「更新并重启」的结果，重启后回填
  // 更新后首次启动：previousVersion 是上次启动时的版本（与当前不同才置 justUpdated）。
  // 界面据此弹一次「这次更新改了什么」，弹完由 update-whats-new 清掉，同一版本不再提示。
  justUpdated: false,
  previousVersion: '',
}
let rankedSources = []
let updateSender = null
const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }

function pushUpdateState() {
  const wc = updateSender
  if (!wc || wc.isDestroyed()) return
  try { wc.send('update-state', { ...updateState, ranked: rankedSources.map((r) => r.label) }) } catch (_) {}
}

/** 「更新后首次启动」：记住上次启动的版本号，版本变了就把「上次版本」交给界面弹一次更新说明。
 *  记录在 userData 下的小 JSON 里；启动时就把当前版本落盘，同一个版本不会提示第二次。 */
let lastVersionFilePath = ''
function lastVersionPath() {
  if (!lastVersionFilePath) lastVersionFilePath = path.join(app.getPath('userData'), 'last-version.json')
  return lastVersionFilePath
}
function trackLaunchedVersion() {
  const now = app.getVersion()
  let prev = ''
  try {
    if (fs.existsSync(lastVersionPath())) {
      prev = String((JSON.parse(fs.readFileSync(lastVersionPath(), 'utf8')) || {}).version || '')
    }
  } catch (_) { prev = '' }
  updateState.previousVersion = prev && prev !== now ? prev : ''
  updateState.justUpdated = !!updateState.previousVersion
  try { fs.writeFileSync(lastVersionPath(), JSON.stringify({ version: now, at: Date.now() })) } catch (_) {}
}

// 服务就绪探测：等业务模块初始化完成（课程/账号数据可用）再打开窗口，保证首屏完整
function waitForService(retries) {
  const http = require('http')
  const req = http.get(apiUrl('/api/status'), (res) => {
    let body = ''
    res.on('data', (d) => { body += d })
    res.on('end', () => {
      try {
        const data = JSON.parse(body)
        // 业务数据就绪（账号已配置且课程已加载，或明确无配置）
        if ((data.accounts && data.accounts.length > 0 && data.courses && data.courses.length > 0) || (data.courses && data.courses.length === 0 && data.uptime > 10)) {
          serviceReady = true
          openWindow()
          return
        }
      } catch (e) { /* 非 JSON，继续等待 */ }
      retry()
    })
  })
  req.on('error', retry)
  req.setTimeout(3000, () => { req.destroy(); retry() })

  function retry() {
    if (retries > 0) setTimeout(() => waitForService(retries - 1), 800)
    else { serviceReady = false; openWindow() }
  }
}

function openWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return
  }
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 980,
    minHeight: 640,
    title: '学习通签到助手',
    icon: ICON,
    // 无边框自绘标题栏：去掉系统深色标题栏（大黑边），标题栏与内置 UI 融为一体
    frame: false,
    // 与深色画布一致，避免加载瞬间闪色
    backgroundColor: '#10151B',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  mainWindow.loadURL(consoleUrl())
  // 更新状态推给界面：窗口一加载完就同步一次（检查可能发生在窗口打开之前）
  updateSender = mainWindow.webContents
  mainWindow.webContents.on('did-finish-load', () => pushUpdateState())
  // 页内 window.open / target=_blank 一律拒绝：控制台只允许本机 URL，
  // 外链交给系统默认浏览器，避免弹出无防护的 Electron 窗口加载远程内容
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url)
      if (['https:', 'http:'].includes(target.protocol) && target.origin !== new URL(consoleUrl()).origin) {
        void shell.openExternal(target.href).catch(() => {})
      }
    } catch { /* 无效的 URL 不打开 */ }
    return { action: 'deny' }
  })
  // 安全防护：阻止页面导航离开本机控制台（含拖拽文件误触发的跳转）
  mainWindow.webContents.on('will-navigate', (e, url) => {
    try {
      const target = new URL(url)
      const local = new URL(consoleUrl())
      if (target.protocol === local.protocol && target.origin === local.origin) return
    } catch { /* 无效的 URL 不导航 */ }
    e.preventDefault()
  })
  mainWindow.on('close', (e) => {
    // 关闭窗口 = 最小化到托盘（后台继续签到监控）
    if (!quitting) {
      e.preventDefault()
      mainWindow.hide()
    }
  })
  mainWindow.on('closed', () => { mainWindow = null })

  /**
   * 渲染进程崩了/本机页面加载失败时自动重载，避免只剩托盘图标、界面永久白屏。
   * 上限 3 次：服务真挂了的时候不能变成无限重载刷日志。
   */
  let recovered = 0
  const recoverWindow = (why) => {
    logCrash('window-recover', why)
    if (recovered >= 3 || !mainWindow || mainWindow.isDestroyed()) return
    recovered++
    setTimeout(() => {
      try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload() } catch (_) { }
    }, 600)
  }
  mainWindow.webContents.on('render-process-gone', (_e, d) => recoverWindow('render-process-gone ' + JSON.stringify(d)))
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    if (code === -3) return // -3 = ABORTED，多为主动跳转，不是故障
    recoverWindow('did-fail-load ' + code + ' ' + desc)
  })
}

function createTray() {
  const img = nativeImage.createFromPath(ICON)
  tray = new Tray(img.resize({ width: 16, height: 16 }))
  tray.setToolTip('学习通签到助手 · 运行中')
  rebuildTrayMenu('今日已签 - · 失败 -')
  tray.on('double-click', () => openWindow())
  // 每 30 秒刷新托盘今日统计（句柄存下来，退出时统一 clear）
  trayStatsTimer = setInterval(refreshTrayStats, 30000)
  refreshTrayStats()
}

function refreshTrayStats() {
  const http = require('http')
  const req = http.get(apiUrl('/api/status'), (res) => {
    let body = ''
    res.on('data', (d) => { body += d })
    res.on('end', () => {
      try {
        const s = JSON.parse(body)
        const t = s.todayStats || { success: 0, fail: 0 }
        const recent = (s.recent || []).slice(0, 5)
        rebuildTrayMenu(`今日已签 ${t.success} · 失败 ${t.fail}`, recent)
      } catch (e) { /* 服务未就绪，保持旧文案 */ }
    })
  })
  req.on('error', () => {})
  req.setTimeout(3000, () => req.destroy())
}

function rebuildTrayMenu(todayLine, recent) {
  if (!tray) return
  const recentItems = Array.isArray(recent) && recent.length
    ? recent.map((r) => ({
        label: `${r.courseName || '未知课程'}｜${/成功|✅|已签到/.test(r.result) ? '✓' : '✗'} ${r.result ? r.result.split('\n')[0].slice(0, 24) : ''} ${r.time || ''}`,
        enabled: false,
      }))
    : [{ label: '暂无签到记录', enabled: false }]
  const menu = Menu.buildFromTemplate([
    { label: todayLine, enabled: false },
    { label: '打开控制台', click: () => openWindow() },
    { type: 'separator' },
    { label: '最近签到', enabled: false },
    ...recentItems,
    { label: '刷新统计', click: () => refreshTrayStats() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        quitting = true
        app.quit()
      },
    },
  ])
  tray.setContextMenu(menu)
}

app.whenReady().then(() => {
  // 窗口控制（自绘标题栏按钮 → 主进程；模块级注册一次，避免重复监听）
  ipcMain.on('win-minimize', () => mainWindow && mainWindow.minimize())
  ipcMain.on('win-maximize-toggle', () => {
    if (!mainWindow) return
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
  })
  ipcMain.on('win-close', () => {
    // 与系统关闭行为一致：最小化到托盘（后台继续签到监控）
    if (mainWindow) mainWindow.close()
  })
  ipcMain.handle('win-is-maximized', () => mainWindow ? mainWindow.isMaximized() : false)
  // 开机自启（设置页开关；安装版在开始菜单生成快捷方式后可用）
  ipcMain.handle('auto-launch-get', () => {
    try { return app.getLoginItemSettings().openAtLogin } catch { return false }
  })
  ipcMain.handle('auto-launch-set', (_e, v) => {
    try {
      app.setLoginItemSettings({ openAtLogin: !!v, openAsHidden: true })
      return { ok: true, openAtLogin: !!v }
    } catch (err) {
      return { ok: false, message: String(err) }
    }
  })
  // 打开官方学习通（v3.15.3 桌面）：签到由本人在官方客户端完成。
  // Windows 没有官方桌面应用（超星只发 Android / iOS），用系统浏览器打开
  // 官方登录页 https://i.chaoxing.com（已核对为官方用户登录页）；手机上
  // 请直接打开学习通 App。返回结果供界面给反馈，失败时界面提示手动访问。
  ipcMain.handle('open-chaoxing', async () => {
    const url = 'https://i.chaoxing.com'
    try {
      await shell.openExternal(url)
      return { ok: true, url }
    } catch (err) {
      return { ok: false, url, message: String((err && err.message) || err) }
    }
  })
  // 免责声明「不同意并退出」：真正退出应用（不驻留托盘）
  ipcMain.on('app-quit', () => {
    quitting = true
    app.quit()
  })

  // ===== 自动更新（electron-updater：差分下载 + 静默安装） =====
  // 机制：electron-builder 随包生成 latest.yml（版本清单）与 .exe.blockmap（块指纹）；
  //      electron-updater 比对块指纹后只下载变化的块，再以 NSIS「更新模式」静默安装并自动重启。
  //
  // 源策略：镜像与 GitHub 直连**一起参与实测速度**，按吞吐取最快；下载失败自动降级下一名。
  //   旧实现是「按固定顺序 HEAD 探第一个能连通的」，直连永远轮不到，也从不比较快慢。
  const { autoUpdater } = require('electron-updater')
  const { net } = require('electron')
  const fs = require('fs')
  const YAML = require('yaml')

  const GH_OWNER = 'liixnglinb'
  const GH_REPO = 'Superstar-checkin'
  const GH_DIRECT = `https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download`
  const GH_API = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/releases/latest`
  const CANDIDATES = [
    { base: `https://gh-proxy.com/https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download`, label: '国内镜像 gh-proxy', provider: 'generic' },
    { base: `https://ghfast.top/https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download`, label: '国内镜像 ghfast', provider: 'generic' },
    { base: GH_DIRECT, label: 'GitHub 直连', provider: 'github' },
  ]
  const SPEED_CHUNK = 1200 * 1024   // 测速取样：1.2MB（部分镜像不认 Range，会全量下发，靠 maxBytes 截断）
  const SPEED_TIMEOUT = 7000
  const CHECK_INTERVAL = 6 * 60 * 60 * 1000
  let stateFilePath = ''
  const statePath = () => {
    if (!stateFilePath) stateFilePath = path.join(app.getPath('userData'), 'update-state.json')
    return stateFilePath
  }

  autoUpdater.autoDownload = false          // 下载时机由本进程控制（要先按实测速度挑源）
  autoUpdater.autoInstallOnAppQuit = false   // 用户选择稍后安装时，退出不得擅自安装
  autoUpdater.logger = silentLogger

  /** 语义化版本比较：a 是否比 b 新 */
  function isNewerVersion(a, b) {
    const semver = require('semver')
    const va = semver.valid(String(a || '').replace(/^v/i, ''))
    const vb = semver.valid(String(b || '').replace(/^v/i, ''))
    return !!va && !!vb && semver.gt(va, vb)
  }

  /** 把底层异常翻译成用户看得懂的话 */
  function friendlyUpdateError(e) {
    const s = String((e && e.message) || e)
    if (/net::|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|timeout|socket hang up|aborted/i.test(s)) {
      return '网络连接失败，请检查网络，或在 config.yaml 配置 proxy 代理后重试'
    }
    if (/latest\.yml|Cannot find|No such file/i.test(s)) {
      return '未找到更新清单 latest.yml —— 请确认该 Release 已附带 latest.yml 与 .blockmap 文件'
    }
    if (/sha512|checksum|integrity/i.test(s)) {
      return '安装包校验失败，请重新下载（可在 config.yaml 配置 proxy 后重试）'
    }
    if (/404/.test(s)) return '未找到可用的更新资产，请确认该版本已完整发布'
    return s
  }

  /** 轻量 GET：可截断（测速用）、带超时 */
  function netGet(url, { timeoutMs = 8000, maxBytes = 0, headers = {} } = {}) {
    return new Promise((resolve) => {
      let settled = false
      const started = Date.now()
      const finish = (r) => { if (!settled) { settled = true; resolve(r) } }
      let req = null
      const timer = setTimeout(() => {
        try { req && req.abort() } catch (_) {}
        finish({ ok: false, reason: 'timeout', elapsed: Date.now() - started })
      }, timeoutMs)
      try {
        req = net.request({ method: 'GET', url })
        for (const [k, v] of Object.entries(headers)) req.setHeader(k, v)
        const chunks = []
        let size = 0
        req.on('response', (res) => {
          const code = res.statusCode || 0
          res.on('data', (chunk) => {
            chunks.push(chunk)
            size += chunk.length
            if (maxBytes && size >= maxBytes) {
              clearTimeout(timer)
              try { req.abort() } catch (_) {}
              finish({ ok: code >= 200 && code < 400, statusCode: code, body: Buffer.concat(chunks), elapsed: Date.now() - started })
            }
          })
          res.on('end', () => {
            clearTimeout(timer)
            finish({ ok: code >= 200 && code < 400, statusCode: code, body: Buffer.concat(chunks), elapsed: Date.now() - started })
          })
          res.on('error', () => { clearTimeout(timer); finish({ ok: false, reason: 'stream error' }) })
        })
        req.on('error', (e) => { clearTimeout(timer); finish({ ok: false, reason: String((e && e.message) || e) }) })
        req.end()
      } catch (e) {
        clearTimeout(timer)
        finish({ ok: false, reason: String((e && e.message) || e) })
      }
    })
  }

  /** 单个源的实测：先取清单拿 exe 名，再 Range 拉一小段算吞吐 */
  async function measureSource(c, trusted) {
    const yml = await netGet(c.base + '/latest.yml', { timeoutMs: 9000, maxBytes: 256 * 1024 })
    if (!yml.ok || !yml.body || !yml.body.length) return { ...c, ok: false, reason: '清单不可达' }
    let info = null
    try { info = YAML.parse(yml.body.toString('utf8')) } catch (_) { info = null }
    let manifest
    try { manifest = parseUpdateManifest(info) } catch (_) { return { ...c, ok: false, reason: '清单无效' } }
    if (!sameUpdateManifest(manifest, trusted)) return { ...c, ok: false, reason: '版本或校验值与 GitHub 不一致' }
    const exeName = manifest.name
    const probe = await netGet(c.base + '/' + encodeURIComponent(exeName), {
      timeoutMs: SPEED_TIMEOUT, maxBytes: SPEED_CHUNK, headers: { Range: `bytes=0-${SPEED_CHUNK - 1}` },
    })
    const bytes = probe.body ? probe.body.length : 0
    const secs = Math.max(0.08, (probe.elapsed || 0) / 1000)
    const bps = bytes > 0 ? bytes / secs : 0
    return {
      ...c,
      ok: probe.ok && bytes > 0,
      version: info && info.version ? String(info.version) : '',
      exeName,
      bps,
      notes: info && typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
    }
  }

  /** 更新说明：优先 GitHub API（直连通、内容最全），失败则用清单里自带的 releaseNotes */
  async function fetchNotes(fallback) {
    try {
      const r = await netGet(GH_API, { timeoutMs: 6000, headers: { 'User-Agent': 'SuperstarCheckin-Updater', Accept: 'application/vnd.github+json' } })
      if (r.ok && r.body) {
        const j = JSON.parse(r.body.toString('utf8'))
        const body = String((j && j.body) || '').trim()
        if (body) {
          const plain = updateNotesToPlainText(body)
          if (plain) return plain
        }
      }
    } catch (_) {}
    return updateNotesToPlainText(fallback || '')
  }

  /**
   * 「更新后首次启动」要展示的内容：old → now 之间每个版本的更新说明（新的在前，最多 limit 个）。
   * 规则与安卓端一致：优先用 Release 正文；正文里只有 Full Changelog 链接时，
   * 退而取「上一版 → 这一版」之间的提交标题（跳过 merge，最多 8 条）。
   * 任何一步拿不到都返回空数组——界面照常弹窗，只是没有条目，绝不挡启动。
   */
  const GH_RELEASES_API = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/releases?per_page=20`
  const GH_COMPARE_API = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/compare/`
  const GH_JSON_HEADERS = { 'User-Agent': 'SuperstarCheckin-Updater', Accept: 'application/vnd.github+json' }

  async function notesForRelease(prev, ver, body) {
    const fromBody = updateNotesToPlainText(body || '')
      .replace(/^[ \t]*(?:\*\*)?Full Changelog(?:\*\*)?:.*$/gim, '')
      .trim()
    if (fromBody.length > 12) return fromBody
    try {
      const r = await netGet(`${GH_COMPARE_API}v${prev}...v${ver}`, { timeoutMs: 8000, headers: GH_JSON_HEADERS })
      if (r.ok && r.body) {
        let j = null
        try { j = JSON.parse(r.body.toString('utf8')) } catch (_) { j = null }
        const commits = j && Array.isArray(j.commits) ? j.commits : []
        const lines = commits
          .map((c) => String((c && c.commit && c.commit.message) || '').split('\n')[0].trim())
          .filter((m) => m && !/^merge\b/i.test(m))
          .slice(-8)
        if (lines.length) return lines.map((m) => '· ' + m).join('\n')
      }
    } catch (_) { /* 拿不到就只显示版本信息 */ }
    return fromBody
  }

  async function fetchWhatsNew(fromVersion, limit = 6) {
    const r = await netGet(GH_RELEASES_API, { timeoutMs: 8000, headers: GH_JSON_HEADERS })
    if (!r.ok || !r.body) return []
    let list = null
    try { list = JSON.parse(r.body.toString('utf8')) } catch (_) { return [] }
    if (!Array.isArray(list)) return []
    const releases = list
      .filter((x) => x && !x.draft && !x.prerelease)
      .map((x) => {
        const version = String(x.tag_name || '').replace(/^v/i, '')
        return {
          version,
          url: typeof x.html_url === 'string' ? x.html_url : `https://github.com/${GH_OWNER}/${GH_REPO}/releases/tag/v${version}`,
          body: typeof x.body === 'string' ? x.body : '',
        }
      })
      .filter((x) => !!x.version && isNewerVersion(x.version, fromVersion))
      .sort((a, b) => (isNewerVersion(a.version, b.version) ? -1 : isNewerVersion(b.version, a.version) ? 1 : 0))
      .slice(0, limit)
    const out = []
    for (let i = 0; i < releases.length; i++) {
      const rel = releases[i]
      // 上一版：列表里更旧的那个；最旧的一个以用户原来的版本为基准
      const prev = i + 1 < releases.length ? releases[i + 1].version : fromVersion
      out.push({ version: rel.version, url: rel.url, notes: await notesForRelease(prev, rel.version, rel.body) })
    }
    return out
  }

  /** 离线兜底：把上次拉到的更新内容按 from/to 存一份，网络不可用时照样能弹 */
  let whatsNewFilePath = ''
  const whatsNewPath = () => {
    if (!whatsNewFilePath) whatsNewFilePath = path.join(app.getPath('userData'), 'whats-new.json')
    return whatsNewFilePath
  }
  function readWhatsNewCache(from, to) {
    try {
      if (!fs.existsSync(whatsNewPath())) return []
      const saved = JSON.parse(fs.readFileSync(whatsNewPath(), 'utf8')) || {}
      if (String(saved.from || '') !== String(from) || String(saved.to || '') !== String(to)) return []
      return Array.isArray(saved.releases) ? saved.releases : []
    } catch (_) { return [] }
  }
  function saveWhatsNewCache(from, to, releases) {
    try { fs.writeFileSync(whatsNewPath(), JSON.stringify({ from, to, releases, at: Date.now() })) } catch (_) {}
  }

  /** 上次「更新并重启」到底成没成：装之前记下目标版本，启动后比对实际版本 */
  function verifyPendingUpdate() {
    try {
      if (!fs.existsSync(statePath())) return
      const saved = JSON.parse(fs.readFileSync(statePath(), 'utf8')) || {}
      if (!saved.pending) return
      const now = app.getVersion()
      updateState.lastResult = {
        ok: String(saved.pending.to) === String(now),
        from: saved.pending.from, to: saved.pending.to, now, at: Date.now(),
      }
      saved.pending = null
      fs.writeFileSync(statePath(), JSON.stringify(saved))
    } catch (_) {}
  }

  function markPendingInstall() {
    try {
      fs.writeFileSync(statePath(), JSON.stringify({ pending: { from: app.getVersion(), to: updateState.latest, at: Date.now() } }))
    } catch (_) {}
  }

  /** 检查官方清单，再实测可信候选源；只提示，由用户决定是否下载。 */
  let checkFlight = null
  let downloadFlight = null
  let trustedManifest = null
  async function performUpdateCheck() {
    updateState.phase = 'checking'
    updateState.message = ''
    pushUpdateState()
    // 镜像自身的清单不能证明安装包可信；必须先取得 GitHub 官方清单作为基准。
    const official = await netGet(GH_DIRECT + '/latest.yml', { timeoutMs: 9000, maxBytes: 256 * 1024 })
    if (!official.ok || !official.body || !official.body.length) {
      trustedManifest = null
      rankedSources = []
      updateState.latest = ''
      updateState.phase = 'error'
      updateState.message = '无法获取 GitHub 官方更新清单，无法安全校验更新包；请检查网络后重试。当前版本可继续使用。'
      pushUpdateState()
      return updateState
    }
    try {
      trustedManifest = parseUpdateManifest(YAML.parse(official.body.toString('utf8')))
    } catch (e) {
      // 清单拿到了但内容无效（缺版本号/校验值/安装包名非法）：不是网络问题，
      // 是该 Release 没发完整；不要当成「不可达」让用户白查网络，也不要下载。
      trustedManifest = null
      rankedSources = []
      updateState.latest = ''
      updateState.phase = 'error'
      updateState.message = '官方更新清单无效（' + String((e && e.message) || e) + '），请确认该 Release 已完整发布；当前版本可继续使用。'
      pushUpdateState()
      return updateState
    }
    if (!isNewerVersion(trustedManifest.version, app.getVersion())) {
      rankedSources = []
      updateState.phase = 'uptodate'
      updateState.latest = trustedManifest.version
      updateState.source = 'GitHub 官方清单'
      updateState.checkedAt = Date.now()
      pushUpdateState()
      return updateState
    }
    updateState.latest = trustedManifest.version
    const results = await Promise.all(CANDIDATES.map((c) => measureSource(c, trustedManifest)))
    rankedSources = results.filter((r) => r.ok).sort((a, b) => b.bps - a.bps)
    if (!rankedSources.length) {
      updateState.phase = 'error'
      updateState.message = '所有下载源都不可用：请检查网络，或在 config.yaml 配置 proxy 后重试'
      pushUpdateState()
      return updateState
    }
    const best = rankedSources[0]
    // 只记下选了哪个源，不带实测吞吐：测速数值属于后台决策细节，不该出现在界面上
    updateState.source = best.label
    updateState.checkedAt = Date.now()
    updateState.notes = await fetchNotes(best.notes)
    updateState.phase = 'available'
    updateState.current = app.getVersion()
    pushUpdateState()
    // 只提示不擅自下载：用户点「更新并重启」并确认后才开始下载
    return updateState
  }

  function runUpdateCheck() {
    if (downloadFlight || ['downloading', 'ready', 'installing'].includes(updateState.phase)) return Promise.resolve(updateState)
    if (checkFlight) return checkFlight
    checkFlight = performUpdateCheck().finally(() => { checkFlight = null })
    return checkFlight
  }

  /** 下载：用最快的源，失败自动降级下一名 */
  async function performUpdateDownload() {
    if (checkFlight) await checkFlight
    if (!rankedSources.length) await performUpdateCheck()
    if (updateState.phase === 'downloading' || updateState.phase === 'ready') return false
    if (!updateState.latest || !isNewerVersion(updateState.latest, app.getVersion())) return false
    let lastErr = ''
    for (let i = 0; i < rankedSources.length; i++) {
      const c = rankedSources[i]
      updateState.phase = 'downloading'
      updateState.source = c.label
      updateState.pct = 0
      updateState.transferred = 0
      updateState.total = 0
      updateState.speedBps = 0
      updateState.message = i === 0 ? '' : `已切换到备用下载源：${c.label}`
      pushUpdateState()
      try {
        autoUpdater.setFeedURL(c.provider === 'github'
          ? { provider: 'github', owner: GH_OWNER, repo: GH_REPO }
          : { provider: 'generic', url: c.base })
        // 换过 feed 后必须让库自己再查一次：downloadUpdate() 用的是 checkForUpdates() 缓存的
        // updateInfoAndProvider（provider 按当次 feed 绑定），少了这一步它直接抛
        // "Please check update first"。实测 v3.8.0~v3.11.0 这 8 个已发布版本的软件内更新
        // 全部失败在这一句上（f2aeee7 把 checkForUpdates 删掉换来自研多源测速后就没补回来）。
        const chk = await autoUpdater.checkForUpdates()
        if (!chk || !chk.isUpdateAvailable) {
          lastErr = `下载源「${c.label}」上暂时没有该更新包，请重试或到下载页手动下载`
          if (i < rankedSources.length - 1) continue
          break
        }
        if (!sameUpdateManifest(parseUpdateManifest(chk.updateInfo), trustedManifest)) {
          throw new Error('下载源更新清单与 GitHub 官方清单不一致')
        }
        // downloadUpdate() 返回下载好的文件绝对路径数组（NSIS 安装包）。
        // 拿到它才能在「安装」这一步把安装向导交回给用户，而不是自己静默装完。
        const files = await autoUpdater.downloadUpdate()
        const first = Array.isArray(files) && files.length ? String(files[0]) : ''
        if (!first || !fs.existsSync(first)) throw new Error('更新安装包未找到')
        if (await sha512File(first) !== trustedManifest.sha512) throw new Error('安装包 SHA512 校验失败')
        updateState.installerPath = first
        updateState.phase = 'ready'
        updateState.pct = 100
        updateState.message = ''
        pushUpdateState()
        return true
      } catch (e) {
        lastErr = friendlyUpdateError(e)
        if (i < rankedSources.length - 1) continue   // 换下一个源再试
      }
    }
    updateState.phase = 'error'
    // 下载失败必须清掉旧的安装包路径：它属于上一个版本（或根本不存在），
    // 留着会让界面在失败后仍显示「更新已就绪」/允许安装一个过期包。
    // 旧版本本身不受影响：进程不退出、不卸载，照常继续使用。
    updateState.installerPath = ''
    updateState.message = lastErr || '下载失败，请稍后重试'
    pushUpdateState()
    return false
  }

  function startUpdateDownload() {
    if (downloadFlight) return downloadFlight
    downloadFlight = performUpdateDownload().finally(() => { downloadFlight = null })
    return downloadFlight
  }

  /**
   * 「安装」这一步：把安装向导交回给用户。
   *
   * 以前是 quitAndInstall(true, true) 静默装完自动重开 —— 用户全程看不到安装界面，
   * 也不知道装到哪一步。现在改成 detach 拉起下载好的 NSIS 安装包（本软件
   * nsis.oneClick=false，拉起来就是有「下一步」的向导），再退出本进程。
   * 顺序必须「先拉起、后退」：反过来的话进程一退出，spawn 的安装器会被一起收掉；
   * 退出前留 400ms 是让安装器先把窗口建起来，避开 NSIS 检测旧进程占用的那一下。
   * 启动失败时保留当前程序并提示重试，不回退到静默安装。
   */
  async function launchInstallerAndQuit() {
    const file = updateState.installerPath
    if (updateState.phase !== 'ready' || !file || !fs.existsSync(file) || !trustedManifest) {
      if (updateState.phase === 'ready') { updateState.phase = 'error'; updateState.installerPath = ''; updateState.message = '更新包已丢失，请重新下载。'; pushUpdateState() }
      return { ok: false, message: '更新包尚未准备好，请重新下载后再安装。' }
    }
    updateState.phase = 'installing'
    pushUpdateState()
    try {
      if (await sha512File(file) !== trustedManifest.sha512) throw new Error('安装包 SHA512 校验失败')
      await spawnInstaller(file)
      markPendingInstall()
      quitting = true
      setTimeout(() => { try { app.quit() } catch (_) {} }, 400)
      return { ok: true }
    } catch (e) {
      // 已变更或丢失的安装包应重新下载；启动失败则保留已验证文件供重试。
      const invalidPackage = /SHA512|ENOENT|不存在/i.test(String(e && e.message || e))
      updateState.phase = invalidPackage ? 'error' : 'ready'
      if (invalidPackage) updateState.installerPath = ''
      updateState.message = '无法启动安装程序：' + friendlyUpdateError(e)
      pushUpdateState()
      return { ok: false, message: updateState.message }
    }
  }

  autoUpdater.on('download-progress', (p) => {
    updateState.phase = 'downloading'
    updateState.pct = Math.round(p.percent || 0)
    updateState.transferred = p.transferred || 0
    updateState.total = p.total || 0
    updateState.speedBps = p.bytesPerSecond || 0
    pushUpdateState()
  })
  autoUpdater.on('error', (e) => {
    // 下载中网络中断时 electron-updater 只发 error 事件，downloadUpdate()
    // 未必立即 reject：此前这里只改文案不改 phase，界面会永远停在「下载中」，
    // 用户既看不到失败，也找不到重试入口。现在直接置为 error，失败可重试，
    // 旧版本继续可用（不退出、不卸载、不清配置）。
    if (updateState.phase === 'downloading') {
      updateState.phase = 'error'
      updateState.installerPath = ''
      updateState.message = friendlyUpdateError(e)
      pushUpdateState()
    }
  })

  ipcMain.handle('update-state', () => ({ ...updateState, ranked: rankedSources.map((r) => r.label) }))
  ipcMain.handle('update-check', async () => {
    const s = await runUpdateCheck()
    return { ok: s.phase !== 'error', phase: s.phase, hasUpdate: isNewerVersion(s.latest, app.getVersion()), current: app.getVersion(), latest: s.latest, body: s.notes, source: s.source, message: s.message }
  })
  ipcMain.handle('update-download', async () => {
    const ok = await startUpdateDownload()
    return { ok, message: updateState.message, source: updateState.source }
  })
  ipcMain.handle('update-install', async () => {
    // 用户视角：下载完成后软件关掉、弹出安装向导，自己点「下一步」装完自动重开。
    // 与 quitAndInstall 的差别就在这里 —— 后者全程无界面。
    return await launchInstallerAndQuit()
  })
  // 「更新后首次启动」：界面拿到 justUpdated 后调一次，列出 old → now 之间各版本改了什么。
  // 只给一次：给出内容就把标记清掉，窗口重载/多开都不会再弹同一个版本。
  // 网络不可用时退回本地缓存（readWhatsNewCache），缓存也没有就返回空列表，界面照样弹窗。
  ipcMain.handle('update-whats-new', async () => {
    const from = updateState.previousVersion || ''
    const to = app.getVersion()
    if (!from || !updateState.justUpdated) return { ok: false, from: '', to, releases: [] }
    updateState.justUpdated = false
    updateState.previousVersion = ''
    pushUpdateState()
    let releases = []
    try { releases = await fetchWhatsNew(from, 6) } catch (_) { releases = [] }
    if (releases.length) {
      saveWhatsNewCache(from, to, releases)
      return { ok: true, from, to, releases }
    }
    const cached = readWhatsNewCache(from, to)
    return { ok: cached.length > 0, from, to, releases: cached }
  })

  // 启动签到服务（构建产物，与窗口同进程）
  try {
    // 安装版的数据此前落在程序目录（cwd=安装目录）：config.yaml/data/ 与程序文件混在一起，
    // 卸载时 NSIS 只删已知文件，运行期生成的用户数据就成了残留。
    // 打包态把工作目录切到 userData，旧数据一次性搬过去；rename 失败（占用/跨卷）就留在原地继续用，绝不挡启动。
    if (app.isPackaged) {
      try {
        const userData = app.getPath('userData')
        fs.mkdirSync(userData, { recursive: true })
        for (const name of ['config.yaml', 'data']) {
          const src = path.join(process.cwd(), name)
          const dst = path.join(userData, name)
          if (fs.existsSync(src) && !fs.existsSync(dst)) fs.renameSync(src, dst)
        }
        // v3.17.8 改名「学习通自动签到」→「学习通签到助手」：productName 变了，userData 目录也跟着变
        // （%APPDATA%\学习通自动签到 → %APPDATA%\学习通签到助手）。新目录里没有配置而旧目录有，
        // 就把旧目录整体拷过来（复制而不是移动：旧目录留着当备份，删错还能找回）。
        try {
          const legacy = path.join(app.getPath('appData'), '学习通自动签到')
          if (legacy !== userData && fs.existsSync(path.join(legacy, 'config.yaml'))
            && !fs.existsSync(path.join(userData, 'config.yaml'))) {
            fs.cpSync(legacy, userData, { recursive: true, force: false, errorOnExist: false })
            console.log('已从旧数据目录迁移用户数据：', legacy, '→', userData)
          }
        } catch (e) {
          console.error('旧数据目录迁移失败（将使用空配置启动）:', e)
        }
        process.chdir(userData)
      } catch (e) {
        console.error('用户数据目录迁移失败（沿用旧目录）:', e)
      }
    }
    require(path.join(__dirname, '..', 'build', 'index.js'))
  } catch (err) {
    console.error('签到服务启动失败:', err)
  }
  startClipboardWatcher()
  registerSignHotkey()
  createTray()
  waitForService(60)
  // 更新：先看上次「更新并重启」成没成，再延迟自动检查（不抢启动时的资源），之后每 6 小时一次
  verifyPendingUpdate()
  // 记下本次启动的版本：与上次不同就置 justUpdated，界面据此弹一次「这次更新改了什么」
  trackLaunchedVersion()
  setTimeout(() => { runUpdateCheck().catch(() => {}) }, 12000)
  updateCheckTimer = setInterval(() => { runUpdateCheck().catch(() => {}) }, CHECK_INTERVAL)
  app.on('activate', () => openWindow())
})

// 单实例：已有实例运行时激活已有窗口
app.on('second-instance', () => openWindow())

app.on('window-all-closed', (e) => {
  // 托盘常驻，不退出
})

app.on('before-quit', () => {
  quitting = true
  // 定时器不 clear 的话，退出路径上仍可能触发一次网络请求/托盘重建
  for (const t of [clipboardWatcher, trayStatsTimer, updateCheckTimer]) {
    if (t) clearInterval(t)
  }
  clipboardWatcher = trayStatsTimer = updateCheckTimer = null
  // 必须注销全局热键，否则退出后热键仍被占用（表现为"按键没反应且别的软件也抢不到"）
  try { require('electron').globalShortcut.unregisterAll() } catch { /* 忽略 */ }
})
