/**
 * 移动端 3-Tab 导航控制器：签到（核心） > 课程课表 > 我的（账号信息）。
 * 主题切换与各项设置不在这里：全部收在右上角「三个杠」打开的设置页里。
 *
 * 导航项只负责「报告点了哪个 Tab」：激活态、面板切换、方向性入场动画与指示器
 * 滑动统一由 app.ts 的 applyTabClasses() 处理（它才知道上一个 Tab 是谁）。
 */
export type MainTab = 'checkin' | 'courses' | 'mine'

/**
 * 轻触震动 —— 2026-12-11 起按用户要求停用：点击软件里的按钮一律不震。
 * 函数保留（十几处调用点不动），实现改成空操作。
 */
export function hapticLight(): void {
  /* 不震动 */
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
