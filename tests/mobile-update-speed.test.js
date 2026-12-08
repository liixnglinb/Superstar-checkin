/**
 * 移动端更新：GitHub 直连 vs 镜像测速选最快 + 启动弹窗让用户选是否更新。
 *
 * update.ts 是 TS，不能直接 require；这里按仓库既有做法（v3171-followup.test.js）
 * 断言源码里的关键实现点，避免以后有人把测速或最快线路选择删掉。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const updateSrc = fs.readFileSync(path.join(repoRoot, 'mobile', 'src', 'update.ts'), 'utf8')
const appSrc = fs.readFileSync(path.join(repoRoot, 'mobile', 'src', 'app.ts'), 'utf8')

test('更新：候选线路 = GitHub 直连 + 国内镜像', () => {
  assert.ok(updateSrc.includes('GitHub 直连'), '缺少 GitHub 直连线路')
  assert.ok(updateSrc.includes('gh-proxy.com'), '缺少 gh-proxy 镜像')
  assert.ok(updateSrc.includes('ghfast.top'), '缺少 ghfast 镜像')
  assert.ok(updateSrc.includes('export function buildSources'), '缺少 buildSources')
})

test('更新：按实测吞吐选最快，且真实吞吐优先于「仅首包」的弱信号', () => {
  assert.ok(updateSrc.includes('export function pickFastest'), '缺少 pickFastest')
  assert.ok(updateSrc.includes('export async function rankSources'), '缺少 rankSources')
  assert.ok(updateSrc.includes('export async function probeSource'), '缺少 probeSource')
  assert.ok(updateSrc.includes('export function formatSpeed'), '缺少 formatSpeed')
  // 测速必须真的按字节/时间算吞吐
  assert.ok(/bytes\s*\/\s*secs/.test(updateSrc), '没有按「字节 / 秒」计算吞吐')
  // WebView 跨域会挡住读响应体：必须走原生 HTTP 或降级成首包时间
  assert.ok(updateSrc.includes('CapacitorHttp'), '没有用原生 HTTP 绕过跨域测速')
  assert.ok(updateSrc.includes("mode: 'no-cors'"), '没有跨域降级（仅首包时间）')
  assert.ok(updateSrc.includes('weak'), '没有标记弱信号')
})

test('更新：启动自动检查 + 弹窗让用户选是否更新 + 用最快线路下载', () => {
  assert.ok(appSrc.includes('rankSources('), '检查更新没有实测线路速度')
  assert.ok(appSrc.includes('pickFastest('), '没有选最快线路')
  assert.ok(appSrc.includes('立即更新'), '弹窗没有「立即更新」')
  assert.ok(appSrc.includes('data-modal-cancel'), '弹窗没有「取消」（用户必须能选择不更新）')
  assert.ok(appSrc.includes('openExternal(target)'), '确认后没有走测速选出的线路')
  // 启动时静默查一次（开关关闭则不查）
  assert.ok(appSrc.includes('readAutoUpdate()'), '启动没有按自动检查开关决定是否检查')
})

test('更新：优先应用内下载 + 拉起系统安装器，失败才回落浏览器', () => {
  assert.ok(appSrc.includes('hasInAppUpdater()'), '没有判断原生更新插件是否可用')
  assert.ok(appSrc.includes('runInAppUpdate('), '确认更新没有走应用内下载')
  assert.ok(appSrc.includes('startInAppDownload('), '没有启动应用内下载')
  assert.ok(appSrc.includes('getDownloadProgress('), '没有轮询下载进度')
  assert.ok(appSrc.includes('installDownloaded('), '没有拉起系统安装器')
  assert.ok(appSrc.includes('openInstallPermissionSettings('), '没有引导「安装未知应用」授权')
  // 插件不可用或下载失败时必须还能用浏览器兜底
  assert.ok(appSrc.includes('openExternal(url)'), '应用内下载失败后没有回落浏览器')
  // update.ts 侧的能力探测与文件名解析
  assert.ok(updateSrc.includes('export function hasInAppUpdater'), '缺少 hasInAppUpdater')
  assert.ok(updateSrc.includes('export async function startInAppDownload'), '缺少 startInAppDownload')
  assert.ok(updateSrc.includes('export async function installDownloaded'), '缺少 installDownloaded')
  assert.ok(updateSrc.includes('export function fileNameFromUrl'), '缺少 fileNameFromUrl')
})

test('更新：原生插件已注册且声明了安装权限', () => {
  const plugin = fs.readFileSync(
    path.join(repoRoot, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'liixnglinb', 'chaoxingcheckin', 'AppUpdaterPlugin.java'),
    'utf8',
  )
  const main = fs.readFileSync(
    path.join(repoRoot, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'liixnglinb', 'chaoxingcheckin', 'MainActivity.java'),
    'utf8',
  )
  const manifest = fs.readFileSync(
    path.join(repoRoot, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
    'utf8',
  )
  assert.ok(plugin.includes('@CapacitorPlugin(name = "AppUpdater")'), '插件名不是 AppUpdater')
  assert.ok(plugin.includes('DownloadManager'), '没有用系统下载器')
  assert.ok(plugin.includes('ACTION_VIEW'), '没有拉起系统安装器')
  assert.ok(plugin.includes('canRequestPackageInstalls'), '没有检查「安装未知应用」权限')
  assert.ok(main.includes('registerPlugin(AppUpdaterPlugin.class)'), 'MainActivity 没有注册插件')
  assert.ok(manifest.includes('REQUEST_INSTALL_PACKAGES'), '清单没有声明安装权限')
})
