# 验收报告 · v3.15.3 工作分支（feat/ux-v3153）

> 验收日期：2026-12-07。Kai 2026-12-07 15:51 已确认「同意，继续做」。
> 本分支不合入 main，不发版；代码版本号仍为 3.15.2，3.15.3 编号只留在元数据核对清单里，发版时再升。

## 1. 基线与提交

| 项 | 值 |
|---|---|
| 基线提交 | `eb3d327`（`release/v3.15.2` 尖端，v3.15.2 构建提交） |
| 工作分支 | `feat/ux-v3153`（从 `eb3d327` 切出） |
| 构建验证提交 | `e3bb257`（三 lane 提交 `8c111e7` + main README 合并） |
| 分支 HEAD（本地） | 本报告提交（`docs/ACCEPTANCE-3.15.3.md`）；构建验证提交 `e3bb257` |
| 说明 | 本报告提交的 SHA 会随报告内容修订而变，故正文不硬编码自身 SHA；远端 HEAD 见 §10（API 创建的新提交，树与本地 HEAD 树字节一致） |
| 与 main 的分叉点 | `4818448`（`git merge-base eb3d327 origin/main`） |

本分支提交历史（`eb3d327..HEAD`，不含 main 侧的 5 个 README 提交）：

- `8c111e7` feat(ux-v3153)：三端界面与发布体验改进（移动端/Windows/元数据）+ 更新入口 patch P-A～P-D + `#btn-scan` 死绑定清理
- `e3bb257` merge：main 的 README 改动（`0068e4f` / `04a4eae` / `f90c5b7` / `dfc75ad` / `8c05636`，仅 README）

## 2. 各平台应用版本与构建号（实测值，均未升版）

| 平台 | 版本 | 构建号 / 补充 | 来源 |
|---|---|---|---|
| Windows 桌面 | `3.15.2` | 无独立构建号；`app.getVersion()` 读根 `package.json` | 根 `package.json` `"version": "3.15.2"` |
| Android | versionName `3.15.2` | versionCode `6` | `mobile/src/version.ts` `APP_VERSION`；`mobile/version.json` |
| iOS | CFBundleShortVersionString `3.15.2` | CFBundleVersion `6` | 同上（`build-ios.yml` 用 versionCode 写 `CFBundleVersion`） |
| 移动端 npm 包 | `3.15.0`（遗留，未动） | — | `mobile/package.json` 的 `version` 字段是 npm 包版本，不是应用版本；应用版本唯一来源是 `APP_VERSION`，本分支未碰 |

3.15.3 的目标值只存在于元数据核对清单（`docs/RELEASE-METADATA-3.15.3.md` §0：tag `v3.15.3`、三端 `3.15.3`、versionCode / CFBundleVersion `7`），发版时按该清单 §4 逐项改。

## 3. 改动文件清单（`eb3d327..HEAD`，共 12 个文件）

### 移动端 lane（3 个）

| 文件 | 改动 |
|---|---|
| `mobile/src/app.ts` | 首页按新方向重写 Hero（下一节课名 + 起止时间 + 教室 + 带单位倒计时；主按钮改为 `chaoxing://` 纯链接「打开学习通去签到」，未安装时给官方下载页 `https://app.chaoxing.com`）；删首页「立即扫描」按钮与「监听运行中/未启动」文案；页眉状态行只留账号/课程数；运行日志移到「我的」→ 诊断（可折叠）；签到记录改名并注明「本地记录，仅供参考；官方结果以学习通 App 为准」；时间轴 pill「待签」→「未签到」、「已记录」→「本地已记录」；课表保存/常用位置添加/预设位置保存三处校验失败行内报错且不重绘；更新入口 patch P-A～P-D（见 §4）；删 `#btn-scan` 死绑定（见 §5） |
| `mobile/src/styles.css` | `a.btn` 链接按钮样式、`.form-err` 行内报错（只用既有 token）、课程名/副行/时间轴换行、课程卡位置行取消单行截断 |
| `tests/mobile-redesign.test.js` | 只在已有 `test()` 内加断言（新方向文案、跳转链接、scroll-margin、`.form-err`、换行），未新增 `test()` |

### Windows lane（4 个，其中 2 个新增测试、1 个新增文档）

| 文件 | 改动 |
|---|---|
| `src/server/console-ui.ts` | 桌面首页按新方向改（课表、本人提醒、个人记录、打开官方学习通应用；复用现有数据和接口） |
| `electron/main.js` | 主进程侧配合（打开官方学习通走 `shell.openExternal('https://i.chaoxing.com')`，已核对为官方用户登录页） |
| `electron/preload.js` | 预加载侧配合 |
| `tests/desktop-home.test.js`（新增） | 桌面首页测试 |
| `tests/desktop-update-fixtures.test.js`（新增） | 更新链路夹具（更新检查/测速/下载/校验/安装向导均在主进程内闭环，以 GitHub 官方 `latest.yml` 为信任基准） |
| `docs/ux-v3153-windows-backend-gaps.md`（新增） | Windows 后端缺口清单 W1–W6（见 §7） |

### 元数据 lane（3 个新增文档，未改代码）

| 文件 | 内容 |
|---|---|
| `docs/MOBILE-UPDATE-ENTRY-AUDIT-3.15.3.md`（新增） | 移动端更新入口审计 + patch 规格 P-A～P-D + 后端缺口 B1–B6 |
| `docs/RELEASE-METADATA-3.15.3.md`（新增） | v3.15.3 发布元数据核对清单（§0 总表、§1 三端资产核对、§2 下载链接规则、§3 发布正文要求、§4 硬编码版本号、§6 发版检查单） |
| `docs/SIGNING-MIGRATION-PLAN-3.15.3.md`（新增） | 正式签名迁移验证计划（只写计划，不执行；选项 A/B/C 待 Kai 定） |

### 整合员合入（1 个）

| 文件 | 改动 |
|---|---|
| `README.md` | 合入 main 自 `4818448` 分叉后的 5 个纯 README 提交（`0068e4f`、`04a4eae`、`f90c5b7`、`dfc75ad`、`8c05636`）；两处冲突均取 main 侧（导语美化 + 三端下载表升到 v3.15.2 + v3.15.0 新特性节）。合入后 README 有 5 处 `3.15.2`，与审计 §5 的预期一致。只影响 README，未动版本号与代码 |

### 红线核对（均未碰）

- `config.yaml` 字段、`timetable.json` 结构（`{星期: [courseId|null × 8]}`）、`superstar-data.json` schema、移动端 `mobile-fs-v1` 清单键与加密前缀：`git diff eb3d327..HEAD` 无这些文件。
- 引擎/自动签到代码（`mobile/src/engine.ts`、`src/core/`、`src/handlers/`、`src/listeners/`）：未改。`engine.scanOnce` 仍被引擎内部调用（课表触发），删 `#btn-scan` 绑定不影响它。
- 未合入 main，未发版，未新建 tag。

## 4. 整合员应用的 patch：更新入口 P-A～P-D

来源：`docs/MOBILE-UPDATE-ENTRY-AUDIT-3.15.3.md` §3。锚点文本逐字匹配（行号因移动端 lane 改动后移约 10 行，内容一致）。

| Patch | 内容 | 落地 |
|---|---|---|
| P-A | 清 renderMine 上方注释里的内部分支名 `feat/app-updates` | 已应用 |
| P-B | 加 `import { Capacitor } from '@capacitor/core'`；`renderMine()` 内加 `platform = Capacitor.getPlatform()` 与按平台的 `installNote`（Android：测试包 · debug 签名； iOS：未签名 IPA 自签 + 7 天过期；web：浏览器预览提示） | 已应用 |
| P-C | 「检查更新」占位 `<button id="btn-check-update">`（带右箭头 + 按压态）改为静态 `<div class="grow">`，标题改为「获取更新」，副文案改为「新版本请到 GitHub Releases 下载 · + 安装条件」，删右箭头 | 已应用 |
| P-D | 删占位按钮的点击 handler 与含分支名的 Toast | 已应用（与 P-C 一起落地，无残留无主 id/handler） |

核对：

- `mobile/src/` 全文 grep：`feat/app-updates`、`btn-check-update`、`检查更新`、`上次检查` 均 0 处（P-A 新注释里的「应用内检查更新」是通用词，不含分支名）。
- 构建产物核对：`mobile/www/app.js`（`npm run build:web` 现场构建）含「获取更新」「未签名 IPA」「新版本请到 GitHub Releases 下载」与 Android/iOS/web 三段 `installNote`；`getPlatform` 出现 12 次；无残留字符串。
- `styles.css` 未动：`div.grow` 本来就没有 `:active` 按压态，去可点击样式只需换元素（审计 §3 约定）。
- 审计 §3 落地后验收第 3 项（Android/iOS 各一张「我的」页「关于与更新」组截图）未做：48 张截图是移动端 lane 在 patch 前拍的（见 §9），patch 后的该行以构建产物 grep + 测试为准；真机截图待补。

## 5. 可选小清理：`#btn-scan` 死绑定

- 核对：`mobile/src/` 与 `tests/` 全文只剩 `mobile/src/app.ts:1246` 一处引用（`const scanBtn = $('#btn-scan')`），没有任何模板渲染 `id="btn-scan"` 的按钮（首页「立即扫描」按钮已在重设计中删除）；`engine.scanOnce` 仍被引擎内部使用，不受影响。
- 处理：删除整段绑定（含 `// 立即扫描` 注释与 `if (scanBtn) { … }`，共 16 行），不是只删一行——单行删不掉死代码。
- 验证：移动端 typecheck 通过，移动端重设计测试 6/6 通过，全量测试无新增失败（见 §8）。

## 6. 关键决策

### 已定（本分支内执行）

1. **更新入口去占位化**：占位按钮改为静态说明行，不造假「检查更新」功能；真实检查等 `feat/app-updates` 合入时替换本 patch 的静态行（标题、文案、状态机以那分支为准，不两套并存）。
2. **安装条件按平台运行时判定**：同一份 www 进 APK 与 IPA，构建期无法区分，用 `Capacitor.getPlatform()` 在运行时判定；浏览器预览给下载指引。
3. **README 合并取 main 侧**：两处冲突（导语、三端下载表 + v3.15.0 新特性节）均取 main 侧；版本号不动。
4. **版本号不动**：代码仍是 3.15.2，3.15.3 只在元数据清单里；`mobile/package.json` 的 npm 包版本 `3.15.0` 是遗留值，未动（应用版本唯一来源是 `APP_VERSION`）。

### 待 Kai 定夺（未擅自改）

| # | 决策点 | 现状 | 影响 |
|---|---|---|---|
| D1 | **扫码页「确认签到」去留** | 仍是应用内签到流程（`app.ts:705–711`，`#btn-qr-confirm`），与新方向「签到由本人在官方客户端完成」冲突；本轮未动（移动端 brief 未提扫码页，且 `mobile-qr.test.js` 覆盖它） | 是否移除或改为跳转官方应用，待 Kai 定 |
| D2 | **轮询间隔放「诊断」组是否合适** | 轮询间隔输入仍在「我的」→ 诊断组（`app.ts:811` 附近，`#set-poll`，默认 30 秒） | 位置是否接受，待 Kai 确认 |
| D3 | **「常用位置」组是否接受** | 「我的」页分 5 组，比 Kai 说的四组多一个「常用位置」组（round2 遗留） | 是否接受多这一组，待 Kai 确认 |
| D4 | **`chaoxing://` scheme 未经官方文档确认** | 首页主按钮与扫码页跳转用 `chaoxing://` 纯链接（`app.ts:500–506`）；未安装时页内给官方下载页 `https://app.chaoxing.com`（已核实为官方下载地址）。Capacitor 侧需确认外链 scheme 白名单 / intent 处理（android/ios 工程配置），否则 WebView 内点按可能被拦截 | 需真机点按验证（已装/未装两种情况）；桌面端同类问题见缺口 G10 |
| D5 | **README 与新方向的文案漂移** | 本次合入的 main README 仍按已发布版本写：检测模式 App 内可切换（混合 / 只 IM / 只轮询 / 按课表签到）、建议留在默认「混合」；而本分支移动端已删模式单选（IM-only）、桌面端也在往新方向走 | README 描述的是已发布版本，整合员按任务要求原文合入，未擅自改写；是否在发 3.15.3 时同步改 README 的检测模式描述，待 Kai 定 |
| D6 | **正式签名是否迁移、迁哪种** | 迁移计划已写（选项 A：Android 正式签名；B：iOS Developer 签名；C：两端同时迁；或不迁移继续 debug/未签名）。计划只写不执行；验证项目 A1–A8 / B1–B7 / C1–C4 均未执行 | 迁移选项与目标版本待 Kai 定；定之前不启动验证、不写升级说明 |

## 7. 后端缺口清单（合并去重后）

三 lane 原始条目：移动端 6 项（移动端 lane NOTE.md 1–6；第 7 项引擎日志原文是诊断文案观察，不计入缺口）+ Windows 6 项（W1–W6，其中 W6 为「已闭环」，不计入缺口）+ 元数据 6 项（审计 §4 B1–B6）= 18 项原始条目，去重后 **11 项缺口**（另有 1 项已闭环、6 个待 Kai 定夺的决策点见 §6）。

去重关系：移动端 1 = B3 = W3（提醒接线，桌面+移动端合并为 G3）；移动端 2 = B1（G1）；移动端 5 = W5（G9）；移动端 6 = B4（G4）；移动端 3 ≈ W2（G10，移动端 scheme + 桌面端检测，同一主题合并，保留两端差异）。

| # | 缺口 | 证据 / 现状 | 影响 | 来源 |
|---|---|---|---|---|
| G1 | 移动端应用内检查更新未合入 | 真实实现在 `feat/app-updates`（`mobile/src/update-check.ts` + About 页接线 + 13 个测试），未合入；本版更新入口只能是静态说明 | 合入后替换 P-C 的静态行 | 移动端 2、元数据 B1 |
| G2 | 更新检查不校验资产 SHA-256 | `feat/app-updates` 的 `docs/UPDATE-CONTRACT.md` 待办 T2：只读 `tag_name`，不读资产、不校验；GitHub API 资产 `digest`（SHA-256）字段现成但未用 | 用户手动下载的 APK/IPA 无应用内校验手段 | 元数据 B2 |
| G3 | 提醒 / 响铃 / 课前提醒无后端接线 | 移动端：无移动端通知接口，「提醒与外观」只显示配置值（`notify.desktop`、`notify.ringOnNewSignin`），不造假开关；桌面：提醒只在软件开着且切到总览时可见，关窗口（托盘常驻）时无「课前 N 分钟桌面通知」；`config.yaml` 无「课前提醒提前量 / 按课程开关提醒」字段 | 提醒只能显示、不能真正开关与定时触发；新版课表与提醒功能需要后端接口（本地通知定时触发 + 配置同步） | 移动端 1、元数据 B3、Windows W1/W3 |
| G4 | 定位绕检后端未删 | 界面已移除相关设置与说明（后端不动），后端漂移半径 / GPS 漂移 / 位置签到报送逻辑仍在 | 界面与后端不一致；留着是死代码与误触发风险 | 移动端 6、元数据 B4 |
| G5 | 无自托管更新清单 | 移动端更新检查直接读 GitHub Releases API（`/releases/latest` / prerelease 列表），无自家 manifest；桌面端有 `latest.yml`（electron-updater）但移动端不共用 | GitHub API 限流（403）时移动端检查直接失败；无统一的版本-资产-哈希清单可供三端共用 | 元数据 B5 |
| G6 | 版本号多处硬编码，靠人工同步 | `build-android.yml`、`build-ios.yml`、`publish-mobile-stable-3.15.2.yml` 硬编码 `3.15.2`（产物文件名、aapt2 断言、artifact 名）；`mobile/src/version.ts`、`mobile/version.json`、根 `package.json` 亦需逐版改 | 每次发版漏改一处就会发错版本包或校验失败；3.15.3 需按 `RELEASE-METADATA-3.15.3.md` §4 逐项改 | 元数据 B6 |
| G7 | 无今日课表服务端接口 | 无 `GET /api/today`；首屏「今日课表」是前端拿 `/api/timetable` 与 `/api/schedule` 拼出来、「正在上/下一节/约 N 分钟后开始」按本机时间算；客户端与服务端时间不一致时会算错，课表跨天/调课也无服务端口径 | 今日安排与倒计时可能算错 | Windows W1 |
| G8 | 课表「必须填满 40 格才能保存」挡住只做提醒的用户 | `saveTimetable` 未填满拒绝落盘（防静默漏签的安全阀，扫描场景正确）；只想用「今日课表提醒」的用户（不启用扫描）也必须填满 40 格，否则首屏一直是「未导入课表」 | 纯提醒用户无法保存部分课表 | Windows W4 |
| G9 | 个人记录缺少「本人签到」口径 | 历史记录/统计来自引擎签到结果；本人在官方 App 签到的结果服务端拿不到（无平台侧同步）；移动端同样无官方签到结果查询接口，记录只能标「本地记录，仅供参考」 | 用户在官方 App 签到后，记录里不出现，会误以为「没签上」 | 移动端 5、Windows W5 |
| G10 | 打开官方学习通：移动端 scheme 未确认 + 桌面端无安装检测 | 移动端：`chaoxing://` 未经官方文档确认（见 D4）；桌面：超星只发 Android / iOS，没有可验证的官方 Windows 桌面应用与公开 URL Scheme，前端无法检测用户电脑/手机上是否装了官方 App；也没有服务端下发的官方入口配置（URL 变了要改客户端代码才能换） | 无法区分「已打开 App」与「退回网页版」，只能给统一文案；移动端 WebView 内点按可能被拦截 | 移动端 3、Windows W2 |
| G11 | 正式签名迁移未启动 | 迁移验证计划已写（`SIGNING-MIGRATION-PLAN-3.15.3.md`），验证项目 A1–A8 / B1–B7 / C1–C4 均未执行；换签名后旧包用户无法覆盖安装（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`），须先验证数据迁移与安装兼容性再写升级说明 | 3.15.3 是否迁移、迁哪种，待 Kai 定（D6）；不定则继续 debug 签名 / 未签名 IPA，计划作废 | 元数据（签名迁移计划） |

已闭环（不计入缺口）：Windows 更新链路——更新检查/测速/下载/校验/安装向导都在 Electron 主进程内完成，以 GitHub 官方 `latest.yml` 为信任基准，失败时旧版本继续可用（夹具见 `tests/desktop-update-fixtures.test.js`）；唯一待确认的是安装向导本身的真机表现（Windows W6）。

## 8. 验证结果

验证环境：Linux 桌面环境（本机 VM）+ Web 预览（Playwright + Chrome headless shell，mobile/www 静态服务，时区 Asia/Shanghai）。**以下均不是真机验证。**

### 8.1 构建与类型检查（全部通过）

| 项 | 命令 | 结果 |
|---|---|---|
| 根构建 | `npm run build`（tsc + embed-config） | 通过 |
| 根 typecheck | `npm run typecheck` | 通过 |
| 移动端 typecheck | `mobile/npm run typecheck` | 通过（含新增 `Capacitor` import 与 `installNote` 三元） |
| 移动端 web 构建 | `mobile/npm run build:web` | 通过；bundle 2602 KiB，`build-meta: 3.15.2 builtAt=2026-12-07T08:13:01Z appJsHash=1b185d9d`（本次现场构建的哈希，仅作构建产物核对用） |

### 8.2 测试（191 个，189 通过，2 个已知失败，无新增失败）

| 项 | 结果 |
|---|---|
| 全量测试 `npm test` | **191 个，189 通过，2 失败**（跑两遍一致） |
| 失败的 2 个 | ① `钉钉 AppSecret：落盘 DPAPI 加密、留空保持、不回显`（`tests/api-contract.test.js`）；② `cookie_ 键：存明文自动加密，读出仍是明文（DPAPI 往返）`（`tests/storage.test.js`） |
| 是否回归 | 否。基线核对：临时 worktree 检出 `eb3d327`、实地构建后单跑这两个文件，**同 2 个失败**（18 个中 16 通过）。两者都是 Linux 下无 Windows DPAPI 的已知旧失败，与本轮改动无关 |
| 移动端重设计测试 | `tests/mobile-redesign.test.js` 6/6 通过（含 patch P-A～P-D 应用后） |
| 移动端 5 个测试文件 | 移动端 lane 记录：单独跑 35/35 通过（3 次）；一次并行跑曾出现 3 个瞬时失败，重跑即过，是测试 harness 并行 spawn `build-web.mjs` 互写 `www/` 的旧竞态（`www.lock` 只锁写不锁读），与本轮改动无关 |

### 8.3 截图验证（Web 预览，headless）

- 移动端 lane 截图脚本 `~/workspace/.shot-tools/shot-ux-v3153.mjs`：198 项断言全部通过（含每图横向溢出检查、星期按钮 360px 全在视口内、长课名换行 + A-302 一行内、保存未填满课表行内报错且选择保留、页尾滚到底不被底栏盖住、安全模式跳转落点）。
- 130% 字号组：`--text-*` token ×1.3 模拟（本应用字号全走 token）；倒计时仍单行、无溢出。真机系统字体放大仍需真机验证。
- **截图时效说明**：48 张截图是移动端 lane 在整合员应用 patch P-A～P-D **之前**拍的；patch 只改「我的」页「关于与更新」组的一行（「检查更新」占位按钮 → 「获取更新」静态行），其余 47 张对应的界面未变。patch 后的该行以 §4 的构建产物 grep + 测试为准，未补拍；审计 §3 要求的 Android/iOS 各一张 patch 后「我的」页截图待补（见 §9 待验证）。

### 8.4 待真机 / 待后续验证（未验证，不写成已验证）

- `chaoxing://` 点按是否打开官方学习通（已装/未装两种情况）、Capacitor 内外链行为（D4）。
- 130% 系统字体放大下的真实换行、底栏安全区（刘海/手势条机型）、页尾滚动手感。
- 有课/无课/加载失败在真实账号下的 Hero 与时间轴、真实课堂提醒。
- 重设计四页、黑屏、真实课堂 IM、扫码拍照（v3.15.2 遗留待验证项，本轮未覆盖）。
- Windows 安装向导本身的真机表现（W6 唯一待确认项）。
- 移动端更新入口 patch 后的 Android/iOS 「我的」页截图（审计 §3 第 3 项）。
- IM 仍待 Kai 用真实账号在 Windows 上验证（「IM 协议连接成功」「IM 收到签到」），是 IM-only 方向的关口（与本分支无关的既有待验证项）。

## 9. 截图清单（48 张 + NOTE.md）

位置：`~/workspace/ux-v3153-shots/mobile/`，命名 `ux-v3153-<360|390>-<dark|light>-<态>.png`；另有 `130pct` 组（token 等比放大模拟）。

态说明：`home-full`（有课，假时钟周一 07:05）、`home-empty`（课表未导入）、`home-fail`（加载失败）、`home-noclass`（今天没课）、`home-noaccount`（首次使用）、`home-safemode`（安全模式）、`safemode-after-strip-tap`（点安全模式横幅后）、`courses-full`、`courses-tt-error`（课表保存校验报错）、`mine-full`、`mine-noaccount`。

- **360px 深色（13 张）**：`ux-v3153-360-dark-130pct-courses-full.png`、`ux-v3153-360-dark-130pct-home-full.png`、`ux-v3153-360-dark-courses-full.png`、`ux-v3153-360-dark-courses-tt-error.png`、`ux-v3153-360-dark-home-empty.png`、`ux-v3153-360-dark-home-fail.png`、`ux-v3153-360-dark-home-full.png`、`ux-v3153-360-dark-home-noaccount.png`、`ux-v3153-360-dark-home-noclass.png`、`ux-v3153-360-dark-home-safemode.png`、`ux-v3153-360-dark-mine-full.png`、`ux-v3153-360-dark-mine-noaccount.png`、`ux-v3153-360-dark-safemode-after-strip-tap.png`
- **360px 浅色（11 张）**：`ux-v3153-360-light-courses-full.png`、`ux-v3153-360-light-courses-tt-error.png`、`ux-v3153-360-light-home-empty.png`、`ux-v3153-360-light-home-fail.png`、`ux-v3153-360-light-home-full.png`、`ux-v3153-360-light-home-noaccount.png`、`ux-v3153-360-light-home-noclass.png`、`ux-v3153-360-light-home-safemode.png`、`ux-v3153-360-light-mine-full.png`、`ux-v3153-360-light-mine-noaccount.png`、`ux-v3153-360-light-safemode-after-strip-tap.png`
- **390px 深色（11 张）**：`ux-v3153-390-dark-courses-full.png`、`ux-v3153-390-dark-courses-tt-error.png`、`ux-v3153-390-dark-home-empty.png`、`ux-v3153-390-dark-home-fail.png`、`ux-v3153-390-dark-home-full.png`、`ux-v3153-390-dark-home-noaccount.png`、`ux-v3153-390-dark-home-noclass.png`、`ux-v3153-390-dark-home-safemode.png`、`ux-v3153-390-dark-mine-full.png`、`ux-v3153-390-dark-mine-noaccount.png`、`ux-v3153-390-dark-safemode-after-strip-tap.png`
- **390px 浅色（13 张）**：`ux-v3153-390-light-130pct-courses-full.png`、`ux-v3153-390-light-130pct-home-full.png`、`ux-v3153-390-light-courses-full.png`、`ux-v3153-390-light-courses-tt-error.png`、`ux-v3153-390-light-home-empty.png`、`ux-v3153-390-light-home-fail.png`、`ux-v3153-390-light-home-full.png`、`ux-v3153-390-light-home-noaccount.png`、`ux-v3153-390-light-home-noclass.png`、`ux-v3153-390-light-home-safemode.png`、`ux-v3153-390-light-mine-full.png`、`ux-v3153-390-light-mine-noaccount.png`、`ux-v3153-390-light-safemode-after-strip-tap.png`
- **说明文档**：`~/workspace/ux-v3153-shots/mobile/NOTE.md`（移动端 lane 的改动说明、验证结果、后端缺口清单、待真机验证项）
- **本报告副本**：`~/workspace/ux-v3153-shots/ACCEPTANCE-3.15.3.md`（与分支内 `docs/ACCEPTANCE-3.15.3.md` 同一份）
- 打包：`~/workspace/ux-v3153-shots.zip`（mobile 48 张 + NOTE.md + 本报告副本）

注意：`~/workspace/ux-v3153-shots/mobile/` 下另有一份 `ux-v3153-windows-backend-gaps.md`，是 `docs/ux-v3153-windows-backend-gaps.md` 的副本，不计入 48 张截图，未打进 zip。

## 10. 推送

- 分支：`feat/ux-v3153`；远端：`origin`（`github.com/liixnglinb/Superstar-checkin`）。
- 本机无 git 凭据，`gh` 未登录；用 GitHub API 整树推送（`~/workspace/custom-connectors/custom.github/bin/push_tree_as_branch.py`）。
- 推送后以 `git ls-remote` + `fetch` 核对远端 HEAD 与树一致。推送方式：GitHub API 整树推送（`push_tree_as_branch.py`），远端 HEAD 是 API 创建的新提交（单提交，父提交 `eb3d327`，提交信息取本地末提交，树与本地 HEAD 树字节一致），因此远端 HEAD SHA 与本地 HEAD SHA 不同——这是该推送方式的固有形态，核对以**树一致**为准，不以 SHA 相等为准。远端 HEAD SHA 见父代理汇报。
