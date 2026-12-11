/**
 * 更新说明解析：桌面端与安卓端必须行为一致（2026-12-11，v3.21.8）。
 *
 * 两端共用 src/utils/release-notes.ts 的 parseNoteItems：
 *   · 安卓端（mobile/src/update.ts）直接 import；
 *   · 桌面端（src/server/console-ui.ts）把函数源码嵌进页面脚本。
 * 以前两边各写一份，桌面端那份在模板字符串里被吞过一次反斜杠（版本号过滤正则失效）。
 * 这里把桌面端页面里真正跑的那份函数抠出来执行，和共用模块逐条比对 —— 任何一边跑偏都会红。
 *
 * 依赖编译产物 build/（先 npm run build；CI 的顺序就是 build → test）。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const built = path.join(repoRoot, 'build', 'server', 'console-ui.js')
if (!fs.existsSync(built)) {
  throw new Error('缺少 build/ 产物：请先运行 npm run build，再跑测试')
}
const { getConsolePage } = require(path.join(repoRoot, 'build', 'server', 'console-ui'))
const shared = require(path.join(repoRoot, 'build', 'utils', 'release-notes'))

/** 从页面脚本里按大括号配平抠出一个函数声明（函数里的正则与字符串都不含花括号） */
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `页面脚本里找不到 ${name}`)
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

const status = { version: '0.0.0-test', mode: 'hybrid', port: 3456, accounts: [], courses: [], watchCourses: [], trend: [], recent: [], todayStats: { total: 0, success: 0, fail: 0 }, cookieValid: true, imConnected: true, recordCount: 0, successCount: 0, failCount: 0 }
const html = getConsolePage(status, 'test-token', { scriptNonce: 'test-nonce' })
const embedded = new Function(`${extractFunction(html, 'parseNoteItems')}; return parseNoteItems`)()

const SAMPLES = [
  '',
  undefined,
  '- feat: 底栏长按拖动排序——图标会被「拿起来」变成玻璃胶囊\n- fix: 更新弹窗不再超出屏幕\n- perf: 震动更克制\n\n**Full Changelog**: https://github.com/liixnglinb/Superstar-checkin/compare/v3.21.6...v3.21.7',
  '· chore(release): v3.21.2\nv3.21.2\n* fix(mobile): 头像显示\n* refactor: 样式拆分\n* docs: 说明',
  '新增：主题色贯通\n修复 白字糊掉\n优化 滚动降级\n支持 键盘排序\n修正 一个小问题\n提速 启动',
  'Full Changelog: https://example.com\n   \n- 没有任何前缀的一行',
  'feat(mobile+desktop)：中文冒号也要认\nFIX: 大写前缀\nPerf: 混合大小写',
]

test('桌面端页面里跑的 parseNoteItems 与共用模块逐条一致', () => {
  for (const sample of SAMPLES) {
    assert.deepEqual(embedded(sample), shared.parseNoteItems(sample), `输入不一致：${JSON.stringify(sample)}`)
  }
})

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
