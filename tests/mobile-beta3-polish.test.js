/**
 * beta.3 打磨项回归测试（1 色值 / 2 底部导航药丸 / 4 空状态 SVG / 5 BootGuard 接线）。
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
  const js = rawJs.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16)),
  )
  return {
    css: fs.readFileSync(path.join(mobileRoot, 'www', 'styles.css'), 'utf-8'),
    html: fs.readFileSync(path.join(mobileRoot, 'www', 'index.html'), 'utf-8'),
    tokens: fs.readFileSync(path.join(mobileRoot, 'www', 'tokens.css'), 'utf-8'),
    js,
  }
}

let out
test('重设计：新配色（浅色强调 #196454、深色强调 #84D5BE；旧 Apple 蓝已清）', () => {
  out = buildWebOnce()
  // 新强调色必须在令牌产物里（浅色 --brand-600 #196454、深色 --brand-500 #84D5BE）
  for (const c of ['#196454', '#84d5be']) {
    assert.ok(out.tokens.toLowerCase().includes(c), `tokens.css 缺少新强调色 ${c}`)
  }
  // 主按钮必须用品牌 token
  assert.ok(
    out.css.includes('.btn-primary { background: var(--brand-600)'),
    '主按钮没有用 --brand-600',
  )
  // 旧 Apple 蓝与 beta.3 之前色值必须一个不剩
  for (const c of ['#0a84ff', '#007aff', '#ff9f0a', '#ff453a', '#4da3ff', '#f5b83d', '#ff5a5a']) {
    assert.ok(!out.css.toLowerCase().includes(c) && !out.tokens.toLowerCase().includes(c), `还残留旧色值 ${c}`)
  }
})

test('beta.3 打磨：底部导航药丸指示器（MD3，64px 栏 + 56×28 药丸 + 填充图标 + 11px 标签）', () => {
  assert.ok(out.css.includes('min-height: 64px'), 'Tab 栏不是 64px')
  assert.ok(out.css.includes('.tab-pill'), '缺少 .tab-pill 药丸样式')
  assert.ok(out.css.includes('width: 56px; height: 28px'), '药丸不是 56×28')
  assert.ok(
    out.css.includes('.tab.active .tab-pill { background: var(--brand-100)'),
    '药丸背景不是 var(--brand-100)',
  )
  assert.ok(out.css.includes('.tab-label { font-size: 11px'), '标签不是 11px')
  // 每个 Tab 都有描边版 + 填充版两套图标
  const pills = (out.html.match(/class="tab-pill"/g) || []).length
  assert.equal(pills, 4, '应有 4 个 Tab 药丸')
  assert.equal((out.html.match(/class="ico-o"/g) || []).length, 4, '应有 4 个描边图标')
  assert.equal((out.html.match(/class="ico-f"/g) || []).length, 4, '应有 4 个填充图标')
  assert.equal((out.html.match(/class="tab-label"/g) || []).length, 4, '应有 4 个 11px 标签')
})

test('beta.3 打磨：空状态用 64px 线性 SVG，不再用 ✓/○ 字符', () => {
  assert.ok(out.js.includes('viewBox="0 0 64 64"'), 'bundle 里没有 64px 空状态 SVG')
  assert.ok(
    !out.js.includes('<div class="big">✓</div>') && !out.js.includes('<div class="big">○</div>'),
    '空状态还在用 ✓/○ 字符',
  )
  assert.ok(!out.css.includes('.empty .big'), 'styles.css 还残留 .empty .big')
})

test('beta.3 打磨：BootGuard 接进启动流程（beginBoot / markRunning / 安全模式 / 1500ms）', () => {
  for (const s of ['beginBoot', 'markRunning', 'remainingHold', 'bootguard']) {
    assert.ok(out.js.includes(s), `bundle 里找不到 BootGuard 相关：${s}`)
  }
  assert.ok(out.js.includes('安全模式'), 'bundle 里没有安全模式文案')
  assert.ok(out.js.includes('autoStartListeners'), '启动没有接 autoStartListeners（安全模式不自动起监听）')
  assert.ok(out.js.includes('3.15.0-beta.3'), 'APP_VERSION 不是 3.15.0-beta.3')
})
