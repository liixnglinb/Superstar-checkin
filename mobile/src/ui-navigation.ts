/**
 * 移动端极简 3-Tab 导航与主题切换控制器
 * 重点分离：签到（核心） > 课程课表（次要） > 我的（设置）
 */
export type MainTab = 'checkin' | 'courses' | 'settings';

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

  const segBtns = document.querySelectorAll<HTMLButtonElement>('.segmented-control .seg-btn');
  segBtns.forEach((seg) => {
    seg.addEventListener('click', () => {
      segBtns.forEach((s) => s.classList.toggle('is-active', s === seg));
    });
  });

  const themeBtn = document.getElementById('btnThemeToggle');
  themeBtn?.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('voyra-theme', next);
    const metaColor = document.querySelector('meta[name="theme-color"]');
    if (metaColor) metaColor.setAttribute('content', next === 'dark' ? '#090B10' : '#F4F6FB');
  });
}
