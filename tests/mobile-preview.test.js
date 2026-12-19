/**
 * 安卓预览版（自带 Chromium 内核）回归测试（2026-12-12）。
 *
 * 预览版与正式版共用同一份前端代码，只靠打包时注入的 window.__VOYRA_PREVIEW__ 分流。
 * 最容易回归的是更新：预览版一旦走回「查正式版 latest」，点更新就会下到正式版的包
 * （包名不同，装不上），所以这里把「预览通道只认预发布里的预览包」钉住。
 *
 * 全部不联网：直接读源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const readSource = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf8').replace(/\r\n/g, '\n')

test('update.ts：预览通道只认预发布里的预览包，不碰正式版', () => {
  const src = readSource('mobile/src/update.ts')
  const start = src.indexOf('export async function checkPreviewUpdate')
  assert.ok(start > 0, '有 checkPreviewUpdate')
  const fn = src.slice(start, src.indexOf('// —— 下载线路实测'))
  assert.ok(fn.includes('releases?per_page='), '查的是 Release 列表')
  assert.ok(!fn.includes('LATEST_API'), '不查正式版 latest')
  assert.ok(fn.includes('if (!r?.prerelease) continue'), '只认预发布')
  assert.ok(fn.includes('-openwebview.apk'), '只认预览包')
  assert.ok(fn.includes('compareVersion(best.base, cur[1])'), '按基线版本比较新旧')
})

test('app.ts：预览版走预览通道，界面显示预览版本号', () => {
  const src = readSource('mobile/src/app.ts')
  assert.ok(
    src.includes('const r = previewTag ? await checkPreviewUpdate(previewTag) : await checkForUpdate()'),
    '按预览标记分流更新通道',
  )
  assert.ok(src.includes('function displayVersion()'), '版本号有统一出口')
  assert.ok(src.includes('return p ? p.replace(/^v/, \'\') : buildMeta?.version || APP_VERSION'), '预览版显示自己的版本号')
  assert.ok(src.includes('const PREVIEW_APK_URL'), '分享面板有预览版地址')
})

test('theme-init.js：预览版默认关磨砂', () => {
  const src = readSource('mobile/src/theme-init.js')
  assert.ok(src.includes("window.__VOYRA_PREVIEW__ ? 'none' : 'standard'"), '没选过玻璃时预览版默认「无」')
})
