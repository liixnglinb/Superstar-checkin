/**
 * 首屏前同步恢复外观（主题 + 外观开关 + 文本缩放 + 自定义主题色）。
 *
 * 以前这里只恢复 data-theme，其余（纯黑 / 底栏 / 玻璃 / 字体 / 文本缩放 / 主题色）
 * 要等 3MB+ 的 app.js 解析完才由 applyAppearance() 写入——慢一点的手机上冷启动
 * 会先闪一下默认浅灰 / 默认蓝，再跳成用户设置。这里把同一套读取与写入提前到首帧之前，
 * 取值口径与 app.ts 里的 read* / applyAppearance / applyAccent 保持一致。
 */
(function initTheme() {
  var root = document.documentElement;
  try {
    var get = function (key, fallback) {
      var v = localStorage.getItem(key);
      return v === null || v === '' ? fallback : v;
    };

    // —— 主题模式 ——
    var saved = get('voyra-theme', 'system');
    var prefersDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var resolved = saved === 'system' ? (prefersDark ? 'dark' : 'light') : saved;
    if (resolved !== 'light' && resolved !== 'dark') resolved = 'light';
    root.setAttribute('data-theme', resolved);

    // —— 外观开关（与 app.ts 的 read* 完全同口径） ——
    root.setAttribute('data-nav', get('voyra-nav-style', 'floating') === 'docked' ? 'docked' : 'floating');
    root.setAttribute('data-tab-anim', get('voyra-tab-anim', 'fade') === 'slide' ? 'slide' : 'fade');
    root.setAttribute('data-black', get('voyra-black-mode', 'standard') === 'pure' ? 'pure' : 'standard');
    // 自带内核的安卓预览版（构建时注入 window.__VOYRA_PREVIEW__）默认关掉磨砂：流畅优先
    var glass = get('voyra-glass', window.__VOYRA_PREVIEW__ ? 'none' : 'standard');
    root.setAttribute('data-glass', glass === 'none' || glass === 'ultra' ? glass : 'standard');
    var font = get('voyra-font', 'default');
    root.setAttribute('data-font', font === 'serif' || font === 'mono' ? font : 'default');

    // —— 文本缩放 ——
    var scale = 100;
    if (get('voyra-text-scale-mode', 'system') === 'custom') {
      var n = parseInt(get('voyra-text-scale', '100'), 10);
      if (!isNaN(n) && n >= 85 && n <= 130) scale = n;
    }
    root.style.setProperty('--ts', String(scale / 100));

    // —— 自定义主题色（与 applyAccent 同一套算法） ——
    // 选了「跟随系统」就用缓存的系统强调色（真值要等原生插件返回，app.ts 启动后再刷一次）
    var accent = get('voyra-accent-system', '') === '1' ? get('voyra-accent-system-value', '') : get('voyra-accent', '');
    if (/^#[0-9a-fA-F]{6}$/.test(accent)) {
      var hexToRgb = function (hex) {
        var v = parseInt(hex.slice(1), 16);
        return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      };
      var rgbToHex = function (r, g, b) {
        var c = function (x) {
          var s = Math.max(0, Math.min(255, Math.round(x))).toString(16);
          return s.length < 2 ? '0' + s : s;
        };
        return '#' + c(r) + c(g) + c(b);
      };
      var mix = function (a, b, ratio) {
        var x = hexToRgb(a);
        var y = hexToRgb(b);
        return rgbToHex(x[0] + (y[0] - x[0]) * ratio, x[1] + (y[1] - x[1]) * ratio, x[2] + (y[2] - x[2]) * ratio);
      };
      // 相对亮度（WCAG 2.x）与对比度：决定主色上用白字还是深字、表面上要不要压暗 / 提亮
      var luminance = function (hex) {
        var c = hexToRgb(hex);
        var lin = function (v) {
          var s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
      };
      var contrast = function (a, b) {
        var la = luminance(a);
        var lb = luminance(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };
      /** 实心主色上的文字：白字对比度够（≥ 4.5）才用白，否则用深字 */
      var onColor = function (hex) {
        return contrast(hex, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#1F1F1F';
      };
      /** 表面上的文字 / 图标：对比度不够就朝 target 混（每步 4%），直到 ≥ 4.5 */
      var readable = function (hex, bg, target) {
        var out = hex;
        for (var i = 0; i <= 23; i++) {
          out = mix(hex, target, i * 0.04);
          if (contrast(out, bg) >= 4.5) break;
        }
        return out;
      };
      var base = get('voyra-color-scheme', 'vivid') === 'soft' ? mix(accent, '#80868B', 0.3) : accent;
      var dark = resolved === 'dark';
      var gradEnd = mix(base, '#FFFFFF', 0.18);
      var rgb = hexToRgb(base);
      var alpha = dark ? 0.22 : 0.13;
      root.style.setProperty('--accent', base);
      root.style.setProperty('--accent-hover', dark ? mix(base, '#FFFFFF', 0.14) : mix(base, '#000000', 0.12));
      root.style.setProperty('--accent-soft', 'rgba(' + rgb[0] + ', ' + rgb[1] + ', ' + rgb[2] + ', ' + alpha + ')');
      root.style.setProperty('--accent-ink', readable(base, dark ? '#131314' : '#FFFFFF', dark ? '#FFFFFF' : '#000000'));
      root.style.setProperty('--accent-on', onColor(base));
      root.style.setProperty('--accent-on-gradient', onColor(gradEnd));
      root.style.setProperty('--accent-on-dark', readable(base, '#12161E', '#FFFFFF'));
      root.style.setProperty('--accent-gradient', 'linear-gradient(135deg, ' + base + ' 0%, ' + gradEnd + ' 100%)');
    }

    // —— meta：配色方案与状态栏底色（纯黑档用 #000000） ——
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', resolved);
    var themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      var pure = get('voyra-black-mode', 'standard') === 'pure';
      themeColor.setAttribute('content', resolved === 'dark' ? (pure ? '#000000' : '#131314') : '#FFFFFF');
    }
  } catch (e) {
    root.setAttribute('data-theme', 'light');
  }
})();
