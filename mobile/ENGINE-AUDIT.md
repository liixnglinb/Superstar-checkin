# 引擎 Node 专属依赖审计（移动端）

审计基底：`release/v3.15.0-test`（`6f9d47c`），引擎入口为
`src/core/`（login / course / checkin-engine）、`src/listeners/`（im / poll）、
`src/handlers/checkin-handler`、`src/providers/`、`src/utils/`。
桌面 `src/index.ts` / `src/server/`（Node http 服务）不进移动包。

## 结论总表

| 依赖 / 能力 | 引擎内位置 | 移动端结论 | 替换方案 |
|---|---|---|---|
| `axios` + `tough-cookie` + `axios-cookiejar-support` | `core/login.ts`、`core/course.ts`、`core/checkin-engine.ts`、`providers/im-token.ts`、`utils/geocode.ts` | **必须替换 transport**。WebView 里 `fetch`/`XHR` 会被 Chaoxing 缺 CORS 响应头挡住；且需要显式发 `Cookie` 头 | `shims/axios.ts`：原生 `CapacitorHttp`（无 CORS 限制，可设任意头）+ 自研内存 CookieJar；非原生环境（本地冒烟）回落到 `fetch` |
| `fs` / `path` 同步文件读写 | `providers/storage.ts`、`config.ts`、`sign-state.ts`、`timetable.ts`、`common-locations.ts`、`signin-window.ts`、`utils/location.ts`、`utils/fs.ts`、`utils/logger.ts` | **必须替换后端**。WebView 无同步 fs；但这些模块的调用全是同步 API | `shims/fs.ts` + `mobile-fs.ts`：内存 Map 镜像同步 API；启动时从 Preferences 一次性加载，写后 800ms 防抖回存。`src/` 零改动 |
| `child_process` + PowerShell DPAPI | `utils/crypto.ts` | **必须替换**。手机无 PowerShell | `src/utils/crypto.ts` 已加可插拔后端（本次唯一 `src/` 改动）；移动端注册 `MOB-AES:` 后端（crypto-js AES，密钥进 Keychain/Keystore） |
| `jsdom`（给 Easemob SDK 造 window） | `listeners/im-listener.ts` | **删除**。WebView 自带真实 `window` / `document` / `navigator` / `WebSocket` | `shims/jsdom.ts`：`new JSDOM()` 直接返回真实 `window`。2026-12-06 补充：im-listener 模块顶层曾直接 `Object.defineProperty(global, …)`，浏览器里没有 `global`，整个 bundle 加载即崩、App 黑屏只剩“启动中…”（beta.2 已修：只在 `typeof window === 'undefined'` 时补 jsdom 全局，且用 `globalThis`；另见 `mobile/src/shims/process-inject.ts` 补全局 `process`，回归测试 `tests/mobile-web-boot.test.js`） |
| Easemob SDK `src/sdk/Easemob-chat-3.6.3.js` | `listeners/im-listener.ts`（`require` 动态加载） | **可直接跑**。本身就是浏览器 JS，用 `window.WebSocket`；esbuild 直接打包进 bundle | 不替换；失败时 ImListener 已有降级（IM 不可用 → 轮询兜底） |
| `crypto-js`（DES 解 IM 口令、AES） | `providers/im-token.ts`、`utils/crypto.ts`（移动端） | **可直接跑**。纯 JS | 不替换 |
| `jsqr` / `jpeg-js` / `pngjs`（扫码解码） | `utils/qr-decoder.ts`、`utils/image-decode.ts` | **可直接跑**。纯 JS；`sharp` 是变量 `require`，移动端不走该分支 | 不替换；`decodeImage` 只走 PNG/JPEG/BMP 纯 JS 分支 |
| `yaml`（config.yaml） | `providers/config.ts` | **可直接跑**。纯 JS | 不替换 |
| `http` Node 服务（控制台 / `/upload` 页） | `src/server/dingtalk-server.ts`、`console-ui.ts`、`voyra-ui.ts` | **不进包**。服务端渲染页无法塞进 WebView | 移动端 UI 按相同流程重写（扫码先识别后确认、enc 只放内存 `PendingQrStore`，10 分钟过期） |
| `dingtalk-stream`（钉钉监听） | `listeners/dingtalk-listener.ts` | **不进包** | 不启用；通知改走本地通知 |
| `nodemailer` / 邮件、桌面通知 | `src/notifiers/` | **不进包** | 本地通知（`@capacitor/local-notifications`） |
| `electron` / `electron-updater` | 桌面壳 | **不进包** | Capacitor 壳 |
| `Buffer` | `utils/crypto.ts`、`utils/image-decode.ts`、`utils/qr-decoder.ts`、`providers/config.ts` | 浏览器无 `Buffer` | npm `buffer` 包 + esbuild alias |
| `querystring` | `core/login.ts` | Node 内置 | `shims/querystring.ts`（URLSearchParams） |
| `process`（`env` / `pid` / `on` / `exit`） | `providers/config.ts`、`providers/storage.ts`、`utils/fs.ts` | 浏览器无 `process` | `shims/process.ts`（`env={}`，`on/exit` 空实现） |
| `__dirname` | `providers/config.ts`（`bootstrapConfig` 找 asar 内嵌配置） | esbuild 浏览器目标下未定义 | esbuild `define: __dirname='"/app-data"'`（移动端无 asar，`existsSync` 直接返回 false，走默认配置） |
| `logger` 文件流 | `utils/logger.ts` | 只用 console，不配 `logFile` | 不替换；`configure('info')` 不传文件即只走 console |
| 代理（`getProxyConfig`） | `providers/runtime-config.ts` | **不支持**。原生 HTTP 不接受 axios proxy 配置 | shim 忽略 `proxy` 选项；UI 标注“移动端不支持代理” |
| `setTimeout` / `setInterval` 轮询 | `listeners/poll-listener.ts` | 可直接跑（前台）；后台会被系统挂起 | 首版只保证前台；后台常驻（Android 前台服务）列为后续项 |

## 不需要改的 `src/` 文件

除 `src/utils/crypto.ts`（可插拔加密后端）外，移动端没有改任何 `src/` 文件。
所有 Node 专属依赖都在打包层（esbuild alias）替换，桌面行为完全不受影响。

## 移动端实际复用的引擎模块

- 登录 / Cookie 校验：`core/login.ts`
- 课程 / 活动列表：`core/course.ts`
- 签到（普通 / 二维码 / 位置 / 手势提示）：`core/checkin-engine.ts`
- 多账号协调、重试、二次核对：`handlers/checkin-handler.ts`、`providers/account-manager.ts`
- 检测：`listeners/poll-listener.ts`、`listeners/im-listener.ts`
- 课表：`providers/timetable.ts`、`providers/poll-schedule.ts`
- 状态：`providers/sign-state.ts`、`providers/signin-window.ts`、`providers/storage.ts`
- 位置：`utils/location.ts`、`providers/common-locations.ts`、`utils/geocode.ts`
- 二维码暂存：`server/mobile-qr.ts`（纯内存 + `crypto.randomUUID`，与平台无关）
