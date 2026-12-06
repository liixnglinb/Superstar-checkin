/**
 * 控制台无状态纯组件函数（模块 14：SSR 模板函数式拆分）
 *
 * 设计原则：
 *   · 每个函数只负责「把数据变成一段 HTML 字符串」，无副作用、无状态、不读全局；
 *   · 统一走 esc() 转义，杜绝 XSS 与标签错位；
 *   · 交互一律用 data-* 钩子 + 事件委托，绝不写内联 onclick（CSP 是 script-src 'nonce-…'，
 *     内联处理器会被静默拦死）。
 */

export const ICONS = {
  // 矢量标记跟随当前主题，保证实心背景与勾选图案对比清晰。
  appMark: '<svg class="app-mark" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="104" fill="var(--brand-600)"/><path d="M148 264l74 78 142-168" fill="none" stroke="var(--ink-inverse)" stroke-width="78" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  courses: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14h1M14 20h1M18 18h3v3h-3z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>',
  server: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  winMin: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><path d="M2 6h8"/></svg>',
  winMax: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><rect x="2.5" y="2.5" width="7" height="7"/></svg>',
  winRestore: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><path d="M4.5 4.5V2.5h5v5h-2"/><rect x="2.5" y="4.5" width="5" height="5"/></svg>',
  winClose: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><path d="M2.8 2.8l6.4 6.4M9.2 2.8l-6.4 6.4"/></svg>',
  location: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="3"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3h16v18H4z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/></svg>',
  // 更新：方框加号（刻意不用下载箭头——用户明确要求更新提示里不要出现下载小箭头）
  update: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12h8M12 8v8"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 4 5v6c0 5.5 3.8 9.7 8 11 4.2-1.3 8-5.5 8-11V5z"/><path d="m9 12 2 2 4-4"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/></svg>',
  // 主题切换（侧栏底部）：月亮 = 深色默认档；太阳图标由控制台脚本内联持有
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
} as const

export function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function fmtTime(ts: any): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (sameDay) return `今天 ${hm}`
  const yest = new Date(now.getTime() - 86400000)
  if (d.toDateString() === yest.toDateString()) return `昨天 ${hm}`
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

export function modeText(mode: string): string {
  if (mode === 'im') return 'IM 实时监听'
  if (mode === 'poll') return '轮询监听'
  return '混合模式（轮询兜底）'
}

export function typeText(t: string): string {
  const map: Record<string, string> = { normal: '普通', qr: '二维码', location: '位置' }
  return map[t] || t
}

export function isSuccess(result: any): boolean {
  const text = String(result ?? '')
  return !/失败|未确认|未签到|unsuccessful|^failed\b/i.test(text) && (/^success(?:\s|\[|$)/i.test(text) || /签到成功|您已签到|✅/.test(text))
}

/** 统计方块：数值用等宽数字，配轻量次级上下文（如「成功率 98.4%」） */
export function renderStatCard(opts: { label: string; value: string | number; sub?: string; icon?: string; tone?: 'brand' | 'ok' | 'err' | 'neutral' }): string {
  const tone = opts.tone || 'neutral'
  const toneStyle: Record<string, string> = {
    brand: 'color:var(--brand-600);background:var(--brand-100)',
    ok: 'color:var(--status-ok-ink);background:var(--status-ok-bg)',
    err: 'color:var(--status-err-ink);background:var(--status-err-bg)',
    neutral: 'color:var(--ink-secondary);background:var(--bg-surface-sub)',
  }
  const ico = opts.icon
    ? `<span class="stat-box-ico" style="${toneStyle[tone]}">${opts.icon}</span>`
    : ''
  return `
    <div class="stat-box">
      <div class="stat-box-label"><span>${esc(opts.label)}</span>${ico}</div>
      <div class="stat-box-val">${esc(String(opts.value))}</div>
      ${opts.sub ? `<div class="stat-box-sub">${esc(opts.sub)}</div>` : ''}
    </div>`
}

/** 状态胶囊：is-ok / is-warn / is-err / is-idle / is-info（.is-info 样式见 VOYRA_COMPONENTS_CSS） */
export function renderStatusPill(type: 'ok' | 'warn' | 'err' | 'idle' | 'info', text: string, title?: string): string {
  const t = title ? ` title="${esc(title)}"` : ''
  return `<span class="status-pill is-${type}"${t}><span class="pill-dot"></span><span class="pill-text">${esc(text)}</span></span>`
}

/**
 * 服务端纯函数：渲染近 14 天内联 SVG 柱状图（零依赖自绘）。
 * 双柱（成功=语义绿 / 失败=语义红）+ 中线虚线 + 底部日期基线；
 * 空数据与极端密集数据都有兜底（maxVal 下限 5，柱宽有最小值）。
 */
export function renderTrendSvg(trend: Array<{ date: string; success: number; fail: number }> = []): string {
  const width = 640
  const height = 150
  const padLeft = 32
  const padBottom = 24
  const padTop = 16
  const padRight = 16

  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom

  const days = (trend || []).slice(-14)
  const hasData = days.some(d => (d.success || 0) + (d.fail || 0) > 0)

  const head = `
    <div class="trend-header">
      <div>
        <h3 class="trend-title">近 14 天签到走势</h3>
        <p class="trend-sub">绿色代表自动成功，红色代表需人工介入或失败</p>
      </div>
      <div class="trend-legend">
        <span><i class="legend-dot ok"></i>成功</span>
        <span><i class="legend-dot err"></i>异常/失败</span>
      </div>
    </div>`

  if (!hasData) {
    return `<div class="trend-card">${head}<div class="cell-empty" style="padding:26px 0">暂无签到数据，产生签到记录后自动生成趋势图</div></div>`
  }

  const maxVal = Math.max(5, ...days.map(d => (d.success || 0) + (d.fail || 0)))
  const stepX = plotW / Math.max(1, days.length)

  const sumSucc = days.reduce((a, d) => a + (d.success || 0), 0)
  const sumFail = days.reduce((a, d) => a + (d.fail || 0), 0)
  const maxDay = Math.max(...days.map(d => (d.success || 0) + (d.fail || 0)))
  const aria = `近 ${days.length} 天签到走势柱状图：成功 ${sumSucc} 次，失败 ${sumFail} 次，单日最高 ${maxDay} 次`

  const gridY1 = padTop + plotH * 0.5
  const gridY0 = padTop + plotH

  let barsHtml = ''
  let labelsHtml = ''

  days.forEach((d, i) => {
    const x = padLeft + i * stepX + (stepX * 0.15)
    const colW = Math.max(4, stepX * 0.7)
    const succ = d.success || 0
    const fail = d.fail || 0
    const total = succ + fail
    const totalH = (total / maxVal) * plotH
    const succH = total > 0 ? (succ / maxVal) * plotH : 0
    const failH = totalH - succH

    const yBase = gridY0
    const ySucc = yBase - succH
    const yFail = ySucc - failH

    let group = ''
    if (succH > 0) {
      group += `<rect x="${x.toFixed(1)}" y="${ySucc.toFixed(1)}" width="${colW.toFixed(1)}" height="${succH.toFixed(1)}" rx="1.5" style="fill:var(--status-ok-dot)"/>`
    }
    if (failH > 0) {
      group += `<rect x="${x.toFixed(1)}" y="${yFail.toFixed(1)}" width="${colW.toFixed(1)}" height="${failH.toFixed(1)}" rx="1.5" style="fill:var(--status-err-dot)"/>`
    }
    const dateLabel = (d.date || '').slice(5) || String(i + 1)
    // 柱体本身没有文字可读，悬停/读屏靠 <title> 报出当天数值
    if (group) barsHtml += `<g><title>${esc(dateLabel)} · 成功 ${succ} · 失败 ${fail}</title>${group}</g>`
    if (i % 2 === 0 || i === days.length - 1) {
      labelsHtml += `<text x="${(x + colW / 2).toFixed(1)}" y="${height - 6}" font-size="10" style="fill:var(--ink-tertiary)" font-family="var(--font-mono)" text-anchor="middle">${esc(dateLabel)}</text>`
    }
  })

  return `
    <div class="trend-card">
      ${head}
      <div class="svg-container">
        <svg viewBox="0 0 ${width} ${height}" class="trend-svg" role="img" aria-label="${esc(aria)}">
          <line x1="${padLeft}" y1="${gridY1}" x2="${width - padRight}" y2="${gridY1}" stroke="var(--line-dim)" stroke-dasharray="3 3"/>
          <line x1="${padLeft}" y1="${gridY0}" x2="${width - padRight}" y2="${gridY0}" stroke="var(--line-strong)"/>
          <text x="${padLeft - 6}" y="${gridY1 + 3}" font-size="9" font-family="var(--font-mono)" style="fill:var(--ink-tertiary)" text-anchor="end">${Math.round(maxVal / 2)}</text>
          <text x="${padLeft - 6}" y="${padTop + 6}" font-size="9" font-family="var(--font-mono)" style="fill:var(--ink-tertiary)" text-anchor="end">${maxVal}</text>
          ${barsHtml}
          ${labelsHtml}
        </svg>
      </div>
    </div>`
}

/** 最近活动流水表行（总览页与历史页共用） */
export function renderRecentRows(recent: Array<any>): string {
  const list = recent || []
  if (!list.length) return `<tr><td colspan="4" class="cell-empty">还没有签到记录</td></tr>`
  return list.map((r: any) => {
    const ok = isSuccess(r.result)
    const badge = ok
      ? '<span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">成功</span></span>'
      : '<span class="status-pill is-err"><span class="pill-dot"></span><span class="pill-text">失败</span></span>'
    return `
      <tr class="history-row" data-ok="${ok ? '1' : '0'}" data-type="${esc(String(r.type || ''))}">
        <td class="cell-sub" data-label="时间">${esc(fmtTime(r.timestamp))}</td>
        <td class="cell-main" data-label="课程">${esc(r.courseName || '未知课程')}</td>
        <td class="cell-sub" data-label="类型">${esc(typeText(r.type))}</td>
        <td class="cell-sub" data-label="结果">${badge}</td>
      </tr>`
  }).join('')
}

export interface CourseRowCtx {
  watching: boolean
  fails: number
  runtimeReady: boolean
  accountsEmpty: boolean
  cookieValid?: boolean
  listening?: boolean
  window?: { known: boolean; text: string; samples: number }
  isRetired?: boolean
}

/**
 * 课程行：状态 Pill 完整语义闭环 + 静音开关（乐观更新由客户端处理）。
 * 技术 ID 收敛为次级可复制标签，释放主视线给「上课时段 / 状态」。
 */
export function renderCourseRow(course: { courseName: string; courseId: number | string; classId: number | string }, ctx: CourseRowCtx): string {
  const cid = String(course.courseId)
  let pill: string
  if (!ctx.watching) {
    pill = renderStatusPill('idle', ctx.isRetired ? '已结课停用' : '已手动暂停')
  } else if (!ctx.runtimeReady) {
    pill = renderStatusPill('warn', ctx.accountsEmpty ? '未配置账号' : ctx.cookieValid === false ? '登录需核验' : '已暂停监听')
  } else if (ctx.fails >= 3) {
    pill = renderStatusPill('err', `扫描异常 (${ctx.fails})`, '近期轮询多次失败，多为瞬时网络或网关限流，已自动重试；持续异常可点击「重新拉取课程列表」')
  } else if (ctx.window && ctx.window.known) {
    pill = renderStatusPill('ok', '监控中')
  } else {
    pill = renderStatusPill('ok', '监控中')
  }

  const w = ctx.window
  const windowCell = w
    ? (w.known
      ? `<span class="window-pill" title="共 ${w.samples} 次观测；仅此时段轮询（另有每日兜底扫描）">${ICONS.clock}<span>${esc(w.text)}</span></span>`
      : `<span class="window-pill is-soft" title="观测不足，暂按全天轮询；积累 ${w.samples} 次后自动收敛">${ICONS.clock}<span>${esc(w.text)}</span></span>`)
    : '<span class="cell-sub">—</span>'

  return `
    <tr class="course-row" data-course-id="${esc(cid)}">
      <td class="col-course-main">
        <div class="course-name-line"><span class="course-title">${esc(course.courseName)}</span></div>
        <div class="course-sub-line">
          <button type="button" class="mono-meta" data-copy="${esc(cid)}" title="点击复制 CourseID">CID: ${esc(cid)}</button>
          <button type="button" class="mono-meta" data-copy="${esc(String(course.classId))}" title="点击复制 ClassID">班级: ${esc(String(course.classId))}</button>
        </div>
      </td>
      <td class="col-course-window" data-label="签到时段">${windowCell}</td>
      <td class="col-course-status" data-label="状态">${pill}</td>
      <td class="col-course-actions" data-label="监听">
        <label class="switch-control" title="切换此课程监听状态">
          <input type="checkbox" ${ctx.watching ? 'checked' : ''} data-cid="${esc(cid)}" aria-label="切换课程监听">
          <span class="switch-track"></span>
        </label>
        <button type="button" class="btn-subtle-icon" data-detail="${esc(course.courseName)}" title="查看历史记录与备注" aria-label="查看课程详情">${ICONS.more}</button>
      </td>
    </tr>`
}

/** 账号行（总览页运行卡片） */
export function renderAccountRow(a: { username: string; name?: string; schoolname?: string }, opts?: { primary?: boolean }): string {
  const nm = a.name || a.username || '?'
  return `
    <div class="acct-row">
      <span class="acct-avatar">${esc(nm.slice(0, 1))}</span>
      <div class="acct-info">
        <div class="acct-name">${esc(nm)}${opts?.primary ? ' <span class="status-pill is-ok"><span class="pill-dot"></span><span class="pill-text">主账号</span></span>' : ''}</div>
        <div class="acct-sub">${esc(a.schoolname || '')} · ${esc(a.username)}</div>
      </div>
    </div>`
}

// ============================================================================
// 共享组件（UI 重设计，桌面 SSR 与移动端共用同一套 class 命名与结构）
// 样式见本文件末尾的 VOYRA_COMPONENTS_CSS（只用 voyra-ui.ts 的令牌，
// 不写第二份数值）。移动端在 styles.css 里用同一批 class 名写样式。
// 交互一律用 data-* 钩子 + 事件委托，不写内联 onclick。
// ============================================================================

import type { RecordSource, RecordStatus } from '../types'

export type ButtonVariant = 'primary' | 'secondary' | 'danger'

/**
 * 按钮：主要（青绿实心，每屏只一个）/ 次要（描边）/ 危险（红字红框红底）。
 * 移动端最小 44px 点击区由 CSS 的 (pointer: coarse) 规则保证。
 */
export function renderButton(opts: {
  label: string
  variant?: ButtonVariant
  type?: 'button' | 'submit'
  disabled?: boolean
  /** 业务钩子，如 data-action="open-chaoxing"，由事件委托接管 */
  attrs?: string
  icon?: string
}): string {
  const variant = opts.variant || 'secondary'
  const disabled = opts.disabled ? ' disabled aria-disabled="true"' : ''
  const attrs = opts.attrs ? ` ${opts.attrs}` : ''
  const icon = opts.icon ? `<span class="btn-ico" aria-hidden="true">${opts.icon}</span>` : ''
  return `<button type="${opts.type || 'button'}" class="btn btn-${variant}"${disabled}${attrs}>${icon}<span>${esc(opts.label)}</span></button>`
}

/** 卡片/面板：标题 + 副文案 + 右侧操作 + 内容区；无标题时只渲染内容区 */
export function renderCard(opts: {
  title?: string
  sub?: string
  actions?: string
  body: string
  className?: string
}): string {
  const head = opts.title
    ? `<div class="card-head"><div><h3 class="card-title">${esc(opts.title)}</h3>${opts.sub ? `<p class="card-sub">${esc(opts.sub)}</p>` : ''}</div>${opts.actions ? `<div class="card-actions">${opts.actions}</div>` : ''}</div>`
    : ''
  const cls = opts.className ? ` card ${esc(opts.className)}` : ' card'
  return `<section class="${cls.trim()}">${head}<div class="card-body">${opts.body}</div></section>`
}

/** 输入框：label + input + 可选 hint；错误态由调用方加 class="is-err" 并配文字说明 */
export function renderField(opts: {
  id: string
  label: string
  type?: string
  value?: string
  placeholder?: string
  hint?: string
  required?: boolean
  attrs?: string
}): string {
  const req = opts.required ? ' required aria-required="true"' : ''
  const hint = opts.hint ? `<p class="field-hint" id="${esc(opts.id)}-hint">${esc(opts.hint)}</p>` : ''
  const describedBy = opts.hint ? ` aria-describedby="${esc(opts.id)}-hint"` : ''
  return `<div class="field">
    <label class="field-label" for="${esc(opts.id)}">${esc(opts.label)}${opts.required ? ' <span class="field-req" aria-hidden="true">*</span>' : ''}</label>
    <input class="input" id="${esc(opts.id)}" name="${esc(opts.id)}" type="${esc(opts.type || 'text')}" value="${esc(opts.value ?? '')}"${opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : ''}${req}${describedBy}${opts.attrs ? ` ${opts.attrs}` : ''}>
    ${hint}
  </div>`
}

/** 下拉框：label + select；选项一律由调用方传入，不读全局 */
export function renderSelect(opts: {
  id: string
  label: string
  options: Array<{ value: string; label: string; selected?: boolean }>
  hint?: string
  attrs?: string
}): string {
  const items = (opts.options || []).map((o) =>
    `<option value="${esc(o.value)}"${o.selected ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
  const hint = opts.hint ? `<p class="field-hint" id="${esc(opts.id)}-hint">${esc(opts.hint)}</p>` : ''
  const describedBy = opts.hint ? ` aria-describedby="${esc(opts.id)}-hint"` : ''
  return `<div class="field">
    <label class="field-label" for="${esc(opts.id)}">${esc(opts.label)}</label>
    <select class="select input" id="${esc(opts.id)}" name="${esc(opts.id)}"${describedBy}${opts.attrs ? ` ${opts.attrs}` : ''}>${items}</select>
    ${hint}
  </div>`
}

/**
 * 模态框（桌面）：遮罩 + 居中卡片。
 * 关闭：点遮罩（[data-dialog-mask]，点中遮罩本身才关）、点 [data-dialog-close]、
 * 按 Esc（VOYRA_UI_JS 的模态框契约处理焦点闭环与 Esc）；打开后焦点由契约管理。
 */
export function renderModal(opts: {
  id: string
  title: string
  body: string
  actions?: string
}): string {
  return `<div class="modal-mask" data-dialog-mask data-dialog-id="${esc(opts.id)}" hidden>
    <div class="modal modal-box" role="dialog" aria-modal="true" aria-labelledby="${esc(opts.id)}-title">
      <div class="modal-head">
        <h2 class="modal-title" id="${esc(opts.id)}-title">${esc(opts.title)}</h2>
        <button type="button" class="modal-close" data-dialog-close aria-label="关闭弹窗">${ICONS.x}</button>
      </div>
      <div class="modal-body">${opts.body}</div>
      ${opts.actions ? `<div class="modal-foot">${opts.actions}</div>` : ''}
    </div>
  </div>`
}

/**
 * 底部弹层（移动端，桌面窄屏也可复用）：遮罩 + 底部上滑卡片。
 * 与模态框同一套关闭契约（遮罩 / [data-dialog-close] / Esc），
 * 顶部有可见的拖动手柄与关闭按钮，不依赖手势。
 */
export function renderSheet(opts: {
  id: string
  title: string
  body: string
  actions?: string
}): string {
  return `<div class="modal-mask sheet-mask" data-dialog-mask data-dialog-id="${esc(opts.id)}" hidden>
    <div class="modal sheet" role="dialog" aria-modal="true" aria-labelledby="${esc(opts.id)}-title">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="modal-head">
        <h2 class="modal-title" id="${esc(opts.id)}-title">${esc(opts.title)}</h2>
        <button type="button" class="modal-close" data-dialog-close aria-label="关闭弹层">${ICONS.x}</button>
      </div>
      <div class="modal-body">${opts.body}</div>
      ${opts.actions ? `<div class="modal-foot">${opts.actions}</div>` : ''}
    </div>
  </div>`
}

/** 记录核对状态 pill：已提醒=绿 / 我已记录=蓝（信息）/ 待核对=黄；只用三词，不另造 */
export function renderRecordStatusPill(status: RecordStatus): string {
  const map: Record<RecordStatus, 'ok' | 'info' | 'warn'> = {
    '已提醒': 'ok',
    '我已记录': 'info',
    '待核对': 'warn',
  }
  return renderStatusPill(map[status] || 'warn', status)
}

/** 记录来源 pill：本人记录=灰 / 官方确认=绿（只在真的拿到可信来源时出现） */
export function renderSourcePill(source: RecordSource): string {
  return source === '官方确认'
    ? renderStatusPill('ok', '官方确认')
    : renderStatusPill('idle', '本人记录')
}

/** 空状态块：标题 + 说明 + 可选操作；加载失败 / 空课表 / 无记录三态文案由调用方定 */
export function renderEmptyState(opts: {
  icon?: string
  title: string
  desc?: string
  action?: string
}): string {
  return `<div class="empty-state">
    ${opts.icon ? `<div class="empty-ico" aria-hidden="true">${opts.icon}</div>` : ''}
    <p class="empty-title">${esc(opts.title)}</p>
    ${opts.desc ? `<p class="empty-desc">${esc(opts.desc)}</p>` : ''}
    ${opts.action ? `<div class="empty-action">${opts.action}</div>` : ''}
  </div>`
}

/** Toast 容器：固定挂在页面末尾，aria-live 让读屏报出消息；内容由 JS 动态插 renderToast */
export function renderToastRegion(): string {
  return `<div class="toast-region" aria-live="polite" aria-atomic="false" data-toast-region></div>`
}

/** 单条 Toast：tone 只决定配色与圆点，文字本身必须说清结果 */
export function renderToast(opts: {
  id?: string
  message: string
  tone?: 'ok' | 'warn' | 'err' | 'info'
}): string {
  const tone = opts.tone || 'info'
  const id = opts.id ? ` id="${esc(opts.id)}"` : ''
  return `<div class="toast is-${tone}" role="status"${id}><span class="pill-dot" aria-hidden="true"></span><span>${esc(opts.message)}</span></div>`
}

/** 骨架屏：加载占位，aria-hidden + 读屏只读「加载中」 */
export function renderSkeleton(opts?: { lines?: number; title?: boolean }): string {
  const lines = Math.max(1, opts?.lines ?? 3)
  const title = opts?.title ? '<div class="skel skel-title"></div>' : ''
  const rows = Array.from({ length: lines }, () => '<div class="skel skel-line"></div>').join('')
  return `<div class="skel-wrap" aria-hidden="true">${title}${rows}</div><span class="sr-only">加载中</span>`
}

/** 演示数据标记：凡是演示内容都挂这个 pill，与真实数据一眼区分 */
export function renderDemoBadge(): string {
  return `<span class="demo-badge">演示数据</span>`
}

/**
 * 共享组件样式（只用 voyra-ui.ts 的令牌，不写第二份数值）。
 *
 * 接线：桌面由集成方在 console-ui.ts 里拼 `${VOYRA_COMPONENTS_CSS}`（与
 * `${VOYRA_UI_CSS}` 同一处）；移动端在 styles.css 里用同一批 class 名。
 * .status-pill 的基础样式仍在 console-ui.ts / styles.css 各自保留，
 * 这里只补新增的 .is-info 变体。
 */
export const VOYRA_COMPONENTS_CSS = `
/* ---------- 按钮：主要 / 次要 / 危险 ---------- */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-2);
  min-height: 36px; padding: var(--sp-2) var(--sp-4); border-radius: var(--r-xs);
  border: 1px solid transparent; font: inherit; font-size: var(--text-sm); font-weight: 600;
  line-height: 1.4; cursor: pointer; user-select: none; white-space: nowrap;
  transition: background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out); }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.btn-primary { background: var(--brand-600); color: var(--ink-inverse); }
.btn-primary:hover:not(:disabled) { background: var(--brand-700); }
.btn-secondary { background: var(--bg-surface); color: var(--ink-primary); border-color: var(--line-strong); }
.btn-secondary:hover:not(:disabled) { background: var(--bg-surface-hover); }
.btn-danger { background: var(--status-err-bg); color: var(--status-err-ink); border-color: var(--status-err-line); }
.btn-danger:hover:not(:disabled) { background: var(--status-err-line); }
.btn-ico { display: inline-flex; width: 16px; height: 16px; }
.btn-ico svg { width: 100%; height: 100%; }

/* ---------- 卡片 / 面板 ---------- */
.card { background: var(--bg-surface); border: 1px solid var(--line-dim); border-radius: var(--r-lg); padding: var(--sp-4); }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3); margin-bottom: var(--sp-3); }
.card-title { margin: 0; font-size: var(--text-base); font-weight: 600; color: var(--ink-primary); }
.card-sub { margin: var(--sp-1) 0 0; font-size: var(--text-xs); color: var(--ink-tertiary); }
.card-actions { display: flex; gap: var(--sp-2); flex-shrink: 0; }
.card-body { color: var(--ink-primary); }

/* ---------- 输入框 / 下拉 ---------- */
.field { display: flex; flex-direction: column; gap: var(--sp-1); margin-bottom: var(--sp-3); }
.field-label { font-size: var(--text-sm); font-weight: 600; color: var(--ink-primary); }
.field-req { color: var(--status-err-dot); }
.input { width: 100%; min-height: 40px; padding: var(--sp-2) var(--sp-3);
  background: var(--bg-surface-sub); border: 1px solid var(--line-strong); border-radius: var(--r-xs);
  font: inherit; font-size: var(--text-sm); color: var(--ink-primary); }
.input::placeholder { color: var(--ink-tertiary); }
.input:focus { outline: none; border-color: var(--brand-600); background: var(--bg-surface); }
.input.is-err { border-color: var(--status-err-dot); }
select.input { appearance: none; background-image: linear-gradient(45deg, transparent 50%, var(--ink-tertiary) 50%), linear-gradient(135deg, var(--ink-tertiary) 50%, transparent 50%);
  background-position: calc(100% - 18px) 50%, calc(100% - 13px) 50%; background-size: 5px 5px; background-repeat: no-repeat; padding-right: var(--sp-8); }
.field-hint { margin: 0; font-size: var(--text-xs); color: var(--ink-tertiary); }

/* ---------- 模态框 / 底部弹层（共用关闭契约） ---------- */
.modal-mask { position: fixed; inset: 0; z-index: var(--z-modal); display: flex; align-items: center; justify-content: center;
  padding: var(--sp-4); background: rgba(16, 23, 27, .55); }
.modal-mask[hidden] { display: none !important; }
.modal-box { width: min(560px, 100%); max-height: calc(100vh - var(--sp-8)); overflow: auto;
  background: var(--bg-surface); border: 1px solid var(--line-dim); border-radius: var(--r-xl); box-shadow: var(--shadow-modal); }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3);
  padding: var(--sp-4) var(--sp-4) var(--sp-3); }
.modal-title { margin: 0; font-size: var(--text-md); font-weight: 600; color: var(--ink-primary); }
.modal-close { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
  width: 32px; height: 32px; border: 1px solid transparent; border-radius: var(--r-xs);
  background: transparent; color: var(--ink-secondary); cursor: pointer; }
.modal-close:hover { background: var(--bg-surface-hover); color: var(--ink-primary); }
.modal-close svg { width: 18px; height: 18px; }
.modal-body { padding: 0 var(--sp-4) var(--sp-4); font-size: var(--text-sm); color: var(--ink-primary); }
.modal-foot { display: flex; justify-content: flex-end; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4);
  border-top: 1px solid var(--line-dim); }
.sheet-mask { align-items: flex-end; padding: 0; }
.sheet { width: 100%; max-width: 640px; max-height: 85vh; overflow: auto;
  background: var(--bg-surface); border: 1px solid var(--line-dim); border-bottom: none;
  border-radius: var(--r-xl) var(--r-xl) 0 0; box-shadow: var(--shadow-modal); }
.sheet-grabber { width: 36px; height: 4px; margin: var(--sp-2) auto 0; border-radius: var(--r-full); background: var(--line-strong); }

/* ---------- 状态 pill：补 is-info（基础样式在 console-ui.ts / styles.css） ---------- */
.status-pill.is-info { background: var(--status-info-bg); border-color: var(--status-info-line); color: var(--status-info-ink); }
.status-pill.is-info .pill-dot { background: var(--status-info-dot); }

/* ---------- 空状态 ---------- */
.empty-state { display: flex; flex-direction: column; align-items: center; text-align: center;
  padding: var(--sp-8) var(--sp-4); color: var(--ink-secondary); }
.empty-ico { width: 40px; height: 40px; margin-bottom: var(--sp-3); color: var(--ink-tertiary); }
.empty-ico svg { width: 100%; height: 100%; }
.empty-title { margin: 0 0 var(--sp-1); font-size: var(--text-base); font-weight: 600; color: var(--ink-primary); }
.empty-desc { margin: 0; font-size: var(--text-sm); color: var(--ink-tertiary); }
.empty-action { margin-top: var(--sp-4); }

/* ---------- Toast ---------- */
.toast-region { position: fixed; left: 50%; bottom: var(--sp-6); z-index: var(--z-toast);
  transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: var(--sp-2);
  width: min(480px, calc(100vw - var(--sp-8))); pointer-events: none; }
.toast { display: flex; align-items: center; gap: var(--sp-2); width: 100%;
  padding: var(--sp-3) var(--sp-4); border-radius: var(--r-md); border: 1px solid var(--line-strong);
  background: var(--bg-surface); color: var(--ink-primary); font-size: var(--text-sm);
  box-shadow: var(--shadow-md); pointer-events: auto; }
.toast.is-ok { border-color: var(--status-ok-line); }
.toast.is-ok .pill-dot { background: var(--status-ok-dot); }
.toast.is-warn { border-color: var(--status-warn-line); }
.toast.is-warn .pill-dot { background: var(--status-warn-dot); }
.toast.is-err { border-color: var(--status-err-line); }
.toast.is-err .pill-dot { background: var(--status-err-dot); }
.toast.is-info { border-color: var(--status-info-line); }
.toast.is-info .pill-dot { background: var(--status-info-dot); }

/* ---------- 骨架屏 ---------- */
.skel-wrap { display: flex; flex-direction: column; gap: var(--sp-2); }
.skel { border-radius: var(--r-xs); background: var(--bg-surface-sub); animation: skel-pulse 1.4s var(--ease-out) infinite; }
.skel-title { height: 20px; width: 45%; }
.skel-line { height: 14px; width: 100%; }
.skel-line:last-child { width: 70%; }
@keyframes skel-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }

/* ---------- 演示数据标记 ---------- */
.demo-badge { display: inline-flex; align-items: center; padding: 2px var(--sp-2); border-radius: var(--r-full);
  background: var(--status-info-bg); border: 1px solid var(--status-info-line);
  color: var(--status-info-ink); font-size: var(--text-2xs); font-weight: 600; }

/* ---------- 移动端最小点击区：粗指针设备上控件不小于 44px ---------- */
@media (pointer: coarse) {
  .btn { min-height: var(--tap-min); }
  .input { min-height: var(--tap-min); }
  .modal-close { width: var(--tap-min); height: var(--tap-min); }
}
`
