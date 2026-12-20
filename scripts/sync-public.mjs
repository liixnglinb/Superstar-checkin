#!/usr/bin/env node
/**
 * 把更新日志、版本信息与 README 最新更新说明同步到公开仓库（30 颗星的 Superstar-checkin）。
 *
 * 用法（在仓库根目录执行）：
 *   PUBLIC_REPO_TOKEN=xxx node scripts/sync-public.mjs --apk mobile/SuperstarCheckin-3.26.12-stable-android.apk
 *   或者不传 APK，直接指定已有安装包信息：--size 4968326 --sha <sha256>
 *
 * CI 在构建校验通过后自动调用本脚本；每次成功构建都会在公开仓库留下一次文档/版本信息提交，
 * 源码仍留在私有仓库，不对外公开。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC_REPO = process.env.PUBLIC_REPO || 'liixnglinb/Superstar-checkin'
const BRANCH = process.env.PUBLIC_BRANCH || 'main'
const TOKEN = process.env.PUBLIC_REPO_TOKEN || process.env.GH_TOKEN || ''

const args = process.argv.slice(2)
const argOf = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] || '' : ''
}

if (!TOKEN) {
  console.error('缺少 PUBLIC_REPO_TOKEN / GH_TOKEN，无法同步公开仓库')
  process.exit(1)
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const versionName = (read('mobile/src/version.ts').match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/) || [])[1]
const versionCode = Number(JSON.parse(read('mobile/version.json')).versionCode)
if (!versionName || !Number.isFinite(versionCode)) {
  console.error('读取版本号失败（mobile/src/version.ts / mobile/version.json）')
  process.exit(1)
}
const tag = `v${versionName}`
const apkFile = `SuperstarCheckin-${versionName}-stable-android.apk`
const apkPath = argOf('--apk')
let apkSize = Number(argOf('--size') || 0)
let apkSha256 = (argOf('--sha') || '').toLowerCase()
if (apkPath) {
  const buf = fs.readFileSync(path.resolve(ROOT, apkPath))
  apkSize = buf.length
  apkSha256 = crypto.createHash('sha256').update(buf).digest('hex')
}

const apiBase = `https://api.github.com/repos/${PUBLIC_REPO}`
async function api(url, options = {}) {
  const res = await fetch(url.startsWith('http') ? url : `${apiBase}${url}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'superstar-checkin-release-sync',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} ${url}: ${(data && data.message) || text.slice(0, 200)}`)
  }
  return data
}

// CI 重新构建同一版本时，若公开 Release 已存在同版本安装包，以 Release 资产的 size/digest 为准，
// 避免重编 APK 哈希变化导致 version.json 与线上安装包不一致。
if (args.includes('--prefer-release')) {
  try {
    const rel = await api(`/releases/tags/${tag}`)
    const asset = (rel.assets || []).find((a) => a.name === apkFile)
    if (asset) {
      if (asset.size) apkSize = asset.size
      const digest = String(asset.digest || '').replace(/^sha256:/, '').toLowerCase()
      if (/^[a-f0-9]{64}$/.test(digest)) apkSha256 = digest
    }
  } catch (e) {
    if (!String(e.message).includes('404')) throw e
  }
}
if (!apkSize || !apkSha256) {
  console.error('缺少安装包信息：请传 --apk <文件> 或同时传 --size 与 --sha')
  process.exit(1)
}

function getContent(remotePath) {
  return api(`/contents/${remotePath}?ref=${BRANCH}`)
    .then((data) => Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8'))
    .catch((e) => {
      if (String(e.message).includes('404')) return null
      throw e
    })
}

function latestReadmeSection(readme) {
  const start = readme.search(/^### v\d/m)
  if (start < 0) throw new Error('本地 README 找不到最新版本小节（### v...）')
  const rest = readme.slice(start)
  const next = rest.slice(1).search(/^### v\d/m)
  const dash = rest.slice(1).search(/^---\s*$/m)
  let end = rest.length
  if (next >= 0) end = Math.min(end, next + 1)
  if (dash >= 0) end = Math.min(end, dash + 1)
  return rest.slice(0, end).trim()
}

function buildPublicReadme(oldReadme) {
  if (!oldReadme) throw new Error('公开仓库缺少 README.md')
  let md = oldReadme

  // 1) 下载表里的安装包文件名统一换成本次版本
  md = md.replace(/SuperstarCheckin-[0-9][0-9A-Za-z.\-]*-stable-android\.apk/g, apkFile)

  // 2) 更新日志一节里补上完整日志与版本信息入口（只加一次）
  const note = `完整更新日志见 [CHANGELOG.md](CHANGELOG.md)，当前版本号与安装包信息见 [version.json](version.json)。`
  if (!md.includes('[CHANGELOG.md](CHANGELOG.md)')) {
    md = md.replace(/(以下为当前最新版本的更新说明；[^\n]*\n)/, `$1\n${note}\n`)
  }

  // 3) 用本地 README 的最新版本小节替换公开 README 更新日志里的最新一节
  const latest = latestReadmeSection(read('README.md'))
  const logHeading = md.indexOf('## 📝 更新日志')
  if (logHeading < 0) throw new Error('公开 README 缺少「## 📝 更新日志」')
  const secStart = md.indexOf('### v', logHeading)
  if (secStart < 0) throw new Error('公开 README 更新日志里没有版本小节')
  const secTail = md.slice(secStart)
  const dashMatch = secTail.match(/\n---\s*\n/)
  if (!dashMatch || dashMatch.index == null) throw new Error('公开 README 更新日志小节结尾缺少 ---')
  md = md.slice(0, secStart) + latest + '\n' + secTail.slice(dashMatch.index)
  return md
}

const changelog = read('CHANGELOG.md')
const versionInfo = {
  name: '学习通签到助手',
  packageName: 'com.liixnglinb.chaoxingcheckin',
  versionName,
  versionCode,
  apkFile,
  apkSize,
  apkSha256,
  downloadUrl: `https://github.com/${PUBLIC_REPO}/releases/latest/download/${apkFile}`,
  releaseUrl: `https://github.com/${PUBLIC_REPO}/releases/tag/${tag}`,
  syncedAt: new Date().toISOString(),
}
const versionJson = JSON.stringify(versionInfo, null, 2) + '\n'

const versionOnly = args.includes('--version-only')
const updates = []
if (!versionOnly) {
  const oldReadme = await getContent('README.md')
  const newReadme = buildPublicReadme(oldReadme)
  const oldChangelog = await getContent('CHANGELOG.md')
  if (newReadme !== oldReadme) updates.push(['README.md', newReadme])
  if (changelog !== oldChangelog) updates.push(['CHANGELOG.md', changelog])
}
const oldVersionJson = await getContent('version.json')
if (versionJson !== oldVersionJson) updates.push(['version.json', versionJson])
if (!updates.length) {
  console.log('[sync-public] 仓库版本信息无变化，跳过提交')
  process.exit(0)
}

const ref = await api(`/git/ref/heads/${BRANCH}`)
const parentSha = ref.object.sha
const parentCommit = await api(`/git/commits/${parentSha}`)
const tree = []
for (const [remotePath, content] of updates) {
  const blob = await api('/git/blobs', {
    method: 'POST',
    body: JSON.stringify({ content, encoding: 'utf-8' }),
  })
  tree.push({ path: remotePath, mode: '100644', type: 'blob', sha: blob.sha })
}
const newTree = await api('/git/trees', {
  method: 'POST',
  body: JSON.stringify({ base_tree: parentCommit.tree.sha, tree }),
})
const author = {
  name: process.env.PUBLIC_COMMIT_NAME || 'liixnglinb',
  email: process.env.PUBLIC_COMMIT_EMAIL || 'lixingli1024@qq.com',
}
const newCommit = await api('/git/commits', {
  method: 'POST',
  body: JSON.stringify({
    message: `chore(release): 同步 ${tag} 更新日志与版本信息`,
    tree: newTree.sha,
    parents: [parentSha],
    author,
    committer: author,
  }),
})
await api(`/git/refs/heads/${BRANCH}`, {
  method: 'PATCH',
  body: JSON.stringify({ sha: newCommit.sha, force: false }),
})
console.log(`[sync-public] 已提交 ${tag} 更新日志与版本信息：${newCommit.sha}`)
console.log(`[sync-public] 更新文件：${updates.map((u) => u[0]).join(', ')}`)
