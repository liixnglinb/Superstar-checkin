# 安卓原生版交接文档（android-native/）

> 写给下一个接手的 Agent / 开发者。**不包含任何账号、密钥、Cookie 等敏感内容。**
> 桌面端与 Capacitor 版的交接看 `docs/HANDBOOK_HANDOVER.md`；本文件只讲原生版。

## 1. 产品目标（2026-12-09 用户确认，只做这三件）

1. **位置签到**：课程可提前预设位置；收到位置签到后用预设位置自动签。
2. **扫码签到**：可登录多个账号（含他人账号）；多账号同上同一门课时，扫一次码所有账号一起签成功。
3. **签到提醒**：课程或班级发布位置签到 / 二维码签到时，软件收到提示。

明确**不做**：普通签到、手势签到、拍照签到（都不签也不提醒，用户自己在学习通里完成）；设置页那一堆功能；UI 精修（后续再优化）。

## 2. 当前进度

| 阶段 | 状态 |
|---|---|
| 阶段 0 可行性验证（环信 SDK、旧数据读取） | ✅ 已完成（`spike/` 里的探针与单测保留作记录） |
| 阶段 1 核心链路 | ✅ 已提交到 `main`；CI 编译 + 54 项单测 + 包名/版本/签名校验全绿；**未在真机验证** |
| 阶段 2 周边功能（设置页、地图选点、应用内更新、诊断页） | ⬜ 未做 |
| 阶段 3 旧数据迁移与切换 | ⬜ 只做了「读」（账号来源），未做写入迁移与切换 |

原生 debug 包已挂到 v3.18.6 Release：`SuperstarCheckin-3.18.6-native-android.apk`（约 23.7 MB，与 Capacitor 版同包名、同签名、同 versionCode，可覆盖安装）。
总计划见 `.trae/documents/android-native-rewrite-plan.md`。

## 3. 模块地图

包前缀 `com.liixnglinb.chaoxingcheckin`：

| 包 | 文件 | 职责 |
|---|---|---|
| `im` | `ImManager` | IM 层入口：换 token → 环信长连接 → 消息流；漫游兜底 |
| | `ImConnection` | 环信 SDK 对接（初始化 / 登录 / 连接状态 / 监听）+ 心跳活性探测 |
| | `ImRoaming` | REST 漫游：队列枚举、失败重试、按游标增量与翻页 |
| | `ImStore` | 数据层：消息落地、队列→课程映射、aid 去重、排序、缓存读写 |
| | `ImToken` / `ImProto` / `ImCheckinDetect` | token 换取、protobuf 解码、签到消息识别 |
| `data.net` | `NetConstants` / `Json` / `Http` / `Retry` | 常量、JSON 工具、OkHttp + 内存 CookieJar、退避重试 |
| | `LoginApi` | 登录、用户信息、Cookie 三态校验 |
| | `CourseApi` | 课程列表（重试 + 翻页 + 去重）、活动列表、`shouldPollActivity` |
| `data.session` | `AccountManager` | 多账号会话、三态校验与自动重登、定时刷新、热添加 |
| | `SessionStore` / `JsonFileSessionStore` | 会话键值存储（键名与桌面端一致） |
| | `LegacyAccounts` | 从旧版 Capacitor 数据读全部账号与密码（`MOB-AES:` 解密） |
| `data.store` | `LocationStore` / `GeoRules` | 课程预设位置 + 常用位置；坐标优先级、漂移半径与漂移 |
| | `SignState` | 签到去重、失败重试计数、二维码待处理队列 |
| `engine` | `CheckinApi` / `CheckinEngine` | 活动详情、preSign+analysis、stuSignajax、签后核对 |
| | `CheckinHandler` | 多账号编排、延迟、重试、挂起与重放、通知 |
| | `CheckinCoordinator` | 接线：IM 消息流 → 签到引擎 |
| `notify` / `service` | `Notifier` / `GuardService` | 通知（去重 + 渠道）、前台服务常驻 |
| `scan` | `QrPayloadParser` / `QrAnalyzer` | 二维码 payload 解析、CameraX + ZXing 解码 |
| `app` | `App` / `AppContainer` | Application 与手写依赖装配 |
| `ui` | `Screens` | 最小界面：状态 / 扫码 / 预设位置 / 日志 |

## 4. 必须逐条对齐的行为口径

- **位置签到只用预设位置**（课程精确预设 → 通配 `courseId: "*"`）；**没有预设就提醒「请选择签到位置」并挂起**，不提交也不报失败；保存位置后自动重放（`AppContainer.savePresetLocation` → `CheckinHandler.retryPendingLocationSignins`）。
- **位置签到延迟：收到后第 10~30 秒之间随机时刻签**（`CheckinTiming.LOCATION_DELAY_MIN_S/MAX_S`）。⚠️ 桌面端（已下线）是 10~60 秒；Capacitor 版自 2026-12-16 起也统一为 10~30 秒。
- 提交坐标 = 预设坐标 + 漂移（半径 5~30 米，默认 10 米）；地址用预设自带地址（地址与坐标同源）。
- **不做三角定位**、**不用教师坐标提交**（教师坐标只解析出来供诊断）。漂移只是让多人不撞点，**不等于绕过平台的虚拟定位检测**；学习通是事后抽查，教师端会红屏公示虚拟定位，界面与文档都要如实说明。
- **常用位置不再自动兜底**：它只是「选位置」的候选来源；只有预设（精确或通配）才算「有位置」——桌面端 v3.17.8 在这里漏判过通配，单测已锁死（`LocationStoreTest`）。
- **扫码签到**：发现二维码签到只提醒去扫码；拿到 enc 后所有目标账号**并发**提交。
- Cookie 校验是**三态**的：请求没成功不能判失效（否则误触发密码登录，风控更严）。
- `classId` 必须取 `channel.content.id`（取成课程 ID 会被判「非本班学生」，全量漏签）。
- 通知按「标题 + 正文」60 秒去重；同一场签到跨通道靠 `SignState.markProcessed` 去重。
- 漫游**每分钟常扫一次**（不管长连接连没连上）——班级群里发的签到只有漫游能发现。

## 5. 硬约束

- 只用安卓原生（Kotlin + Jetpack Compose）开发；不动 iOS；不动桌面端 `src/`、`mobile/`、`electron/`。
- **照片签到一律不实现**，不得恢复照片提交相关代码。
- 诊断与日志**绝不输出凭据**（DES 密钥、token、口令明文、Cookie、enc）；群消息诊断只记附件键名与类型。
- 本机**没有 JDK / Android SDK / Gradle Wrapper**：Kotlin 编译、单测、打包只能走 GitHub Actions（`build-android-native.yml`）。
- 提交用 conventional commits；仓库有 pre-commit 敏感信息检查钩子。
- 发版要同步 8 处版本号（见 `docs/HANDBOOK_HANDOVER.md`）。

## 6. 验收方式

本地能跑的（项目根目录）：

```bash
npm run build
npm run validate:ui
npm test
```

只能跑在 CI 的（`android-native/`）：

```bash
gradle :app:testDebugUnitTest --no-daemon
gradle :app:assembleDebug --no-daemon -PkeystorePath=../../mobile/debug.keystore
```

CI 现状（2026-12-09）：`Build Android (Native)` 全绿 —— 54 项单测通过、APK 构建成功、包名 / versionCode / versionName / 签名指纹校验通过。
过程中修过的两处（别再踩）：`ComponentActivity.onRequestPermissionsResult` 在 activity 1.9.x 已不可覆写，通知权限改用 `registerForActivityResult`；
预设位置匹配是「按数组顺序取第一条命中」（与桌面端一致），不是「不限星期优先」。

**必须真机验证**（一个都没验过）：

- 覆盖安装后能读到旧版账号并建立 IM 连接（日志出现「IM 长连接登录成功」）
- 真实课堂发位置签到：预设位置存在时 10~30 秒内签上；没有预设时收到「请选择签到位置」提醒，保存后自动重放
- 班级群里发二维码签到：能收到提醒；扫码后多账号同时签成功
- 后台存活（前台服务 + 电池白名单），锁屏后仍能收到提醒

## 7. 遗留 TODO

1. `data/` 包被根目录 `.gitignore` 的 `data/` 规则忽略，提交时必须 `git add -f` 或加放行规则（见 `docs/GITHUB_PUSH_RULES.md`）。
2. 漫游 `start` / `end` 的服务端语义未实测（增量失败会自动退回全量，不会漏消息，但翻页是否真生效待验）。
3. 没接环信 `EMConnectionListener`，断线重连靠 `isConnected` 轮询 + 指数退避。
4. IM 只用**第一个有登录态的账号**建一条链路；发现签到后由所有账号一起签。若某账号有主账号没有的课，可能漏发现。
5. 挂起的「等选位置」签到只在内存里，重启后丢失。
6. 账号来源只读旧版数据；**应用内添加账号、账号迁移写入（阶段 3）未做**。
7. 地图选点、应用内更新、诊断页、设置页（阶段 2）未做；预设位置目前手填经纬度或从常用位置选。
8. `data/net/Json.kt` 与 `im/ImCheckinDetect.kt` 的 `text` / `pickText` 重复实现，待收敛。
9. 前台服务用 `specialUse` 类型；国产 ROM 的自启动 / 后台活动白名单仍需用户在系统设置里手动开。

## 8. 工作区里不该动的东西

根目录这些未跟踪目录**不要删、不要提交**：`.trae/`、`.qoder-credits/`、`.trae-html-share-packages/`、`dist-electron-blue-gray-20261027/`、`dist-electron-ui-local-20261027/`、`docs/ui-refactor-brief-deepdesk.md`。
