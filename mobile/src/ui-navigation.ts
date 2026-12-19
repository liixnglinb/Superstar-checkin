/**
 * 移动端 3-Tab 导航控制器：签到（核心） > 课程课表 > 我的（账号信息）。
 * 主题切换与各项设置不在这里：全部收在右上角「三个杠」打开的设置页里。
 *
 * 导航项只负责「报告点了哪个 Tab」：激活态、面板切换、方向性入场动画与指示器
 * 滑动统一由 app.ts 的 applyTabClasses() 处理（它才知道上一个 Tab 是谁）。
 *
 * 触感反馈也收在这里（只在原生平台生效，Web 预览与桌面浏览器不震）。
 * 2026-12-11 用户反馈「震动不舒服」后改成「短、脆、少」：
 *   日常交互（Tab 切换 / 开关拨动 / 拖动排序）→ 一记极轻的 tick；
 *   签到成功 → 一记清脆的 click；报错 → 连敲两下 click。
 *   不再用 NotificationType 那种 200ms+100ms+200ms 的长波形（最难受的就是它），
 *   普通按钮（返回、色板、选项行）一律不震。
 */
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle } from '@capacitor/haptics'

export type MainTab = 'checkin' | 'courses' | 'mine'

function native(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/** 触感反馈总开关（通用设置里）：关掉后全站不再震动；没存过就是开 */
const HAPTICS_KEY = 'voyra-haptics'
export function hapticsEnabled(): boolean {
  try {
    return localStorage.getItem(HAPTICS_KEY) !== '0'
  } catch {
    return true
  }
}
export function setHapticsEnabled(on: boolean): void {
  try {
    localStorage.setItem(HAPTICS_KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只影响本次会话 */
  }
}
function canBuzz(): boolean {
  return native() && hapticsEnabled()
}

/** 极轻的一下（tick）：底栏 Tab 切换、左右滑动切页、拖动排序时拿起 / 换位 */
export function hapticLight(): void {
  if (!canBuzz()) return
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
}

/** 选择：开关拨动（与 tick 同一档，手感一致） */
export function hapticSelection(): void {
  if (!canBuzz()) return
  void Haptics.selectionChanged().catch(() => {})
}

/** 成功：签到成功，一记清脆的 click（不用长波形） */
export function hapticSuccess(): void {
  if (!canBuzz()) return
  void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
}

/** 报错：连敲两下 click（短促，和成功区分得开） */
export function hapticError(): void {
  if (!canBuzz()) return
  void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
  window.setTimeout(() => {
    if (!canBuzz()) return
    void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
  }, 130)
}

export function bindMobileShellNavigation(onTabChange?: (tab: MainTab) => void): void {
  const navItems = document.querySelectorAll<HTMLButtonElement>('.bottom-nav .nav-item')

  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.classList.contains('is-active')) return
      const target = (btn.dataset.target || 'checkin') as MainTab
      hapticLight()
      onTabChange?.(target)
    })
  })
}
