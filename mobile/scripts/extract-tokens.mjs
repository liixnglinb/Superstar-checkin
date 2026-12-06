#!/usr/bin/env node
/**
 * 从桌面唯一令牌源（src/server/voyra-ui.ts）抽取共享 Design Tokens，
 * 生成移动端 www/tokens.css。
 *
 * 契约（见 docs/UI-REDESIGN.md）：voyra-ui.ts 是两端共用的唯一数值来源，
 * 移动端不另写一套令牌。抽取规则：取 VOYRA_UI_CSS 模板字符串里的
 * `:root { ... }`（浅色档）与 `[data-theme="dark"] { ... }`（深色档）两块，
 * 原样输出；其它基础层（focus-visible、reduced-motion 等）不抽取——
 * 移动端 styles.css 自己写组件样式，只复用变量。
 *
 * 用法：node scripts/extract-tokens.mjs <voyra-ui.ts 路径> <输出 css 路径>
 * 由 build-web.mjs 调用；tests/tokens-sync.test.js 用同一函数做比对。
 */
import * as fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export function extractTokens(voyraUiTs) {
  const src = fs.readFileSync(voyraUiTs, 'utf-8')
  const take = (selector) => {
    const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{')
    const m = re.exec(src)
    if (!m) throw new Error(`voyra-ui.ts 里找不到 ${selector} 块`)
    let depth = 0
    let i = m.index
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    if (depth !== 0) throw new Error(`${selector} 块花括号未配平`)
    return src.slice(m.index, i + 1)
  }
  const light = take(':root')
  const dark = take('[data-theme="dark"]')
  return `/* 共享 Design Tokens —— 由 mobile/scripts/extract-tokens.mjs 从 src/server/voyra-ui.ts 生成，勿手改 */\n${light}\n\n${dark}\n`
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const [, , inFile, outFile] = process.argv
  if (!inFile || !outFile) {
    console.error('用法: node scripts/extract-tokens.mjs <voyra-ui.ts> <tokens.css>')
    process.exit(1)
  }
  fs.writeFileSync(outFile, extractTokens(inFile))
  console.log(`[mobile] tokens: ${inFile} -> ${outFile}`)
}
