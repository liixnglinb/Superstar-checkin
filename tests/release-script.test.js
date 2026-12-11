/**
 * 一键发版脚本的纯函数测试（2026-12-11，v3.21.8）。
 *
 * 只测不碰 git / gh 的部分：版本号校验、文本替换、README 小节、versionCode 递增、Release 说明。
 * 真正的「提交 / 推送 / 等 CI / 核对 SHA-256」在每次发版时实跑。
 */
'use strict'

const assert = require('node:assert')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const load = () => import(pathToFileURL(path.join(repoRoot, 'scripts', 'release.mjs')).href)

test('版本号校验：只认 x.y.z', async () => {
  const { assertVersion } = await load()
  assert.equal(assertVersion('3.21.8'), '3.21.8')
  for (const bad of ['', '3.21', 'v3.21.8', '3.21.8-beta', 'abc']) {
    assert.throws(() => assertVersion(bad), /版本号必须是 x\.y\.z/)
  }
})

test('bumpText：全部替换', async () => {
  const { bumpText } = await load()
  assert.equal(bumpText('v3.21.7 / SuperstarCheckin-3.21.7-stable-android.apk / 3.21.7', '3.21.7', '3.21.8'), 'v3.21.8 / SuperstarCheckin-3.21.8-stable-android.apk / 3.21.8')
  assert.equal(bumpText('没有旧版本', '3.21.7', '3.21.8'), '没有旧版本')
})

test('renderReadmeSection：标题 + 发布页链接 + 条目', async () => {
  const { renderReadmeSection } = await load()
  const out = renderReadmeSection('3.21.8', '2026-12-11', '修复重复绑定', ['- fix: 开关不再点一下弹回', '- feat: 固定名安卓包'])
  assert.ok(out.startsWith('### v3.21.8（2026-12-11，修复重复绑定）\n'))
  assert.ok(out.includes('发布页：[v3.21.8](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.21.8)'))
  assert.ok(out.includes('- fix: 开关不再点一下弹回\n- feat: 固定名安卓包\n'))
})

test('nextVersionCode：+1 且保留其它字段', async () => {
  const { nextVersionCode } = await load()
  const out = nextVersionCode('{"_comment":"说明","versionCode":43}')
  const data = JSON.parse(out)
  assert.equal(data.versionCode, 44)
  assert.equal(data._comment, '说明')
  assert.ok(out.endsWith('\n'))
})

test('renderReleaseNotes：没有 Full Changelog 就补上，有了就不重复', async () => {
  const { renderReleaseNotes } = await load()
  const added = renderReleaseNotes('3.21.8', '3.21.7', '- fix: 开关不再点一下弹回')
  assert.ok(added.includes('**Full Changelog**: https://github.com/liixnglinb/Superstar-checkin/compare/v3.21.7...v3.21.8'))
  const kept = renderReleaseNotes('3.21.8', '3.21.7', '- fix: x\n\n**Full Changelog**: https://example.com')
  assert.equal((kept.match(/Full Changelog/g) || []).length, 1)
})

test('updateReadme：只改顶部下载表，历史小节原样保留，新小节插在上一版前面', async () => {
  const { updateReadme, renderReadmeSection } = await load()
  const readme = [
    '| 安卓 | SuperstarCheckin-3.21.7-stable-android.apk | [v3.21.7](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.21.7) |',
    '',
    '### v3.21.7（2026-12-11，底栏排序）',
    '',
    '当前最新正式版，发布页：[v3.21.7](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.21.7)。',
    '',
    '### v3.21.6（2026-12-11，顶栏）',
    '',
    '发布页：[v3.21.6](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.21.6)。',
    '',
  ].join('\n')
  const section = renderReadmeSection('3.21.8', '2026-12-11', '修复重复绑定', ['- fix: 开关不再点一下弹回'])
  const out = updateReadme(readme, '3.21.7', '3.21.8', section)
  // 顶部下载表换成了新版本
  assert.ok(out.startsWith('| 安卓 | SuperstarCheckin-3.21.8-stable-android.apk | [v3.21.8]'))
  // 历史小节里的 3.21.7 / 3.21.6 一个都没被改
  assert.ok(out.includes('### v3.21.7（2026-12-11，底栏排序）'))
  assert.ok(out.includes('发布页：[v3.21.7](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.21.7)。'))
  assert.ok(out.includes('### v3.21.6（2026-12-11，顶栏）'))
  // 新小节在 v3.21.7 前面
  assert.ok(out.indexOf('### v3.21.8（') < out.indexOf('### v3.21.7（'))
  // 重复执行不插两遍
  assert.equal(updateReadme(out, '3.21.7', '3.21.8', section).match(/### v3\.21\.8（/g).length, 1)
})

test('parseArgs：版本号、说明文件、开关', async () => {
  const { parseArgs } = await load()
  assert.deepEqual(parseArgs(['3.21.8', '--notes', 'n.md', '--publish', '--yes', '--gh-user', 'liixnglinb']), {
    version: '3.21.8',
    notes: 'n.md',
    publish: true,
    yes: true,
    ghUser: 'liixnglinb',
  })
  assert.deepEqual(parseArgs([]), { version: '', notes: '', publish: false, yes: false, ghUser: '' })
})
