/**
 * 移动端重设计回归测试（2026-12-07，Voyra 青绿工作台 · 轻 Expressive）。
 *
 * 断言重设计的关键结构确实进了打包产物：模式切换 UI 已删（IM-only）、
 * 深/浅两档主题、底部弹层与确认弹窗、课程配色、Tab 标签与 Hero 倒计时。
 * 办法与 mobile-beta3-polish.test.js 一致：先 build-web 打出真实 www/ 再断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileRoot = path.join(repoRoot, 'mobile')

function buildWebOnce() {
  const build = spawnSync(process.execPath, ['scripts/build-web.mjs'], {
    cwd: mobileRoot,
    encoding: 'utf-8',
  })
  assert.equal(build.status, 0, `build-web 失败：${build.stderr || build.stdout}`)
  const rawJs = fs.readFileSync(path.join(mobileRoot, 'www', 'app.js'), 'utf-8')
  const js = rawJs.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16)),
  )
  return {
    css: fs.readFileSync(path.join(mobileRoot, 'www', 'styles.css'), 'utf-8'),
    html: fs.readFileSync(path.join(mobileRoot, 'www', 'index.html'), 'utf-8'),
    js,
  }
}

let out
test('重设计：检测方式单选 UI 已删（IM-only），底层 setMode 不动', () => {
  out = buildWebOnce()
  assert.ok(!out.js.includes('[data-mode]'), 'bundle 里还有 [data-mode] 绑定（模式切换 UI 没删干净）')
  assert.ok(!out.js.includes('data-mode="'), 'bundle 里还有 data-mode 属性（模式切换 UI 没删干净）')
  // 注意：「检测方式」四个字还在安全模式提示文案里（“把检测方式重置为混合”），那是事实陈述，不是切换 UI，不断言
  // 底层不动：engine.setMode 还在（设置保存后重启监听还在用）
  assert.ok(out.js.includes('setMode'), 'bundle 里找不到 setMode（底层被误删了）')
})

test('重设计：深/浅两档主题（data-theme + localStorage voyra-theme）', () => {
  assert.ok(out.css.includes('[data-theme="light"]'), 'styles.css 没有浅色档 [data-theme="light"]')
  assert.ok(out.js.includes('voyra-theme'), 'bundle 里没有 voyra-theme 主题存储键')
  assert.ok(out.js.includes('data-theme'), 'bundle 里没有 data-theme 切换逻辑')
  assert.ok(out.html.includes('voyra-theme'), 'index.html 没有首屏前主题预设脚本')
  assert.ok(out.js.includes('跟随系统'), 'bundle 里没有「跟随系统」主题档')
})

test('重设计：底部弹层与确认弹窗结构在产物里', () => {
  assert.ok(out.html.includes('id="sheet-root"'), 'index.html 没有 #sheet-root 弹层根节点')
  assert.ok(out.css.includes('.sheet-handle'), 'styles.css 没有弹层把手 .sheet-handle')
  assert.ok(out.css.includes('.sheet-foot'), 'styles.css 没有弹层吸底按钮区 .sheet-foot')
  assert.ok(out.css.includes('.modal-card'), 'styles.css 没有确认弹窗 .modal-card')
  assert.ok(out.js.includes('删除账号？'), 'bundle 里没有删除账号确认弹窗文案')
  assert.ok(out.js.includes('删除预设位置？'), 'bundle 里没有删除预设位置确认弹窗文案')
})

test('重设计：青绿 token 与课程配色', () => {
  for (const c of ['#84d5be', '#196454', '#2e7d64', '#7c5cbf']) {
    assert.ok(out.css.toLowerCase().includes(c), `styles.css 缺少色值 ${c}`)
  }
  assert.ok(out.css.includes('--course-0: #2e7d64'), 'styles.css 缺少课程色 --course-0')
  assert.ok(out.js.includes('data-countdown'), 'bundle 里没有首页倒计时 data-countdown')
  assert.ok(out.js.includes('今日时间轴'), 'bundle 里没有「今日时间轴」')
  assert.ok(out.js.includes('今天没课'), 'bundle 里没有「今天没课」空状态')
  // v3.15.3 新方向：倒计时带单位文案、主按钮是打开官方学习通、首页不再有应用内自动签到入口
  assert.ok(out.js.includes('分钟后开始'), 'bundle 里没有带单位的倒计时文案「分钟后开始」')
  assert.ok(out.js.includes('打开学习通去签到'), 'bundle 里没有「打开学习通去签到」主按钮')
  assert.ok(out.js.includes('chaoxing://'), 'bundle 里没有学习通 App 跳转链接 chaoxing://')
  assert.ok(out.js.includes('今天的课都上完了'), 'bundle 里没有今日课程已结束的 Hero 文案')
  assert.ok(out.js.includes('本地记录'), 'bundle 里没有「本地记录」说明（本地记录与官方结果要区分）')
  assert.ok(out.js.includes('查看运行日志'), 'bundle 里没有归入诊断的「查看运行日志」')
  assert.ok(!out.js.includes('立即扫描'), 'bundle 里还有「立即扫描」（应用内自动签到流程没拆掉）')
  assert.ok(!out.js.includes('监听运行中'), 'bundle 里还有首页「监听运行中」文案（技术状态应归入诊断）')
  assert.ok(!out.js.includes('监听未启动'), 'bundle 里还有首页「监听未启动」文案（技术状态应归入诊断）')
})

test('重设计：带连字符的 data-* 属性必须用 getAttribute 读（dataset 驼峰陷阱回归）', () => {
  // 2026-12-07 交互验证发现：el.dataset['del-loc'] 在浏览器里是 undefined
  // （dataset 只认驼峰名 delLoc），导致 beta.4 的删除账号/位置、预设编辑、
  // 扫码选账号全部静默失效。属性名本身是契约不能改，改的是读取方式。
  // 注意：esbuild 打包后字符串统一用双引号，所以断言里也用双引号形式
  for (const a of ['data-theme-val', 'data-course-day', 'data-course-detail', 'data-preset-edit', 'data-del-acc', 'data-del-loc', 'data-qr-acc']) {
    assert.ok(out.js.includes(`getAttribute("${a}")`), `bundle 里没有 getAttribute("${a}")`)
    assert.ok(!out.js.includes(`dataset["${a}"]`), `bundle 里还有 dataset["${a}"]（浏览器里读出来是 undefined）`)
  }
  // 单字属性用 dataset 没问题，不动它们（esbuild 输出双引号）
  assert.ok(out.js.includes('dataset["watch"]'), 'bundle 里找不到 dataset["watch"]')
})

test('重设计：Tab 与页眉（今天/课程/扫码/我的，4 个药丸 + 11px 标签）', () => {
  assert.equal((out.html.match(/class="tab-label"/g) || []).length, 4, '应有 4 个 Tab 标签')
  assert.ok(out.html.includes('>今天<'), '首个 Tab 标签不是「今天」')
  assert.ok(out.js.includes('"今天"'), 'bundle 里没有页眉标题「今天」')
  assert.ok(out.html.includes('id="appbar-title"'), 'index.html 没有 #appbar-title')
  // 版本与 D1–D5 启动修复原样保留
  assert.ok(out.js.includes('3.15.2'), 'APP_VERSION 不是 3.15.2')
  assert.ok(out.js.includes('watchdog-slow'), 'bundle 里没有 8 秒看门狗')
  // v3.15.3：安全模式跳转落点、表单行内报错、长课程名换行/教室编号不断开
  assert.ok(out.css.includes('scroll-margin-top: 96px'), 'styles.css 丢了 #group-diag 的 scroll-margin-top: 96px（安全模式跳转会被页眉盖住）')
  assert.ok(out.css.includes('.form-err'), 'styles.css 没有表单行内报错 .form-err')
  assert.ok(out.css.includes('overflow-wrap: break-word'), 'styles.css 没有 overflow-wrap: break-word（长课程名换行用）')
})
