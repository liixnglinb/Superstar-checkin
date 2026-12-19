<div align="center">

<img src="assets/project-cover.png" alt="学习通签到助手 · 签到这件小事，不必再费心。" width="100%">

# 学习通签到助手

**签到这件小事，不必再费心。**

**装在手机上的原生级学习通自动签到 App · 环信 IM 毫秒级直推 · 零配置即用 · 永久免费无广告**

[![Release](https://custom-icon-badges.demolab.com/github/v/release/liixnglinb/Superstar-checkin?style=flat-square&logo=tag&label=%E6%9C%80%E6%96%B0%E7%89%88&labelColor=0d1117&color=2da44e)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Downloads](https://img.shields.io/github/downloads/liixnglinb/Superstar-checkin/total?style=flat-square&label=%E6%80%BB%E4%B8%8B%E8%BD%BD&labelColor=0d1117&color=2da44e)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Stars](https://custom-icon-badges.demolab.com/github/stars/liixnglinb/Superstar-checkin?style=flat-square&logo=star&label=Stars&labelColor=0d1117&color=f4a340)](https://github.com/liixnglinb/Superstar-checkin/stargazers)
[![Platform](https://img.shields.io/badge/Android-6.0%2B-2da44e?style=flat-square&labelColor=0d1117)](https://github.com/liixnglinb/Superstar-checkin/releases)
[![Free](https://img.shields.io/badge/%E8%B4%B9%E7%94%A8-%E6%B0%B8%E4%B9%85%E5%85%8D%E8%B4%B9%20%C2%B7%20%E6%97%A0%E5%B9%BF%E5%91%8A-5898ff?style=flat-square&labelColor=0d1117)](https://lxlrwxs.top/checkin/)
[![Last Commit](https://custom-icon-badges.demolab.com/github/last-commit/liixnglinb/Superstar-checkin?style=flat-square&logo=git&label=%E6%9C%80%E8%BF%91%E6%9B%B4%E6%96%B0&labelColor=0d1117&color=5898ff)](https://github.com/liixnglinb/Superstar-checkin/commits)

<br>

[**⬇️ 立即下载最新版 APK**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-stable-android.apk) &nbsp;·&nbsp; [**🌐 网页高速下载站**](https://lxlrwxs.top/checkin/) &nbsp;·&nbsp; [**📖 图文使用介绍**](https://lxlrwxs.top/checkin/intro.html) &nbsp;·&nbsp; [**🚀 3 分钟上手**](#-3-分钟极速上手) &nbsp;·&nbsp; [**📝 更新日志**](#-更新日志)

</div>

<br>

> [!TIP]
> **不需要电脑、不需要服务器、不需要配 Python / 青龙面板、不需要手动抓 Cookie。**
>
> 直接在安卓手机上装好 App、登录账号、给每门课点一次地图位置，接下来放进后台即可：**老师一发位置签到，毫秒级收到推送并自动完成；遇到二维码签到，点卡片扫码或选相册图即可确认提交**——全部本地直连、系统安全存储加密、**无广告、无会员、永久免费**。

---

## ⚡ 为什么它比同类学习通签到工具更好？

网上常见的学习通签到方案，大多是**命令行脚本、青龙面板/Docker 定时轮询，或是带广告收费的粗糙套壳**。本项目针对真实上课场景打磨了 **90+ 个版本**，核心体验完全不在一个量级：

| 对比维度 | ✨ 学习通签到助手（本项目） | 传统 Python / 青龙面板脚本 | 普通第三方壳 App |
|---|---|---|---|
| **上手门槛** | **装 APK 登录即用，3 分钟跑通**，全程可视化地图选点 | 需要服务器/电脑挂机、配环境、抓 Cookie、改 JSON | 常需关注公众号、看广告或填邀请码 |
| **监听机制** | **环信 IM 长连接实时直推**，老师发签毫秒级到达，辅以班级群漫游补扫 | 定时轮询（延迟 30~60 秒），既容易漏签又频繁刷接口 | 轮询为主，切后台容易断连漏签 |
| **位置签到真实度** | **GCJ-02 ⇄ BD-09 精准换算 + 10 米随机漂移 + 完整客户端定位签名链（`locationResult`）+ 二次核对补交**，并自动在地图标出老师参考点 | 多数裸传固定坐标，易触发定位异常或距离校验失败 | 坐标偏移不准，缺定位签名链 |
| **二维码带位置** | **扫码 / 相册识图双通道**，老师开启「同时要求位置」时自动补全课程预设位置与定位签名，支持多账号批量签 | 往往无法方便扫码，或开启位置限制后直接失败 | 多数只支持纯扫码 |
| **多账号能力** | **单机多账号独立 IM 长连接**，各自只签自己选的课，单号失败互不牵连 | 多账号配置繁琐，极易串课或混用会话 | 多数单账号或需付费解锁多开 |
| **隐私与费用** | **账号密码仅存手机系统 Keystore（AES 加密）**，直连学习通零中转；**永久免费 · 无广告 · 无会员** | 自行部署较安全，但维护成本高 | 部分收集账号 Cookie 或弹窗收费 |
| **界面与更新** | **Material You 动态取色 + 液态玻璃 + 纯黑深色主题 + 应用内多镜像自动测速更新** | 黑框命令行 / 无界面 | 界面简陋，更新靠加群找包 |

---

## 🎯 签到支持范围（清晰透明，做强核心）

我们不做花哨却不可靠的「伪功能」，也不替用户乱试错消耗签到机会，而是把**大学课堂最高频、最核心的两种签到**做到极致稳定：

| 签到类型 | 处理方式 | 实际体验说明 |
|---|---|---|
| 📍 **位置签到** | ✅ **全自动完成** | 每门课预设一次位置，老师发签后自动在 10 米范围内自然漂移 + 定位签名提交，并推送系统通知；未设位置时挂起卡片并标出老师定位参考点，一键对准补签 |
| 📷 **二维码签到** | ✅ **扫码 / 相册确认** | 收到推送立刻通知并挂起卡片，支持现场拍照扫码或直接选同学发来的相册二维码；支持老师开启**同时要求位置**，支持勾选指定账号批量提交 |
| 📝 **普通 / 拍照 / 手势 / 签到码** | ↩️ **官方学习通完成** | 本应用不代签、不打扰、不误触消耗签到机会，遇到时直接回官方学习通 App 完成即可 |

---

## 📸 真实界面预览

<table>
  <tr>
    <td align="center" width="25%">
      <img src="assets/screenshots/01-checkin.jpg" alt="签到页" width="100%"><br>
      <sub><b>签到主页</b><br>守护状态 · 待处理卡片 · 实时记录</sub>
    </td>
    <td align="center" width="25%">
      <img src="assets/screenshots/02-courses.jpg" alt="课程页" width="100%"><br>
      <sub><b>课程与课表</b><br>今日课表 · 一键地图预设位置</sub>
    </td>
    <td align="center" width="25%">
      <img src="assets/screenshots/03-mine.jpg" alt="我的" width="100%"><br>
      <sub><b>我的与多账号</b><br>多账号独立守护 · 签到统计</sub>
    </td>
    <td align="center" width="25%">
      <img src="assets/screenshots/04-settings.jpg" alt="设置" width="100%"><br>
      <sub><b>外观与设置</b><br>Material You · 液态玻璃 · 测速更新</sub>
    </td>
  </tr>
</table>

---

## 🚀 3 分钟极速上手

按照下面 4 步走，**不用折腾任何命令行**，马上就能开始自动守护：

1. **下载安装 APK**
   - 直接点上方 [**⬇️ 立即下载最新版 APK**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-stable-android.apk)；如果 GitHub 直连较慢，推荐使用 [**🌐 网页高速下载站（自动测速镜像）**](https://lxlrwxs.top/checkin/)。
   - 安装时按系统提示允许「安装未知来源的应用」。
2. **登录账号并开启后台保活（最关键一步）**
   - 首次启动按引导登录学习通账号（支持添加多个账号）。
   - 按提示允许 **通知权限** 与 **忽略电池优化 / 允许后台运行**，并在系统最近任务里给 App 上锁——这样锁屏切后台时，环信长连接也能稳稳在线、不错过任何一条推送。
3. **给每门课设置一次「签到位置」**
   - 进入「课程」页（或「签到 → 位置签到」）在地图上选一次教室位置即可长期生效。
   - 💡 **小技巧**：不知道教室精确经纬度？**等老师发一次位置签到时，App 会把老师发布的定位直接标在地图上**，点一下「对准老师位置」即可精准设好，之后这门课就全自动了。
4. **放进后台，安心上课**
   - 位置签到全自动完成并弹通知；二维码签到收到提醒后点卡片「扫码 / 相册选图」确认即可。所有签到结果、距离误差与多账号明细都能在「最近签到」里随时点开复查。

> 📖 想要更细致的图文讲解与保活指引？直接查看 [**图文使用介绍页**](https://lxlrwxs.top/checkin/intro.html)。

---

## ✨ 核心特性一览

- **⚡ 环信 IM 毫秒级推送 + 断线漫游补扫**：每个账号独立维护环信长连接，零定时轮询；切网或重连时自动漫游补扫班级群，尽量避免漏签。
- **🛰️ 完整的定位签名链与防异常细节**：内置 GCJ-02 ⇄ BD-09 坐标互转、5~30 米自然漂移（默认 10 米）、RSA 设备凭据与 `locationResult` 签名提交、10~30 秒随机延迟防扎堆，并在提交后自动二次核对、异常自动补交。
- **📷 二维码全场景支持**：原生相机 + jsQR Web Worker 离线快速识图，支持相册选图；老师开启「二维码同时要求位置」时自动补带课程预设位置与定位签名。
- **👥 真正隔离的多账号守护**：一台手机可挂多个学习通账号，按各自课程独立匹配、独立连接，一个账号密码失效或签到失败绝不拖累其他账号。
- **🔒 本地加密直连，隐私零上传**：账号凭据通过手机系统安全存储（Keystore）生成 AES 密钥本地加密保存，网络请求全部直连学习通官方接口，不经过任何作者自建中转服务器。
- **🎨 原生级高定外观**：深色 / 浅色 / 跟随系统、纯黑（AMOLED 省电）、Material You 动态取色与自定义主题色、可调液态玻璃分级、字体与字阶调节。
- **🚀 应用内多源测速更新**：内置 GitHub 与多条高速镜像自动测速，选最快线路一键下载覆盖安装，账号与课程位置无损保留。

---

## 📱 下载与版本选择

| 版本 | 下载入口 | 适用人群与说明 |
|---|---|---|
| 🤖 **安卓正式版（推荐）** | [**SuperstarCheckin-3.26.11-stable-android.apk**](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-3.26.11-stable-android.apk)<br><sub>备用固定链接：[SuperstarCheckin-stable-android.apk](https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-stable-android.apk)</sub> | **绝大多数用户首选** · 体积约 4.8 MB · 正式签名 release 包 · Android 6.0+ · 支持直接覆盖升级并保留全部数据 |
| 🌐 **网页高速下载站** | [**lxlrwxs.top/checkin**](https://lxlrwxs.top/checkin/) | **国内网络推荐** · 自动测速选最快镜像源下载，无需科学上网 |
| 🧪 **安卓预览版** | [Releases 预发布区](https://github.com/liixnglinb/Superstar-checkin/releases) | 内置独立 Chromium 内核 · 高刷体验 · 独立包名可与正式版共存（适合系统 WebView 过旧的机型） |

> [!NOTE]
> **平台与升级说明**
> - **支持平台**：仅支持 **Android 6.0+**；不支持 iPhone / iPad（iOS 已下线）、鸿蒙 NEXT 与 Windows（桌面版已于 v3.23.14 停止发布，历史包仍留存于 Releases）。
> - **覆盖升级**：**v3.26.2 及之后版本均采用同一签名密钥，直接覆盖安装即可，账号、预设位置与签到记录全部保留**；若你仍停留在 v3.23.20 及更早版本，因签名更换需先卸载旧版再装新版。

---

## ❓ 常见问题速查

<details>
<summary><b>1. 锁屏或切到后台后收不到签到提醒怎么办？</b></summary>

安卓各家厂商（小米 / 华为 / OPPO / vivo / 一加等）默认会清理后台长连接。请在系统设置中为「学习通签到助手」完成三项授权：
1. **允许通知**（开启横幅与锁屏通知）；
2. **电池优化设为「无限制 / 不优化」**，并允许「后台高耗电 / 自启动」；
3. 在系统最近任务界面**下拉或点右上角给 App 加锁**。

</details>

<details>
<summary><b>2. 账号密码安全吗？会不会上传到第三方服务器？</b></summary>

**绝对不会。** 你的账号密码与会话 Cookie 仅通过手机系统安全存储（Android Keystore）AES 加密后保存在本机应用私有目录，所有签到与课程请求均由手机**直接访问学习通官方接口**，不存在任何中转或收集服务器。

</details>

<details>
<summary><b>3. 为什么不支持手势签到、拍照签到或签到码签到？</b></summary>

学习通服务端对普通学生账号不下发明文手势码与签到码（仅教师 / 助教 / 课程创建者可见），在没有老师权限的前提下无法实现真正意义上的全自动；拍照签到同样依赖现场实拍。为了避免误触消耗签到机会，本应用专注把**位置签到（自动）**与**二维码签到（扫码/相册确认）**做到最稳，其他类型直接回官方学习通完成即可。

</details>

<details>
<summary><b>4. 遇到问题怎么高效反馈？</b></summary>

进入 App 右上角「设置 → 诊断与日志」复制脱敏后的诊断信息（提交前请再次确认不含个人账号密码），连同软件版本号和安卓机型一起提交到 [Issues](https://github.com/liixnglinb/Superstar-checkin/issues)，便于快速定位修复。

</details>

---

## 📝 更新日志

以下为当前最新版本的更新说明；历史版本说明见 [Releases](https://github.com/liixnglinb/Superstar-checkin/releases)。

完整更新日志见 [CHANGELOG.md](CHANGELOG.md)，当前版本号与安装包信息见 [version.json](version.json)。

### v3.26.11（2026-12-19，下线手势签到，聚焦位置与二维码签到）

当前最新正式版，发布页：[v3.26.11](https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.26.11)。

- **下线手势签到功能**：因学习通服务端仅对教师 / 助教 / 课程创建者下发明文手势码、普通学生账号无法自动读取，彻底移除核心引擎与移动端的手势签到逻辑、微信端取码接口、待确认卡片及九宫格输入弹层，代码与安装包更轻更稳
- **聚焦位置签到与二维码签到**：完整保留位置签到全自动（课程预设位置 + 百度 BD-09 换算 + 10 米随机漂移 + 客户端定位签名链）与二维码签到（扫码/相册识图确认，支持老师开启「同时要求位置」）；普通 / 拍照 / 手势 / 签到码均不代签、不打扰
- **全面重构仓库首页介绍**：新增与传统脚本/壳 App 的对比矩阵、清晰的签到支持范围表、3 分钟极速上手指南、核心特性拆解与常见问题速查
- 版本号 3.26.11，versionCode 93，签名密钥不变，可直接覆盖安装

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

**如果这个软件真切帮到了你，欢迎点个 [Star](https://github.com/liixnglinb/Superstar-checkin/stargazers) ⭐ 支持持续维护，也欢迎分享给身边的同学**

</div>