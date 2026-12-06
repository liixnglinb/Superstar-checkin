/**
 * BootGuard：启动看门狗（beta.3 打磨项 5）。
 *
 * 思路（抄 FlClash 的 InitErrorScreen / boot 记录做法）：
 * - localStorage 存一条 boot 记录；首屏成功渲染后才标 `running`；
 * - 连续 2 次死在 `starting`（即连续两次启动都没活到首屏），第 3 次启动
 *   自动进“安全模式”：清可疑缓存、重置检测方式、首页弹安全模式提示，
 *   而不是无限重试黑屏。
 * - 核心状态最短保持 1500ms，防启动闪烁。
 *
 * 本模块是纯逻辑，不依赖 DOM / Capacitor，可在 Node 里直接测
 * （tests/boot-guard.test.js）。存储用注入的 Storage-like 接口，
 * 浏览器里传 localStorage。
 */

export const BOOT_KEY = 'bootguard'
/** 连续死在 starting 几次后触发安全模式 */
export const SAFE_MODE_AFTER_DEATHS = 2
/** 核心状态（骨架屏 / 启动进度）最短保持时间，防闪烁 */
export const MIN_HOLD_MS = 1500

export interface BootRecord {
  /** 上一次启动活到了哪一步：starting=还没活到首屏，running=首屏成功 */
  state: 'starting' | 'running'
  /** 连续死在 starting 的次数 */
  deaths: number
  at: number
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function readRecord(store: StorageLike): BootRecord | null {
  try {
    const raw = store.getItem(BOOT_KEY)
    if (!raw) return null
    const r = JSON.parse(raw) as Partial<BootRecord>
    if (r.state !== 'starting' && r.state !== 'running') return null
    return {
      state: r.state,
      deaths: typeof r.deaths === 'number' && r.deaths >= 0 ? Math.floor(r.deaths) : 0,
      at: typeof r.at === 'number' ? r.at : 0,
    }
  } catch {
    // 记录损坏（手写乱了 / 旧版本格式）：当作没有记录，不崩
    return null
  }
}

function writeRecord(store: StorageLike, rec: BootRecord): void {
  try {
    store.setItem(BOOT_KEY, JSON.stringify(rec))
  } catch {
    // 存储满了 / 被禁：BootGuard 静默失效，不影响启动本身
  }
}

/**
 * 启动开始时调用。返回本次是否进安全模式。
 * 语义：deaths = 之前连续死在 starting 的次数；>=2 就触发安全模式并清零。
 */
export function beginBoot(store: StorageLike, now: number = Date.now()): { safeMode: boolean; deaths: number } {
  const prev = readRecord(store)
  const deaths = prev && prev.state === 'starting' ? prev.deaths : 0
  if (deaths >= SAFE_MODE_AFTER_DEATHS) {
    writeRecord(store, { state: 'starting', deaths: 0, at: now })
    return { safeMode: true, deaths: 0 }
  }
  writeRecord(store, { state: 'starting', deaths: deaths + 1, at: now })
  return { safeMode: false, deaths: deaths + 1 }
}

/** 首屏成功渲染后调用：本次启动算活下来了，清零连续死亡计数。 */
export function markRunning(store: StorageLike, now: number = Date.now()): void {
  writeRecord(store, { state: 'running', deaths: 0, at: now })
}

/**
 * 核心状态还需保持多久（毫秒），防闪烁。
 * startedAt=启动开始时间戳；不足 MIN_HOLD_MS 就补够，够了就返回 0。
 */
export function remainingHold(startedAt: number, now: number = Date.now()): number {
  return Math.max(0, MIN_HOLD_MS - (now - startedAt))
}
