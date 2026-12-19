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
// 更新说明的解析规则与桌面端共用（2026-12-11 起从 update.ts 挪到 src/utils/release-notes.ts）
const notesSrc = fs.readFileSync(path.join(repoRoot, 'src', 'utils', 'release-notes.ts'), 'utf8')

test('更新：候选线路 = GitHub 直连 + 国内镜像', () => {
  assert.ok(updateSrc.includes('GitHub 直连'), '缺少 GitHub 直连线路')
  assert.ok(updateSrc.includes('gh-proxy.com'), '缺少 gh-proxy 镜像')
  // 2026-12-15：ghfast.top 被手机浏览器标成危险网站，不能再当候选线路（只看线路表，注释里提到不算）
  const mirrors = (updateSrc.match(/const MIRRORS[\s\S]*?\n\]/) || [''])[0]
  assert.ok(mirrors.includes('gh-proxy.com'), '找不到候选线路表')
  assert.ok(!mirrors.includes('ghfast.top'), '候选线路里还在用 ghfast.top（手机会提示危险网站）')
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

test('更新：测速期间按钮禁用并显示「正在测速」，测速完才可点', () => {
  assert.ok(appSrc.includes('confirmDisabled'), '弹窗没有禁用态字段')
  assert.ok(appSrc.includes("confirmLabel: asset ? '正在测速'"), '测速期间按钮没显示「正在测速」')
  assert.ok(appSrc.includes('confirmDisabled: !!asset'), '测速期间按钮没有禁用')
  assert.ok(appSrc.includes("dlg.confirmLabel = '立即更新'"), '测速完按钮没恢复成「立即更新」')
  assert.ok(appSrc.includes('dlg.confirmDisabled = false'), '测速完按钮没有恢复可点')
  // 只改按钮文案 / 禁用态也必须触发重绘（弹窗判重键要带上它们）
  assert.ok(appSrc.includes('${m.confirmDisabled ? 1 : 0}'), '弹窗判重键没带上按钮文案与禁用态')
  assert.ok(appSrc.includes('data-modal-confirm${modalState.confirmDisabled'), '确认按钮没渲染 disabled 属性')
})

test('更新：测速完显示最新 / 当前版本 + 按条列出的更新内容（不显示测速数值）', () => {
  assert.ok(appSrc.includes('最新正式版'), '没有最新正式版信息')
  assert.ok(appSrc.includes('当前版本'), '没有当前版本信息')
  assert.ok(appSrc.includes('本次更新'), '没有更新内容区块')
  assert.ok(appSrc.includes('noteListHtml('), '更新内容没有按条列出')
  assert.ok(appSrc.includes('fetchReleaseNotesSince('), '没有拉取各版本的更新内容')
  assert.ok(updateSrc.includes('export async function fetchUpdateNotes'), '缺少 fetchUpdateNotes')
  assert.ok(updateSrc.includes('export function releaseNotesToText'), '缺少 releaseNotesToText')
  assert.ok(notesSrc.includes('export function parseNoteItems'), '缺少 parseNoteItems（应在 src/utils/release-notes.ts，桌面端与安卓端共用）')
  assert.ok(updateSrc.includes("from '../../src/utils/release-notes'"), 'update.ts 没有引用共用的更新说明解析模块')
  // Release 说明里只有 Changelog 链接时要退到提交标题
  assert.ok(updateSrc.includes('/compare/v'), '没有用 compare 接口取提交标题')
  // 2026-12-11：测速数值不再给用户看（走哪条线路后台自己定，写出来只是噪音）
  assert.ok(!appSrc.includes('formatSpeed('), '弹窗里还在显示测速数值')
})

test('位置签到：没有预设位置先提醒选位置、保存后重放；有位置则 10~30 秒内随机签', () => {
  const engineSrc = fs.readFileSync(path.join(repoRoot, 'mobile', 'src', 'engine.ts'), 'utf8')
  assert.ok(engineSrc.includes('queueNeedLocation('), '没有「等用户选位置」队列')
  assert.ok(engineSrc.includes('请选择签到位置'), '没有提醒用户去选位置')
  assert.ok(engineSrc.includes('export async function retryPendingLocationSignins'), '没有重放接口')
  assert.ok(
    /10_000\s*\+\s*Math\.floor\(Math\.random\(\)\s*\*\s*20_000\)/.test(engineSrc),
    '没有「第 10 秒 ~ 第 30 秒」随机延迟（2026-12-16 用户定：10~30 秒）',
  )
  assert.ok(engineSrc.includes('getCourseLocation(courseId)'), '没有检查课程预设位置')
  // 常用位置不得当「有位置」：否则加一条常用位置，所有课都会自动签
  assert.ok(
    !engineSrc.includes('getCommonLocations().length > 0'),
    '常用位置不能作为自动签的可用位置',
  )
  // 保存位置（课程预设 / 常用位置）后必须重放待签到
  assert.ok(appSrc.includes('retryPendingLocationSignins()'), '保存位置后没有重放待签到')
  // 引擎层：没设位置时不能降级成普通签到把活动签掉
  const core = fs.readFileSync(path.join(repoRoot, 'src', 'core', 'checkin-engine.ts'), 'utf8')
  assert.ok(core.includes('还没设预设位置'), '没有位置时的提示丢了')
  assert.ok(!core.includes('降级为普通签到'), '又变回「降级为普通签到」了')
})

test('更新：跨版本直接装最新版，并提示跳过的版本', () => {
  assert.ok(updateSrc.includes('/releases/latest'), '不是读最新版（会变成逐版本递进）')
  assert.ok(updateSrc.includes('export async function fetchReleaseNotesSince'), '缺少 fetchReleaseNotesSince')
  assert.ok(appSrc.includes('fetchReleaseNotesSince('), '弹窗没有查各版本的更新内容')
  assert.ok(appSrc.includes('将跳过中间版本'), '没有提示跳过的版本')
})

test('更新后首次进入：列出「上一版 → 这一版」之间每个版本改了什么', () => {
  assert.ok(appSrc.includes('showWhatsNew('), '没有更新后说明弹窗')
  assert.ok(appSrc.includes("'voyra-last-version'"), '没有记录上次启动的版本号')
  assert.ok(appSrc.includes('已更新到 v'), '弹窗标题不是「已更新到 v…」')
  assert.ok(appSrc.includes('以来的更新'), '没有「自 v… 以来的更新」')
  assert.ok(appSrc.includes('查看完整更新内容'), '没有「查看完整更新内容」按钮')
  assert.ok(appSrc.includes('data-rel-url'), '版本块没有「详情」跳转')
  // 隔代更新要把中间版本也列出来（内容按版本缓存，更新弹窗里拉过一次就够）
  assert.ok(updateSrc.includes('voyra-release-notes'), '更新内容没有按版本缓存')
  assert.ok(updateSrc.includes('export function readNotesCache'), '缺少 readNotesCache')
})

test('关于页：官方网站 / 更新日志 / 感谢与支持横幅', () => {
  assert.ok(appSrc.includes('data-about-site'), '关于页没有「官方网站」')
  assert.ok(appSrc.includes('data-about-log'), '关于页没有「更新日志」')
  assert.ok(appSrc.includes('data-star-banner'), '关于页没有感谢与支持横幅')
  assert.ok(appSrc.includes('lxlrwxs.top/checkin'), '官方网站地址不对')
  assert.ok(appSrc.includes('showEntryStarBanner('), '进入软件时没有弹感谢横幅')
  assert.ok(appSrc.includes("'voyra-star-dismissed'"), '感谢横幅没有记住「不再弹」')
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
