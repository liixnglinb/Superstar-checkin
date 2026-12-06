/**
 * 设计令牌一致性（桌面唯一来源 src/server/voyra-ui.ts，经
 * mobile/scripts/extract-tokens.mjs 抽取，与移动端构建产物
 * mobile/www/tokens.css 的 :root / [data-theme="dark"] 两档逐变量比对）。
 * 任一变量缺失或值不同即失败。产物未生成时跳过（先跑 mobile 的 npm run build:web）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repo = path.join(__dirname, '..')

function blockVars(css, selector) {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{')
  const m = re.exec(css)
  assert.ok(m, `找不到 ${selector} 块`)
  let depth = 0
  let i = m.index
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') { depth--; if (depth === 0) break }
  }
  const body = css.slice(m.index, i + 1)
  const vars = new Map()
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    vars.set(name, value.trim().replace(/\s+/g, ' '))
  }
  return vars
}

test('桌面与移动端设计令牌逐字一致', async (t) => {
  const tokensCss = path.join(repo, 'mobile', 'www', 'tokens.css')
  if (!fs.existsSync(tokensCss)) {
    t.skip('mobile/www/tokens.css 未生成，先跑 mobile 的 npm run build:web')
    return
  }
  const { extractTokens } = await import('../mobile/scripts/extract-tokens.mjs')
  const desktop = extractTokens(path.join(repo, 'src', 'server', 'voyra-ui.ts'))
  const mobile = fs.readFileSync(tokensCss, 'utf-8')
  for (const selector of [':root', '[data-theme="dark"]']) {
    const a = blockVars(desktop, selector)
    const b = blockVars(mobile, selector)
    const diffs = []
    for (const n of new Set([...a.keys(), ...b.keys()])) {
      if (!a.has(n)) diffs.push(`${n}: 桌面缺失，移动端=${b.get(n)}`)
      else if (!b.has(n)) diffs.push(`${n}: 移动端缺失，桌面=${a.get(n)}`)
      else if (a.get(n) !== b.get(n)) diffs.push(`${n}: 桌面=${a.get(n)} ≠ 移动端=${b.get(n)}`)
    }
    assert.deepEqual(diffs, [], `${selector} 令牌不一致`)
  }
})
