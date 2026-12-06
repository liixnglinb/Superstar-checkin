# 学习通课表与签到提醒助手 · 前端重设计说明

分支 `feat/ui-redesign`（基于 `feat/mobile-beta2`，WIP 检查点 `92dd599`）。本轮只改前端，不动 main、不发版。

## 1. 首屏为什么这样排

首页（「今天」）只回答三个问题，按顺序排：

1. **下一节是什么课** — 顶部是日期 + 教学周，紧接着是「下一节课」大卡：课名、起止时间（等宽数字）、地点/备注、提醒状态。首页最多空间给它。
2. **什么时候需要行动** — 下一节卡片的主按钮按场景只给一个：「设置提醒」（这门课还没进监听）或「打开学习通」（已在监听，去官方 App 处理）。下方是今日时间轴，按时间列出当天课程，突出「正在上」和「下一节」。
3. **这条出勤记录是否已核对** — 右栏（手机上是下方）放「近期提醒与待核对记录」：每条本地记录都标核对状态，待核对的单独计数（过去 7 天共 N 条）。

状态只用三个，定义写死在两端同一处：

- **已提醒**：这节课正在监听中，且已进入提醒窗口（上课前 30 分钟起，或正在上课）；表示提醒已布防，不是「已签到」。
- **我已记录**：今天已有这门课的本地签到记录（本软件自己保存的结果）。
- **待核对**：本地记录的核对状态。**没有任何官方回查接口**，所以只要没有可信来源给出的实际结果，记录一律标「待核对」；「官方确认」只在真的拿到可信来源时才出现，平时不出现。记录页顶部用一句话写明：本地记录不等于官方回执，最终考勤以学习通官方记录为准。

一屏一个主要操作：今天页只有一个主按钮（按场景切换文案），其它都是次要入口。青绿只用于选中态和主要操作；警告/错误用各自语义色并配文字，不只靠颜色区分。

## 2. 桌面和手机有什么差异

| | Windows（桌面控制台） | Android / iOS（移动端） |
|---|---|---|
| 导航 | 左侧导航：今天、课表、出勤记录、设置；侧栏底部放主题切换与版本 | 底部标签栏：今天、课表、记录、设置（64px 栏 + 56×28 药丸） |
| 今天页 | 左右分栏：左（下一节 + 今日时间轴），右（近期提醒与待核对）；窗口缩窄（<1120px）改单列 | 单列；课表按天阅读、星期快速切换 |
| 课表页 | 周视图（周一至周五 × 8 节网格）+ 监听课程表 | 按天列表视图；点课程开底部弹层看时间/地点/备注/提醒 |
| 记录页 | 紧凑表格（时间/课程/类型/结果/来源/核对）+ 日历 | 列表 + 筛选 chips |
| 设置页 | 二级页签：监听与防风控 / 通知与推送 / 账号管理 / 数据与维护 / 显示 / 日志 / 关于 | 分组列表：提醒 / 显示 / 账号 / 常用位置 / 本地数据与关于 |
| 详情/编辑 | 弹窗（Modal，焦点闭环 + Esc 关闭） | 底部弹层（Sheet，可见的关闭入口） |
| 字体 | Segoe UI、微软雅黑优先 | iOS 跟系统字体，Android 跟 Roboto + 系统中文字体 |
| 其它 | 保留无边框自绘标题栏（窗口按钮 + 可拖动区）；支持 Tab / Enter / Esc，焦点可见 | 处理状态栏、Home 指示区（safe-area）、虚拟键盘与长内容滚动；重要按钮 ≥44px；日期切换、关闭弹层、返回都有可见入口 |

共同点：四页结构、状态定义、空状态文案（「这天没课」「课表未导入」「加载失败」三态分开）、演示数据一律标「演示数据」。

## 3. 令牌与组件复用关系

**唯一数值来源是 `src/server/voyra-ui.ts`**（`VOYRA_UI_CSS`）。新配色只改这一处：

- 浅色：底 `#F2F6F5`、面板 `#FFFFFF`、主文字 `#182522`、强调 `#196454`
- 深色：画布 `#10171B`、面板 `#182228`、主文字 `#F0F6F4`、强调 `#84D5BE`
- 字阶 11–28px（8 档不变）、间距 4/8/12/16/24/32、卡片圆角 12px、输入框 8px、面板细边线分区、阴影只给弹层
- 时间、周数、统计数字用等宽数字（`.num` / `font-variant-numeric: tabular-nums`）
- 语义色四档齐全：成功 / 警告 / 危险 / 信息，各分 bg / line / ink / dot；dot 只用于圆点与描边，不承载小字
- 层级 `--z-sheet / --z-modal / --z-toast` 与最小点击区 `--tap-min: 44px` 也在同一份令牌里

移动端**不另写一套令牌**：构建时 `mobile/scripts/build-web.mjs` 调用 `mobile/scripts/extract-tokens.mjs`，从 `voyra-ui.ts` 原样抽取 `:root` 与 `[data-theme="dark"]` 两块，生成 `mobile/www/tokens.css`；`mobile/src/styles.css` 只写组件样式，变量名与桌面完全相同（`--bg-canvas`、`--brand-600`……）。两端逐字一致由令牌比对脚本校验（桌面 `:root` / 深色块与移动端 `tokens.css` 逐变量比对，对不上即失败；仓库里尚无 `tests/tokens-sync.test.js`，集成时可把该比对落成测试）。

组件复用：桌面沿用 `src/server/components.ts` 的服务端渲染小组件（统计卡、课程行、最近记录行）与 `VOYRA_UI_JS` 模态框无障碍契约；移动端沿用现有 Capacitor + Web UI 结构（`app.ts` 渲染 + `engine.ts` 引擎），不引入新框架。新增的「今天」页两端各自渲染，但共用同一份状态定义与同一份演示数据（`src/demo-data.ts`）。

共享组件（`src/server/components.ts`，两端同一套 class 名与结构）：按钮（主要/次要/危险）、卡片/面板、输入框/下拉、模态框与底部弹层（遮罩 / 关闭按钮 / Esc 关闭，焦点由 `VOYRA_UI_JS` 契约管理）、状态 pill（已提醒/我已记录/待核对、本人记录/官方确认）、空状态块、Toast、骨架屏、演示数据标记。组件样式在 `components.ts` 末尾的 `VOYRA_COMPONENTS_CSS` 里（只用共享令牌）：桌面由集成方在 `console-ui.ts` 里拼 `${VOYRA_COMPONENTS_CSS}`（与 `${VOYRA_UI_CSS}` 同一处，一行即可）；移动端在 `styles.css` 里用同一批 class 名写样式。

共享类型（`src/types/index.ts`）：`Course` / `TimetableDay` / `Reminder` / `AttendanceRecord`（source: 本人记录 | 官方确认，status: 已提醒 | 我已记录 | 待核对）/ `Theme` / `PermissionState`。教学周计算（`src/utils/teaching-week.ts`）由可配置的学期开始日期算周数与日期（第 N 周的周一至周日），桌面与移动共用。

## 4. 数据与诚实性边界

- 全部接真实接口：课程走超星 `getCourseList`；课表走本地 `timetable.json`（桌面 `/api/timetable*`、移动 `getTimetableInfo/saveTimetableInput`）；提醒走移动 `LocalNotifications` / 桌面 Electron 通知；记录走本地 `superstar-data.json` 的 history。
- 没有出勤核对接口：不伪造「官方已确认」；记录页「官方确认」列平时为空，只显示「待核对」。
- 演示数据：桌面 `UI_DEMO=1` 环境变量、移动 `?demo=1` 参数，两端共用 `src/demo-data.ts`，页面上明确标「演示数据」字样；演示模式下不写真实配置文件与课表。演示出勤记录三种状态（已提醒/我已记录/待核对）各 3 条，来源一律「本人记录」，绝不出现「官方确认」；`demoPendingLast7Days()` 回答「过去一周多少条待核对」（总数 + 按日拆分，只给数字，不画趋势图）。
- 提醒权限：移动端用 `LocalNotifications.checkPermissions()` 读真实值（拒绝即显示未授权 + 去系统设置开启的路径），启动时只读不弹窗；桌面设置页调 `GET /api/notify/status`（Electron `Notification.isSupported()`，取不到时如实写「无法确认」，并给系统级开关说明，不谎称已授权）。
- 教学周：按配置的学期开始日期（`config.semesterStart`，周一为周首）计算；未配置时显示「教学周未设置」，并给出去设置的入口，不编一个周数。
- 课表导入：沿用原有约定（桌面 `/api/timetable*`、移动 `saveTimetableInput`）；保存前显示变更预览与冲突（课表中已不存在的课程），用户确认后才保存；保存/加载失败保留已输入内容。
- 加载、空白、失败、离线、权限关闭、长文本、大字体都有对应状态；图表只在能回答具体问题时出现（记录页「过去一周多少条记录待核对」用数字回答，不画趋势图）。

## 5. 改动清单（摘要）

- `src/server/voyra-ui.ts`：新令牌（青绿双模）；语义色补信息档（bg/line/ink/dot），加 `--tap-min: 44px` 与 `--z-sheet/--z-modal/--z-toast`，加 `.num` 等宽数字工具类。
- `src/server/components.ts`：新增共享组件（按钮/卡片/输入框/下拉/模态框/底部弹层/状态 pill/空状态/Toast/骨架屏/演示标记）与 `VOYRA_COMPONENTS_CSS`；桌面接线需在 `console-ui.ts` 里拼一行 `${VOYRA_COMPONENTS_CSS}`（集成时补）。
- `src/types/index.ts`：新增共享类型 `Course` / `TimetableDay` / `Reminder` / `AttendanceRecord` / `Theme` / `PermissionState`。
- `src/utils/teaching-week.ts`：补 `teachingWeekDates()` / `teachingWeekDayDate()`（由学期开始日期算第 N 周的日期）。
- `src/demo-data.ts`：补 `DEMO_ATTENDANCE_SEEDS`（三种状态各 3 条，来源一律本人记录）、`demoAttendanceRecords()`、`demoPendingLast7Days()`、`DEMO_LABEL`；`getDemoStatus()` 多返回 `attendanceRecords` / `pendingLast7Days` / `demoLabel`。
- `mobile/scripts/extract-tokens.mjs`：WIP 已完成（从 `voyra-ui.ts` 原样抽取两档令牌），本轮未改，只验证了它能跑通。
- `src/server/console-ui.ts`：导航改为今天/课表/出勤记录/设置；新增「今天」页；课程表并入课表页；历史页加来源/核对列与诚实说明；设置页加显示（主题三档 + 学期开始日期）、日志页签、通知真实状态卡。
- `src/server/dingtalk-server.ts`：新增 `GET /api/notify/status`；`/api/settings` 接受 `semesterStart`。
- `src/index.ts`：`UI_DEMO=1` 演示模式；状态下发 `semesterStart` 与 `demo` 标记。
- `src/utils/teaching-week.ts`、`src/demo-data.ts`：新增（两端共用）。
- `mobile/scripts/build-web.mjs` + `mobile/scripts/extract-tokens.mjs`：构建时注入共享令牌。
- `mobile/src/index.html`、`styles.css`、`app.ts`：四 Tab（今天/课表/记录/设置）+ 主题 + 演示模式；扫码改为今天页内的底部弹层入口。
- `mobile/src/engine.ts`：提醒权限读真实值（`checkPermissions()`），拒绝不再记为已授权。
- `scripts/validate-ui.js`、`tests/mobile-beta3-polish.test.js`：断言随设计更新（旧蓝灰令牌 → 新青绿共享令牌；总览视图 → 今天视图；设置 5 页签 → 7 页签）。

## 6. 集成补记（2026-12-06）

- 课程配色统一为共享令牌 `--course-0`…`--course-7`（两档同值，桌面 `courseColorHex` 与客户端 `courseColor`、移动端 `.cc0`…`.cc7` 都走令牌；`tests/tokens-sync.test.js` 逐变量比对桌面与移动端令牌，产物未生成时跳过）。
- `console-ui.ts` 已拼 `${VOYRA_COMPONENTS_CSS}`；总览页随重设计移除后，客户端死代码 `trendHtml` 与 `#trendChart` 更新逻辑已删（`renderTrendSvg` 作为共享组件保留）；`scripts/validate-ui.js` 的断言已更新到新结构（今天/课表/出勤记录/设置四视图、设置七页签、今天页待核对统计与诚实说明）。
- 集成验证：`npm run build`、`typecheck`、`mobile build:web`、`validate:ui` 全部通过；全量测试 165 个，163 通过，2 失败均为已知 Linux DPAPI 旧失败（与重设计无关）。
