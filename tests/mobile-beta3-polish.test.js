/**
 * beta.3 打磨项回归测试（1 色值 / 2 底部导航药丸 / 4 空状态 SVG / 5 BootGuard 接线）。
 *
 * 2026-12-07 移动端 v4.0 重构后更新：青绿 token 全部换成靛蓝设计系统
 * （#4F46E5 / #6366F1），底部导航从 4 栏改 3 栏（签到 / 课程课表 / 我的）；
 * 空状态、BootGuard 的断言不变。
 *
 * 办法：先跑 mobile/scripts/build-web.mjs 打出真实的 www/ 产物，
 * 再断言产物里确实含有打磨后的东西——不测“代码里有没有写”，测“发出去的
 * 包里有没有”。色值、药丸、SVG、BootGuard 四项都在这一个文件里验。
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
  // esbuild 会把 bundle 里的中文转成 \uXXXX 形式：先还原再断言中文文案，
  // 否则“没有 ✓/○ 字符”这类否定断言会因为转义而虚假通过
  // 2026-12-10 起产物是 ESM 分包：断言要覆盖入口 + 全部 chunk
  const allJs = fs
    .readdirSync(path.join(mobileRoot, 'www'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(mobileRoot, 'www', f), 'utf-8'))
    .join('\n')
  const js = allJs.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16)),
  )
  return {
    css: fs.readFileSync(path.join(mobileRoot, 'www', 'styles.css'), 'utf-8'),
    html: fs.readFileSync(path.join(mobileRoot, 'www', 'index.html'), 'utf-8'),
    js,
    // 2026-12-10 起正式版开了 JS 压缩：函数名会被混淆，逻辑类断言改读源码，
    // 产物里只断言压缩后仍然存在的字符串（存储键、事件名、文案、DOM 契约）。
    appSrc: fs.readFileSync(path.join(mobileRoot, 'src', 'app.ts'), 'utf-8'),
  }
}

let out
test('beta.3 打磨：色值精确化（主色 #1A73E8 / #A8C7FA、警告 #F59E0B、危险 #EF4444）', () => {
  out = buildWebOnce()
  // 主色与语义色必须在（浅色主色 #1A73E8、深色主色 #A8C7FA、渐变中间色 #5558CF、琥珀/红/翡翠/天蓝）
  // 2026-12-16：渐变三个色标各压暗一档（原 #6366F1 → #5558CF），让白字达到 4.5:1 对比度
  for (const c of ['#1a73e8', '#a8c7fa', '#5558cf', '#f59e0b', '#ef4444', '#10b981', '#0ea5e9']) {
    assert.ok(out.css.toLowerCase().includes(c), `styles.css 缺少色值 ${c}`)
  }
  // 深浅两档画布
  assert.ok(out.css.includes('--bg-canvas: #FFFFFF'), '缺少浅色画布 --bg-canvas: #FFFFFF')
  assert.ok(out.css.includes('--bg-canvas: #131314'), '缺少深色画布 --bg-canvas: #131314')
  // 主按钮必须用主色渐变 token
  assert.ok(out.css.includes('--accent-gradient'), '缺少 --accent-gradient 主色渐变')
  assert.ok(out.css.includes('.btn-solid'), '缺少主按钮 .btn-solid')
  // 旧色值必须一个不剩（青绿 #84d5be/#196454、Apple 蓝 #0a84ff/#007aff/#4da3ff、旧黄 #f5b83d、旧红 #ff5a5a）
  for (const c of ['#84d5be', '#196454', '#0a84ff', '#007aff', '#4da3ff', '#f5b83d', '#ff5a5a']) {
    assert.ok(!out.css.toLowerCase().includes(c), `styles.css 还残留旧色值 ${c}`)
  }
})

test('beta.3 打磨：底部导航悬浮胶囊（3 栏 + 滑动指示器 + 0.71875rem 标签）', () => {
  assert.ok(out.css.includes('.bottom-nav'), '缺少 .bottom-nav 底部导航')
  assert.ok(out.css.includes('.nav-pill'), '缺少 .nav-pill 药丸样式')
  // 2026-12-08：导航改成悬浮胶囊（图标 + 文字，激活项整块药丸底），不再是 52×30 的小药丸
  assert.ok(out.css.includes('position: fixed'), '底部导航不是悬浮胶囊（缺 position: fixed）')
  assert.ok(out.css.includes('border-radius: var(--radius-pill)'), '导航容器没有做成胶囊圆角')
  // 激活药丸背景用主色柔和色（--accent-soft）：2026-12-11 起由独立的滑动指示器承担
  assert.ok(
    out.css.includes('.nav-indicator {') && out.css.includes('background: var(--accent-soft)'),
    '激活指示器背景没有用 --accent-soft',
  )
  // 标签基准 12px（0.75rem），85% 缩放时保留 11.5px 下限
  assert.ok(
    /\.nav-label \{[^}]*font-size: max\(0\.75rem, 11\.5px\)/.test(out.css),
    '.nav-label 不是 max(0.75rem, 11.5px)',
  )
  // 3 个导航项：签到 / 课程课表 / 我的
  assert.equal((out.html.match(/class="nav-item/g) || []).length, 3, '应有 3 个导航项')
  assert.equal((out.html.match(/class="nav-pill"/g) || []).length, 3, '应有 3 个导航药丸')
  assert.equal((out.html.match(/class="nav-label"/g) || []).length, 3, '应有 3 个导航标签')
})

test('beta.3 打磨：空状态用 64px 线性 SVG，不再用 ✓/○ 字符', () => {
  assert.ok(out.js.includes('viewBox="0 0 64 64"'), 'bundle 里没有 64px 空状态 SVG')
  assert.ok(
    !out.js.includes('<div class="big">✓</div>') && !out.js.includes('<div class="big">○</div>'),
    '空状态还在用 ✓/○ 字符',
  )
  assert.ok(!out.css.includes('.empty .big'), 'styles.css 还残留 .empty .big')
})

test('beta.3 打磨：BootGuard 接进启动流程（bootguard 记录 / 安全模式）', () => {
  // 压缩后函数名会被混淆：产物里只断言存储键与状态字符串，逻辑断言读源码
  for (const s of ['bootguard', 'starting', 'running']) {
    assert.ok(out.js.includes(s), `bundle 里找不到 BootGuard 相关：${s}`)
  }
  for (const s of ['beginBoot', 'markRunning']) {
    assert.ok(out.appSrc.includes(s), `app.ts 里找不到 BootGuard 接线：${s}`)
  }
  assert.ok(out.js.includes('安全模式'), 'bundle 里没有安全模式文案')
  assert.ok(out.js.includes('autoStartListeners'), '启动没有接 autoStartListeners（安全模式不自动起监听）')
  // 版本号跟随当前版本走（见 tests/mobile-beta4-boot.test.js 的版本断言）
  assert.ok(out.js.includes('3.26.11'), 'APP_VERSION 不是 3.26.11')
})
