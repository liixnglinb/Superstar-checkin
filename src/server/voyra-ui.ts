/**
 * Voyra UI foundation v4 · 学习通自动签到专属设计系统
 *
 * 定位：课程工作台 —— 安静清楚的日历 / 桌面效率工具信息密度，字阶、对齐、
 * 留白做层级；首页最多空间给下一节课和今日时间轴。青绿只用于选中与主要操作。
 *
 * 本文件是桌面与移动两端共用的唯一 UI 数值来源：
 * 桌面控制台直接引入 VOYRA_UI_CSS；移动端构建时由
 * mobile/scripts/extract-tokens.mjs 从本文件抽取 `:root` 与
 * `[data-theme="dark"]` 两块生成 www/tokens.css（两端逐字一致，
 * 由令牌比对脚本校验）。两端不许各写一套令牌。
 *
 * 本文件只承载三样东西：
 *   1. 完整 Design Tokens（深浅双模，浅色为默认档）——色彩 / 字阶 / 间距 / 圆角 / 阴影 / 动效；
 *   2. 无障碍基础层——focus-visible 默认、reduced-motion、sr-only；
 *   3. 模态框无障碍契约脚本（聚焦管理 / Esc 关闭 / Tab 循环）。
 * 组件样式一律写在 console-ui.ts（桌面）/ styles.css（移动）里，使用这里的 Token，不再有第二份数值。
 *
 * 对比度（WCAG AA）：正文 ≥ 4.5:1、图形 ≥ 3:1；
 * 弱文字档（--ink-tertiary）是核算后刚好过线的值，不许再降。
 */

export const VOYRA_UI_CSS = `/* ============================================================
   Voyra UI foundation v4 · Design Tokens（课程工作台）
   默认浅色档；深色档由 <html data-theme="dark"> 落定
   ============================================================ */
:root {
  /* ================= 色彩体系（浅色档） ================= */
  --bg-canvas: #F2F6F5;       /* 画布底色 */
  --bg-surface: #FFFFFF;      /* 一级卡片/面板/侧栏 */
  --bg-surface-sub: #E8EFEC;  /* 二级沉底背景/输入框未聚焦底色 */
  --bg-surface-hover: #DFEAE5;/* 悬停提亮 */

  --ink-primary: #182522;    /* 主文字 */
  --ink-secondary: #4A5A54;  /* 次级文本 */
  --ink-tertiary: #6B7B74;   /* 弱化文本/元信息，兼顾浅色面板上的可读性 */
  --ink-inverse: #FFFFFF;    /* 反白文字 */

  --line-dim: #DCE5E0;       /* 发丝线（分区） */
  --line-strong: #C3D2CB;    /* 结构描边/输入框外边框 */
  --line-focus: rgba(24, 37, 34, 0.55);   /* 键盘聚焦描边 */
  --ring-focus: 0 0 0 2px rgba(24, 37, 34, 0.55);  /* 焦点环：2px 实边 */

  /* 青绿强调色：只用于选中与主要操作；浅色实心按钮配白字满足对比度 */
  --brand-50: #E7F2EE;
  --brand-100: #D2E7DE;
  --brand-500: #2E7D64;
  --brand-600: #196454;
  --brand-700: #124B3F;

  /* 课程固定配色：每门课哈希取色，各处同一门课同一颜色；两档共用同一组中明度色，深浅面板上都可辨 */
  --course-0: #2E7D64;
  --course-1: #426987;
  --course-2: #8A6D3B;
  --course-3: #7C5CBF;
  --course-4: #B4455A;
  --course-5: #3E7CB1;
  --course-6: #C2691E;
  --course-7: #5B8C5A;

  /* 语义色（仅用于状态与警告）。
     无障碍约束（Voyra 说明 §0.9 第 3 条）：-dot 系列是低对比度色，只可用于
     色块 / 描边 / 圆点 / 图标 / SVG 填充，**不承载小字**；
     需要给文字着色时一律用对应的 -ink（深色高对比，如 #065F46 / #92400E）。 */
  --status-ok-bg: #EDFDF5;
  --status-ok-line: #A7F3D0;
  --status-ok-ink: #065F46;
  --status-ok-dot: #10B981;

  --status-warn-bg: #FFFBEB;
  --status-warn-line: #FDE68A;
  --status-warn-ink: #92400E;
  --status-warn-dot: #F59E0B;

  --status-err-bg: #FEF2F2;
  --status-err-line: #FECACA;
  --status-err-ink: #991B1B;
  --status-err-dot: #EF4444;

  --status-idle-bg: #F5F5F4;
  --status-idle-line: #E7E5E4;
  --status-idle-ink: #69635E;
  --status-idle-dot: #A8A29E;

  /* 信息（中性提示/演示标记）：与警告、错误同为语义色，配文字使用 */
  --status-info-bg: #EFF6FF;
  --status-info-line: #BFDBFE;
  --status-info-ink: #1E40AF;
  --status-info-dot: #3B82F6;

  /* ================= 字阶体系（8 档，不造第 9 档） ================= */
  /* 系统字体：Windows 优先 Segoe UI 与微软雅黑；iOS / Android 跟随各自系统字体 */
  --font-sans: "Segoe UI", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, Roboto, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;

  --text-2xs: 11px;   /* 元信息 */
  --text-xs: 12px;    /* 卡标题辅助/标签 */
  --text-sm: 13px;    /* 正文 */
  --text-base: 14px;  /* 卡标题 */
  --text-md: 16px;
  --text-lg: 20px;    /* 页标题 */
  --text-xl: 24px;    /* 统计数字 */
  --text-2xl: 28px;

  /* ================= 间距系统（4px 基础，常用 8/12/16/24/32） ================= */
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-5: 20px;
  --sp-6: 24px;
  --sp-8: 32px;
  --sp-10: 40px;

  /* ================= 圆角体系（控件8 / 卡12 / 浮层16 / 胶囊999） ================= */
  --r-xs: 8px;    /* 控件 */
  --r-sm: 8px;    /* 控件 */
  --r-md: 12px;   /* 卡片/卡内沉底 */
  --r-lg: 12px;   /* 卡片 */
  --r-xl: 16px;   /* 浮层（弹窗/抽屉/浮出卡片） */
  --r-full: 999px;/* 胶囊 */

  /* ================= 阴影体系（仅浮层允许阴影 + 1px 结构线；卡片只靠发丝线） ================= */
  --shadow-sm: 0 1px 2px rgba(24, 37, 34, 0.05), 0 3px 8px rgba(24, 37, 34, 0.03);
  --shadow-md: 0 2px 6px rgba(24, 37, 34, 0.05), 0 8px 24px -12px rgba(24, 37, 34, 0.16);
  --shadow-lg: 0 3px 10px rgba(24, 37, 34, 0.06), 0 16px 40px -12px rgba(24, 37, 34, 0.20);
  --shadow-modal: 0 3px 12px rgba(24, 37, 34, 0.07), 0 24px 60px -12px rgba(24, 37, 34, 0.22), 0 0 0 1px #C3D2CB;

  /* ================= 动效时长与曲线（120 状态 / 180 入场显隐 / 240 浮层） ================= */
  --ease-spring: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-out: cubic-bezier(0, 0, 0.2, 1);
  --dur-fast: 120ms;
  --dur-base: 180ms;
  --dur-slow: 240ms;

  /* ================= 层级与最小点击区（两端共用） ================= */
  --z-sheet: 60;
  --z-modal: 70;
  --z-toast: 80;
  --tap-min: 44px;   /* 移动端最小点击区；桌面控件不小于 32px */

  color-scheme: light;
}

/* ================= 深色档 ================= */
[data-theme="dark"] {
  --bg-canvas: #10171B;      /* 应用画布 */
  --bg-surface: #182228;     /* 卡片/面板/侧栏 */
  --bg-surface-sub: #1F2C33; /* 卡内沉底、输入框、表头 */
  --bg-surface-hover: #27383F;/* 悬停/按压提亮 */

  --ink-primary: #F0F6F4;    /* 主文字 */
  --ink-secondary: #A9B8B2;  /* 次文字 */
  --ink-tertiary: #8CA09A;   /* 弱文字/元信息 */
  --ink-inverse: #10171B;    /* 实心面上的反相文字 */

  --line-dim: rgba(240, 246, 244, 0.08);     /* 发丝线（分区） */
  --line-strong: rgba(240, 246, 244, 0.14);  /* 输入框/结构描边 */
  --line-focus: rgba(240, 246, 244, 0.55);
  --ring-focus: 0 0 0 2px rgba(240, 246, 244, 0.55);

  /* 深色模式用明亮的青绿，保证与深色实心字可辨 */
  --brand-50: #152A24;
  --brand-100: #1D3A30;
  --brand-500: #84D5BE;
  --brand-600: #A5E2CF;
  --brand-700: #C4EFE0;

  /* 课程固定配色：每门课哈希取色，各处同一门课同一颜色；两档共用同一组中明度色，深浅面板上都可辨 */
  --course-0: #2E7D64;
  --course-1: #426987;
  --course-2: #8A6D3B;
  --course-3: #7C5CBF;
  --course-4: #B4455A;
  --course-5: #3E7CB1;
  --course-6: #C2691E;
  --course-7: #5B8C5A;

  /* 语义底色降彩度：深色模式下高彩度的橙/绿/红底会把整块面板照成"发光"，
     这里只保留可辨识的色相倾向，状态本身由 -dot / -ink 承担。 */
  --status-ok-bg: #16241E;
  --status-ok-line: #2E463C;
  --status-ok-ink: #6EE7B7;
  --status-ok-dot: #34D399;

  --status-warn-bg: #26201A;
  --status-warn-line: #4A3A26;
  --status-warn-ink: #FCD34D;
  --status-warn-dot: #FBBF24;

  --status-err-bg: #271918;
  --status-err-line: #4A2C29;
  --status-err-ink: #FCA5A5;
  --status-err-dot: #F87171;

  --status-idle-bg: #292524;
  --status-idle-line: #44403C;
  --status-idle-ink: #A8A29E;
  --status-idle-dot: #78716C;

  --status-info-bg: #17202B;
  --status-info-line: #2A3D55;
  --status-info-ink: #93C5FD;
  --status-info-dot: #60A5FA;

  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.25), 0 3px 8px rgba(0, 0, 0, 0.15);
  --shadow-md: 0 2px 6px rgba(0, 0, 0, 0.22), 0 8px 24px -12px rgba(0, 0, 0, 0.55);
  --shadow-lg: 0 3px 10px rgba(0, 0, 0, 0.25), 0 16px 40px -12px rgba(0, 0, 0, 0.60);
  --shadow-modal: 0 3px 12px rgba(0, 0, 0, 0.30), 0 24px 60px -12px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.13);

  color-scheme: dark;
}

/* ============================================================
   基础层与无障碍
   ============================================================ */
*, *::before, *::after { box-sizing: border-box; }

html { -webkit-text-size-adjust: 100%; }

/* 键盘焦点可见：2px 实边聚焦环；鼠标点击不显示（:focus-visible 语义） */
:focus-visible {
  outline: 2px solid var(--line-focus);
  outline-offset: 2px;
  border-radius: var(--r-xs);
}

/* 时间、周数、统计数字用等宽数字（tabular-nums，不换字体族） */
.num, .mono-num { font-variant-numeric: tabular-nums; }
.num { font-family: var(--font-mono); }

/* 屏幕阅读器专用：视觉隐藏但可被读屏读取 */
.sr-only {
  position: absolute !important;
  width: 1px; height: 1px;
  padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0);
  white-space: nowrap; border: 0;
}

/* 文本选择与滚动条主题化（Chromium） */
::selection { background: rgba(25, 100, 84, 0.25); }

/* 统一滚动条：与画布同族，弱化存在感 */
*::-webkit-scrollbar { width: 10px; height: 10px; }
*::-webkit-scrollbar-track { background: transparent; }
*::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: var(--r-full);
  border: 2px solid var(--bg-canvas);
}
*::-webkit-scrollbar-thumb:hover { background: var(--ink-tertiary); }

/* ============================================================
   动效规范：强制遵循 prefers-reduced-motion（降为 0.01ms，
   入场动画元素随之落到终态 keyframe）
   ============================================================ */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-delay: 0ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    transition-delay: 0ms !important;
    scroll-behavior: auto !important;
  }
}
`

/**
 * 模态框无障碍契约（跨页面复用，绝不执行任何业务动作）。
 *
 * 职责：自动识别可见弹窗 → 标注 role/aria-modal → 聚焦首个安全元素 → Tab 焦点闭环 →
 * Esc 触发关闭按钮 → 关闭后把焦点归还给打开它的元素。MutationObserver 自动跟踪。
 * 业务侧的打开 / 关闭逻辑仍由 console-ui.ts 自己负责，这里只做「焦点与语义」。
 */
export const VOYRA_UI_JS = `/* Shared modal contract for server-rendered apps. Never performs business actions. */
(() => {
  'use strict';
  const records = new Map();
  let stack = [], stamp = 0, frame = 0;
  const selector = '.modal-mask .modal,.modal.open .modal-box,.detail-modal-box,.up-card';
  const isVisible = (node) => node.isConnected && !node.closest('[hidden]') && node.getClientRects().length > 0;
  const items = (node) => [...node.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')].filter(isVisible);
  const safelyFocus = (node) => {
    const safe = node.querySelector('[data-safe-focus],.modal-close:not(:disabled),.modal-x:not(:disabled),#disclaimerReject:not(:disabled),#updateLater:not(:disabled)');
    (safe && isVisible(safe) ? safe : node).focus({preventScroll:true});
  };
  const sync = () => {
    frame = 0;
    for (const [node, record] of records) {
      if (!isVisible(node)) {
        records.delete(node);
        if (record.restore?.isConnected) record.restore.focus({preventScroll:true});
      }
    }
    document.querySelectorAll(selector).forEach((node) => {
      if (!isVisible(node) || records.has(node)) return;
      node.setAttribute('role',node.getAttribute('role')||'dialog');
      node.setAttribute('aria-modal','true');node.tabIndex=-1;
      const heading=node.querySelector('h1,h2,h3,.modal-title,.detail-modal-title');
      if (heading) {if(!heading.id)heading.id='voyra-dialog-heading-'+(++stamp);node.setAttribute('aria-labelledby',heading.id);}
      else if (!node.getAttribute('aria-label') && !node.getAttribute('aria-labelledby')) node.setAttribute('aria-label','操作详情');
      node.querySelectorAll('.modal-close,.modal-x').forEach((button)=>{if(!button.getAttribute('aria-label'))button.setAttribute('aria-label','关闭弹窗');});
      records.set(node,{restore:document.activeElement instanceof HTMLElement?document.activeElement:null});
      safelyFocus(node);
    });
    stack=[...records.keys()];
  };
  const requestSync = () => {if(!frame)frame=requestAnimationFrame(sync);};
  const observer=new MutationObserver(requestSync);
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','hidden','disabled']});
  document.addEventListener('keydown',(event)=>{
    const node=stack[stack.length-1];if(!node||!isVisible(node))return;
    if(event.key==='Tab'){
      const options=items(node),first=options[0],last=options[options.length-1];
      if(!first){event.preventDefault();node.focus();return;}
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===node)){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(document.activeElement===last||!node.contains(document.activeElement))){event.preventDefault();first.focus();}
    }
    if(event.key==='Escape'){
      const close=node.querySelector('.modal-close:not(:disabled),.modal-x:not(:disabled),[data-dialog-close]:not(:disabled)');
      if(node.getAttribute('aria-busy')==='true') {event.preventDefault();event.stopImmediatePropagation();return;}
      if(close){event.preventDefault();event.stopImmediatePropagation();close.click();}
    }
  },true);
  sync();
})();`
