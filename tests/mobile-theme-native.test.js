/**
 * 主题色 / 原生交互 / 字阶 / 样式架构 回归测试（2026-12-11，v3.21.5）。
 *
 * 断言这一轮修的东西确实进了产物（先 build-web 打出真实 www/，再断言）：
 *   1) 写死的 Google 蓝全部收口到 --accent 派生；--accent-on / --accent-ink 按相对亮度算
 *   2) 纯黑大预览 / 缩略图与真机一致（#000 + 描边）
 *   3) 触感反馈接回 Haptics；Bottom Sheet 贴底 + 把手可拖；Toast 在底栏上方
 *   4) 设置页推入时下层页面有视差；滚动降级覆盖所有滚动容器
 *   5) 字阶统一 rem，--ts 全局等比缩放；底栏高度 / 底部留白联动
 *   6) 样式源码已模块化（src/styles/*.css），产物仍是单份 www/styles.css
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
  const read = (f) => fs.readFileSync(path.join(mobileRoot, f), 'utf-8')
  return {
    css: read('www/styles.css'),
    appSrc: read('src/app.ts'),
    navSrc: read('src/ui-navigation.ts'),
    themeInit: read('src/theme-init.js'),
  }
}

let out

test('主题色：写死的 Google 蓝已收口，派生色按亮度算', () => {
  out = buildWebOnce()
  const css = out.css
  // 这些地方以前写死蓝 / 紫，换主题色时「只换一半」
  assert.ok(!css.includes('#0B57D0'), 'styles.css 里还有写死的 #0B57D0')
  assert.ok(!/\.btn-tonal\s*\{[^}]*#D3E3FD/.test(css), '.btn-tonal 还写死 #D3E3FD')
  assert.ok(!/rgba\(66, 133, 244/.test(css), '状态卡光晕还写死 rgba(66, 133, 244)')
  assert.ok(!/rgba\(155, 114, 203/.test(css), '状态卡光晕还写死紫色')
  assert.ok(!/rgba\(168, 85, 247/.test(css), '深色状态卡光晕还写死紫色')
  // 派生体系在
  for (const v of ['--accent-ink', '--accent-on', '--accent-on-gradient', '--accent-on-dark']) {
    assert.ok(css.includes(v), `styles.css 缺少派生变量 ${v}`)
  }
  assert.ok(css.includes('.nav-item.is-active { color: var(--accent-ink); }'), '底栏激活态没有用 --accent-ink')
  // JS 侧按相对亮度算（app.ts 与 theme-init.js 两处同口径）
  for (const [name, src] of [
    ['app.ts', out.appSrc],
    ['theme-init.js', out.themeInit],
  ]) {
    assert.ok(src.includes("'--accent-on'") || src.includes("'--accent-on-gradient'"), `${name} 没有写 --accent-on`)
    assert.ok(src.includes("'--accent-ink'"), `${name} 没有写 --accent-ink`)
    assert.ok(/contrast|luminance/i.test(src), `${name} 没有按亮度算对比度`)
  }
})

test('纯黑：大预览 / 缩略图与真机一致（#000 + 描边）', () => {
  const css = out.css
  assert.ok(
    /\[data-theme="dark"\]\[data-black="pure"\]\s*\{[^}]*--bg-surface:\s*#000000/.test(css),
    '真机纯黑没有把卡片压到 #000',
  )
  assert.ok(
    /\.tp-phone\.is-pure\s*\{[^}]*--bg-surface:\s*#000000/.test(css),
    '大预览纯黑没有把卡片压到 #000（所见非所得）',
  )
  assert.ok(css.includes('.tp-phone.is-pure .tp-card'), '大预览纯黑没有给卡片补描边')
  assert.ok(css.includes('.tt-screen.is-pure .tt-chart'), '缩略图纯黑没有给折线卡补描边')
})

test('原生交互：触感 / Bottom Sheet / Toast / 推入视差 / 底栏玻璃恒定', () => {
  const css = out.css
  // 触感
  for (const fn of ['hapticLight', 'hapticSelection', 'hapticSuccess', 'hapticError']) {
    assert.ok(out.navSrc.includes(`export function ${fn}`), `ui-navigation.ts 缺少 ${fn}`)
  }
  assert.ok(out.navSrc.includes('@capacitor/haptics'), 'ui-navigation.ts 没有接 @capacitor/haptics')
  assert.ok(out.appSrc.includes("closest?.('.switch')) hapticSelection()"), '开关拨动没有用选择触感')
  assert.ok(out.appSrc.includes('hapticSuccess()'), '签到成功没有成功触感')
  // Bottom Sheet：贴底 + 把手可见 + 整层原地淡入淡出 + 可下滑关闭
  assert.ok(!/\.sheet-handle\s*\{[^}]*display:\s*none/.test(css), '.sheet-handle 还是 display: none')
  assert.ok(/\.sheet\s*\{[^}]*bottom:\s*0/.test(css), '.sheet 没有贴底')
  assert.ok(css.includes('@keyframes sheet-fade-in'), '缺少底部弹层入场动画 sheet-fade-in')
  assert.ok(!css.includes('@keyframes sheet-up'), '底部弹层还在从底部滑上来（应原地淡入）')
  assert.ok(css.includes('.sheet.is-closing'), '缺少底部弹层关闭淡出样式')
  assert.ok(out.appSrc.includes('bindSheetDrag'), 'app.ts 没有下滑关闭')
  // 顶栏标题 / 状态胶囊文字：换字时原地淡入淡出，不硬跳
  assert.ok(css.includes('.status-text.is-swapping'), '状态胶囊文字换字没有淡入淡出')
  assert.ok(css.includes('@keyframes title-fade-in'), '顶栏标题缺少淡入动画')
  // 顶栏标题 / 状态胶囊只在原地淡入淡出，不能带横向位移（2026-12-13 用户要求）
  assert.ok(!/\.engine-status\.is-hidden[^{}]*\{[^}]*translate/.test(css), '状态胶囊隐藏态还带位移（会从左边弹进来）')
  assert.ok(!/\.app-title[^{]*\{[^}]*translate/.test(css), '顶栏标题还带位移')
  // 标题换字：即使目标文字就是当前文字也要先作废挂起的定时器，否则快速来回切页会把标题改成别的页的
  const swapAt = out.appSrc.indexOf('function swapTitle')
  const tokenAt = out.appSrc.indexOf('++titleSwapToken', swapAt)
  const sameAt = out.appSrc.indexOf('if (el.textContent === text) return', swapAt)
  assert.ok(swapAt >= 0 && tokenAt > swapAt && sameAt > tokenAt, 'swapTitle 没有先作废挂起的换字定时器（快速切页标题会卡错）')
  // Toast 在底栏上方
  assert.ok(css.includes('var(--toast-bottom)'), 'Toast 没有用 --toast-bottom')
  assert.ok(!/\.toast\s*\{[^}]*top:\s*42%/.test(css), 'Toast 还在 top: 42%')
  // 设置页推入视差
  assert.ok(css.includes('.settings-page.is-under'), '缺少被覆盖页面的视差样式')
  assert.ok(out.appSrc.includes('syncUnderPages'), 'app.ts 没有同步下层页面')
  // 底栏玻璃保持恒定：不再随滚动切换背景透明度 / 关掉模糊（卡片滚到底栏附近会忽明忽暗）
  assert.ok(!out.appSrc.includes('is-scrolling'), 'app.ts 不应再挂 is-scrolling 滚动状态类')
  assert.ok(!css.includes('html.is-scrolling'), '样式里不应再有滚动时的玻璃降级规则')
})

test('字阶：统一 rem，--ts 全局等比缩放；底栏高度与底部留白联动', () => {
  const css = out.css
  assert.ok(css.includes('font-size: calc(16px * var(--ts))'), '根字号没有跟着 --ts 走')
  assert.ok(!/font-size:\s*\d+(\.\d+)?px/.test(css), 'styles.css 里还有写死 px 的字阶')
  assert.ok(css.includes('--nav-h:'), '缺少底栏高度变量 --nav-h')
  assert.ok(css.includes('var(--main-pad-bottom)'), '主内容底部留白没有跟着底栏走')
  assert.ok(css.includes('[data-nav="docked"] {'), '固定底栏没有收窄底部留白')
  // 数字密集处用等宽数字
  assert.ok(css.includes('font-variant-numeric: tabular-nums'), '缺少等宽数字规则')
})

test('底栏长按拖动指示器 + 签到详情 + 触感收敛 + 玻璃预览同源', () => {
  const css = out.css
  // 底栏：长按后蓝色指示器跟着手指走，松手跳到手指所在的那一格（不是排序）
  assert.ok(out.appSrc.includes('bindNavScrub'), 'app.ts 没有底栏长按拖动指示器')
  assert.ok(!out.appSrc.includes('voyra-nav-order'), '还在持久化底栏排序')
  assert.ok(css.includes('.bottom-nav.is-scrubbing .nav-indicator'), '拖动时指示器没有关掉过渡')
  assert.ok(css.includes('.nav-item.is-scrub-target'), '缺少手指所在格的点亮样式')
  assert.ok(/\.bottom-nav\s*\{[^}]*touch-action:\s*none/.test(css), '底栏没有关掉浏览器横滑（拖动会被打断）')
  // 最近签到：点任意一行（成功 / 失败）看详情
  assert.ok(out.appSrc.includes('data-history-idx'), '签到记录行没有详情入口')
  assert.ok(out.appSrc.includes('historyDetail'), '没有签到详情弹层')
  // 触感：不再用 NotificationType 的长波形，成功 / 报错改成短促的 click
  assert.ok(!out.navSrc.includes('Haptics.notification('), '还在用 NotificationType 的长波形')
  assert.ok(out.navSrc.includes('ImpactStyle.Medium'), '成功 / 报错没有改成短促的 click')
  // 玻璃：大预览 / 缩略图的底栏和真机读同一组变量，不再各写一套 is-glass-* 规则
  assert.ok(css.includes('--glass-alpha'), '缺少玻璃透明度变量 --glass-alpha')
  assert.ok(!css.includes('.is-glass-'), '预览还在用各写一套的 is-glass-* 规则')
})

test('顶栏与内容连成一体（无分割线）；更新弹窗内容再长也不超出屏幕', () => {
  const css = out.css
  // 顶栏：底色跟画布走、不带高光与阴影 —— 标题栏和下面内容之间没有分割线，也没有色带
  assert.ok(/\.app-header\s*\{[^}]*background:\s*var\(--glass-bar-bg\)/.test(css), '顶栏底色没有跟画布走')
  assert.ok(/\.app-header\s*\{[^}]*box-shadow:\s*none/.test(css), '顶栏还带着分割线 / 阴影')
  assert.ok(css.includes('--glass-bar-bg:'), '缺少顶栏玻璃底色变量 --glass-bar-bg')
  // 弹窗：整卡限高；富文本（更新内容）正文自己滚，标题与按钮固定在上下两端
  assert.ok(
    /\.dialog,\s*\.modal-card\s*\{[^}]*max-height:\s*calc\(100dvh/.test(css),
    '弹窗没有限高（内容一长按钮就被挤出屏幕）',
  )
  assert.ok(
    /\.modal-card\.is-rich\s*\{[^}]*flex-direction:\s*column/.test(css),
    '富文本弹窗不是纵向 flex（正文不会自己滚）',
  )
})

test('样式架构：源码已拆成模块，产物仍是单份 styles.css', () => {
  const stylesDir = path.join(mobileRoot, 'src', 'styles')
  assert.ok(fs.existsSync(path.join(stylesDir, 'index.css')), '缺少 src/styles/index.css')
  for (const f of ['tokens.css', 'themes.css', 'glass.css', 'layout.css', 'utilities.css']) {
    assert.ok(fs.existsSync(path.join(stylesDir, f)), `缺少 src/styles/${f}`)
  }
  assert.ok(fs.existsSync(path.join(stylesDir, 'components')), '缺少 src/styles/components')
  assert.ok(!fs.existsSync(path.join(mobileRoot, 'src', 'styles.css')), '旧的单文件 src/styles.css 还在')
  assert.ok(!out.css.includes('@import'), '产物里还残留 @import')
})
