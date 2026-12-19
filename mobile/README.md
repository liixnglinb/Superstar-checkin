# 移动端（Android）

学习通签到助手的手机版：真正能装的原生壳 + 与仓库 `src/` 共用的同一套签到引擎。
当前仅发布安卓版本（正式版与自带 Chromium 内核的预览版），iOS 端已下线。

## 技术路线决策：Capacitor（不是 Flutter 重写）

| 方案 | 结论 |
|---|---|
| **Capacitor（选中）** | 现有手机网页版已是 HTML/JS；引擎是纯 TypeScript（HTTP + JSON/YAML 文件存储），无原生依赖。Capacitor 的 WebView 跑引擎 bundle，原生插件补齐 HTTP（绕 CORS）、相机、定位、安全存储。改动最小，安卓外壳直接复用同一份 `src/`。 |
| Flutter 重写（FlClash 路线） | 否决。FlClash 是 67.7K 星的 Flutter 代理客户端，只作 **UI / 动效参考**（深色卡片、底部导航、状态指示），不作代码复用。用 Dart 重写登录、课程、二维码、位置、IM（Easemob SDK）整个引擎不现实。 |
| 纯 Web 壳 / 远程 UI | 否决。只能局域网用、依赖电脑开着，不是“真正能装、独立跑”的 App。 |

## 引擎与外壳

- **引擎**：运行在安卓系统 WebView（Chromium）中。
- **打包**：`scripts/build-web.mjs` 用 esbuild 打 `www/`。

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

## 平台能力（当前仅安卓外壳）

| 能力 | 安卓实现 |
|---|---|
| 系统栏 | `SystemBarsPlugin`（刷颜色 + 把系统栏高度写进 `--safe-top` / `--safe-bottom`） |
| 后台 | `KeepAlivePlugin`（前台服务 + 关闭电池优化引导） |
| 更新 | `AppUpdaterPlugin`（下载 APK + 拉起系统安装器） |
| 主题色 | `SystemAccentPlugin`（Material You） |
| 触感 / 通知 / 相机 / 定位 / 存储 / 加密 | 官方 Capacitor 插件 |

## 账号凭据

- 密码不存明文：`src/utils/crypto.ts` 的可插拔后端，移动端注册 `MOB-AES:` 后端
  （crypto-js AES，密钥是启动时从系统安全存储取回的 256 位随机串：
  Android Keystore，经 `@aparajita/capacitor-secure-storage`）。
- Cookie / 课程 / 课表 / 签到记录走 `superstar-data.json` 等文件，经 fs 镜像存在
  Preferences（应用私有区），不写外部存储。
- `config.yaml` 的账号结构沿用历史格式；旧版桌面 DPAPI 密文在手机上读不出来
  （需在手机上重新输入一次密码，属预期行为）。

## 已知限制

- **bundle id**：`com.liixnglinb.chaoxingcheckin`（去连字符版；历史桌面 appId 含连字符，桌面端已下线）。
- **代理不支持**：原生 HTTP 不走 axios 的 proxy 配置，`config.proxy` 在移动端会被忽略。
## 本地开发

```bash
cd mobile
npm install            # 安装 Capacitor 与插件
npm run build:web      # esbuild 打包引擎 + UI 到 www/
npx cap sync android   # 同步 www/ 到 android/
npx cap open android   # Android Studio
```

平台目录 `android/` 在仓库里（含自定义插件、图标），CI 直接 `cap sync`，
缺目录才现场 `cap add`。

## 发布（CI）

- `.github/workflows/build-android.yml`：Linux runner，`assembleRelease`，
  产物 `SuperstarCheckin-<版本>-stable-android.apk` + 固定名副本。
- 安卓预览版由独立的预发布流程打包（自带 Chromium 内核），正式版 Release 由 `build-release.yml` 创建
  （跑全量测试 + 只建 Release，不出安装包）。

## 目录

- `src/app.ts` —— UI 入口（3 个 Tab：签到 / 课程课表 / 我的）
- `src/engine.ts` —— 引擎接线（启动、IM 监听、回前台重连、扫码签到、手动扫描）
- `src/platform.ts` —— 平台判断（android / web）
- `src/keep-alive.ts` —— 安卓前台服务 + 电池优化引导
- `src/system-bars.ts` —— 系统栏跟随主题（安卓插件）
- `src/mobile-fs.ts` —— fs 镜像持久化（Preferences）
- `src/secure-store.ts` —— AES 密钥管理 + 密码加密后端注册
- `src/shims/` —— Node 专属依赖的浏览器替换（见 `ENGINE-AUDIT.md`）
- `scripts/build-web.mjs` —— esbuild 打包脚本
