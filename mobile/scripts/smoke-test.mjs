#!/usr/bin/env node
/**
 * 本地冒烟测试：把 mobile/src/smoke.ts 用与 build-web 相同的 alias 打包后
 * 在 Node（jsdom 全局）里跑起来，验证引擎在 WebView 之外的同款链路能工作。
 * 只做本地验证，不进 App 包、不进 CI。
 */
import * as esbuild from 'esbuild'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { getAliases } from './aliases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(root, '..')
// 输出放在 mobile/ 内（.smoke-tmp/ 已进 .gitignore），这样运行时 Node 才能
// 从 mobile/node_modules → 根 node_modules 解析到外部的真 jsdom。
const outDir = path.join(root, '.smoke-tmp')
const out = path.join(outDir, 'smoke.mjs')

fs.mkdirSync(outDir, { recursive: true })

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'smoke.ts')],
  bundle: true,
  platform: 'node',
  target: 'es2022',
  format: 'esm',
  outfile: out,
  logLevel: 'warning',
  // jsdom 不打包（它要 Node 的 vm 等动态 require），运行时从根 node_modules 真加载；
  // 注意：getAliases 里 jsdom 指向 WebView shim，必须先删掉，否则 alias 优先于 external。
  external: ['jsdom'],
  alias: (() => {
    const a = getAliases(root)
    delete a['jsdom']
    return a
  })(),
  define: {
    __dirname: '"/app-data"',
    'process.env.NODE_ENV': '"test"',
  },
})

const r = spawnSync(process.execPath, [out], { stdio: 'inherit' })
process.exit(r.status ?? 1)
