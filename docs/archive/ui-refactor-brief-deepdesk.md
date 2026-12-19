# 学习通自动签到 · 控制台 UI 重构提示词（深空工作台）

> 本文件是本次改版的执行提示词。契约全文见主仓库
> `D:/Voyra 个人网站/docs/voyra-suite-design-language.md`（下称「套件规范」），
> 本文件只写本软件的落地细节；两处冲突时以套件规范的**共用部分**为准，
> 本软件的 accent 与业务结构以本文件为准。

## 1. 目标

把控制台（`getConsolePage` 渲染的单页）从「暖白 Quiet Utility」重构为
**深空工作台**语言：中性近黑画布 + 发丝线卡片 + 侧栏三段式 + 页头四要素，
**保留超星暖橙作为品牌 accent**（dark `#F5884A` 量级 / light 沿用现有已校对的深橙文字档）。

## 2. 硬约束（违反 = 门禁失败或线上事故）

1. **CSP**：控制台页 `script-src 'self' 'nonce-…'`，`/upload` 更严。
   禁止任何内联 `onclick=`；交互一律 `addEventListener` + `data-*` 事件委托（现状做法，保持）。
2. **SSR 模板字符串架构**：零依赖自绘，图表/进度环用轻量内联 SVG 计算，不引框架。
3. **`scripts/validate-ui.js` 依赖的旧 id 不许改**（如 `statusStrip`、`data-dow`、
   `preserveAspectRatio` 等比缩放等既有偏离登记，见 console-ui.ts 顶部注释 6 处偏离，保持）。
4. 语义色（ok/warn/err/idle）`-dot` 系只做圆点/描边/SVG 填充，小字一律 `-ink` 档（现状已做到，保持）。
5. 动画 120–240ms，只动 transform/opacity，reduced-motion 全量降级并补终态。
6. 深色档成为**默认主题**（与参考图一致），浅色档保留可选。默认值写入现有主题初始化逻辑所在处
   （找 `data-theme` / localStorage 现有实现，跟随现状机制，不要新建一套）。

## 3. 结构改造点（信息架构不变，只改皮与骨）

现状结构（不要增删业务模块，14 个模块的 Routes/Sections 不变）：
- 布局：无边框自绘标题栏 + 左侧导航 + 侧栏「引擎心脏监视器」
- 总览：统计方块 + 内联 SVG 趋势图 + 账号/最近活动双栏
- 课程 / 课表 / 历史 / 日志 / 设置 / 二维码弹窗 / 手机上传页

要做的：

1. **`src/server/voyra-ui.ts`（tokens 唯一数值来源，整文件重写数值层）**
   - 中性色按套件规范 §3.1/§3.2 四档 + 发丝线 + 三级文字；字阶 11/12/13/14/16/20/24/28；
     间距 4/8/12/16/20/24/32/40；圆角 控件8/卡12/浮层16/胶囊999；
     动效 120/180/240 + `cubic-bezier(.16,1,.3,1)`。
   - 保留 `--brand-50/100/500/600/700` 六档名与暖橙语义（它们是产品身份），
     但把 `--bg-canvas/--bg-surface/--bg-surface-sub/--bg-surface-hover/--ink-*`
     `--line-dim/--line-strong/--line-focus/--ring-focus` 换成套件规范的中性档；
     `--ring-focus` 改 2px 实边（现状已是，保持）。
   - 保留 VOYRA_UI_JS 模态契约脚本不动。

2. **`src/server/console-ui.ts` + `components.ts`（结构）**
   - 侧栏改三段式：顶部品牌块（应用标 + 产品名 + 版本）→ 分组导航（现状 nav 结构加分组标签即可，
     组名自定，如「工作台」放总览/课程，「档案」放历史/日志，「系统」放设置）
     → 底部块（引擎心跳一行 + 主题切换 + 版本）。
   - 页头四要素：面包屑（工作台 / 页面名）+ 标题 + 一句描述 + 右侧操作区（主按钮 + 图标按钮）。
   - 二级分类（如设置页的分组）用**下划线 Tab**替代现有胶囊/分段样式。
   - 统计卡行严格等高：标签 12 弱 / 数字 24/600 / 注 11 最弱；数字 tabular-nums。
   - 卡片 = surface + 1px 发丝线 + r12 + 内边距 16–20；区块标题行右侧「更多 →」保留。
   - 课表 5×8 网格、历史流水、日志浮层等**数据结构与交互不变**，只换容器样式。

3. **深浅主题**：默认 dark；两套 token 都按套件规范 §3 校验对比度。
   light 档画布 `#F5F5F6` / 卡 `#FFFFFF` / 文字 `#18181B` / 次 `#55565C` / 弱 `#77777F`。

## 4. 门禁（按序全跑，输出贴到交付里）

```
npm run build
npm run validate:ui
npm test
node scripts/check-secrets.js      # 若抛 spawnSync git EBUSY：用等价脚本替代（清单由 shell 侧 git 生成），禁止 --no-verify
```
（`python` 本机不是裸命令处一律按 package.json 现有封装；本机跑前设 `PYTHONIOENCODING=utf-8`。）

## 5. 版本与提交

- `package.json` / `package-lock.json` 升 **3.13.0**（`npm version 3.13.0 --no-git-tag-version`）。
- `CHANGELOG.md` 顶部加 v3.13.0 条目（用户视角、纯文本、无 markdown 装饰、无内部术语与文件路径）。
- README「界面设计系统」表格如有数值引用同步更新。
- **不要 commit / push / tag / 发版**——改完把 `git status --short` 与四个门禁结果留在工作树，交给主控。

## 6. 交付自检清单

- [ ] 无内联 onclick、无新增内联脚本
- [ ] 旧 id/既有偏离登记未破坏，validate:ui 通过
- [ ] 深色为默认；浅色档对比度过线
- [ ] 语义色 -dot/-ink 分工未破坏
- [ ] reduced-motion 降级 + 入场元素终态
- [ ] 图标按钮 aria-label、状态区 aria-live 未丢
