/**
 * Voyra UI foundation v4 · 学习通签到助手专属设计系统
 *
 * 定位：青绿工作台（Tactile Desk）—— 四层表面（画布 / 卡片 / 悬浮 / 浮层）+ 品牌青绿强调色，
 * 深色为默认档。与移动端（mobile/src/styles.css）共用同一套色相、字阶、圆角与动效曲线，
 * 三端（Windows / Android / iOS）视觉语言保持一致。
 *
 * 本文件只承载三样东西：
 *   1. 完整 Design Tokens（深浅双模）—— 色彩 / 字阶 / 行高 / 间距 / 圆角 / 阴影 / 动效 / 层级 / 模糊；
 *   2. 无障碍基础层 —— focus-visible 默认、reduced-motion、sr-only、滚动条与选区主题化；
 *   3. 模态框无障碍契约脚本（聚焦管理 / Esc 关闭 / Tab 循环）。
 * 组件样式一律写在 console-ui.ts 里，使用这里的 Token，不再有第二份数值。
 *
 * 对比度（WCAG AA）：正文 ≥ 4.5:1、图形 ≥ 3:1；弱文字档（--ink-tertiary）是核算后刚好过线的值，不许再降。
 * 语义色约束：--status-*-dot 是低对比度色，只用于圆点 / 描边 / 进度条 / SVG 填充，不承载文字；
 * 需要给文字着色时一律用对应的 --status-*-ink。
 */

export const VOYRA_UI_CSS = `/* ============================================================
   Voyra UI foundation v4 · Design Tokens（青绿工作台 Tactile Desk）
   默认深色档由 <html data-theme="dark"> + initTheme() 落定（见 console-ui.ts）
   ============================================================ */
:root {
  /* ================= 表面四层（画布 → 卡片 → 悬浮 → 浮层） ================= */
  --bg-canvas: #F0F4F3;        /* 应用画布 */
  --bg-surface: #FFFFFF;       /* 一级卡片 / 面板 / 侧栏 */
  --bg-surface-sub: #F4F7F6;   /* 卡内沉底 / 表头 / 输入框未聚焦底色 */
  --bg-surface-hover: #E9EFED; /* 悬停 / 按压提亮 */
  --bg-raised: #FFFFFF;        /* 悬浮卡片 / 下拉 / 浮出条 */
  --bg-glass: rgba(255, 255, 255, 0.78); /* 毛玻璃条（页头吸顶） */
  --bg-overlay: rgba(14, 22, 20, 0.46);  /* 浮层遮罩 */

  /* ================= 文字 ================= */
  --ink-primary: #14181A;      /* 主文字 */
  --ink-secondary: #4A5257;    /* 次级文本 */
  --ink-tertiary: #6B7479;     /* 弱化文本 / 元信息（浅色面板上刚好过 AA） */
  --ink-inverse: #FFFFFF;      /* 反白文字 */

  /* ================= 线与焦点 ================= */
  --line-dim: #E2E7E5;         /* 发丝线（分区） */
  --line-strong: #D0D8D5;      /* 结构描边 / 输入框外边框 */
  --line-focus: rgba(25, 100, 84, 0.6);
  --ring-focus: 0 0 0 3px rgba(25, 100, 84, 0.2);

  /* ================= 品牌青绿（与移动端同色相） ================= */
  --brand-50: #ECF6F4;
  --brand-100: #DCEFEA;
  --brand-200: #BFE3DA;
  --brand-500: #237363;
  --brand-600: #196454;
  --brand-700: #174E44;
  --brand-btn: #196454;        /* 主按钮底（白字对比度达标） */
  --brand-btn-hover: #1E7562;
  --brand-soft: #DCEFEA;       /* 选中态柔和底（药丸 / 激活行） */
  --brand-glow: 0 6px 20px -8px rgba(25, 100, 84, 0.55);

  /* ================= 语义色（仅用于状态与警告） ================= */
  --status-ok-bg: #EBFBF3;
  --status-ok-line: #A7F3D0;
  --status-ok-ink: #065F46;
  --status-ok-dot: #10B981;

  --status-warn-bg: #FFF9E8;
  --status-warn-line: #FDE68A;
  --status-warn-ink: #92400E;
  --status-warn-dot: #F59E0B;

  --status-err-bg: #FEF1F1;
  --status-err-line: #FECACA;
  --status-err-ink: #991B1B;
  --status-err-dot: #EF4444;

  --status-idle-bg: #F4F5F4;
  --status-idle-line: #E5E7E6;
  --status-idle-ink: #646B70;
  --status-idle-dot: #A3A9AD;

  /* ================= 字阶（9 档，含统计大数字） ================= */
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", "Cascadia Mono", Menlo, Consolas, "Liberation Mono", monospace;

  --text-2xs: 11px;   /* 元信息 */
  --text-xs: 12px;    /* 标签 / 辅助 */
  --text-sm: 13px;    /* 正文 */
  --text-base: 14px;  /* 卡标题 */
  --text-md: 16px;
  --text-lg: 20px;    /* 页标题 */
  --text-xl: 24px;    /* 统计数字 */
  --text-2xl: 30px;
  --text-3xl: 36px;

  --lh-tight: 1.2;
  --lh-base: 1.55;
  --lh-loose: 1.75;

  /* ================= 间距（4 的倍数） ================= */
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-5: 20px;
  --sp-6: 24px;
  --sp-8: 32px;
  --sp-10: 40px;
  --sp-12: 48px;

  /* ================= 圆角（控件 8 / 卡 16 / 浮层 20 / 胶囊 999） ================= */
  --r-xs: 8px;
  --r-sm: 10px;
  --r-md: 12px;
  --r-lg: 16px;
  --r-xl: 20px;
  --r-full: 999px;

  /* ================= 阴影（卡片极轻、浮层明显） ================= */
  --shadow-card: 0 1px 2px rgba(16, 24, 22, 0.04), 0 1px 1px rgba(16, 24, 22, 0.03);
  --shadow-sm: 0 1px 2px rgba(16, 24, 22, 0.06), 0 4px 10px -4px rgba(16, 24, 22, 0.08);
  --shadow-md: 0 2px 6px rgba(16, 24, 22, 0.06), 0 10px 26px -12px rgba(16, 24, 22, 0.18);
  --shadow-lg: 0 4px 12px rgba(16, 24, 22, 0.08), 0 20px 44px -14px rgba(16, 24, 22, 0.24);
  --shadow-modal: 0 6px 16px rgba(16, 24, 22, 0.10), 0 32px 64px -16px rgba(16, 24, 22, 0.30), 0 0 0 1px rgba(16, 24, 22, 0.06);

  /* ================= 动效（时长 + 曲线） ================= */
  --ease-out: cubic-bezier(0, 0, 0.2, 1);
  --ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
  --ease-spring: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-emph: cubic-bezier(0.2, 0.8, 0.2, 1);
  --dur-fast: 120ms;
  --dur-base: 180ms;
  --dur-slow: 240ms;
  --dur-slower: 360ms;

  /* ================= 层级与模糊 ================= */
  --z-sticky: 20;
  --z-nav: 60;
  --z-fab: 70;
  --z-mask: 990;
  --z-modal: 1000;
  --z-toast: 1400;
  --blur-sm: 6px;
  --blur-md: 14px;

  color-scheme: light;
}

/* ================= 深色档（默认主题 · 旗舰档） ================= */
[data-theme="dark"] {
  --bg-canvas: #0E1316;        /* 应用画布：近黑带一点青 */
  --bg-surface: #151C20;       /* 卡片 / 面板 / 侧栏 */
  --bg-surface-sub: #1C252A;   /* 卡内沉底、输入框、表头 */
  --bg-surface-hover: #243037; /* 悬停 / 按压提亮 */
  --bg-raised: #1B2429;        /* 悬浮卡片 / 下拉 */
  --bg-glass: rgba(21, 28, 32, 0.78);
  --bg-overlay: rgba(4, 8, 8, 0.58);

  --ink-primary: #F2F5F4;      /* 主文字 */
  --ink-secondary: #A9B2B6;    /* 次文字 */
  --ink-tertiary: #8D999E;     /* 弱文字 / 元信息 */
  --ink-inverse: #0A0F0E;      /* 实心面上的反相文字 */

  --line-dim: rgba(255, 255, 255, 0.07);
  --line-strong: rgba(255, 255, 255, 0.14);
  --line-focus: rgba(128, 206, 185, 0.7);
  --ring-focus: 0 0 0 3px rgba(128, 206, 185, 0.24);

  --brand-50: #16292A;
  --brand-100: #1D3837;
  --brand-200: #234744;
  --brand-500: #93DCC9;
  --brand-600: #80CEB9;
  --brand-700: #B6EADD;
  --brand-btn: #80CEB9;
  --brand-btn-hover: #93DCC9;
  --brand-soft: #1D3837;
  --brand-glow: 0 6px 22px -8px rgba(128, 206, 185, 0.45);

  --status-ok-bg: #14241E;
  --status-ok-line: #2C463B;
  --status-ok-ink: #6EE7B7;
  --status-ok-dot: #34D399;

  --status-warn-bg: #251F18;
  --status-warn-line: #4A3A26;
  --status-warn-ink: #FCD34D;
  --status-warn-dot: #FBBF24;

  --status-err-bg: #261817;
  --status-err-line: #4A2C29;
  --status-err-ink: #FCA5A5;
  --status-err-dot: #F87171;

  --status-idle-bg: #22272A;
  --status-idle-line: #3A4246;
  --status-idle-ink: #A3ABB0;
  --status-idle-dot: #6F797E;

  --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.30), 0 1px 1px rgba(0, 0, 0, 0.20);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.35), 0 4px 10px -4px rgba(0, 0, 0, 0.45);
  --shadow-md: 0 2px 6px rgba(0, 0, 0, 0.35), 0 10px 26px -12px rgba(0, 0, 0, 0.65);
  --shadow-lg: 0 4px 12px rgba(0, 0, 0, 0.40), 0 20px 44px -14px rgba(0, 0, 0, 0.70);
  --shadow-modal: 0 6px 16px rgba(0, 0, 0, 0.45), 0 32px 64px -16px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.10);

  color-scheme: dark;
}

/* ============================================================
   基础层与无障碍
   ============================================================ */
*, *::before, *::after { box-sizing: border-box; }

html {
  -webkit-text-size-adjust: 100%;
  scroll-behavior: smooth;
}

body {
  font-feature-settings: "cv02", "cv03", "cv04", "cv11";
  text-rendering: optimizeLegibility;
}

/* 键盘焦点可见：品牌色聚焦环；鼠标点击不显示（:focus-visible 语义） */
:focus-visible {
  outline: 2px solid var(--line-focus);
  outline-offset: 2px;
  border-radius: var(--r-xs);
}

/* 屏幕阅读器专用：视觉隐藏但可被读屏读取 */
.sr-only {
  position: absolute !important;
  width: 1px; height: 1px;
  padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0);
  white-space: nowrap; border: 0;
}

/* 文本选择与滚动条主题化（Chromium） */
::selection { background: var(--brand-200); color: var(--ink-primary); }

*::-webkit-scrollbar { width: 10px; height: 10px; }
*::-webkit-scrollbar-track { background: transparent; }
*::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: var(--r-full);
  border: 2px solid var(--bg-canvas);
  transition: background var(--dur-fast) var(--ease-out);
}
*::-webkit-scrollbar-thumb:hover { background: var(--ink-tertiary); }

/* ============================================================
   骨架屏：异步区域加载中的占位（shimmer 走 transform，不触发重排）
   ============================================================ */
.skeleton {
  position: relative;
  overflow: hidden;
  background: var(--bg-surface-sub);
  border-radius: var(--r-sm);
}
.skeleton::after {
  content: "";
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.28), transparent);
  animation: skeletonShimmer 1.4s var(--ease-in-out) infinite;
}
@keyframes skeletonShimmer { to { transform: translateX(100%); } }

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
