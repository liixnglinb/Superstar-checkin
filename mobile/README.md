# 移动端（Android / iOS）

学习通签到助手的手机版：真正能装的原生壳 + 与仓库 `src/` 共用的同一套签到引擎。
安卓与 iOS 共用同一份引擎和同一份打包产物（`www/`），差别只在外壳能力与系统行为。

## 技术路线决策：Capacitor（不是 Flutter 重写）

| 方案 | 结论 |
|---|---|
| **Capacitor（选中）** | 现有手机网页版已是 HTML/JS；引擎是纯 TypeScript（HTTP + JSON/YAML 文件存储），无原生依赖。Capacitor 的 WebView 跑引擎 bundle，原生插件补齐 HTTP（绕 CORS）、相机、定位、安全存储。改动最小，安卓与 iOS 共用同一份 `src/`。 |
| Flutter 重写（FlClash 路线） | 否决。FlClash 是 67.7K 星的 Flutter 代理客户端，只作 **UI / 动效参考**（深色卡片、底部导航、状态指示），不作代码复用。用 Dart 重写登录、课程、二维码、位置、IM（Easemob SDK）整个引擎不现实。 |
| 纯 Web 壳 / 远程 UI | 否决。只能局域网用、依赖电脑开着，不是“真正能装、独立跑”的 App。 |

## 引擎与外壳

- **引擎**：iOS 上跑的是系统 WebView（WKWebView = WebKit + JavaScriptCore，都是开源项目），
  安卓上是系统 WebView（Chromium）。iOS 不允许 App 自带浏览器引擎，所以不存在“换一个引擎”的选项。
- **打包**：`scripts/build-web.mjs` 用 esbuild 打 `www/`（目标 es2020，iOS 14+ 的 JavaScriptCore 可直接跑；
  引擎里没有用 lookbehind / `replaceAll` / `.at()` 这类旧版 JSC 不支持的语法）。

```
手机 App（Capacitor WebView）
├── www/app.js —— esbuild 打包的引擎 bundle（src/core + src/listeners + src/providers）
│   ├── axios → shims/axios.ts（原生 CapacitorHttp，绕 CORS，可设 Cookie 头）
│   ├── tough-cookie → shims/tough-cookie.ts（轻量内存 CookieJar）
│   ├── fs/path → shims/fs.ts（内存镜像；启动时从 Preferences 一次性加载，写后防抖回存）
│   ├── jsdom → shims/jsdom.ts（WebView 自带真实 window/document/WebSocket）
│   ├── DPAPI/child_process → src/utils/crypto.ts 可插拔后端（移动端注册 MOB-AES）
│   └── Buffer/querystring/process/__dirname → buffer 包 / 小 shim / esbuild define
├── 原生插件：@capacitor/camera（拍照扫码）、@capacitor/geolocation（位置签到本机 GPS）、
│   @capacitor/preferences（fs 镜像持久化）、@aparajita/capacitor-secure-storage（加密密钥）、
│   @capacitor/local-notifications（发现签到/签到结果提醒）
└── src/app.ts —— 移动端 UI（签到 / 课程课表 / 我的）
```

## 检测方式（只有 IM 实时推送）

App 不做定时轮询、不按课表触发：每个账号一条环信长连接（`src/listeners/im-listener.ts`），
老师一发布签到就收到推送。登录态失效会自动尝试重新登录，仍失败时发通知提醒重新添加账号。

> 历史模式名（`hybrid` / `im` / `poll` / `timetable`）只剩类型与文案兼容，界面不再提供切换。

## 平台差异（`src/platform.ts` 是唯一入口，不要散写 `Capacitor.getPlatform()`）

| 能力 | 安卓 | iOS |
|---|---|---|
| 系统栏 | `SystemBarsPlugin`（刷颜色 + 把系统栏高度写进 `--safe-top` / `--safe-bottom`） | 官方 `StatusBar` 插件只设风格；安全区用 `env(safe-area-inset-*)` |
| 后台 | `KeepAlivePlugin`（前台服务 + 关闭电池优化引导） | 没有后台常驻：**前台常驻 + 屏幕常亮**，回到前台自动重连 |
| 更新 | `AppUpdaterPlugin`（下载 APK + 拉起系统安装器） | 不能装 APK：引导去下载页取最新 IPA，用 AltStore / SideStore 自签 |
| 主题色 | `SystemAccentPlugin`（Material You） | 回落默认色 |
| 触感 / 通知 / 相机 / 定位 / 存储 / 加密 | 官方 Capacitor 插件 | 同一套插件 |

## iOS 的后台与续签（必须知道的两件事）

- **后台**：iOS 切到后台后系统会挂起进程，IM 长连接必然断（免费签名没有 APNs 推送）。
  所以 iOS 版要求 App 留在前台（`navigator.wakeLock` 保持屏幕常亮，iOS 16.4+），
  回到前台时 `engine.ts` 的 `onAppForeground()` 会自动重连并补扫班级群。
- **续签**：iOS 不允许 App 自己重新签名，续签必须由签名工具用**用户自己的 Apple ID** 完成。
  CI 只出**未签名 IPA**，用户通过 AltStore / SideStore 自签安装（免费 Apple ID 7 天到期，工具自动续签）。
  站点提供源 JSON `https://lxlrwxs.top/checkin/altstore-source.json`，加一次源就能长期订阅更新。

## 账号凭据

- 密码不存明文：`src/utils/crypto.ts` 的可插拔后端，移动端注册 `MOB-AES:` 后端
  （crypto-js AES，密钥是启动时从系统安全存储取回的 256 位随机串：
  iOS Keychain / Android Keystore，经 `@aparajita/capacitor-secure-storage`）。
- Cookie / 课程 / 课表 / 签到记录走 `superstar-data.json` 等文件，经 fs 镜像存在
  Preferences（应用私有区），不写外部存储。
- `config.yaml` 的账号结构沿用历史格式；旧版桌面 DPAPI 密文在手机上读不出来
  （需在手机上重新输入一次密码，属预期行为）。

## 已知限制

- **bundle id**：`com.liixnglinb.chaoxingcheckin`（去连字符版；历史桌面 appId 含连字符，桌面端已下线）。
- **代理不支持**：原生 HTTP 不走 axios 的 proxy 配置，`config.proxy` 在移动端会被忽略。
- **iOS 尚未真机验证**：键盘高度、相机授权、IM 在 WKWebView 的稳定性、流畅度等仍待真机确认
  （清单见 `.trae/documents/ios-development-plan.md` 的 M6）。

## 本地开发

```bash
cd mobile
npm install            # 安装 Capacitor 与插件
npm run build:web      # esbuild 打包引擎 + UI 到 www/
npx cap sync           # 同步 www/ 到 android/ 与 ios/
npx cap open android   # Android Studio；或 npx cap open ios（需 macOS + Xcode）
```

平台目录 `android/`、`ios/` **都在仓库里**（含自定义插件、Info.plist、图标），CI 直接 `cap sync`，
缺目录才现场 `cap add`。

## 发布（CI）

- `.github/workflows/build-android.yml`：Linux runner，`assembleRelease`，
  产物 `SuperstarCheckin-<版本>-stable-android.apk` + 固定名副本。
- `.github/workflows/build-ios.yml`：macOS runner，`xcodebuild -configuration Release` 不签名，
  产物 `SuperstarCheckin-<版本>-stable-ios.ipa` + 固定名副本；
  校验 bundle id / 版本 / 权限文案 / ATS 后挂到同名 Release（没有对应 Release 就跳过挂载）。
- 两个工作流都是 `workflow_dispatch` 手动触发；正式版 Release 由 `build-release.yml` 创建
  （跑全量测试 + 只建 Release，不出安装包）。

## 目录

- `src/app.ts` —— UI 入口（3 个 Tab：签到 / 课程课表 / 我的）
- `src/engine.ts` —— 引擎接线（启动、IM 监听、回前台重连、扫码签到、手动扫描）
- `src/platform.ts` —— 平台判断（ios / android / web）
- `src/keep-alive.ts` —— 安卓前台服务 + iOS 屏幕常亮
- `src/system-bars.ts` —— 系统栏跟随主题（安卓插件 / iOS StatusBar）
- `src/mobile-fs.ts` —— fs 镜像持久化（Preferences）
- `src/secure-store.ts` —— AES 密钥管理 + 密码加密后端注册
- `src/shims/` —— Node 专属依赖的浏览器替换（见 `ENGINE-AUDIT.md`）
- `scripts/build-web.mjs` —— esbuild 打包脚本
