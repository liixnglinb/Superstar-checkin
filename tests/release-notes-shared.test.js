/**
 * 更新说明解析（2026-12-12 桌面端下线后只剩安卓端这一份）。
 *
 * 安卓端 mobile/src/update.ts 直接 import src/utils/release-notes.ts 的 parseNoteItems，
 * 软件里「本次更新」显示的就是它解析出来的条目。
 *
 * 依赖编译产物 build/（先 npm run build；CI 的顺序就是 build → test）。
 */
'use strict'

const assert = require('node:assert')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const shared = require(path.join(repoRoot, 'build', 'utils', 'release-notes'))

const SAMPLES = [
  '',
  undefined,
  '- feat: 底栏长按拖动排序——图标会被「拿起来」变成玻璃胶囊\n- fix: 更新弹窗不再超出屏幕\n- perf: 震动更克制\n\n**Full Changelog**: https://github.com/liixnglinb/Superstar-checkin/compare/v3.21.6...v3.21.7',
  '· chore(release): v3.21.2\nv3.21.2\n* fix(mobile): 头像显示\n* refactor: 样式拆分\n* docs: 说明',
  '新增：主题色贯通\n修复 白字糊掉\n优化 滚动降级\n支持 键盘排序\n修正 一个小问题\n提速 启动',
  'Full Changelog: https://example.com\n   \n- 没有任何前缀的一行',
  'feat(mobile+desktop)：中文冒号也要认\nFIX: 大写前缀\nPerf: 混合大小写',
]

test('共用模块本身：标签、版本号过滤、Full Changelog 过滤符合预期', () => {
  const items = shared.parseNoteItems(SAMPLES[2])
  assert.deepEqual(
    items.map((i) => i.tag),
    ['新增', '修复', '优化'],
  )
  assert.equal(items[0].text, '底栏长按拖动排序——图标会被「拿起来」变成玻璃胶囊')
  // 只剩版本号的发版提交与 Full Changelog 行都不该出现
  assert.deepEqual(
    shared.parseNoteItems(SAMPLES[3]).map((i) => i.text),
    ['头像显示', '样式拆分', '说明'],
  )
  assert.deepEqual(shared.parseNoteItems('v3.21.2'), [])
  assert.deepEqual(shared.parseNoteItems('**Full Changelog**: https://example.com'), [])
  // 中文前缀只打标签，不剥文字
  assert.deepEqual(shared.parseNoteItems('新增：主题色贯通'), [{ tag: '新增', text: '新增：主题色贯通' }])
})
