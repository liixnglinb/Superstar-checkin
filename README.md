# 📅 学习通自动签到助手 · ChaoXing Auto Sign

<div align="center">

[![Release](https://custom-icon-badges.demolab.com/github/v/release/liixnglinb/Superstar-checkin?style=flat-square&logo=tag&label=%E6%9C%80%E6%96%B0%E7%89%88&labelColor=0d1117&color=2da44e)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-2da44e?style=flat-square)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![License](https://custom-icon-badges.demolab.com/github/license/liixnglinb/Superstar-checkin?style=flat-square&logo=law&labelColor=0d1117&color=8250df)](LICENSE)
[![Stars](https://custom-icon-badges.demolab.com/github/stars/liixnglinb/Superstar-checkin?style=flat-square&logo=star&labelColor=0d1117&color=f4a340)](https://github.com/liixnglinb/Superstar-checkin/stargazers)
[![Last Commit](https://custom-icon-badges.demolab.com/github/last-commit/liixnglinb/Superstar-checkin?style=flat-square&logo=git&labelColor=0d1117&color=5898ff)](https://github.com/liixnglinb/Superstar-checkin/commits)

</div>


> 一款面向学生的学习通（超星）自动签到软件，覆盖 **Windows 桌面与安卓**，同一套签到引擎。安装后常驻系统托盘（桌面版）或在手机上运行，自动监听课程签到活动，支持普通 / 位置 / 二维码三种签到（手势/拍照会推送提醒，需 APP 手动完成），内置 **IM 实时检测**、智能轮询、漏签预警、签到二次核对、多账号管理、课表可视化等丰富功能。
>
> **纯开源 · 无广告 · 无会员** —— 全部功能免费，不接任何广告与付费项。

---

## 📱 下载

| 端 | 下载 | 说明 |
|---|---|---|
| 🖥️ Windows 桌面版 | [**SuperstarCheckin-Setup.exe**（固定链接，永远最新版）](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-Setup.exe) | 安装包，Windows 10 / 11（x64），双击安装；带版本号的安装包见[发布页](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.17.0) |
| 🤖 安卓 | [**SuperstarCheckin-3.17.0-stable-android.apk**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-3.17.0-stable-android.apk) | debug 包，可直接安装 |

> 全部版本见 [Releases](https://github.com/liixnglinb/Superstar-checkin/releases)。另有下载页：https://lxlrwxs.top/checkin/
>
> 🍎 iOS 版已停止发布：各版本 Release 里的 iOS 安装包已全部移除（未签名 IPA 本来也必须自签才能安装）。分发只保留 Windows 与安卓。

---

## 🆕 v3.15.0 新特性（2026-12-06）

- **📡 IM 实时检测回来了**：登录时拿到的加密 IM 密码在本地解密后换取环信（Easemob）token，直连 IM 收签到通知，不再只靠轮询等。⚠️ 这是新上的通道，**正在等真实课堂验证**（启动日志出现「IM 协议连接成功」、真实签到时出现「IM 收到签到」才算验过）；验证通过之前，建议把检测模式留在默认的「混合」。
- **📷 手机二维码签到 + 多账号**：手机 App 里拍照或从相册上传二维码，签到前先看活动与账号列表，只签你选中的账号，每个账号单独出结果；手机上也能直接加账号，添加后立即生效，不用重启。官方 App 一台设备一次只能签一个人，**本软件一台电脑可以挂多个账号一起签**，各账号独立签到、独立统计。
- **🧰 Misaka 同款功能**：常用位置（最多 50 个，控制台与手机端都能管理）、连续扫码（扫完一张直接扫下一张）、新签到提示音、每账号别名、坐标显示与一键复制、手机定位 + 地图选点、签到详情可折叠。
- **🔀 检测模式 App 内可切换**：混合 / 只 IM / 只轮询 / 按课表签到，四种模式随时换，不锁死。

> ⚠️ 移动端实话：Windows 与安卓都没经过真实账号验证；手机版目前只保证前台可靠，切到后台后定时器会被系统挂起（后台常驻是后续版本的事）；移动端暂不支持代理；iOS 版已停止发布。

---

## 🌏 English

**ChaoXing Auto Sign** is a Chaoxing (超星学习通) auto sign-in app for Windows and Android (Electron + TypeScript on desktop, Capacitor on mobile, one shared sign-in engine).

- **3 sign-in types**: general (fully automatic), location (auto position within a 10 m radius), QR code (drag & drop the image)
- **Anti-risk-control**: human-like random delays, smart day/night polling intervals, confirm-before-sign countdown
- **Multi-account**: monitor several Chaoxing accounts at once, each with independent statistics
- **Dashboard**: sign-in trends, calendar view, course cards, daily reports
- **Privacy-first**: credentials encrypted locally with Windows DPAPI — nothing is uploaded
- **Auto update**: in-app update checker backed by GitHub Releases

> For personal study & automation research only. Please follow your school's attendance rules — see the disclaimer below.

---

## ✨ 软件亮点

- **双端覆盖**：Windows 桌面版（Electron 自绘窗口 + 本地 Node 服务，不依赖浏览器，开箱即用）与安卓原生 App（Capacitor）共用同一套签到引擎
- **三种签到覆盖**：普通签到全自动、位置签到自动定位、二维码签到拖图即签
- **智能防风控**：模拟人类延迟签到、白天/夜间智能轮询间隔、签到前确认可取消
- **多账号共用**：支持多个学习通账号同时监控，各自独立统计签到数据；官方 App 一台设备一次只能签一个人，本软件一台电脑可挂多个账号一起签
- **数据可视化**：签到趋势图、签到日历、课表卡片、各账号独立统计
- **自动更新**：内置检查更新，**差分下载**（只下载变化的文件块）+ **静默安装并自动重启**，无需重走安装向导（自动选用国内镜像加速源）
- **隐私安全**：账号密码本地 DPAPI 加密存储，不上传任何服务器

---

## 📦 安装

### 方式一：下载安装包（推荐）

从上方「下载」表或 [GitHub Releases](https://github.com/liixnglinb/Superstar-checkin/releases) 下载最新版 `SuperstarCheckin-Setup-*.exe`，双击安装即可（安卓见上方「下载」表）。

- 安装到当前用户目录，无需管理员权限
- 安装完成自动启动，桌面和开始菜单自动创建快捷方式
- 支持 Windows 10 / 11（x64）

### 方式二：从源码构建

```bash
# 克隆仓库
git clone https://github.com/liixnglinb/Superstar-checkin.git
cd superstar-checkin

# 安装依赖
npm install

# 编译 TypeScript
npm run build

# 打包 NSIS 安装程序
npx electron-builder --win nsis --x64
# 产物在 dist-electron/ 目录
```

---

## 🚀 快速上手

### 第一步：登录账号

1. 启动软件后，首次进入会弹出**免责声明**，阅读后点击「同意并继续」
2. 进入左侧导航栏的**「设置」**页
3. 在「账号配置」中填写你的学习通账号（手机号）和密码
4. 点击「保存账号」，软件自动登录并加载课程列表

> 支持多账号：点击「添加账号」可配置多个学习通账号，所有账号都会同时监控签到。账号密码使用 Windows DPAPI 加密存储在本地 `config.yaml` 中。

### 第二步：选择监听课程

1. 进入**「课表」**页，查看所有已加载的课程
2. 点击课程卡片可切换监听状态（绿色「监听中」表示正在监控）
3. 已结课的课程会自动标记「已结课」并停止监听

### 第三步：开始自动签到

配置完成后，软件会自动在后台运行：

- 检测到**普通签到** → 自动提交
- 检测到**位置签到** → 自动读取老师发布坐标，在 10 米范围内生成签到点并提交
- 检测到**二维码签到** → 推送提醒，把二维码图片拖入软件即可自动完成
- 检测到**拍照签到** → 推送提醒，需在学习通 APP 中手动完成（本人到场拍摄，已停止自动支持）
- 检测到**手势签到** → 推送提醒，需在学习通 APP 中手动完成（轨迹类无法自动完成）

### 手机版（安卓）

1. 按上方「下载」表装好 App，登录学习通账号
2. 拉取课程列表，确认要监听的课程
3. 有签到时按提示完成；二维码签到点「扫码」拍照或从相册上传

---

## 🎯 功能详解

### 四种签到类型

| 签到类型 | 自动化程度 | 说明 |
|---|---|---|
| **普通签到** | 全自动 | 检测到签到活动后自动提交，无需任何操作 |
| **位置签到** | 全自动 | 自动读取老师发布的坐标，以老师位置为中心 10 米半径内生成签到点，模拟真实位置提交 |
| **二维码签到** | 半自动 | 检测到后推送提醒，把任意签到二维码图片拖入软件窗口（或点击右上角「二维码签到」按钮上传），自动识别 enc 参数并完成签到。二维码更新后拖入新码即可 |
| **拍照签到** | 手动 | 检测到后推送提醒，需在学习通 APP 中手动完成（本人到场拍摄，已停止自动支持） |

> **手势/拍照签到**：检测到时会推送提醒，请在学习通 APP 中手动完成（轨迹/本人拍摄无法自动完成）。

### 📡 检测通道（IM / 轮询 / 课表）

- **IM 实时检测（新）**：通过环信 token 直连，老师一发签到就收到通知。v3.15.0 新恢复的通道，正在等真实课堂验证；验证前建议用默认的「混合」模式。
- **轮询兜底（已验证）**：按配置的间隔定时拉取活动列表，是目前唯一经过验证的检测通道；课表填好后只扫当前时段的课。
- **按课表签到**：按课表时间直接签到，适合签到时间固定的课。
- 检测模式在软件内随时切换（混合 / 只 IM / 只轮询 / 按课表），不锁死。

### 智能防风控功能

- **模拟人类延迟**：检测到签到后不立刻提交，随机等待 30~300 秒（可配置）再签到，避免"老师刚发布你就秒签"被怀疑
- **签到前确认**：检测到签到后先弹通知倒计时（默认 10 秒），可点击取消，超时自动签。适合"这门课今天想自己签"的场景
- **智能轮询**：白天（默认 8:00-22:00）用配置的短间隔轮询，夜间自动切换为 3 倍长间隔，减少无效请求和被风控概率
- **轮询抖动**：每次轮询叠加 0~抖动值的随机延迟，避免固定节奏被风控识别

### 签到保障功能

- **签到后二次核对**：提交成功后再次查询学习通平台确认已签到，避免"显示成功实际没签上"
- **失败自动重试**：签到失败自动重试（默认 3 次，间隔 5 秒），异常不影响后续签到
- **课前预检查**：每天指定时间（默认早上 7 点）自动检查所有账号 Cookie 有效性和学习通网络连通性，有问题立即推送提醒，避免人到教室才发现登不上
- **漏签预警**：每日签到日报中检查监听中的课程最近 3 天零签到，列出课程名单推送提醒
- **看门狗监控**：持续监控 IM 连接和签到活动，超过 15 分钟无活动自动告警

### 数据统计与可视化

- **签到趋势图**：近 14 天签到成功/失败趋势，一目了然
- **签到日历视图**：日历形式展示每天签到情况，绿色=成功，红色=失败
- **课表页**：课程卡片网格，每门课显示老师、监听状态、签到成功/失败数，点击切换监听
- **各账号独立统计**：总览页显示每个账号的成功数、失败数、成功率、最近签到时间
- **每日签到日报**：每天指定时间（默认 22:00）推送当天签到汇总
- **每周签到周报**：每周日推送本周签到统计

### 实用工具

- **课程备注**：给每门课加备注（如"老师爱点人""单周上课""周三在312"），课表页直接显示
- **签到活动详情**：课表页点击「详情」查看某门课的所有签到记录（时间、类型、账号、结果）
- **配置导入/导出**：一键导出配置（JSON，密码自动脱敏），换电脑或给同学用时一键迁移；并支持从文件导入还原
- **网络诊断**：一键检测公网/登录域/课程接口/签到接口/IM 通道，失败给出原因和建议
- **剪贴板识别**：开启 `web.watchClipboard` 后，复制或截图含签到二维码的图片即自动识别，无需手动拖入
- **代理配置**：支持 HTTP 代理，网络受限环境下也能正常使用
- **日志导出**：一键导出完整运行日志，方便排查问题

### 通知推送

支持 **8 种**通知渠道，签到结果实时推送：

- **钉钉机器人**：群机器人 Webhook
- **Bark**：iOS 推送
- **PushPlus**：微信推送
- **邮件**：SMTP 邮件通知
- **Telegram**：Bot 推送
- **飞书**：群机器人 Webhook
- **企业微信**：群机器人 Webhook
- **Server酱**：微信推送
- **桌面通知**：Windows 系统通知（默认开启）

### 软件体验

- **自绘标题栏**：无边框自绘标题栏，去掉系统大黑边，标题栏与内置 UI 融为一体；顶栏常驻「运行模式 / 账号凭据 / 平台通道 / 待签提醒 / 更新」状态芯片，一眼看清全局健康度
- **系统托盘**：关闭窗口最小化到托盘，后台继续运行；托盘菜单显示今日签到统计、最近签到记录
- **免打扰时段**：可配置免打扰时间段，该时段内不推送桌面通知
- **检查更新**：内置更新检测（基于 electron-updater）。**差分下载**——只下载发生变化的文件块（通常几 MB 到几十 MB，而非整个安装包）；下载完成后点「重启并更新」，软件**静默安装并自动重新打开**，全程无需重走安装向导。更新源自动探测国内镜像，失败时回退 GitHub 官方
- **免责声明**：首次启动弹出免责声明，明确使用风险

---

### 手机访问（局域网控制台）

软件内置的控制台可以直接用手机浏览器打开，手机上也能看签到状态、临时补签、改配置。

1. 在 `config.yaml` 里把 `web.host` 改成 `0.0.0.0`（允许局域网访问），并**务必设置 `web.token`**——否则同一网络下任何人都能打开你的控制台
2. 重启软件，在电脑上执行 `ipconfig` 查到本机局域网 IP（形如 `192.168.1.100`）
3. 手机连接同一个 Wi-Fi，浏览器访问 `http://192.168.1.100:3456/?token=你的token`
4. 点浏览器菜单里的「**添加到主屏幕**」——界面是 PWA，添加后就像个独立 App（全屏、无地址栏）

界面已按手机重新适配：**底部标签栏**（拇指可达区）、大号触控按钮、适配刘海屏与底部安全区。

> ⚠️ **数据不出局域网**：手机只是"遥控器"，签到引擎始终运行在你的电脑上，账号凭据不会上传到任何服务器。
>
> 📱 独立的**手机版 App** 已随 v3.15.0 发布（见上方「下载」表），与桌面版共用同一套签到引擎；上面说的局域网控制台仍可继续用。

### 界面设计系统

桌面端与手机上传页共用同一套 Design Tokens（源码：`src/server/voyra-ui.ts`，本软件唯一 UI 数值来源），
所有颜色、字号、间距、圆角、阴影均可一处调整、全局生效。

**气质定位：青绿工作台（Tactile Desk，四层表面 + 品牌青绿 + 克制动效的专业控制台）**，桌面端用这套语言；移动端自 v3.16.1 起换成靛蓝设计系统（3 Tab 导航），不再与桌面端共用。深色为默认档（近黑带一点青的画布，卡片靠 1px 发丝线 + 极轻阴影分层），浅色为对等档而非深色反转；品牌青绿（深色档 #80CEB9 / 浅色档 #196454）只用于导航激活、主按钮与关键点缀。
**安静运作**：正常运行时主色收敛在中性灰阶之间，辅以低饱和品牌橙，不用跳跃色彩打扰；
**异常显眼**：一旦发生异常（登录失效、课表未填满、连续扫描失败），用精准语义色（红/黄）在核心视线第一落点给出明确提示与一键修复入口。

| 类别 | token | 规格 |
|---|---|---|
| 画布 / 表面 | `--bg-canvas` / `--bg-surface` / `--bg-surface-sub` | 深色默认：近黑画布 #0B0B0E + 面板 #131318 + 二级沉底 #1A1B20；浅色档 #F5F5F6 / #FFFFFF / #EFEFF1 |
| 文字 | `--ink-primary` / `--ink-secondary` / `--ink-tertiary` | 深色档 15.8 / 8.5 / 5.1:1 三级对比；弱化档为核算下限，不再降 |
| 描边 | `--line-dim` / `--line-strong` / `--line-focus` | 发丝线 rgba(255,255,255,.07) / 结构描边 .13 / 聚焦描边 2px |
| 品牌色 | `--brand-50` ~ `--brand-700` | 超星暖橙；深色档主高亮 #F5884A、强调 #EF7429，浅色档沿用 #F78A46 / #EF7429 |
| 语义色 | `--status-ok/warn/err/idle-*` | 每态 4 值（bg / line / ink / dot），深色档底色降彩度防发光 |
| 字阶 | `--text-2xs` ~ `--text-2xl` | 8 档（11–28px，页标题 20 / 统计数字 24） |
| 间距 | `--sp-1` ~ `--sp-10` | 8pt 网格（4/8/12/16/20/24/32/40） |
| 圆角 | `--r-xs` ~ `--r-full` | 控件 8 / 卡片 12 / 浮层 16 / 胶囊 999px |
| 阴影 | `--shadow-sm/md/lg/modal` | 中性阴影，仅浮层允许；卡片只靠发丝线 |
| 动效 | `--dur-fast` / `--dur-base` / `--dur-slow` | 120 / 180 / 240ms，配 spring / out 曲线 |

**主题系统**：支持深色 / 浅色 / 跟随系统三态（`html[data-theme]` 切换，偏好写入 `localStorage`，深色为默认档，侧栏底部一键循环切换），所有组件颜色均取自 token，不写死单组件内联色。
**无障碍**：键盘焦点可见（`:focus-visible` 品牌聚焦环）、弹窗焦点闭环 + `Esc` 关闭、`prefers-reduced-motion` 全面降级。
**零依赖自绘**：图表与进度环全部使用轻量内联 SVG 计算，不引入任何外部图表库，SSR 模板字符串架构不变。
**语义色无障碍**：低对比度的 `--status-*-dot`（`#10B981` 约 2.3:1、`#F59E0B` 约 2.0:1，低于 WCAG AA 4.5:1）只用于色块 / 描边 / 圆点 / 图标 / SVG 填充，**不承载小字**；文字着色一律用深色高对比的 `--status-*-ink`。

**与外部设计规范的有意偏离（6 处，按 Voyra 说明 §0.9 第 4 条登记）**：

| # | 规范写法 | 本项目做法 | 原因 |
|---|---|---|---|
| 1 | 内联 `onclick=` | `addEventListener` + `data-*` 事件委托 | CSP 为 `script-src 'nonce-…'`，内联处理器会被静默拦死 |
| 2 | `FormData` 上传 | 原始字节 `body: file` | 服务端按图片魔数校验原始字节，不解析 multipart |
| 3 | `fill="var(…)"` 呈现属性 | 内联 `style="fill:var(…)"` | SVG 呈现属性对 `var()` 支持不稳 |
| 4 | `id="topStatusStrip"` | 保留 `id="statusStrip"` | `scripts/validate-ui.js` 依赖旧 id 做门禁断言 |
| 5 | `data-day` / `preserveAspectRatio="none"` | `data-dow` / 等比缩放 | 与既有实现一致；避免图表文字被拉伸 |
| 6 | 课程页区分「已结课停用」 | 已实现（v3.11.0） | `/api/status` 已补 `isRetired`，课程卡带「已结课」徽标、状态胶囊区分「已结课停用」 |

## 🖥️ 界面介绍

| 页面 | 功能 |
|---|---|
| **总览** | 4 个指标方块（监控课程 / 累计记录 / 签到成功 / 签到失败，含成功率等次级上下文）、近 14 天内联 SVG 走势图、账号运行卡片与最近活动流水、各账号独立统计 |
| **课程清单** | 逐课管控：状态胶囊语义闭环（监控中 / 扫描异常(N) / 已手动暂停 / 已结课停用），开关即时生效并乐观回滚；Course ID / Class ID 收敛为次级可复制标签 |
| **课表扫描** | 5 天 × 8 节网格 + 完整度进度条（未填满时明确提示当前走全天兜底轮询）；「智能推断填空」按历史签到时间生成建议并以金色描边高亮待核对；保存前对未填满的课表二次确认 |
| **历史记录** | 签到日历（月历，点击查看当天明细）+ 紧凑流水表，支持「全部 / 成功 / 异常失败 / 二维码」即时筛选，导出 CSV、清空记录 |
| **实时日志** | 按 DEBUG / INFO / WARN / ERROR 分级过滤；用户向上滚动时自动暂停滚屏锁定，并浮出「滚动至最新」按钮 |
| **运行设置** | 分组卡片：扫描机制与防风控 / 钉钉群图通道 / 地理位置与网络 / 推送通知与免打扰 / 账号管理；危险操作独立成「数据与维护」危险区；时刻字段使用自绘滚轮选择器 |
| **侧栏心跳** | 常驻展示引擎运行状态、账号在线数、监听端口与轮询周期；异常时指示灯转为黄色 |
| **二维码签到** | 全局待办芯片（橙色脉冲）→ 拖入图片或手机同 Wi-Fi 打开带 token 的局域网上传地址 |

---

## ⚙️ 配置文件（config.yaml）

安装版位于 `%APPDATA%\学习通自动签到\config.yaml`（v3.10.1 之前装在程序目录，
升级后首次启动会自动搬运过去）；从源码运行时位于项目根目录。首次运行自动生成。常用配置项：

```yaml
# 账号配置（密码 DPAPI 加密存储）
accounts:
  - username: 手机号
    password: 加密后的密码

# 监听配置
listener:
  mode: hybrid           # im = IM消息 | poll = 轮询 | hybrid = 两者
  pollInterval: 30000    # 轮询间隔（毫秒）
  pollJitter: 15000      # 轮询抖动（毫秒）

# 签到配置
checkin:
  delay: { min: 15, max: 45 }      # 签到随机延迟（秒）
  retry: { maxAttempts: 3, delayMs: 5000 }
  verify: { enabled: true }          # 签到后二次核对
  humanDelay: { enabled: false, minSeconds: 30, maxSeconds: 300 }  # 模拟人类延迟
  confirmBefore: { enabled: false, waitSeconds: 10 }  # 签到前确认

# 位置签到
geo:
  locationRadius: 10      # 位置签到半径（米）

# 智能功能
preCheck: { enabled: true, hour: 7 }       # 课前预检查
smartPoll: { enabled: true, dayStart: 8, dayEnd: 22, nightMultiplier: 3 }  # 智能轮询
report: { enabled: true, hour: 22, weekly: true }  # 每日/每周报告

# 通知推送
notify:
  desktop: true            # 软件自带桌面弹窗，布尔值（false 关闭）；不是 {enabled: ...}
  quiet: { enabled: false, start: "23:00", end: "07:00" }   # 免打扰时段，期间不弹桌面通知
  channels:
    - type: dingtalk      # 钉钉群机器人
      enabled: false
      config: { webhook: "", secret: "" }
    - type: bark          # Bark iOS 推送
      enabled: false
      config: { url: "", key: "" }
    - type: pushplus      # PushPlus 微信推送
      enabled: false
      config: { token: "" }
    - type: email         # SMTP 邮件
      enabled: false
      config: { smtpHost: "", smtpPort: 465, from: "", password: "", to: "" }
    - type: telegram      # Telegram Bot
      enabled: false
      config: { botToken: "", chatId: "" }
    - type: feishu        # 飞书群机器人
      enabled: false
      config: { webhook: "" }
    - type: wecom         # 企业微信群机器人
      enabled: false
      config: { webhook: "" }
    - type: serverchan    # Server酱
      enabled: false
      config: { sendKey: "" }


# 网络配置
proxy: ""                 # HTTP 代理（可选）
web:
  port: 3456              # 控制台 / 上传页 / API 统一端口
  host: 127.0.0.1         # 默认仅本机访问；改 0.0.0.0 可局域网访问（务必配 token）
  watchClipboard: false   # 复制/截图含签到二维码时自动识别
  token: ""               # 首次运行自动生成并写回；留空会导致控制台/上传页/API 全部 401

# 手机可打开的上传页地址（二维码签到推送里给的链接）
dingtalk:
  publicUrl: ""           # 留空时自动用局域网 IP（需 web.host 非 127.0.0.1），同 Wi-Fi 下即可打开
```

---

## 🗂️ 数据与备份

安装版全部运行数据都在 `%APPDATA%\学习通自动签到\` 下，卸载程序不会删除它们（重装数据还在）：

| 文件 / 目录 | 作用 |
|---|---|
| `config.yaml` | 配置；账号密码与钉钉 AppSecret 为 DPAPI 加密串（绑定当前 Windows 用户，换机不可解密） |
| `data/superstar-data.json` | 登录 Cookie、签到历史等键值 |
| `data/superstar-data.json.corrupt-<时间>` | 数据文件损坏时自动保留的原件副本，出现即说明发生过一次容错重置 |
| `data/history-backups/` | 每次「清空记录」前的历史备份，滚动保留最近 5 份 |
| `data/sign-state.json` | 签到去重标记与失败计数（重启后不重复签到、不丢重试） |
| `crash.log` | 未捕获异常记录；弹窗里会给出该文件路径 |
| 日志文件 | 超过 10MB 自动轮转为同名 `.1` |

## 🧑‍💻 开发与验证

```bash
npm run typecheck      # tsc --noEmit（已开启 strict + noImplicitAny）
npm run build          # 编译到 build/ 并复制 SDK、生成内嵌配置
npm test               # 61 条回归：纯逻辑 + 存储容错 + API 契约（真起 HTTP，无需网络/账号）
npm run validate:ui    # 界面结构断言（无障碍语义、设计令牌、下载进度文案等）
npm run security:check # 扫描暂存文件的敏感信息（同时由 pre-commit 钩子强制执行）
```

发布流程：改 `package.json` 版本 → 写 `docs/releases/vX.Y.Z.md` → 提交并打 tag 推送 →
GitHub Actions 依次跑 build → **npm test（不过不打扰用户）** → electron-builder →
发布 4 个 Windows 资产（带版本号的 exe、固定名 exe、`.blockmap`、`latest.yml`）；安卓 APK 由另一工作流挂载；iOS 已停止发布，各版本 Release 里的 IPA 已全部移除。
自动更新只认 tag 与资产名，因此四者缺一即视为发布失败。

---

## 🛠️ 技术栈

- **前端**：原生 HTML/CSS/JavaScript（服务端渲染单模板，无框架依赖）
- **后端**：Node.js + TypeScript
- **桌面壳**：Electron（自绘标题栏 + 系统托盘）
- **打包**：electron-builder（NSIS 安装程序）
- **签到引擎**：学习通 IM 实时通道 + 轮询兜底（混合模式）
- **二维码识别**：jsQR（纯 JS 二维码解析）
- **通知推送**：钉钉 / Bark / PushPlus / SMTP 邮件 / Telegram / 飞书 / 企业微信 / Server酱 / Windows 桌面通知
- **数据存储**：YAML 配置 + JSON 历史记录与签到状态（`sign-state.json`，本地文件，无数据库）
- **密码加密**：Windows DPAPI（数据保护 API）

---

## 📝 更新日志

完整且持续更新的变更历史见 **[CHANGELOG.md](CHANGELOG.md)**（含 v3.8.0 ~ v3.14.0 与尚未发版的
商业化收口改动：数据容错、入参校验、安全响应头、DPAPI 加密 AppSecret、启动提速 66%、
61 条回归测试、安装版数据迁出程序目录）。以下为各版本的用户向说明。

### v3.17.0（2026-12-08，IM 修复 + 移动端重构）

当前最新正式版，发布页：[v3.17.0](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.17.0)。

- **修复「IM 未联通」**：不再把 `conn.open()` 调用成功误判为连接成功，改为等 `onOpened` 并加 15 秒握手看门狗；任何握手错误都能触发重连，不再卡在「未连接」。
- **补上 `atype 74` 签到**：官方 APK 协议确认 74 也是签到活动，此前只认 `atype 2`，真实课堂会漏签。
- **多账号 IM 并行**：每个账号一条独立环信长连接，不再共用全局 `WebIM.conn` 互相覆盖；收到活动后逐账号读详情，只给看得到的账号签到，避免无效提交与通知刷屏。
- **移动端重做**：Google/Material 风格，首页一屏收纳；底部悬浮胶囊导航；新增「我的」页展示已登录账号；设置全部移到右上角菜单，带分组白卡与滑入动效；主题切换淡入淡出。
- **扫码改为微信式**：点击扫码直接全屏取景自动识别，相册降为次要入口，去掉原来的三个按钮。
- **深色模式系统栏**：补原生插件让状态栏 / 导航栏 / 窗口背景跟随应用主题，解决上下白边；补齐相机、定位、通知权限。
- **诊断可见**：设置页直接展示每个账号的 IM 连接状态与失败原因，便于定位真机问题。
- 仍待真机验证：真实账号 IM 是否连上、扫码取景对焦与识别速度、深色系统栏实际效果。

### v3.15.2（2026-12-07，移动端重设计）

发布页：[v3.16.1](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.16.1)。

- **移动端全部重设计**：首页 / 课程 / 扫码 / 我的四页重做——首页状态 Hero + 今日时间轴、课程页分组课程卡、扫码页扫码台、「我的」页 iOS 分组列表，深浅主题三档、底部弹层。
- **安全模式只留一条常驻横幅**：点横幅可跳转到「我的」→ 诊断组查看详情，不再弹 transient Toast。
- **未添加账号时一张卡 + 一个按钮**：首页只留一张卡与「去添加账号」主按钮，添加账号后可导入课表。
- **安装注意**：安卓从 v3.15.1 可直接覆盖安装（Android versionCode 6，正式版签名固定），无需先卸载。
- 仍待真机验证：重设计后的各页显示与交互、真实课堂 IM、扫码拍照；iOS 仍是未签名 IPA，需自签安装。

### v3.15.1（2026-12-07，安卓黑屏修复）

发布页：[v3.15.1](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.15.1)。

- **安卓黑屏修复**：App 打开只剩「启动中…」的问题修好了——看门狗移到启动第一行（8 秒出提示、30 秒判卡住给重试/安全模式），首屏不再等引擎建完；「我的」页显示版本水印与诊断日志。
- **安装注意**：手机里旧包（beta.1，签名不同）须先卸载再装 v3.15.1；从这次起正式版签名固定（Android versionCode 5），以后可直接覆盖安装。
- **移动端改名**：`SuperstarCheckin-3.15.1-stable-android.apk` / `SuperstarCheckin-3.15.1-stable-ios.ipa`。
- 仍待真机验证：黑屏是否消失、真实课堂 IM、扫码拍照；iOS 仍是未签名 IPA，需自签安装。

### v3.15.0（2026-12-06，三端 + IM 实时检测）

发布页：[v3.15.0](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.15.0)。

- **IM 实时检测恢复**：登录返回的加密 IM 密码本地解密后换取环信 token，直连 IM 收签到通知（此前超星关闭了旧的 `/webim/me` 接口）；新通道正在等真实课堂验证，验证前默认「混合」模式、轮询兜底。
- **手机二维码签到 + 多账号**：手机拍照 / 相册上传二维码，签到前预览活动与账号列表，只签选中账号；手机上可直接添加账号，立即生效不用重启。
- **Misaka 同款功能**：常用位置（50 个上限）、连续扫码、签到提示音、账号别名、坐标显示复制、地图选点、签到详情折叠。
- **三端发布**：Windows 桌面版 + 安卓 APK + iOS IPA 同一份新功能，检测模式 App 内可切换（混合 / 只 IM / 只轮询 / 按课表）。
- 移动端未经真实账号验证，仅前台可靠；iOS 需自签安装。

### v3.7.0

**⚠️ 关键修复版：此前的轮询其实一次签到都发现不了，建议所有用户升级。**

- **修复「检测完全失效」**：`classId` 取错了字段（取成课程ID，而活动接口需要班级ID），
  导致所有课程的活动列表都返回「非本班学生」——检测链路整体失效，从未真正自动签到过。
  修正后 26 门课全部正常读取。同时修正活动时间字段大小写失配，并新增
  「已结束的签到不处理」闸门（否则历史活动会被当成新签到批量触发）。
- **新增：填写课表** —— 控制台「课表」页为 5 天 × 8 节下拉网格（周一~周五；
  上午 07:30–12:30、下午 14:00–21:00），每节只放一门课。扫描严格按课表：
  只扫当前这一节排的那门课，周末/午休/21:00 后不发任何请求。
  支持「按最近签到时间自动填充」（增量填充，不覆盖手填的格子）；
  **未填满会拒绝保存**并提示"否则该时段的签到无法被识别，只能手动签到"。
- **新增：钉钉图片通道** —— 同学把二维码发到钉钉群，软件自动下载识别并签到，
  你不需要任何操作。走钉钉 **Stream 模式长连接，不需要公网地址 / 端口映射 / 内网穿透**。
  支持一条消息多张图；兼容钉钉三种消息格式。
- **新增：监听开关** —— 课程页「停止/开启监听」总开关 + 每门课单独开关，
  **保存后立即生效**（旧版是"写完提示重启"，点了等于没反应）；已结课课程自动排除。
- **新增：全局热键** `Ctrl+Alt+Q` —— 复制二维码图片后按下即签到，桌面弹窗显示结果
  （钉钉通道的备用入口；可在 `web.hotkey` 改，设为空字符串关闭）。
- **修复：二维码推送/上传链接在手机上打不开**（此前固定用 127.0.0.1，现在回退局域网 IP）。
- **修复：手机上传页看不到结果**（此前一律显示"正在处理"，现在直接显示成功或失败原因）。
- **修复：软件刚启动时上传的图片被静默丢弃**（现在暂存并在初始化完成后补处理）。
- **修复：剪贴板上传路径不可用**（引用了未定义的变量）。
- 说明：学习通已关闭 IM 取 token 的接口，**IM 通道不可用属平台侧变更**，
  客户端无法修复；软件已降为每 6 小时探测一次，检测由轮询承担，平台恢复后会自动接回。

### v3.6.0

**移除手势/拍照签到；界面重做；手机端访问闭环**

- 手势（轨迹类）与拍照签到**主动移除**自动支持：检测到时推送提醒，由用户在学习通 APP 手动完成
- 桌面端顶部新增实时状态条（监听模式 / 登录 / IM / 二维码待签）；移动端改底部悬浮按钮与底部弹层
- 手机端访问闭环：控制台直接给出带 token 的局域网上传地址并可复制；
  `web.host` 为仅本机时界面提示改法
- 修复：签到前确认取消后无法重新触发、轮询启动多执行一次、签到趋势统计取错字段导致图表恒为 0
- 新增 `npm run validate:ui` 界面自检脚本

### v3.5.0

**界面设计系统升级 —— 排版、颜色、质感全面规范化**

系统学习了 UI 风格分类体系（41 种主流视觉风格的评级与适用场景）、Material Design 3、
iOS Human Interface Guidelines 与 Design Tokens 规范，为桌面端与移动端建立统一的设计系统。

**风格定位**：Clean UI / Flat 3.0 基底 + 克制玻璃拟态（仅导航/浮层模糊，全页面 ≤2 处
`backdrop-filter`，控制 GPU 成本）+ 多层精细阴影 + 顶部内高光。
刻意不采用 Neumorphism（对比度接近 1:1，不适用于主操作）。

- **设计 token 体系**：中性色 13 档、主色 9 档、语义色 4×3 档、字阶 9 档、
  字重 4 档、间距 8px 网格、圆角 6 档（对齐 M3）、阴影 5 级、动效三档时长 + 三条缓动曲线
- **质感提升**：卡片与按钮增加**顶部内高光**（`inset` 高光）与三层阴影
  （柔光 / 接触 / 投影），主按钮改垂直渐变，hover 与 active 分层反馈
- **排版收敛**：132 处硬编码统一为 token——字号 15 种 → 9 种、圆角 8 种 → 6 种、
  字重收敛为 4 档标准值（650 为非标准值，中文字体下会回退导致跨平台不一致）
- **页面标题**提升至 20px / bold（对齐 HIG 大标题层级）
- **修复**：控制台一直显示 v3.1 的历史遗留问题（版本号改为从 package.json 动态读取）

### v3.4.1

**手机端界面按 Material Design 3 / iOS HIG 规范重做**

参考来源：Material Design 3、iOS Human Interface Guidelines，以及 GitHub 上 Tabler、Gentelella 等主流项目的移动端实践。

核心改造 —— **表格改为卡片列表**：
- 表格在手机窄屏上横向挤压严重、可读性差。现在每行渲染为一张卡片，字段以「标签左 / 值右」排列，首列作为卡片标题独占整行并带分隔线
- 为全部 21 个单元格补 `data-label`，CSS 用 `attr(data-label)` 生成行内标签

其他规范落地：
- 卡片圆角统一 **16px**（M3 的 Large 圆角档位）
- 统计卡片双列网格（375px 级窄屏也保持双列，避免纵向拉得过长）
- 操作按钮在手机上**纵向堆叠并占满宽度**（修复文字被挤断成两行）
- 设置项长值自动换行，不再挤压折行
- 触控目标：按钮 ≥44px、输入框 ≥44px（对齐 HIG 的 44×44pt 最小触控区）
- 动效统一 200ms 自然缓动，卡片增加按压反馈
- 分区间距 24px、屏幕边距 16px

### v3.4.0

**手机版控制台**

- **移动端界面重做**：底部固定**标签栏**（替换桌面端侧边栏，位于拇指可达区）、导航图标放大、触控目标 ≥ 42px、输入框统一 16px 字号（防 iOS 聚焦时自动放大）
- **刘海屏与安全区适配**：`viewport-fit=cover` + `env(safe-area-inset-bottom)`，底部标签栏不被 iPhone 小黑条遮挡；纵向高度改用 `dvh` 动态视口单位，规避移动浏览器地址栏收起/展开导致的高度跳动
- **PWA 支持**：新增 `manifest.webmanifest` 与 Service Worker，手机浏览器可「添加到主屏幕」，以独立 App 形态（全屏、无地址栏）打开；断网时回退到缓存壳。`/api/*` 一律直连不缓存，保证数据实时
- 新增 192×192 图标（PWA 安装要求）

**怎么用**：把 `web.host` 设为 `0.0.0.0` 并设置 `web.token`，手机连同一 Wi-Fi 后访问 `http://电脑IP:3456/?token=...`（详见「手机访问」一节）。

> 数据不出局域网——签到引擎仍运行在电脑上，手机只是控制端。独立的手机版 App 正在开发中。

### v3.3.0

**重大改进：软件内更新不再需要走安装向导**

接入 electron-updater，把原来的「下载完整安装包 → 手动走安装向导」改为：

- **差分下载**：利用随包生成的 `.blockmap` 块指纹，只下载发生变化的文件块。以往每次更新都要下完整 106 MB，现在通常只需几 MB ~ 几十 MB
- **静默安装 + 自动重启**：点一次「重启并更新」，软件自动完成安装并重新打开，不再弹安装向导、无需手动点"下一步"
- **更新源自动择优**：检查更新时先探测国内镜像（`gh-proxy.com` / `ghfast.top`）能否取到清单，不可用则回退 GitHub 官方
- 更新界面细化：显示已下载量 / 总量 / 实时速度，可直接看出差分是否生效

> ⚠️ **升级提示**：本版是「过渡版本」——你现在用的 ≤3.2.1 仍是旧的整包下载逻辑，**需要手动下载安装一次 v3.3.0**；从 v3.3.0 起，后续更新才开始享受差分与静默安装。
>
> 同时安装包命名由中文改为 ASCII（`SuperstarCheckin-Setup-x.y.z.exe`），并放宽压缩级别以提升差分效率，因此安装包体积会比之前略大。

### v3.2.1

**修复**：
- **更新下载源实测校准**：剔除 3 个已失效镜像（`mirror.ghproxy.com`、`github.moeyy.xyz`、`gh.api.99988866.xyz`），新增 `ghfast.top`。此前软件会依次等待失效源超时，是"更新下载慢"的主要成因。
  实测（106MB 安装包全量）：`gh-proxy.com` ≈ **1.39 MB/s**、`ghfast.top` ≈ **1.25 MB/s**、`ghproxy.net` ≈ 0.03 MB/s（保留作兜底）

**整理**：
- 目录归类：架构文档移入 `docs/`、UI 截图移入 `docs/screenshots/`、历史图标归档至 `assets/archive/`

### v3.2.0

**新增功能**：
- **拍照签到**：检测到后推送提醒，需在学习通 APP 中手动完成（本人到场拍摄，已停止自动支持）
- **通知渠道扩展至 8 种**：新增 Telegram、飞书、企业微信、Server酱（原有钉钉 / Bark / PushPlus / 邮件）
- **签到状态持久化**：去重标记、失败计数、待处理队列写入 `data/sign-state.json`，软件重启后不再重复处理、也不会丢失重试机会
- **剪贴板识别**：开启 `web.watchClipboard` 后，复制或截图含签到二维码的图片即自动识别
- **配置导入**：新增从文件导入配置（与导出配套），换机迁移更省事
- **导出接口**：新增 `/api/history/export`、`/api/logs/export`、`/api/config/export|import`

**调整与优化**：
- **服务端口与监听地址统一**：移除原 `dingtalk.port`，统一由 `web.port` 控制；新增 `web.host`（默认 `127.0.0.1`，设为 `0.0.0.0` 可局域网访问，建议同时配置 `token`）
- **二维码解码改为纯本地**：`ocr.provider` 取值由 `zxing` 改为 `local`（jsQR）
- 依赖精简：移除 `ws` / `tencentcloud-sdk-nodejs` / `qrcode` / `png-to-ico`；`nodemailer` 6 → 10、`sharp` 0.33 → 0.35
- 状态文件改为**原子写入**（临时文件 + rename），避免写一半损坏
- 处理队列增加 LRU 上限（5000 条）并补充过期清扫，避免长期运行内存膨胀

**移除**：
- 常用位置收藏（`geo.favorites`）——位置签到改为直接按课程坐标生成签到点

**图标**：更新为白底 + 橙色主色调版本

> ⚠️ **升级提示**：配置中若仍写有 `dingtalk.port`，升级后将不再生效（端口以 `web.port` 为准，默认 3456）；`ocr.provider: zxing` 需改为 `local`。

### v3.1.0

**新增功能（12 项）**：
- 模拟人类延迟：检测到签到后随机等待 30~300 秒再提交，避免秒签被怀疑
- 签到前确认可取消：检测到签到后先弹通知倒计时，可点击取消，超时自动签
- 课程备注：课表页每门课可加备注（如"老师爱点人""单周上课"）
- 位置快捷收藏：常用位置（宿舍/教室/图书馆）一键保存切换
- 签到活动详情：课表页点击「详情」查看某门课所有签到记录
- 课前预检查：每天定时检查账号 Cookie 有效性和网络连通性
- 智能轮询：白天短间隔、夜间长间隔自动切换
- 漏签预警：日报中列出最近 3 天零签到的课程
- 配置导入/导出：一键迁移配置到新电脑
- 课表页：课程卡片网格 + 监听状态 + 签到统计
- 多账号独立统计：每个账号分别显示成功/失败/成功率
- 结课自动停用：自动识别并停用上学期已结课课程

**优化**：
- 软件图标重新设计（深炭灰 + 白闹钟 + 暖橙对勾）
- 更新下载自动使用国内镜像加速
- 修复打包后软件内图标加载失败的问题

### v3.0.0

- 全新 Electron 桌面壳（自绘标题栏，去掉浏览器依赖）
- 签到后二次核对
- 检查更新（GitHub Releases）
- 网络诊断、代理配置
- 每日签到日报 + 每周周报
- 签到趋势图、签到日历视图
- 托盘菜单增强、日志导出
- 免责声明弹窗
- 多账号共用、课程监听开关

---

---

## 💬 反馈与贡献

- 遇到问题或有新想法，请到 [Issues](https://github.com/liixnglinb/Superstar-checkin/issues) 提 issue，附上软件版本、系统版本和相关日志（`crash.log` 或实时日志页导出，**发之前去掉账号密码等敏感信息**）。
- 欢迎提 PR：改代码前请先跑 `npm run typecheck && npm test && npm run validate:ui`，通过再提交。
- 本项目使用 GPL-3.0 开源协议，详见 [LICENSE](LICENSE)。

## 📄 开源协议

本项目仅供个人学习自动化研究使用。

---

## ⚠️ 免责声明

本软件仅用于个人学习自动化技术研究。使用本软件进行签到可能违反所在学校的考勤管理规定，请自行评估风险并承担后果。

- 请勿将软件用于作弊、代签等违规用途
- 软件作者不对使用本软件导致的任何后果负责
- 学习通（超星）是注册商标，本软件与学习通官方无任何关联
- 请遵守学校规章制度和相关法律法规
