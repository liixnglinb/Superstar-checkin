/**
 * 更新内容按条展示：说明行 / 提交标题 → 带标签的条目。
 *
 * 桌面端（src/server/console-ui.ts 的页面脚本）与安卓端（mobile/src/update.ts）共用这一份。
 * 以前两边各写一份，桌面端那份在模板字符串里被吞过一次反斜杠（版本号过滤正则失效），
 * 所以收成单一来源：桌面端把这里的函数源码嵌进页面脚本，安卓端直接 import。
 * 改了规则只需要改这一个文件；tests/release-notes-shared.test.js 会核对两端行为一致。
 */
export type NoteTag = '新增' | '修复' | '优化' | '其它'
export interface NoteItem {
  tag: NoteTag
  text: string
}

/**
 * 注意：这个函数会被原样嵌进桌面端的页面脚本（console-ui.ts 用 parseNoteItems.toString()），
 * 所以必须自包含——不引用任何外部变量、模块或辅助函数。
 */
export function parseNoteItems(text: string): NoteItem[] {
  const out: NoteItem[] = []
  for (const raw of String(text || '').split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    // 「**Full Changelog**: …」是 GitHub 自动加的尾巴，不是更新内容（调用方剥没剥都兜住）
    if (/^\**full changelog\b/i.test(trimmed)) continue
    let line = trimmed.replace(/^[·•\-*+]\s*/, '').trim()
    if (!line) continue
    if (/^full changelog/i.test(line)) continue
    let tag: NoteTag = '其它'
    const m = /^(feat|fix|perf|refactor|docs|chore|build|ci|style|revert)(\([^)]*\))?\s*[:：]\s*(.+)$/i.exec(line)
    if (m) {
      const kind = m[1].toLowerCase()
      tag = kind === 'feat' ? '新增' : kind === 'fix' ? '修复' : kind === 'perf' ? '优化' : '其它'
      line = m[3].trim()
    } else if (/^(修复|修正|修好|fix)/i.test(line)) tag = '修复'
    else if (/^(新增|添加|支持|feat)/i.test(line)) tag = '新增'
    else if (/^(优化|提速|perf)/i.test(line)) tag = '优化'
    if (!line) continue
    // 发版提交（chore(release): v3.21.2）剥掉前缀后只剩一个版本号，对用户没意义
    if (/^v?\d+\.\d+\.\d+$/i.test(line)) continue
    out.push({ tag, text: line })
  }
  return out
}
