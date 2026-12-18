<div align="center">

<img src="assets/project-cover.png" alt="学习通签到助手 · 签到这件小事，不必再费心。" width="100%">

# 学习通签到助手

**签到这件小事，不必再费心。**

ChaoXing Auto Sign · Android 正式版 / 预览版 · 老师一发布签到，手机自动完成

[![Release](https://custom-icon-badges.demolab.com/github/v/release/liixnglinb/Superstar-checkin?style=flat-square&logo=tag&label=%E6%9C%80%E6%96%B0%E7%89%88&labelColor=0d1117&color=2da44e)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Platform](https://img.shields.io/badge/platform-Android-2da44e?style=flat-square)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Stars](https://custom-icon-badges.demolab.com/github/stars/liixnglinb/Superstar-checkin?style=flat-square&logo=star&label=Stars&labelColor=0d1117&color=f4a340)](https://github.com/liixnglinb/Superstar-checkin/stargazers)
[![Last Commit](https://custom-icon-badges.demolab.com/github/last-commit/liixnglinb/Superstar-checkin?style=flat-square&logo=git&label=%E6%9C%80%E8%BF%91%E6%8F%90%E4%BA%A4&labelColor=0d1117&color=5898ff)](https://github.com/liixnglinb/Superstar-checkin/commits)

<br>

[**下载安卓版**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-stable-android.apk) &nbsp;·&nbsp; [**使用介绍**](https://lxlrwxs.top/checkin/intro.html) &nbsp;·&nbsp; [**下载页**](https://lxlrwxs.top/checkin/) &nbsp;·&nbsp; [**更新日志**](#-更新日志)

</div>

> 一款面向学生的学习通（超星）自动签到 App。装在手机上常驻后台，通过 **IM 实时推送** 监听老师发布的签到：**位置签到自动完成**、**二维码签到扫码确认**；普通 / 拍照 / 手势签到不代签，留给你自己在学习通里完成。
>
> 支持多账号、课程列表、地图选点、主题外观与应用内更新；只提供 Android 正式版与自带 Chromium 内核的 Android 预览版。
>
> **无广告 · 无会员** —— 全部功能免费，不接任何广告与付费项。

---

<details>
<summary><b>📑 目录</b></summary>

- [📱 下载](#-下载)
- [✨ 软件亮点](#-软件亮点)
- [📦 安装](#-安装)
- [🚀 快速上手](#-快速上手)
- [🎯 功能详解](#-功能详解)
- [📝 更新日志](#-更新日志)
- [💬 反馈与建议](#-反馈与建议)
- [📄 授权与使用](#-授权与使用)
- [🚨 免责声明](#-免责声明)
- [🌏 English](#-english)

</details>

---

## 📱 下载

| 端 | 下载 | 说明 |
|---|---|---|
| 🤖 安卓正式版 | [**SuperstarCheckin-3.26.9-stable-android.apk**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-3.26.9-stable-android.apk) | 正式版（release）包，体积最小、最推荐；可直接安装；从 v3.23.20 及以前升级须先卸载旧版（签名已更换） |
| 🤖 安卓预览版 | [Releases 预发布区](https://github.com/liixnglinb/Superstar-checkin/releases) | 自带 Chromium 内核 · 高刷；从预发布 Release 下载 |

> 全部版本见 [Releases](https://github.com/liixnglinb/Superstar-checkin/releases)。网页下载页：[lxlrwxs.top/checkin](https://lxlrwxs.top/checkin/) · 图文使用介绍：[lxlrwxs.top/checkin/intro.html](https://lxlrwxs.top/checkin/intro.html)
>
> 🖥️ Windows 桌面版已停止发布：v3.23.14 起不再提供安装包，历史版本仍可在 Releases 里下载。
>
> 🍎 iOS 版已下线，不再提供 iPhone / iPad 安装包。

---

## 🌏 English

**ChaoXing Auto Sign** is an Android app that auto-completes Chaoxing (超星学习通) class check-ins. It listens for check-in activities over the IM push channel, signs location check-ins automatically, and handles QR check-ins after you scan the code. General / photo / gesture check-ins are left to you in the official app.

- **IM push**: one long-lived connection per account, so a check-in reaches the phone the moment the teacher posts it
- **Multi-account**: several Chaoxing accounts on one phone, each signed only for the courses it is enrolled in
- **Location check-in**: pick the spot on the map once per course; the app submits within a 10 m radius
- **QR check-in**: scan with the camera or pick from the gallery, then confirm; you can sign for selected accounts only
- **Privacy-first**: credentials are encrypted on the device — nothing is uploaded

> For personal study & automation research only. Please follow your school's attendance rules — see the disclaimer below.

---

## ✨ 软件亮点

| 亮点 | 说明 |
|---|---|
| 📲 **IM 实时推送** | 每个账号一条环信长连接，老师一发布签到手机立刻收到，不靠定时轮询 |
| 📍 **位置签到全自动** | 每门课在地图上选一次位置，签到时在 10 米范围内生成签到点提交 |
| 📷 **扫码签到** | 收到二维码签到会提醒，点「扫码」拍码或相册上传，确认后完成；可只签指定账号 |
| 👥 **多账号共用** | 一台手机挂多个学习通账号，各自只签自己选的课，失败互不影响 |
| 🗓️ **课程列表** | 课程封面、班级群、课程预设位置一目了然，切页自动复用已加载的封面与头像 |
| 🎨 **外观可调** | 深色 / 浅色 / 跟随系统、纯黑、主题色（含跟随系统强调色与自定义色）、液态玻璃、字体与字阶 |
| 🔄 **应用内更新** | 检查更新 → 选最快的镜像源下载 → 直接安装，老版本覆盖安装 |
| 🔒 **隐私安全** | 账号密码在手机本地加密存储，不上传任何服务器 |

---

## 📦 安装

1. 从上方「下载」表或 [下载页](https://lxlrwxs.top/checkin/) 下载最新版 APK
2. 用文件管理器打开，按系统提示允许「安装未知来源的应用」
3. 首次启动按引导登录学习通账号，并允许**通知**与**后台运行**（关闭电池优化），这样切到后台也能收到签到提醒

> v3.26.2 起后续新版本可直接覆盖安装；从 v3.23.20 及更早版本升级必须先卸载旧版（签名密钥已更换），卸载会清空本地账号、位置与签到记录。

---

## 🚀 快速上手

### 第一步：登录账号

1. 打开 App，在「设置 → 账号管理」里添加学习通账号（手机号 + 密码）
2. 登录成功后会自动拉取课程列表
3. 需要多个账号就继续「添加账号」，每个账号各有一条独立的 IM 连接

> 账号密码在手机本地加密保存（密钥存在系统安全存储里），不会上传。

### 第二步：给课程选位置

1. 位置签到需要先知道「这门课在哪上」：在课程详情里点「签到位置」，在地图上选点保存
2. 没设预设位置的课收到位置签到时，卡片会提醒你手动选一次位置；选完会自动保存为该课的预设位置。常用位置只作为选点候选，不再自动兜底

### 第三步：等签到

配置好之后什么都不用做：

- 老师发布**位置签到** → 自动签，签完发系统通知
- 老师发布**二维码签到** → 发通知提醒，打开「签到」页点扫码，拍二维码或从相册选图，确认后签到
- **普通签到 / 拍照签到 / 手势签到** → 本应用不处理，请自己在学习通 App 里签

---

## 🎯 功能详解

### 签到类型

| 签到类型 | 行为 | 说明 |
|---|---|---|
| **位置签到** | 全自动 | 课程已设预设位置时自动提交（预设坐标 10 米内随机漂移）；没设时提醒你手动选一次，选完自动保存为该课预设 |
| **二维码签到** | 半自动 | 收到后挂起并通知，扫码 / 相册识图后确认签到；可只选部分账号；二维码 10 分钟内有效 |
| **普通签到** | 不代签 | 不提交、不提醒，留给你在学习通里签 |
| **拍照 / 手势签到** | 不代签 | 本人拍摄与轨迹类无法自动完成 |

### 📡 检测方式：IM 实时推送

- 通过环信 token 直连，**每个账号一条独立长连接**，老师一发签到就收到
- 不做定时轮询、不按课表触发；登录态失效时会自动尝试重新登录，仍失败会提醒你重新添加账号
- 「设置 → 签到通道 → 重新连接签到通道」可以手动重连所有账号的 IM

### 📍 位置签到

- 每门课可单独设「签到位置」（地图选点，默认落在你当前位置）；常用位置只作为选点候选，不再作为自动兜底
- 提交时以老师发布的坐标为中心，在 10 米半径内生成签到点并做随机漂移，避免每次都是同一个点
- 选点器内置高德地图（没配 key 时自动回落免 key 瓦片），手机上全屏显示

### 📷 扫码签到

- 打开即出画面，不闪屏；取景框带绿色扫描线（与微信一致）
- 识别成功后弹出确认卡，可勾选要签的账号；部分账号失败时凭证保留，可以换账号重试
- 二维码里的 enc 只在内存里暂存，10 分钟过期

### 👥 多账号

- 一台手机可挂多个学习通账号，各自独立统计
- 一条推送会覆盖所有选了这门课的账号；没选这门课的账号不会去签，也不会刷失败通知
- 可以给账号起别名，方便区分

### 🗓️ 课程课表

- 「今日课表 / 全部课程」两段切换，显示课程封面、任课老师、班级群与签到记录
- 点课程卡片可查看签到活动详情（时间、类型、账号、结果）

### 🔔 通知与后台运行

- 签到结果、二维码签到提醒、需要重新登录等都会发系统通知（可在「设置 → 通用设置」里分别关闭「签到结果提醒」与「异常告警」）
- 首次启动会引导关闭电池优化，让 App 切到后台后仍能收到推送
- 「通用设置」里还可以关掉触感反馈、开启连续扫码、折叠签到信息

### 🎨 外观

- 深色 / 浅色 / 跟随系统三态，另有纯黑档
- 主题色可跟随系统强调色（Material You），也可在色板里选，或长按添加自定义色
- 配色风格、液态玻璃、字体、文本缩放均可调；切换主题不再闪屏

### 🔄 应用内更新

- 「设置 → 关于」页可检查更新：先测速选最快的镜像源，再下载 APK 并直接调起安装
- 校验值不对的包不会进入可安装状态；下载源失败会自动换下一个可信源

### 🔒 数据与隐私

- 账号、课程、课表、签到记录都存在应用私有区，卸载即清除
- 密码不存明文：用系统安全存储里的密钥做 AES 加密
- 不上传任何服务器；需要反馈问题时，用「设置 → 诊断与日志」里复制的诊断信息（不含账号密码）

---

---

## 📝 更新日志

以下为当前最新版本的更新说明；历史版本说明见 [Releases](https://github.com/liixnglinb/Superstar-checkin/releases)。

完整更新日志见 [CHANGELOG.md](CHANGELOG.md)，当前版本号与安装包信息见 [version.json](version.json)。

### v3.26.9（2026-12-18，手势/二维码支持位置要求与 UI/性能稳定性优化）

当前最新正式版，发布页：[v3.26.9](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.26.9)。

- 手势签到与二维码签到支持老师开启「同时要求位置」：自动复用课程预设位置与定位签名链提交，卡片详情同步显示老师指定地址与范围
- 优化手势确认体验：去掉读不到手势码时干等 12 秒的问题，快速响应并直接弹出手势输入；多账号手势预校验失败/锁定时立刻熔断，并修复手势签完后卡片残留「手动输入手势」按钮的问题
- 全面修复数据与资源隐患：本地快照异常保护与切后台即时落盘、扫码相机/Worker 防泄漏、增删账号定时器清理、地图拖拽中断恢复、全部记录快照防误删、空弹层防锁死与诊断日志就地刷新不折叠
- 渲染与网络优化：修复旧版 WebView 液态玻璃兜底并让「无玻璃」档真正免除 `backdrop-filter` 开销，图片请求去重 + 失败冷却，空闲守护减少无意义重绘，优化更新线路测速
- 版本号 3.26.9，versionCode 91，签名密钥不变，可直接覆盖安装

---

## 💬 反馈与建议

- 遇到问题或有新想法，请到 [Issues](https://github.com/liixnglinb/Superstar-checkin/issues) 反馈，附上软件版本、系统版本和「设置 → 诊断与日志」里复制的诊断信息（**发之前去掉账号密码等敏感信息**）。
- 本仓库仅提供正式版安装包、更新说明与问题反馈，不再公开源代码与构建流程。

## 📄 授权与使用

本软件为免费使用的闭源软件，仅限个人学习与自动化技术研究使用。未经作者书面许可，禁止修改、反编译、二次打包、二次分发、售卖或用于商业用途；v3.23.20 及更早版本曾以 GPL-3.0 协议发布，该协议仅适用于对应历史版本。详见 [LICENSE](LICENSE)。

---

## 🚨 免责声明

本软件仅用于个人学习自动化技术研究。使用本软件进行签到可能违反所在学校的考勤管理规定，请自行评估风险并承担后果。

- 请勿将软件用于作弊、代签等违规用途
- 软件作者不对使用本软件导致的任何后果负责
- 学习通（超星）是注册商标，本软件与学习通官方无任何关联
- 请遵守学校规章制度和相关法律法规

---

<div align="center">

**如果这个软件帮到了你，欢迎点个 [Star](https://github.com/liixnglinb/Superstar-checkin/stargazers) ⭐**

</div>
