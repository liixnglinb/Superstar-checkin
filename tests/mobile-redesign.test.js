/**
 * 移动端重设计回归测试（2026-12-07，v4.0 靛蓝设计系统 · 3 Tab）。
 *
 * 断言重设计的关键结构确实进了打包产物：模式切换 UI 已删（IM-only）、
 * 深/浅两档主题、底部弹层与确认弹窗、课程配色、导航标签与监听状态。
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
  assert.ok(out.css.includes('[data-theme="dark"]'), 'styles.css 没有深色档 [data-theme="dark"]')
  assert.ok(out.css.includes('--bg-canvas: #F4F6FB'), 'styles.css 没有浅色档画布')
  assert.ok(out.js.includes('voyra-theme'), 'bundle 里没有 voyra-theme 主题存储键')
  assert.ok(out.js.includes('data-theme'), 'bundle 里没有 data-theme 切换逻辑')
  assert.ok(out.html.includes('theme-init.js'), 'index.html 没有首屏前主题预设脚本')
  assert.ok(out.js.includes('跟随系统'), 'bundle 里没有「跟随系统」主题档')
})

test('重设计：底部弹层与确认弹窗结构在产物里', () => {
  // 壳层是静态骨架，弹层根节点由 app.ts 运行时创建（index.html 里不再有 #sheet-root）
  assert.ok(out.js.includes('sheet-root'), 'bundle 里没有 #sheet-root 弹层根节点创建逻辑')
  assert.ok(out.css.includes('.sheet-handle'), 'styles.css 没有弹层把手 .sheet-handle')
  assert.ok(out.css.includes('.sheet-foot'), 'styles.css 没有弹层吸底按钮区 .sheet-foot')
  assert.ok(out.css.includes('.modal-card'), 'styles.css 没有确认弹窗 .modal-card')
  assert.ok(out.js.includes('删除账号？'), 'bundle 里没有删除账号确认弹窗文案')
  assert.ok(out.js.includes('删除预设位置？'), 'bundle 里没有删除预设位置确认弹窗文案')
})

test('重设计：靛蓝 token 与课程配色', () => {
  for (const c of ['#4f46e5', '#6366f1', '#10b981', '#0ea5e9', '#f59e0b', '#ef4444']) {
    assert.ok(out.css.toLowerCase().includes(c), `styles.css 缺少色值 ${c}`)
  }
  assert.ok(out.js.includes('--course-c'), 'bundle 里没有课程色变量 --course-c')
  assert.ok(out.js.includes('data-countdown'), 'bundle 里没有下一节课倒计时 data-countdown')
  assert.ok(out.js.includes('今日课表'), 'bundle 里没有「今日课表」')
  assert.ok(out.js.includes('今天没课'), 'bundle 里没有「今天没课」空状态')
  assert.ok(out.js.includes('分钟后开始'), 'bundle 里没有带单位的倒计时文案「分钟后开始」')
  assert.ok(out.js.includes('本地记录'), 'bundle 里没有「本地记录」说明（本地记录与官方结果要区分）')
  assert.ok(out.js.includes('查看运行日志'), 'bundle 里没有归入诊断的「查看运行日志」')
  // 签到优先：首页两大签到入口在壳里，监听状态与手动检测在 bundle 里
  for (const s of ['位置签到', '扫码 / 签到码', '立即检测待签任务']) {
    assert.ok(out.html.includes(s), `index.html 缺少签到页关键入口：${s}`)
  }
  for (const s of ['IM 实时监听中', '立即检测待签任务', 'scanOnce']) {
    assert.ok(out.js.includes(s), `bundle 里缺少签到页关键逻辑：${s}`)
  }
  // 普通签到与拍照签到已彻底去掉：界面与包里都不许再有入口或引导
  assert.ok(!out.html.includes('拍照签到'), 'index.html 还有拍照签到入口')
  assert.ok(!out.html.includes('普通 / 扫码 / 签到码'), 'index.html 还有普通签到入口')
  assert.ok(!out.js.includes('本应用不代签'), 'bundle 里还有拍照签到引导弹层')
  assert.ok(!out.js.includes('chaoxing://'), 'bundle 里还有学习通跳转链接（拍照签到引导应已移除）')
  // 引擎层：普通签到与拍照 / 手势签到一律不处理（不签、不提醒）
  assert.ok(out.js.includes('是普通签到，本应用不处理'), 'bundle 里没有普通签到拦截逻辑')
  assert.ok(out.js.includes('是拍照/手势签到，本应用不处理'), 'bundle 里没有拍照/手势签到拦截逻辑')
  assert.ok(!out.js.includes('立即扫描'), 'bundle 里还有「立即扫描」（应用内自动签到流程没拆掉）')
})

test('回归：登录态缺失与通知刷屏（2026-12-07 手机通知栏被「签到异常」刷屏）', () => {
  // 没有可用 cookie 时：只提醒一次、不重试，并后台尝试恢复登录态
  assert.ok(out.js.includes('本地没有可用登录态'), 'bundle 里没有登录态缺失的保护逻辑')
  assert.ok(out.js.includes('需要重新登录'), 'bundle 里没有「需要重新登录」提醒')
  // 通知节流：同一条 10 分钟内不重复、异常类限流、同一 aid 只提醒一次
  assert.ok(out.js.includes('NOTIFY_DEDUPE_MS'), 'bundle 里没有通知去重窗口')
  assert.ok(out.js.includes('ABNORMAL_MAX_PER_WINDOW'), 'bundle 里没有异常通知限流')
  assert.ok(out.js.includes('notifiedAids'), 'bundle 里没有按 aid 去重')
  // 启动与运行时新增账号都要把 cookie 灌进本地存储（getMeta 读 storage，不读 config）
  assert.ok(out.js.includes('registerSession'), 'bundle 里没有把 cookie 灌进本地存储的逻辑')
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

test('重设计：Tab 与页眉（签到/课程课表/我的，3 栏 + 监听状态胶囊）', () => {
  assert.equal((out.html.match(/class="nav-label"/g) || []).length, 3, '应有 3 个导航标签')
  assert.ok(out.html.includes('>签到<'), '首个导航标签不是「签到」')
  assert.ok(out.html.includes('>课程课表<'), '缺少「课程课表」导航标签')
  assert.ok(out.html.includes('>我的<'), '缺少「我的」导航标签')
  assert.ok(out.html.includes('id="engineStatusPill"'), 'index.html 没有 #engineStatusPill 监听状态胶囊')
  assert.ok(out.js.includes('bindMobileShellNavigation'), 'bundle 里没有接入 bindMobileShellNavigation')
  // 版本与 D1–D5 启动修复原样保留
  assert.ok(out.js.includes('3.16.1'), 'APP_VERSION 不是 3.16.1')
  assert.ok(out.js.includes('watchdog-slow'), 'bundle 里没有 8 秒看门狗')
  // 安全模式跳转落点、表单行内报错、长课程名不撑破布局
  assert.ok(out.js.includes('group-diag'), 'bundle 里没有安全模式跳转落点 #group-diag')
  assert.ok(out.css.includes('.form-err'), 'styles.css 没有表单行内报错 .form-err')
  assert.ok(
    out.css.includes('.course-body {') && out.css.includes('min-width: 0'),
    'styles.css 没有长课程名换行保护（.course-body min-width: 0）',
  )
})
