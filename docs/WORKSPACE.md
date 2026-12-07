# 学习工作台 · 开发与运行

工作台接在本仓库的现有移动入口 `mobile/src/app.ts` 上。Windows Tauri 使用同一个 Web 产物。移动端「我的课表」打开现有课程页面，在该页面点「AI 对话」可回到会话。Android/iOS 沿用原 Capacitor 应用标识与存储。原 Electron 包与控制台仍按既有方式启动。

## 安装依赖

需要 Node.js 22 以上。以下命令在仓库根目录执行。

~~~sh
npm ci
npm ci --prefix mobile
~~~

## Web

~~~sh
npm run dev:web
npm run build:web
npm --prefix mobile run test:chat
~~~

页面地址为 `http://127.0.0.1:1420/`。修改源码后重新运行 `npm run dev:web` 以重建静态产物。默认使用本地演示。已有移动预览状态仍可通过 `?demo=full` 或 `?view=courses` 打开。

在设置中填入 OpenAI 兼容 API 或 Gemini API 的 Base URL、模型和密钥。模型服务需要允许当前 WebView 来源的 CORS 请求并返回 SSE。只把你发送的消息和附件交给所选服务。本机控制台令牌与模型密钥独立，课表读取只发生在用户打开课表时。`mobile/.env.example` 提供可复制的模型地址和默认模型配置。密钥通过设置输入，保留在当前进程内存中。历史只保留附件名称与类型，重新加载后如需再次发送附件，请重新选择文件。

## Windows

需要 Rust MSVC 工具链、Visual Studio C++ Build Tools 和 WebView2。

~~~sh
npm run tauri -- dev
npm run build:windows
~~~

仅编译 Windows 主程序可运行 `npm run tauri -- build --no-bundle`。NSIS 输出在 `src-tauri/target/release/bundle/nsis/`。Tauri 只启动新前端。点击「我的课表」后，会读取原本机控制台的 `GET /api/timetable`，默认端口 3456。控制台须已启动。控制台设有访问令牌时在课表弹窗输入对应令牌。该桥接只访问回环地址上的单条只读接口。

## Android / iOS

两端工程位于 `mobile/android` 和 `mobile/ios`。Android 需要 Android Studio、JDK 21 和 Android SDK 35。iOS 的编译运行需要 macOS、Xcode 和 CocoaPods，真机还需要有效的签名团队。

~~~sh
npm run sync:mobile
npm --prefix mobile run open:android
npm --prefix mobile run open:ios
~~~

Android 命令行调试包：在 `mobile/android` 运行 `gradlew.bat assembleDebug`（Windows）或 `./gradlew assembleDebug`（macOS/Linux）。iOS 可在 Xcode 打开 `App.xcworkspace`，选择 App scheme 和目标设备。macOS 无签名模拟器构建命令见 `.github/workflows/workspace-check.yml`。此检查工作流会在构建成功后保存 Windows 测试安装器为 Actions 产物，GitHub Releases 由发布流程另行创建。
