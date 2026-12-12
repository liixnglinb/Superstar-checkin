# 移动端（Android / iOS）

学习通签到助手的手机版：真正能装的原生壳 + 与仓库 `src/` 共用的同一套签到引擎。

## 技术路线决策：Capacitor（不是 Flutter 重写）

| 方案 | 结论 |
|---|---|
| **Capacitor（选中）** | 现有手机网页版已是 HTML/JS；引擎是纯 TypeScript（HTTP + JSON/YAML 文件存储），无原生依赖。Capacitor 的 WebView 跑引擎 bundle，原生插件补齐 HTTP（绕 CORS）、相机、定位、安全存储。改动最小，引擎与桌面共用同一份 `src/`。 |
| Flutter 重写（FlClash 路线） | 否决。FlClash 是 67.7K 星的 Flutter 代理客户端，只作 **UI / 动效参考**（深色卡片、底部导航、状态指示），不作代码复用。用 Dart 重写登录、课程、二维码、位置、IM（Easemob SDK）整个引擎不现实，也无法与桌面共用代码。 |
| 纯 Web 壳 / 远程 UI（手机连桌面服务） | 否决。只能局域网用、依赖桌面开着，不是“真正能装、独立跑”的 App。 |

## 架构

```
手机 App（Capacitor WebView）
├── www/app.js —— esbuild 打包的引擎 bundle（src/core + src/listeners + src/providers）
│   ├── axios → shims/axios.ts（原生 CapacitorHttp，绕 CORS，可设 Cookie 头）
│   ├── tough-cookie → shims/tough-cookie.ts（轻量内存 CookieJar）
│   ├── fs/path → shims/fs.ts（内存镜像；启动时从 Preferences 一次性加载，写后防抖回存）
│   ├── jsdom → shims/jsdom.ts（WebView 自带真实 window/document/WebSocket）
│   ├── DPAPI/child_process → src/utils/crypto.ts 可插拔后端（见下）
│   └── Buffer/querystring/process/__dirname → buffer 包 / 小 shim / esbuild define
├── 原生插件：@capacitor/camera（拍照扫码）、@capacitor/geolocation（位置签到本机 GPS）、
│   @capacitor/preferences（fs 镜像持久化）、@aparajita/capacitor-secure-storage（加密密钥）、
│   @capacitor/local-notifications（发现签到/签到结果提醒）
└── src/app.ts —— 移动端 UI（签到/课程/扫码/我的，FlClash 风格深色界面）
```

## 检测方式（只有 IM 实时推送）

App 不做定时轮询、不按课表触发：每个账号一条环信长连接（`src/listeners/im-listener.ts`），
老师一发布签到就收到推送。登录态失效会自动尝试重新登录，仍失败时发通知提醒重新添加账号。

> 历史模式名（`hybrid` / `im` / `poll` / `timetable`）只剩类型与文案兼容，界面不再提供切换。

## 账号凭据

- 密码不存明文：`src/utils/crypto.ts` 的可插拔后端，移动端注册 `MOB-AES:` 后端
  （crypto-js AES，密钥是启动时从系统安全存储取回的 256 位随机串：
  iOS Keychain / Android Keystore，经 `@aparajita/capacitor-secure-storage`）。
- Cookie / 课程 / 课表 / 签到记录走 `superstar-data.json` 等文件，经 fs 镜像存在
  Preferences（应用私有区），不写外部存储。
- 桌面 `config.yaml` 的账号结构复用，同一份文件格式；桌面 DPAPI 密文在手机上
  读不出来（需在手机上重新输入一次密码，属预期行为）。

## 已知限制（首版）

- **包名与桌面不一致**：桌面 appId 是 `com.liixnglinb.chaoxing-checkin`（含连字符），
  但 Android 包名段不允许连字符、Capacitor 也要求 appId 无连字符；移动端统一用
  `com.liixnglinb.chaoxingcheckin`（去连字符）。应用名、图标、功能与桌面一致。

- **后台常驻未做**：WebView 定时器在 App 切后台后会被系统挂起，首版只保证
  前台运行可靠；发现签到/签到结果会发本地通知提醒。Android 前台服务
  （Foreground Service）是后续项。
- **代理不支持**：原生 HTTP 不走桌面那套 axios proxy 配置，`config.proxy` 在
  移动端会被忽略（UI 有标注）。
- **钉钉通道不进包**：钉钉监听/推送、邮件通知依赖 Node 服务端能力，移动端
  不启用；通知改走本地通知。
- **桌面服务端渲染页不进包**：`src/server/` 的控制台/上传页是 Node http 服务
  端渲染的，不能直接塞进 WebView。移动端 UI 是按相同流程重写的
  （扫码：先识别后确认；二维码 enc 只放内存 PendingQrStore，10 分钟过期）。
- **iOS 无签名**：CI 打的是未签名 IPA，需 AltStore / Sideloadly 自签侧载，
  每 7 天（免费 Apple ID）需重签一次；有 Apple Developer 账号可改为签名打包。

## 本地开发

```bash
cd mobile
npm install            # 安装 Capacitor 与插件
npm run build:web      # esbuild 打包引擎 + UI 到 www/
npx cap sync           # 同步 www/ 到 android/ 与 ios/（需先 npx cap add android/ios）
npx cap open android   # Android Studio；或 npx cap open ios（需 macOS + Xcode）
```

平台目录 `android/`、`ios/` 不提交进仓库，CI 里 `npx cap add` 现场生成。

## 发布（CI）

- `.github/workflows/build-android.yml`：Linux runner，`assembleDebug`，产物
  `SuperstarCheckin-3.15.2-stable-android.apk`（debug 包，可直接安装）。
- `.github/workflows/build-ios.yml`：macOS runner，`xcodebuild` 不签名，
  产物 `SuperstarCheckin-3.15.2-stable-ios.ipa`（AltStore 侧载）。
- 两个工作流都是 `workflow_dispatch` 手动触发；正式版 Release 由
  `build-release.yml` 创建（跑全量测试 + 只建 Release，不出安装包），
  APK 再由 `publish-mobile-stable-<版本>.yml` 挂上去。

## 目录

- `src/app.ts` —— UI 入口（3 个 Tab：签到 / 课程课表 / 我的）
- `src/engine.ts` —— 引擎接线（启动、IM 监听、扫码签到、手动扫描）
- `src/mobile-fs.ts` —— fs 镜像持久化（Preferences）
- `src/secure-store.ts` —— AES 密钥管理 + 密码加密后端注册
- `src/shims/` —— Node 专属依赖的浏览器替换（见 `ENGINE-AUDIT.md`）
- `scripts/build-web.mjs` —— esbuild 打包脚本
