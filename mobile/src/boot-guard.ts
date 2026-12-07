/**
 * BootGuard：启动看门狗（beta.3 打磨项 5）。
 *
 * 思路（抄 FlClash 的 InitErrorScreen / boot 记录做法）：
 * - localStorage 存一条 boot 记录；首屏成功渲染后才标 `running`；
 * - 连续 2 次死在 `starting`（即连续两次启动都没活到首屏），第 3 次启动
 *   自动进“安全模式”：清可疑缓存、重置检测方式、首页弹安全模式提示，
 *   而不是无限重试黑屏。
 * - beta.4：加“卡住”检测——30 秒看门狗触发记一次 stuck 死亡；上条
 *   starting 记录超过 10 分钟没心跳也算一次死亡；启动中心跳定期刷新，
 *   慢但活着的启动不被误判。安全模式清理时旧快照改名备份、不删除。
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
/**
 * “卡住”判定：上条记录还是 starting，且距今超过这么久，算一次死亡。
 * 场景：App 启动时被系统/用户杀掉、或卡死后一直没走到首屏——下次启动
 * 看到一条陈旧的 starting 记录，就知道上次是死在启动里了。
 * 注意：30 秒看门狗触发时也会记一次 stuck 死亡（见 recordStuckDeath，
 * 它会把 at 刷新为触发时刻），所以同一场卡住一般只计一次；只有用户把
 * 一张“启动失败”卡晾在那里超过 10 分钟才杀掉重开，才会再多计一次——
 * 那次启动也确实从没活到首屏，多计一次是合理的。
 */
export const STUCK_AFTER_MS = 10 * 60 * 1000

export interface BootRecord {
  /** 上一次启动活到了哪一步：starting=还没活到首屏，running=首屏成功 */
  state: 'starting' | 'running'
  /** 连续死在 starting 的次数 */
  deaths: number
  at: number
  /**
   * 上次心跳时间（启动过程中定期刷新）。启动中 JS 还活着时它会不断
   * 前进；卡死/被杀后停在原地。beginBoot 用它和 at 一起判断陈旧。
   */
  hb?: number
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
      hb: typeof r.hb === 'number' ? r.hb : undefined,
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
 * 另：上条记录是 starting 且最后一次心跳/启动时间距今超过 STUCK_AFTER_MS，
 * 算一次死亡（上次启动卡住后被杀，没走到首屏）。
 */
export function beginBoot(store: StorageLike, now: number = Date.now()): { safeMode: boolean; deaths: number } {
  const prev = readRecord(store)
  let deaths = prev && prev.state === 'starting' ? prev.deaths : 0
  const lastSeen = prev && prev.state === 'starting' ? Math.max(prev.at, prev.hb || 0) : 0
  if (prev && prev.state === 'starting' && lastSeen > 0 && now - lastSeen > STUCK_AFTER_MS) {
    deaths += 1
  }
  if (deaths >= SAFE_MODE_AFTER_DEATHS) {
    writeRecord(store, { state: 'starting', deaths: 0, at: now, hb: now })
    return { safeMode: true, deaths: 0 }
  }
  writeRecord(store, { state: 'starting', deaths: deaths + 1, at: now, hb: now })
  return { safeMode: false, deaths: deaths + 1 }
}

/**
 * 30 秒看门狗触发时调用：本次启动被判定“卡住”，记一次 stuck 死亡。
 * 只在 state 还是 starting 时计数（首屏已成功就不再算）；同时把 at/hb
 * 刷新为触发时刻，避免下次启动的陈旧判定把同一场卡住再计一次。
 * 返回记完后的连续死亡次数。
 */
export function recordStuckDeath(store: StorageLike, now: number = Date.now()): number {
  const prev = readRecord(store)
  if (!prev || prev.state !== 'starting') return prev ? prev.deaths : 0
  const deaths = prev.deaths + 1
  writeRecord(store, { state: 'starting', deaths, at: now, hb: now })
  return deaths
}

/**
 * 启动中心跳：启动过程中定期调用，刷新 hb（不碰 deaths/state）。
 * 作用：启动本身还活着、只是慢（比如首次拉取很慢）时，不会被下次
 * 启动的陈旧判定误算成“卡住死亡”。JS 卡死时心跳自然停在原地。
 */
export function heartbeat(store: StorageLike, now: number = Date.now()): void {
  const prev = readRecord(store)
  if (!prev || prev.state !== 'starting') return
  writeRecord(store, { ...prev, hb: now })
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
