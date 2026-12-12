/**
 * iOS 适配回归测试（2026-12-12）。
 *
 * 全部不联网、不碰真实账号：行为类用「把函数抠出来 + mock Capacitor」，
 * 其余直接读源码 / 配置文件断言（与 tests/mobile-theme-native.test.js、
 * tests/mobile-redesign.test.js 同一做法）。
 *
 * iOS 的外壳能力与安卓不同：安卓有 SystemBars / KeepAlive / AppUpdater / SystemAccent
 * 四个自定义插件，iOS 只有系统 WebView（WebKit + JavaScriptCore）与官方插件，
 * 所以每个「按平台分支」的地方都要在这里钉住，避免回归成安卓的行为。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileSrc = (...p) => path.join(repoRoot, 'mobile', 'src', ...p)
const iosFile = (...p) => path.join(repoRoot, 'mobile', 'ios', ...p)
const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

/** 按大括号配平抠出一个函数声明（函数体里的正则与字符串都不含花括号） */
function extractFunction(src, name) {
  const start = src.indexOf(`export function ${name}(`)
  assert.ok(start >= 0, `找不到 ${name}`)
  let depth = 0
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error(`${name} 的花括号没有配平`)
}

/** 把 TS 函数声明变成可直接 eval 的 JS（去掉 export 与返回类型标注） */
function toJs(fnSrc) {
  return fnSrc.replace(/^export /, '').replace(/\)\s*:\s*[\w<>\[\]| ]+\s*\{/, ') {')
}

// ===================== 平台判断 =====================

test('mobile/src/platform.ts：只在原生平台返回 ios / android，其余一律 web', () => {
  const source = readSource(mobileSrc('platform.ts'))
  const js = ['platform', 'isIOS', 'isAndroid'].map((n) => toJs(extractFunction(source, n))).join('\n')
  const load = (getPlatform) =>
    new Function('Capacitor', `${js}\nreturn { platform, isIOS, isAndroid }`)({ getPlatform })

  const ios = load(() => 'ios')
  assert.equal(ios.platform(), 'ios')
  assert.equal(ios.isIOS(), true)
  assert.equal(ios.isAndroid(), false)

  const android = load(() => 'android')
  assert.equal(android.platform(), 'android')
  assert.equal(android.isIOS(), false)
  assert.equal(android.isAndroid(), true)

  const web = load(() => 'web')
  assert.equal(web.platform(), 'web')
  assert.equal(web.isIOS(), false)

  // 插件异常（浏览器预览 / 旧包）不能抛：按 web 处理
  const broken = load(() => {
    throw new Error('no capacitor')
  })
  assert.equal(broken.platform(), 'web')
  assert.equal(broken.isIOS(), false)
})

test('mobile/src/shims/os.ts：platform() 给真实平台，浏览器预览仍按 android 兜底', () => {
  const source = readSource(mobileSrc('shims', 'os.ts'))
  assert.ok(source.includes("import { platform as appPlatform } from '../platform'"), '应复用 platform.ts')
  assert.ok(source.includes("appPlatform() === 'ios' ? 'ios' : 'android'"), 'iOS 给 ios，其余保持旧的 android')
})

// ===================== 状态栏 / 安全区 =====================

test('mobile/src/system-bars.ts：iOS 走 StatusBar 插件设风格，不写 --safe-top / --safe-bottom', () => {
  const source = readSource(mobileSrc('system-bars.ts'))
  assert.ok(source.includes("import { isIOS } from './platform'"))
  const at = source.indexOf('if (isIOS()) {')
  assert.ok(at >= 0, '应有 iOS 分支')
  const branch = source.slice(at, source.indexOf('return', at))
  assert.ok(branch.includes('Plugins?.StatusBar'), 'iOS 应改用官方 StatusBar 插件')
  assert.ok(branch.includes("theme === 'light' ? 'DARK' : 'LIGHT'"), '浅色主题配深色内容，深色主题配浅色内容')
  assert.ok(!branch.includes('--safe-top') && !branch.includes('--safe-bottom'), 'iOS 用 env(safe-area-inset-*)，不能覆盖')
  // 安卓分支保持原样
  assert.ok(source.includes('SystemBars.setStyle({ background, darkIcons'), '安卓仍走 SystemBars 插件')
})

test('mobile/src/styles/layout.css：全局禁选 / 禁长按菜单，输入框与诊断原文放开', () => {
  const css = readSource(mobileSrc('styles', 'layout.css'))
  const shellStart = css.indexOf('html, body {')
  assert.ok(shellStart >= 0, '找不到 html, body 规则')
  const shell = css.slice(shellStart, css.indexOf('}', shellStart))
  assert.ok(shell.includes('-webkit-user-select: none') && shell.includes('user-select: none'), '全局禁选词')
  assert.ok(shell.includes('-webkit-touch-callout: none'), '禁长按放大镜 / 分享菜单')
  assert.ok(shell.includes('overscroll-behavior: none'), '禁橡皮筋回弹')
  assert.ok(css.includes('touch-action: manipulation'), '禁双击缩放')
  assert.ok(/input, textarea, select, #diag-text \{[\s\S]*?user-select: text/.test(css), '输入框与诊断原文要能选中')
  assert.ok(css.includes('-webkit-text-size-adjust: 100%'), 'iOS 横屏不自动放大字号')
})

// ===================== 后台保活 → 前台常驻 =====================

test('mobile/src/keep-alive.ts：iOS 不调安卓插件，改用屏幕常亮', () => {
  const source = readSource(mobileSrc('keep-alive.ts'))
  assert.ok(source.includes("import { isIOS } from './platform'"))
  assert.ok(/startKeepAlive[\s\S]{0,160}?isIOS\(\)/.test(source), 'startKeepAlive 在 iOS 直接返回')
  assert.ok(/isIgnoringBatteryOptimizations[\s\S]{0,200}?isIOS\(\)/.test(source), 'iOS 没有电池优化开关：视为不需要')
  assert.ok(source.includes('requestScreenWakeLock'), '应提供屏幕常亮')
  assert.ok(source.includes('navigator') && source.includes('wakeLock'), '用 Screen Wake Lock API')
  assert.ok(source.includes("wl.request('screen')"), '申请 screen 类型的唤醒锁')
  assert.ok(source.includes('visibilitychange'), '回到可见时重新申请（系统会在后台收回）')
})

test('mobile/src/app.ts：iOS 引导「保持在前台」并只问一次，安卓引导保持原样', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes("import { isIOS } from './platform'"))
  assert.ok(source.includes('requestScreenWakeLock'), '应从 keep-alive 引入屏幕常亮')
  assert.ok(source.includes("const FOREGROUND_ASKED_KEY = 'voyra-ios-foreground-asked'"), 'iOS 引导只问一次')
  const ensure = source.slice(source.indexOf('function ensureKeepAlive(): void {'), source.indexOf('function ensureKeepAlive(): void {') + 900)
  assert.ok(ensure.includes('if (isIOS())'), 'ensureKeepAlive 要有 iOS 分支')
  assert.ok(ensure.includes('requestScreenWakeLock()'), 'iOS 先申请屏幕常亮')
  assert.ok(ensure.includes('askKeepAlive()'), '再弹引导')
  const ask = source.slice(source.indexOf('function askKeepAlive(): void {'), source.indexOf('function askKeepAlive(): void {') + 1400)
  assert.ok(ask.includes("title: '保持在前台运行'"), 'iOS 文案')
  assert.ok(ask.includes("title: '允许后台运行'"), '安卓文案保留')
})

// ===================== 回到前台自动重连 =====================

test('mobile/src/engine.ts：回到前台补扫班级群，IM 断了自动重连（带节流）', () => {
  const source = readSource(mobileSrc('engine.ts'))
  const at = source.indexOf('async function onAppForeground(): Promise<void> {')
  assert.ok(at >= 0, '应有 onAppForeground')
  const fn = source.slice(at, source.indexOf('\n}', at))
  assert.ok(fn.includes('scanClassGroups()'), '补扫班级群')
  assert.ok(fn.includes('listener.isConnected()'), '逐个账号判断是否断线')
  assert.ok(fn.includes('restartListeners()'), '用重新握手，不做密码重登')
  assert.ok(!fn.includes('reconnectIm()'), '回前台不要触发刷新登录态（学习通对密码登录有风控）')
  assert.ok(source.includes('RESUME_RECONNECT_COOLDOWN_MS'), '30 秒节流')
  assert.ok(source.includes("addListener('resume'"), '监听 Capacitor 的 resume 事件（iOS 更可靠）')
  assert.ok(source.includes('visibilitychange'), '同时保留 visibilitychange')
})

// ===================== 更新流程 =====================

test('mobile/src/app.ts：iOS 不下载 APK，改为去下载页取最新 IPA 自签', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes("if (r.status === 'new' && isIOS())"), '更新检查要有 iOS 分支')
  const at = source.indexOf("if (r.status === 'new' && isIOS()) {")
  const branch = source.slice(at, source.indexOf("} else if (r.status === 'new') {", at))
  assert.ok(branch.includes("confirmLabel: '前往下载页'"), '按钮是去下载页')
  assert.ok(branch.includes('openExternal(IOS_GUIDE_URL)'), '打开 iOS 安装向导')
  assert.ok(!branch.includes('startInAppDownload') && !branch.includes('rankSources'), 'iOS 不测速、不下载 APK')
  assert.ok(source.includes('需要重新签名安装'), '说明要重新签名')
  const run = source.slice(source.indexOf('async function runInAppUpdate('), source.indexOf('async function runInAppUpdate(') + 400)
  assert.ok(run.includes('if (isIOS()) return'), '应用内安装在 iOS 直接短路')
})

test('mobile/src/app.ts：关于页有 iOS 签名说明、复制源地址与安装向导入口', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes("const ALTSTORE_SOURCE_URL = 'https://lxlrwxs.top/checkin/altstore-source.json'"), '源地址常量')
  assert.ok(source.includes("const IOS_GUIDE_URL = 'https://lxlrwxs.top/checkin/ios.html'"), '向导页常量')
  assert.ok(source.includes('id="btn-about-source"') && source.includes('id="btn-about-ios-guide"'), '关于页两个入口')
  assert.ok(source.includes('签名 7 天到期'), '写明签名到期与续签方式')
  assert.ok(source.includes('navigator.clipboard.writeText(ALTSTORE_SOURCE_URL)'), '复制源地址')
})

// ===================== iOS 体验 =====================

test('mobile/src/app.ts：账号输入用数字键盘；iOS 默认关闭液态玻璃', () => {
  const source = readSource(mobileSrc('app.ts'))
  assert.ok(source.includes('id="acc-user" placeholder="学习通账号" inputmode="numeric"'), '手机号弹数字键盘')
  assert.ok(
    source.includes("return isIOS() || (window as any).__VOYRA_PREVIEW__ ? 'none' : 'standard'"),
    'iOS 与自带内核的安卓预览版默认「无」（backdrop-filter 很贵）',
  )
})

test('mobile/src/engine.ts：图片请求先试 WebView 自身 UA，失败再退到已验证的兜底 UA', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('const FALLBACK_IMAGE_UA'), '兜底 UA 提出来复用')
  assert.ok(source.includes('requestImageAsDataUrl(candidate, ua)'), '每次请求带指定 UA')
  assert.ok(source.includes('own === FALLBACK_IMAGE_UA ? [own] : [own, FALLBACK_IMAGE_UA]'), '自身 UA 失败才退兜底')
  assert.ok(source.includes('uaTag'), '诊断里记下用的是哪个 UA')
})

// ===================== 原生工程 =====================

test('mobile/ios Info.plist：显示名、权限文案、ATS 例外与 arm64', () => {
  const plist = readSource(iosFile('App', 'App', 'Info.plist'))
  assert.ok(plist.includes('<string>学习通签到助手</string>'), '显示名跟安卓一致')
  for (const key of ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSLocationWhenInUseUsageDescription']) {
    assert.ok(plist.includes(`<key>${key}</key>`), `缺 ${key}`)
  }
  assert.ok(plist.includes('<key>NSAppTransportSecurity</key>'), '要有 ATS 配置')
  assert.ok(plist.includes('<key>NSAllowsArbitraryLoads</key>\n\t\t<false/>'), '不能全放行明文')
  assert.ok(plist.includes('<key>chaoxing.com</key>') && plist.includes('<key>NSIncludesSubdomains</key>'), '只给超星域名放行（含子域）')
  assert.ok(plist.includes('<key>NSTemporaryExceptionAllowsInsecureHTTPLoads</key>'), '放行 http 头像 / 封面')
  assert.ok(plist.includes('<string>arm64</string>') && !plist.includes('<string>armv7</string>'), 'iOS 11+ 设备是 arm64')
  assert.ok(!plist.includes('<key>UIBackgroundModes</key>'), '按选定策略不加后台模式')
})

test('mobile/ios 工程与图标：版本号同步、1024 单图标', () => {
  const pbx = readSource(iosFile('App', 'App.xcodeproj', 'project.pbxproj'))
  const version = (readSource(mobileSrc('version.ts')).match(/APP_VERSION = '([^']+)'/) || [])[1]
  const code = JSON.parse(readSource(path.join(repoRoot, 'mobile', 'version.json'))).versionCode
  assert.ok(version, '读不到 APP_VERSION')
  assert.ok(pbx.includes(`MARKETING_VERSION = ${version};`), `pbxproj 的 MARKETING_VERSION 应为 ${version}`)
  assert.ok(pbx.includes(`CURRENT_PROJECT_VERSION = ${code};`), `pbxproj 的 CURRENT_PROJECT_VERSION 应为 ${code}`)
  assert.ok(pbx.includes('PRODUCT_BUNDLE_IDENTIFIER = com.liixnglinb.chaoxingcheckin;'), 'bundle id 与安卓一致')

  const icon = iosFile('App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png')
  const buf = fs.readFileSync(icon)
  assert.equal(buf.readUInt32BE(16), 1024, '图标宽 1024')
  assert.equal(buf.readUInt32BE(20), 1024, '图标高 1024')
  const contents = JSON.parse(readSource(iosFile('App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'Contents.json')))
  assert.equal(contents.images[0].size, '1024x1024')
})

// ===================== 构建工作流 =====================

test('.github/workflows/build-ios.yml：动态版本、Release 配置、产物校验并挂到 Release', () => {
  const yml = readSource(path.join(repoRoot, '.github', 'workflows', 'build-ios.yml'))
  assert.ok(yml.includes('-configuration Release'), '用 Release 配置')
  assert.ok(yml.includes('MARKETING_VERSION="$VERSION"') && yml.includes('CURRENT_PROJECT_VERSION="$CODE"'), '版本号显式传给 xcodebuild')
  assert.ok(!/SuperstarCheckin-3\.\d+\.\d+-stable-ios/.test(yml), '产物名不能写死版本号')
  assert.ok(yml.includes('SuperstarCheckin-${VERSION}-stable-ios.ipa') && yml.includes('SuperstarCheckin-stable-ios.ipa'), '带版本号 + 固定名两份')
  assert.ok(yml.includes('gh release upload "v$VERSION"'), '挂到同名 Release')
  assert.ok(yml.includes('contents: write'), '挂 Release 需要写权限')
  assert.ok(yml.includes('NSTemporaryExceptionAllowsInsecureHTTPLoads'), '校验 ATS 例外进了包')
  assert.ok(yml.includes('NSCameraUsageDescription'), '校验权限文案进了包')
  assert.ok(yml.includes('CODE_SIGNING_ALLOWED=NO'), '未签名')
  assert.ok(!yml.includes('release/v3.15.0-test'), '测试分支的 push 触发已删')
})
