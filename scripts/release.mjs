#!/usr/bin/env node
/**
 * 一键发版：版本号同步 → 提交 / 打标签 / 推送 → 等 CI → 挂安卓包 → 下载并核对 SHA-256。
 *
 * 以前这些全是手工步骤（版本号 8 处、三个工作流按顺序手动触发、APK 人工核对），漏一步就是坏版本。
 *
 * 用法：
 *   node scripts/release.mjs <版本号> --notes <更新说明.md> [--publish] [--yes] [--gh-user <账号>]
 *
 *   --notes      必填。首行是这一版的摘要（写进 README 标题），其余行是软件里「本次更新」的条目
 *                （`- feat: …` / `- fix: …` / `- perf: …`）。
 *   --publish    推送后继续：等 Build & Release → 触发 Build Android → 改 Release 说明 →
 *                触发 Publish Mobile Assets → 下载 APK 到桌面并核对 SHA-256。
 *   --yes        不再询问确认（默认会列出改动后停下来问）。
 *   --gh-user    gh 取令牌用的账号（推送需要；没配 GITHUB_TOKEN 时用 keyring 里的登录）。
 *
 * 不加 --publish 时只做「改版本号 + 提交 + 推送 + 打标签」，剩下的一步一步手动来也行。
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = 'liixnglinb/Superstar-checkin'
const VERSION_TESTS = ['tests/mobile-beta3-polish.test.js', 'tests/mobile-redesign.test.js', 'tests/mobile-beta4-boot.test.js']

// ───────────────────────── 纯函数（测试会直接调） ─────────────────────────

export function assertVersion(v) {
  if (!/^\d+\.\d+\.\d+$/.test(String(v || ''))) throw new Error(`版本号必须是 x.y.z，收到：${v}`)
  return v
}

/** 把文本里所有 from 换成 to（版本号在断言、注释、链接里都是裸字符串） */
export function bumpText(text, from, to) {
  return String(text).split(from).join(to)
}

/** README 里新版本的小节：标题 + 发布页链接 + 条目 */
export function renderReadmeSection(version, date, summary, bullets) {
  return [
    `### v${version}（${date}，${summary}）`,
    '',
    `当前最新正式版，发布页：[v${version}](https://github.com/${REPO}/releases/tag/v${version})。`,
    '',
    ...bullets,
    '',
  ].join('\n')
}

/** version.json 的 versionCode +1（只能涨不能降，否则覆盖安装被系统拒绝） */
export function nextVersionCode(json) {
  const data = JSON.parse(json)
  data.versionCode = Number(data.versionCode) + 1
  return `${JSON.stringify(data)}\n`
}

/** 软件里「本次更新」的说明：条目 + Full Changelog（没有就补上） */
export function renderReleaseNotes(version, from, body) {
  const text = String(body || '').trim()
  if (/full changelog/i.test(text)) return `${text}\n`
  return `${text}\n\n**Full Changelog**: https://github.com/${REPO}/compare/v${from}...v${version}\n`
}

/** README：只改顶部的下载表（历史小节里的旧版本号不能动），并在上一版小节前面插入新小节 */
export function updateReadme(text, from, version, section) {
  const headEnd = text.indexOf('\n### v')
  const head = headEnd < 0 ? text : text.slice(0, headEnd)
  const rest = headEnd < 0 ? '' : text.slice(headEnd)
  const bumpedHead = bumpText(head, from, version)
  if (rest.includes(`### v${version}（`)) return bumpedHead + rest
  const anchor = `### v${from}（`
  const at = rest.indexOf(anchor)
  if (at < 0) throw new Error(`README 里找不到 v${from} 的小节`)
  return `${bumpedHead}${rest.slice(0, at)}${section}\n${rest.slice(at)}`
}

export function parseArgs(argv) {
  const out = { version: '', notes: '', publish: false, yes: false, ghUser: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--notes') out.notes = argv[++i] || ''
    else if (a === '--publish') out.publish = true
    else if (a === '--yes') out.yes = true
    else if (a === '--gh-user') out.ghUser = argv[++i] || ''
    else if (!a.startsWith('--') && !out.version) out.version = a
  }
  return out
}

// ───────────────────────── 命令行小工具 ─────────────────────────

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], ...opts })
}
function say(msg) {
  console.log(msg)
}
function die(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}
async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise((resolve) => rl.question(question, resolve))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function gh(args, opts = {}) {
  const env = { ...process.env }
  delete env.GITHUB_TOKEN // fine-grained PAT 可能缺 workflow scope；统一走 keyring 里的登录
  return run('gh', args, { env, ...opts })
}

function gitPush(args, ghUser) {
  const tokenArgs = ghUser ? ['auth', 'token', '--user', ghUser] : ['auth', 'token']
  const token = gh(tokenArgs).trim()
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  run('git', ['-c', 'credential.helper=', '-c', `http.extraheader=AUTHORIZATION: basic ${basic}`, ...args], { stdio: 'inherit' })
}

async function waitForRun(workflow, predicate, label, since = 0) {
  const deadline = Date.now() + 20 * 60 * 1000
  for (;;) {
    const list = JSON.parse(gh(['run', 'list', '--workflow', workflow, '--limit', '10', '--json', 'databaseId,status,conclusion,headBranch,event,createdAt']).trim() || '[]')
    // since：只认这次触发之后创建的 run，别把上一轮遗留的成功记录当成这一轮
    const hit = list.find((r) => (!since || new Date(r.createdAt).getTime() >= since) && predicate(r))
    if (hit && hit.status === 'completed') {
      if (hit.conclusion !== 'success') die(`${label} 失败（run ${hit.databaseId}，结论 ${hit.conclusion}）：https://github.com/${REPO}/actions/runs/${hit.databaseId}`)
      say(`  ✓ ${label}（run ${hit.databaseId}）`)
      return hit
    }
    if (Date.now() > deadline) die(`${label} 等了 20 分钟还没结束`)
    await sleep(15000)
  }
}

// ───────────────────────── 主流程 ─────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2))
  assertVersion(args.version)
  if (!args.notes || !fs.existsSync(args.notes)) die('必须用 --notes 指定更新说明文件')
  const version = args.version
  const from = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')).version
  if (from === version) die(`package.json 已经是 ${version}`)
  if (run('git', ['branch', '--show-current']).trim() !== 'main') die('只能在 main 上发版')
  if (run('git', ['status', '--porcelain', '--untracked-files=no']).trim()) die('有未提交的改动，先处理干净')
  if (run('git', ['tag', '--list', `v${version}`]).trim()) die(`标签 v${version} 已存在`)

  const notesRaw = fs.readFileSync(args.notes, 'utf-8').trim()
  const lines = notesRaw.split('\n')
  const summary = lines[0].replace(/^#+\s*/, '').trim()
  const bullets = lines.slice(1).filter((l) => l.trim())
  const today = new Date().toISOString().slice(0, 10)

  // 1) 版本号：8 处
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf-8')
  const write = (p, text) => fs.writeFileSync(path.join(root, p), text)
  const changed = []
  const edit = (p, fn) => {
    const before = read(p)
    const after = fn(before)
    if (after !== before) {
      write(p, after)
      changed.push(p)
    }
  }
  edit('package.json', (t) => t.replace(`"version": "${from}"`, `"version": "${version}"`))
  edit('mobile/package.json', (t) => t.replace(`"version": "${from}"`, `"version": "${version}"`))
  edit('mobile/src/version.ts', (t) => t.replace(`APP_VERSION = '${from}'`, `APP_VERSION = '${version}'`))
  edit('mobile/version.json', nextVersionCode)
  // iOS 工程里的版本号也要跟着走（tests/mobile-ios.test.js 会核对它与 APP_VERSION / versionCode 一致）
  edit('mobile/ios/App/App.xcodeproj/project.pbxproj', (t) =>
    t
      .replace(/MARKETING_VERSION = [\d.]+;/g, `MARKETING_VERSION = ${version};`)
      .replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${JSON.parse(read('mobile/version.json')).versionCode};`),
  )
  for (const f of VERSION_TESTS) edit(f, (t) => bumpText(t, from, version))
  edit('.github/workflows/build-android.yml', (t) => bumpText(t, from, version))
  // 2) 新的发布工作流：复制上一版
  const prevWorkflow = `.github/workflows/publish-mobile-stable-${from}.yml`
  const nextWorkflow = `.github/workflows/publish-mobile-stable-${version}.yml`
  if (!fs.existsSync(path.join(root, prevWorkflow))) die(`找不到上一版的发布工作流 ${prevWorkflow}`)
  const wf = bumpText(read(prevWorkflow), from, version)
  write(nextWorkflow, wf)
  changed.push(nextWorkflow)
  // 3) README：下载链接 + 新增更新日志小节（历史小节里的旧版本号不动）
  edit('README.md', (t) => updateReadme(t, from, version, renderReadmeSection(version, today, summary, bullets)))

  say(`版本 ${from} → ${version}，改动文件：`)
  for (const f of changed) say(`  ${f}`)
  say(run('git', ['diff', '--stat']).trim())
  if (!args.yes && !(await confirm('\n确认提交并推送？输入 y 继续：'))) {
    say('已取消（文件改动保留在工作区）')
    process.exit(0)
  }

  // 4) 提交、打标签、推送
  run('git', ['add', '--', ...changed], { stdio: 'inherit' })
  run('git', ['commit', '-m', `chore(release): v${version}\n\n${summary}`], { stdio: 'inherit' })
  run('git', ['tag', `v${version}`])
  gitPush(['push', 'origin', 'main'], args.ghUser)
  gitPush(['push', 'origin', `v${version}`], args.ghUser)
  say(`✓ 已推送 main 与标签 v${version}`)
  if (!args.publish) {
    say('接下来手动：gh workflow run build-android.yml --ref main → 改 Release 说明 → gh workflow run ' + nextWorkflow)
    return
  }

  // 5) 等 Build & Release（标签触发）→ 触发安卓构建
  say('等待 Build & Release…')
  await waitForRun('build-release.yml', (r) => r.headBranch === `v${version}`, 'Build & Release')
  say('触发 Build Android…')
  gh(['workflow', 'run', 'build-android.yml', '--ref', 'main'])
  const androidSince = Date.now() - 60000
  await sleep(8000)
  await waitForRun('build-android.yml', (r) => r.event === 'workflow_dispatch', 'Build Android', androidSince)

  // 6) Release 说明按条写好（软件里「本次更新」就显示它）
  const notesFile = path.join(root, `.release-notes-${version}.md`)
  fs.writeFileSync(notesFile, renderReleaseNotes(version, from, notesRaw))
  gh(['release', 'edit', `v${version}`, '--repo', REPO, '--notes-file', notesFile])
  fs.rmSync(notesFile)

  // 7) 挂安卓包（带版本号 + 固定名两份）
  say('触发 Publish Mobile Assets…')
  gh(['workflow', 'run', `publish-mobile-stable-${version}.yml`, '--ref', 'main'])
  const publishSince = Date.now() - 60000
  await sleep(8000)
  await waitForRun(`publish-mobile-stable-${version}.yml`, (r) => r.event === 'workflow_dispatch', 'Publish Mobile Assets', publishSince)

  // 8) 下载并核对 SHA-256
  const desktop = path.join(process.env.USERPROFILE || process.env.HOME || root, 'Desktop')
  const dir = fs.existsSync(desktop) ? desktop : root
  const name = `SuperstarCheckin-${version}-stable-android.apk`
  gh(['release', 'download', `v${version}`, '--repo', REPO, '--pattern', name, '--dir', dir, '--clobber'])
  const file = path.join(dir, name)
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  const release = JSON.parse(gh(['api', `repos/${REPO}/releases/tags/v${version}`]).trim())
  const asset = release.assets.find((a) => a.name === name)
  const digest = String(asset?.digest || '').replace(/^sha256:/, '')
  say(`\nAPK：${file}`)
  say(`大小：${fs.statSync(file).size} 字节`)
  say(`SHA-256：${sha}`)
  if (digest && digest !== sha) die(`SHA-256 与 Release 资产摘要不一致（${digest}）`)
  say('✓ SHA-256 与 Release 资产摘要一致')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => die(String(e?.message || e)))
}
