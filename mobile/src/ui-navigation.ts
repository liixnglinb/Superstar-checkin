/**
 * 移动端 3-Tab 导航控制器：签到（核心） > 课程课表 > 我的（账号信息）。
 * 主题切换与各项设置不在这里：全部收在右上角「三个杠」打开的设置页里。
 */
export type MainTab = 'checkin' | 'courses' | 'mine';

export function bindMobileShellNavigation(onTabChange?: (tab: MainTab) => void): void {
  const navItems = document.querySelectorAll<HTMLButtonElement>('.bottom-nav .nav-item');
  const panels = document.querySelectorAll<HTMLElement>('.app-main .tab-panel');

  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (btn.dataset.target || 'checkin') as MainTab;
      navItems.forEach((n) => n.classList.toggle('is-active', n === btn));
      panels.forEach((p) => p.classList.toggle('is-active', p.dataset.tab === target));
      onTabChange?.(target);
    });
  });
}
