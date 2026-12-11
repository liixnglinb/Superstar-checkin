/**
 * 全局签到状态
 *
 * 解决两个原有缺陷：
 * 1. IM 监听器与轮询监听器各自维护去重集合，hybrid 模式下同一次签到可能被两个监听器各签一次。
 *    这里提供跨监听器共享的「已处理 aid 集合」。
 * 2. 原 index.ts 用单个全局变量 `pendingQrAid` 记录待处理的二维码签到，同时出现多个时会互相覆盖。
 *    这里改用 Map，支持并发的二维码签到，并可在多待办中取最近一个。
 */

// ===================== 去重（跨监听器共享） =====================

import * as fs from 'fs'
import * as path from 'path'
import { writeFileAtomic } from '../utils/fs'
import { logger } from '../utils/logger'

const processedAids = new Set<string>()

const MAX_PROCESSED_AIDS = 5000

function trimProcessedAids(): void {
  while (processedAids.size > MAX_PROCESSED_AIDS) {
    const oldest = processedAids.values().next().value
    if (!oldest) break
    processedAids.delete(oldest)
  }
}

/** 标记某次签到活动已处理，返回之前是否已被处理（true=重复） */
export function markProcessed(aid: string): boolean {
  if (processedAids.has(aid)) return true
  processedAids.add(aid)
  trimProcessedAids()
  scheduleStatePersist()
  return false
}

export function isProcessed(aid: string): boolean {
  return processedAids.has(aid)
}

/** 撤销已处理标记（签到失败后调用，允许后续轮询/IM 重试） */
export function unmarkProcessed(aid: string): void {
  processedAids.delete(aid)
  scheduleStatePersist()
}

// ===================== 失败重试计数 =====================
// 撤销标记后 poll 每轮都会重新发现该签到，若不限次会无限重试。
// 这里为每个 aid 记录失败次数，超过上限后不再撤销标记（放弃重试）。

const MAX_FAIL_RETRY = 3
/** 失败计数也会写进状态文件，不设上限会随学期无限膨胀 */
const MAX_FAIL_KEYS = 500
const failCounts = new Map<string, number>()

/** 记录一次签到处理失败，返回累计失败次数 */
export function recordFail(aid: string): number {
  const n = (failCounts.get(aid) || 0) + 1
  failCounts.delete(aid)
  failCounts.set(aid, n)
  if (failCounts.size > MAX_FAIL_KEYS) {
    for (const k of Array.from(failCounts.keys()).slice(0, failCounts.size - MAX_FAIL_KEYS)) failCounts.delete(k)
  }
  scheduleStatePersist()
  return n
}

/** 是否仍允许重试（失败次数未超上限） */
export function shouldRetryFail(aid: string): boolean {
  return (failCounts.get(aid) || 0) < MAX_FAIL_RETRY
}

/** 签到成功或放弃后清除失败计数 */
export function clearFail(aid: string): void {
  failCounts.delete(aid)
  scheduleStatePersist()
}

/** 防止内存无限增长：只保留最近 N 条 */
export function trimProcessed(max = 1000): void {
  if (processedAids.size <= max) return
  const arr = Array.from(processedAids)
  processedAids.clear()
  for (const aid of arr.slice(-max)) processedAids.add(aid)
  scheduleStatePersist()
}

// ===================== 二维码待处理队列 =====================

export interface PendingQr {
  courseName: string
  createdAt: number
}

// ===================== 等用户选位置的签到（2026-12-11） =====================
// 以前只在引擎内存里存，重启就丢（aid 还在已处理集合里，不会再被发现）。
// 现在跟 pendingQr 一样落盘，界面能一直显示到用户选完位置。

export interface PendingLocation {
  courseId: number
  classId: number
  courseName: string
  createdAt: number
}

const pendingQr = new Map<string, PendingQr>()
const pendingLocation = new Map<string, PendingLocation>()

let stateFile = ''
let statePersistTimer: NodeJS.Timeout | null = null

export function initSignState(dataDir: string): void {
  stateFile = path.join(dataDir, 'sign-state.json')
  fs.mkdirSync(dataDir, { recursive: true })
  try {
    if (fs.existsSync(stateFile)) {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf-8'))
      for (const aid of saved.processedAids || []) processedAids.add(String(aid))
      for (const [aid, count] of Object.entries(saved.failCounts || {})) failCounts.set(String(aid), Number(count))
      for (const [aid, info] of Object.entries(saved.pendingQr || {})) pendingQr.set(String(aid), info as PendingQr)
      for (const [aid, info] of Object.entries(saved.pendingLocation || {})) {
        const it = info as PendingLocation
        if (it && typeof it.courseId === 'number' && typeof it.classId === 'number') {
          pendingLocation.set(String(aid), it)
        }
      }
    }
  } catch {
    // 状态文件损坏时继续运行，签到仍可用
  }
  // 'exit' 里只能做同步写盘，writeFileAtomic 全程同步，因此任何退出路径（含 process.exit）都能落盘
  process.on('exit', () => {
    try { flushSignState() } catch { /* 退出阶段不再抛错 */ }
  })
}

function scheduleStatePersist(): void {
  if (statePersistTimer) return
  statePersistTimer = setTimeout(() => {
    statePersistTimer = null
    try { persistState() } catch (e: any) { logger.error(`保存签到状态失败: ${e.message}`) }
  }, 1000)
}

function persistState(): void {
  if (!stateFile) return
  const payload = {
    processedAids: Array.from(processedAids),
    failCounts: Object.fromEntries(failCounts),
    pendingQr: Object.fromEntries(pendingQr),
    pendingLocation: Object.fromEntries(pendingLocation),
  }
  writeFileAtomic(stateFile, JSON.stringify(payload, null, 2))
}

/** 退出/崩溃前把 1 秒防抖里的改动落盘，否则重启后会对已处理过的签到重复动手 */
export function flushSignState(): void {
  if (statePersistTimer) {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
  }
  persistState()
}

/** 待处理项过期时间（30 分钟），避免陈旧签到永久占用 */
const PENDING_TTL = 30 * 60 * 1000

/** 清理已过期的二维码待处理项 */
function sweepPending(m: Map<string, { createdAt: number }>) {
  const now = Date.now()
  for (const [k, v] of m) {
    if (now - v.createdAt > PENDING_TTL) m.delete(k)
  }
}

/** 登记一个待处理的二维码签到 */
export function setPendingQr(aid: string, info: Omit<PendingQr, 'createdAt'>): void {
  sweepPending(pendingQr)
  pendingQr.set(aid, { ...info, createdAt: Date.now() })
  scheduleStatePersist()
}

/** 是否还有待处理的二维码签到 */
export function hasPendingQr(): boolean {
  // 不先过期的话，控制台会一直挂着「有二维码待签」
  const before = pendingQr.size
  sweepPending(pendingQr)
  if (pendingQr.size !== before) scheduleStatePersist()
  return pendingQr.size > 0
}

/**
 * 只读查看某个 aid 的二维码待处理项（不移除）。
 * 扫码确认签到时用它取回真实课名（processActivity 登记 pending 时存了 courseName）。
 */
export function peekPendingQr(aid: string): PendingQr | null {
  sweepPending(pendingQr)
  const id = String(aid)
  return pendingQr.get(id) || null
}

/**
 * 列出全部待处理的二维码签到（界面展示用，先清过期项）。
 * 2026-12-11：以前只有 hasPendingQr()，界面只能说「有签到」，多个签到也只显示一个，
 * 签完还一直挂着（确认签到成功时没清掉这里的登记）。
 */
export function listPendingQr(): Array<{ aid: string; info: PendingQr }> {
  sweepPending(pendingQr)
  return Array.from(pendingQr.entries()).map(([aid, info]) => ({ aid, info }))
}

/** 取出并移除最近登记的一个待处理二维码（JS Map 保留插入顺序，最后一个即最近） */
export function takeLatestPendingQr(): { aid: string; info: PendingQr } | null {
  sweepPending(pendingQr)
  const keys = Array.from(pendingQr.keys())
  if (keys.length === 0) return null
  const aid = keys[keys.length - 1]
  const info = pendingQr.get(aid)!
  pendingQr.delete(aid)
  scheduleStatePersist()
  return { aid, info }
}

/** 有活动编号时只移除匹配项；没有编号且仅有一个待办时才允许推断。 */
export function resolvePendingQr(aid?: string): { aid: string; info: PendingQr } | null {
  sweepPending(pendingQr)
  const id = aid ? String(aid) : pendingQr.size === 1 ? pendingQr.keys().next().value : undefined
  if (!id || !pendingQr.has(id)) return null
  const info = pendingQr.get(id)!
  pendingQr.delete(id)
  scheduleStatePersist()
  return { aid: id, info }
}

// ===================== 等用户选位置的签到 =====================

/** 登记一个「等用户选位置」的签到（落盘，重启不丢） */
export function setPendingLocation(aid: string, info: Omit<PendingLocation, 'createdAt'>): void {
  sweepPending(pendingLocation)
  pendingLocation.set(String(aid), { ...info, createdAt: Date.now() })
  scheduleStatePersist()
}

/** 列出全部「等选位置」的签到（界面展示用，先清过期项） */
export function listPendingLocation(): Array<{ aid: string; info: PendingLocation }> {
  sweepPending(pendingLocation)
  return Array.from(pendingLocation.entries()).map(([aid, info]) => ({ aid, info }))
}

/** 移除一个「等选位置」的签到（用户选完位置 / 已处理），返回被移除的记录 */
export function removePendingLocation(aid: string): PendingLocation | null {
  const id = String(aid)
  const info = pendingLocation.get(id) || null
  if (info) {
    pendingLocation.delete(id)
    scheduleStatePersist()
  }
  return info
}


