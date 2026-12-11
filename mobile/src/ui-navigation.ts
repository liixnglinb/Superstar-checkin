/**
 * 移动端 3-Tab 导航控制器：签到（核心） > 课程课表 > 我的（账号信息）。
 * 主题切换与各项设置不在这里：全部收在右上角「三个杠」打开的设置页里。
 *
 * 导航项只负责「报告点了哪个 Tab」：激活态、面板切换、方向性入场动画与指示器
 * 滑动统一由 app.ts 的 applyTabClasses() 处理（它才知道上一个 Tab 是谁）。
 *
 * 触感反馈也收在这里（只在原生平台生效，Web 预览与桌面浏览器不震）：
 *   底栏 Tab 切换 → 轻触；开关拨动 → 选择；签到成功 → 成功通知；长按 / 报错 → 错误通知。
 */
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'

export type MainTab = 'checkin' | 'courses' | 'mine'

function native(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/** 轻触：底栏 Tab 切换、设置页返回、点色板这类普通点击 */
export function hapticLight(): void {
  if (!native()) return
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
}

/** 选择：开关拨动 */
export function hapticSelection(): void {
  if (!native()) return
  void Haptics.selectionChanged().catch(() => {})
}

/** 成功：签到成功 */
export function hapticSuccess(): void {
  if (!native()) return
  void Haptics.notification({ type: NotificationType.Success }).catch(() => {})
}

/** 报错 / 长按：签到失败、操作失败、长按自定义色 */
export function hapticError(): void {
  if (!native()) return
  void Haptics.notification({ type: NotificationType.Error }).catch(() => {})
}

export function bindMobileShellNavigation(onTabChange?: (tab: MainTab) => void): void {
  const navItems = document.querySelectorAll<HTMLButtonElement>('.bottom-nav .nav-item')

  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (btn.dataset.target || 'checkin') as MainTab
      hapticLight()
      onTabChange?.(target)
    })
  })
}
