# 更新日志

本文件是变更历史的唯一权威来源，按版本倒序。v3.7.0 及更早的用户向说明见 `README.md` 的「更新日志」一节。
每条都对应仓库里可核对的提交；标注「实测」的条目有对应的验证过程。

## 未发布（功能精简，2026-12-06，分支 feat/prune-features）

按 Kai 2026-12-06 23:31 的决定删除 11 项功能（按 64 项功能清单编号），检测只剩 IM 实时推送：

- **6 轮询检测**：删 `listeners/poll-listener.ts`、`providers/poll-schedule.ts` 全文件及全部引用；`sign-state.ts` 保留（IM 路径也在用）。
- **7 课表定时签到**：删移动端 `engine.ts` 的 timetable 模式（`DetectionMode` 的 `'timetable'`、`startTimetable`、timetable 定时器）；`providers/timetable.ts` 保留（课表页功能仍在用）。
- **8 检测模式切换**：删 `listener.mode` 配置、移动端模式单选、桌面控制台模式选择；只剩 IM，无需切换。
- **9 模拟人类随机延迟**：删 `checkin.delay`、`antiDetect.randomDelay`、`checkin.humanDelay` 及等待块；`utils/anti-detect.ts` 的 `randomDelay` 函数保留（二次核对前的重试停顿仍在用）。
- **10 签到前确认倒计时**：删 `checkin.confirmBefore` 及等待块、`/api/confirm/cancel`。
- **11 智能轮询昼夜间隔**：删 `config.smartPoll` 及 `applySmartPoll`/`scheduleSmartPoll`。
- **12 轮询抖动**：删 `config.listener.pollJitter`、`DEFAULTS.POLL_JITTER` 及全部抖动逻辑。
- **15 课前预检查**：删 `config.preCheck` 及 `schedulePreCheck`。
- **16 漏签预警**：删日报里「近 3 天监听但零签到」的 missed 计算与拼接；日报、周报本身保留。
- **34 钉钉机器人、35 其他 7 个通知渠道**：删 `notifiers/index.ts` 里除 `DesktopNotifier` 之外的 8 个 Notifier 类，删 `NotifyChannel` 与 `notify.channels`；只保留桌面通知。钉钉 Stream 图片通道（`listeners/dingtalk-listener.ts`）保留，那是检测输入通道，不是通知渠道。
- 保留：4 拍照/手势签到提醒（触发只走 IM）、`gpsDrift` 与 `useragentRotation`、`signin-window.ts`（课表自动填充与控制台展示仍在用）、手动扫描（`scanNow` / 移动端 `scanOnce`）。
- 旧配置里残留的已删字段会被忽略，不影响启动。

## v3.15.0-beta.3（移动端测试版，2026-12-06，未经真实账号验证）

分支 feat/mobile-beta2（同 beta.2 的分支，继续打磨）。只改移动端视觉与启动健壮性；桌面行为不变。

- **色值精确化（设计报告打磨项 1）**：强调色分两个 token——文字/激活态 #0a84ff（Apple 蓝）、主按钮底 #007aff（白字）；警告改 Apple 橙 #ff9f0a；危险改 Apple 红 #ff453a（之前是 #4da3ff / #f5b83d / #ff5a5a）。旧色值已全清。
- **底部导航药丸指示器（打磨项 2，MD3）**：Tab 栏高 64px；激活项图标后加 56×28 药丸（rgba(10,132,255,.16)）；激活图标用填充版、标签 11px；四个 Tab 都有描边/填充两套 SVG 图标（签到/课程/扫码/我的）。
- **空状态图标（打磨项 4）**：暂无签到记录、暂无课程改用 64px 线性 SVG 图标，不再用 ✓/○ 字符凑合。
- **BootGuard 启动看门狗（打磨项 5，抄 FlClash）**：localStorage 存 boot 记录，首屏成功渲染后才标 running；连续 2 次死在 starting，第 3 次启动自动进安全模式——清 WebView 本地/会话存储 + Cache API、检测方式重置回混合（账号与 config.yaml 不动），首页弹安全模式提示、监听不自动启动（手动扫描确认）；核心状态最短保持 1500ms 防闪烁。
- **没做的**：Tab 常驻保活、iOS 风格开关（往后放）；骨架屏动画保持 shimmer（不改脉冲）。
- 测试：全量 164 个，162 通过，2 个失败是已知的 Linux DPAPI 旧失败（与基线一致）；移动端冒烟 10/10；`validate:ui` 与 `security:check:all`（135 个文件）通过；移动端 `tsc --noEmit` 通过。新增测试：`tests/boot-guard.test.js`（6 个用例）与 `tests/mobile-beta3-polish.test.js`（4 个用例，打真实产物断言）。

## v3.15.0-beta.2（移动端测试版，2026-12-06，未经真实账号验证）

分支 feat/mobile-beta2（基于 release/v3.15.0-test）。只改移动端 + 一个桌面也受益的 IM 监听修补；桌面行为不变。

- **修好了安卓 App 打开黑屏只剩“启动中…”（Kai 真机截图复现）**：根因是 app.js 在浏览器加载阶段就崩掉，boot() 从未执行——两处：① `src/listeners/im-listener.ts` 模块顶层引用裸 `global`（浏览器里没有 global；Node 冒烟测不出来，因为 Node 自带 global）；② npm `util` 包模块顶层直接读 `process.env.NODE_DEBUG`（WebView 里没有 process）。修法：① jsdom 造假 window 只在 `typeof window === 'undefined'`（Node/桌面）时做，浏览器里直接用真实 window，且一律用 `globalThis`；② build-web.mjs 用 esbuild inject 给浏览器 bundle 补全局 `process`（mobile/src/shims/process-inject.ts）。复现方法：把 www/app.js 放进无 global、无 process 的 vm 沙箱里加载，修前在 im-listener 行抛错，修后正常加载并注册 DOMContentLoaded。新增回归测试 `tests/mobile-web-boot.test.js`（打包后沙箱加载断言）。
- **启动流程重做，不再是死 splash**：首页先出骨架屏（FlClash 式卡片 + 闪烁占位），引擎后台分步初始化并显示真实进度（加载本地数据 → 检查登录状态 → 拉取课程列表 → 启动签到监听），网络步骤每步 20 秒超时、失败只标错不阻塞界面；通知权限不等弹窗结果；30 秒本地初始化未完成会明确报“启动超时”+ 重试按钮；window.onerror / unhandledrejection 兜底成可读错误卡（不再无声黑屏）。
- **首页做成真正的首页**：状态 Hero 卡（监听运行中 / 未添加账号 / 监听未启动）+ 通道 chips（IM / 轮询 / 账号 / 课程 / 最近一次签到是哪个通道发现的）；检测方式改成带说明的单选行；空状态有图文（暂无签到记录 / 暂无课程）。视觉按调研规范统一：shadcn/zinc 深色中性底 + Apple 系统语义色 + MD3 字号/间距/圆角刻度，FlClash 蓝 #4da3ff 作强调色。
- **检测通道（Kai 问能不能删轮询）**：不删。IM 未经真实账号验证通过前，轮询是唯一已验证通道；这次把 IM 设为首选（混合模式默认 IM 优先 + 轮询兜底），首页随时看得见当前生效通道（IM 已连接/未连接·未验证、轮询运行中、最近一次签到由哪个通道发现）。等 Kai 在真实课堂上看到“IM 协议连接成功”+“IM 收到签到”后，下一步再删轮询。
- **每门课一个预设位置**：课程页每门课可设置/更换/删除预设位置（从常用位置选、本机 GPS 填、手动输经纬度），存进桌面已有的 `config.geo.locations`（`src/providers/course-locations.ts` 纯函数 + `tests/course-locations.test.js` 7 个用例）。优先级不变：教师发布坐标 > 地址地理编码 > 本预设 > 通配 '*' > 降级普通签到。设置预设会替换该课原有的全部配置坐标（含按星期分的）。
- **位置签到与虚拟定位检测（实话）**：接口提交只发 `latitude/longitude/address`，没有精度、来源、海拔、传感器、mock 标志这些字段——“让上报位置看起来像真实 GPS 精度”在接口上没有对应字段可填，做不到；App 端的 mock 标志（Android `isMock()` 等）只有学习通 App 自己能读，接口提交既触发不了也伪造不了。能做的都做了：教师坐标周围 10 米内随机漂移（多人不撞点）、地址与坐标同源、漂移半径移动端限制 5–30 米（默认 10）、设置页写明风险。超星的判定是事后抽查式的，教师端会直接红屏公示“该用户使用虚拟定位签到”，签到当时显示成功不等于没被发现；不要关漂移、不要把半径设大、不要用云服务器 IP 提交。三角定位的多点试探（一次失败连发 5–7 个不同坐标）是高风险行为，本次未改其逻辑。
- 测试：全量 154 个，152 通过，2 个失败是已知的 Linux DPAPI 旧失败（storage.test.js，与基线一致）；移动端冒烟 10/10；`validate:ui` 与 `security:check:all`（129 个文件）通过；移动端 `tsc --noEmit` 通过。

## v3.15.0（测试预发布，2026-12-06，未经真实账号验证）

- 测试预发布，仅供 Kai 在 Windows 上验证；不是正式版，不会触发正式用户的自动更新，latest 仍为 v3.14.0。
- 包含以下三批此前未发布的改动：IM 改走环信 token 直连（/webim/me 已死，IM 直连已接）、手机端二维码签到 + 多账号热添加、Misaka 竞品功能对齐（坐标复制、地图选点、常用位置、连续扫码、收到签到响铃、折叠详情、账号别名）。
- 桌面验证要点：启动日志是否出现「IM 协议连接成功」；真实课堂签到时是否出现「IM 收到签到」。在看到这两行之前，轮询仍是唯一已验证的检测通道，不要先拆轮询。

## 未发布（Misaka 竞品功能对齐 · UI 缺口，分支 feat/im-easemob-token）

- 对标御坂网络 Misaka 小程序的设置页/二维码签到页/课程列表，只对齐功能：本软件纯开源、无广告、无会员，广告条与会员付费墙绝不做；自动通过人机验证（需第三方打码服务）与绕过相同照片标红（本软件已移除拍照签到）不做。
- 连续扫码：/upload 页新增开关（手机 localStorage 记忆，默认关闭），开启时本次全部签到成功后自动清空状态并尝试重新唤起相机；浏览器很可能拦截非手势的程序化唤起，因此无论成败都亮出醒目的「📷 继续扫下一张」按钮（点它必定是用户手势，一定能打开相机），该限制如实写在代码注释里，不假装一定能自动唤起。
- 手机定位 + 坐标复制：/upload 页新增「📍 签到坐标」卡片，手机定位（navigator.geolocation）显示当前经纬度 + 复制坐标按钮；定位失败按原因给明确提示（未授权 / 无 GPS / 超时 / 浏览器不支持），不静默失败。坐标仅显示对照用，不参与签到提交。
- 常用位置：新增 `src/providers/common-locations.ts`（dataDir/common-locations.json，结构 {id, name, lat, lon, address}，上限 50 条，损坏文件备份后从空列表开始）；接口 GET/POST/DELETE /api/locations，全部走 token 鉴权。/upload 页展示常用位置快捷选择（点一个填入坐标显示区）；控制台设置页新增「常用位置」管理卡片（新增/删除）。
- 地图选点：控制台常用位置卡片内嵌免 Key 地图（Leaflet 1.9.4 + OpenStreetMap 瓦片，走 unpkg CDN，控制台页 CSP 已放行 unpkg.com；点地图取经纬度填入新增表单）；按需懒加载，无网/ CDN 不可达时明确提示且不阻塞手动输入经纬度。
- 收到签到响铃：新增配置 `notify.ringOnNewSignin`（默认 false，config.example.yaml 有注释）；轮询 onActivity 与 IM onMessage 发现新签到任务时各加 1 行，开启时调 notifier.notify 发「🔔 发现新签到」桌面通知（系统提示音即为响铃，不引入音频文件）；控制台设置页加开关，走现有 /api/settings 保存。旧 config 缺失该字段时不响铃、不报错。
- 折叠签到信息：新增配置 `ui.collapseSigninDetails`（默认 false）；开启后历史记录页的日历详情默认只显示汇总 +「展开详情」按钮，点开再看逐条；控制台设置页加开关。
- 个性配置（别名）：账号支持 `config.accounts[].alias`，控制台账号区可逐个编辑保存（POST /api/accounts/alias，只改展示字段），总览与上传页账号列表优先显示别名；不碰密码与 Cookie 逻辑。别名与删除/设为主账号同款写法（直接读写 config.yaml），重启后生效。
- 新增 `tests/misaka-ui-gap.test.js`（10 个用例）：常用位置增删/校验/损坏恢复/上限、接口鉴权与状态码、ring 与折叠配置默认 false 及保存、别名保存与下发、上传页连续扫码默认关闭与定位/复制/快捷选择入口。

## 未发布（feat/im-easemob-token，IM 改走环信 token 直连）

- 根因修正：`/webim/me` 之死不等于 IM 之死。同类开源项目 aquamarine5/ChaoxingSignFaker issue #188（2026-07-25）确认 `im.chaoxing.com` 已废弃，环信本身仍在用；新路径：登录时从 `userLogin4Uname.do` 取 `msg.accountInfo.imAccount.password`（DES 加密口令）→ DES/ECB/PKCS5Padding、密钥 `SL2(M/eD` 解密 → POST `https://a1-vip6.easemob.com/cx-dev/cxstudy/token` 换 `access_token` → 原有环信 WebSocket 连接，消息格式不变。`im-listener.ts` 的 `fetchToken` 改走该直连，启动时拉一次口令（仅内存保存，不落盘）；口令拿不到或 token 被拒时仍走 6 小时低频探测，签到检测由轮询兜底。
- 实测（2026-12-06，无账号探针）：token 接口在线（POST 返回 200 + access_token；注意探针假 uid 在 Easemob 侧建了一个无个人信息的空账号，请勿复用）；同路径在 `a1-vip6.easecdn.com` 上返回 400，故 token 必须走 easemob.com；wss 网关 `im-api-vip6-v2.easecdn.com/ws` 可达；DES 解密用本机 OpenSSL 独立向量交叉验证通过（明文 TestPass → 密文 9c2035c18f0b0ebb83ac3cd53827a633）。真实账号端到端验证待 Kai 在 Windows 上用真实账号启动确认（看「IM 协议连接成功」日志）。
- 新增 `src/providers/im-token.ts`（`decryptImPassword` / `fetchEasemobToken`，请求函数可注入做无账号自测）与 `tests/im-token.test.js`（6 个用例）；`getUserInfo` 增加 `imEncryptedPassword` 字段；新增依赖 `crypto-js`（仅用于这一处 DES 解密，纯 JS 实现，Node 24 内置 crypto 因 OpenSSL 3 默认关闭 legacy provider 做不了 DES-ECB）。
- 旧的 `detectPlatformDownPage`（/webim/me 维护页识别）保留作回归检测，不再位于热路径；`docs/ARCHITECTURE.md` §2.3 与 `docs/HANDBOOK_HANDOVER.md` §1.0① 已同步更新，旧结论「无法修复」改为「/webim/me 已死，IM 直连已接」。

## 未发布（feat/mobile-qr-multi-account，手机端二维码签到 + 多账号热添加）

- 手机上传页（/upload）升级为两步流程：拍照（调用相机）或从相册选图 → 先识别（POST /api/qr/decode，只解码不签到，页面显示活动编号与将签到的账号）→ 点「确认签到」（POST /api/qr/sign）才提交；逐账号显示成功/失败，失败可换账号重试（凭证 10 分钟内有效）。
- 手机端可现场添加他人账号（POST /api/accounts/add）：输手机号+密码登录验证一次，通过后加密落盘并热生效，无需重启；账号列表（GET /api/accounts）只返回展示字段，密码与 Cookie 永不下发；二维码签到可只勾选某一个账号（CheckinHandler.handleQrForAccounts，空列表 = 全部账号）。
- enc 完整值不经过前端：识别后暂存服务端内存（PendingQrStore），只把一次性 qrToken 与掩码 encPreview 交给页面；全部签到成功后凭证失效。
- 顺带修：saveConfig 在 DPAPI 不可用（非 Windows）时曾把密码写成 null（Linux 实测复现），现改为保留明文并告警（与 /api/config 的兜底一致）；/upload/image 的读图逻辑抽为 readUploadImage，与新识别接口共用。新增 `tests/mobile-qr.test.js`。

## 未发布（fix/im-channel-fallback，IM 兜底：轮询转正）

- 根因：学习通服务端关闭了 `/webim/me`（返回「系统维护中」页），IM 实时通道无法接通，不是本机或账号问题；签到检测改由轮询正式承担。
- 上课时段轮询加密：落在课表节次内时轮询间隔由基础间隔/3（下限 5 秒）、抖动/3；白天基础间隔、夜间 ×3；排期每 5 分钟重算一次（此前每小时才算一次）。
- 课表过滤收紧：已填满只查当前这一节的课；未填满但「今天」已填满时只查今天列出的课；其余情况不限制（宁可多查，不可漏查）。
- IM 长期不通时不再悄悄失败：控制台顶栏显示「IM 未通 · 轮询兜底」，总览提示条与启动日志给出各时段最长延迟（上课约 25 秒、白天约 55 秒、夜间约 115 秒，按默认 30s 间隔计）；IM 恢复后仍按原有 6 小时探测自动接回，轮询与 IM 靠去重互不重复、不丢消息。
- 维护页识别抽为纯函数 `detectPlatformDownPage`，并记录平台下线起始时间；`PollListener` 支持注入拉取函数做无账号自测。新增 `tests/poll-fallback.test.js`（15 个用例）。

## v3.14.0（2026-10-28，界面优化与签到可靠性）

- 界面与应用图标更新为蓝灰配色，深色和浅色主题更加统一；优化侧栏与移动端导航。
- 课表智能填充会保留未保存的手动编辑，保存失败时保留原课表并提示原因。
- 修复签到提交失败后的核对流程，以及免责声明保存失败时的提示。
- 完善更新检查、下载与安装流程，并在发布前校验版本清单和安装包的一致性。
- 修复课程与班级编号混淆、账号刷新后继续使用旧登录状态、扫描异常被误报为正常的问题。
- 停止监听或取消签到后不再继续自动提交；二维码按活动编号匹配并记录各账号结果。
- 修复签到核对与成功统计、日报周报和历史导出；课表课程失效时提供提示并使用兜底扫描。

## v3.13.1（2026-10-14，修复设置页四个页签内容不显示）

v3.13.0「深空工作台」引入的设置页五分组标签有一个隐藏结构缺陷，本次修复。

- **修复「通知与推送 / 账号管理 / 数据与维护 / 关于」四个页签点进去完全不显示内容**：
  v3.13.0 把平铺的设置卡片收进五个标签面板时，「监听与防风控」分组第一张卡少写了一层
  `</div>`，导致后面四个面板全部嵌进了第一个面板里。默认停在第一个面板时看不出问题，
  一点其他页签，外层面板被隐藏，嵌套在里面的内容跟着一起消失——表现就是"菜单还在，
  内容全空"。现在五个面板互为兄弟，逐页签浏览器实测全部正常渲染。
- **门禁补结构断言**：`scripts/validate-ui.js` 新增整页 `<div>` 开闭配平、设置页五个
  面板必须是直系子女、页签与面板 / 导航与视图一一对应四项检查。这类"少一个闭合标签"
  的问题构建、单测、CSS/JS 语法检查都不报错，此前就是这么漏出发布的；已用"撤掉修复
  后守卫必须判红"反向验证过。

## v3.13.0（2026-10-13，界面换装「深空工作台」）

界面整体升级为「深空工作台」：中性近黑画布、发丝线卡片、分组更清晰，深色成为默认主题，顶部操作区可一键循环切换深色 / 浅色 / 跟随系统。

- 侧栏改三段式：顶部是软件名与版本号，中部导航按工作台、档案、系统三组归类，底部常驻引擎心跳一行（运行状态、在线账号数、监听端口、轮询周期倒数），心跳下方即主题切换入口。
- 每个页面页头新增面包屑，当前所在分组与页面一眼可见，标题与描述的字号层级更分明。
- 历史记录的筛选、实时日志的级别过滤由整段底色胶囊改为下划线标签，选中态只保留主文字色与 2px 下划线，视线更安静。
- 运行设置按扫描与风控、消息通知、账号、数据与维护、签到方式与关于分成五组标签，卡片各归其位，不再一整屏平铺。
- 总览统计卡严格等高：标签弱化、数字加大加粗并等宽对齐、次级说明最弱，扫视一排数字不跳字。
- 卡片去掉投影，只留 1px 发丝线边框；弹窗与浮出卡片圆角收敛，长时间盯屏更稳。
- 移动端底部标签栏与触控热区保持不变，分组导航在小屏自动扁平化。

## v3.12.0（2026-10-08，更新的最后一步交回给用户：拉起安装向导）

- **「更新并重启」不再静默装完自动重开**：以前点安装走 `quitAndInstall(true, true)`，用户全程看不到
  安装界面、也不知道装到哪一步。现在下载完成后先 detach 拉起下载好的 NSIS 安装包
  （本软件 `nsis.oneClick=false`，拉起来就是带「下一步」的向导），再退出本进程；
  装完由 NSIS 自动重新打开（`runAfterFinish: true`）。
  - 顺序必须「先拉起、后退」：反过来进程一退出，spawn 出来的安装器会被当成子进程一起收掉；
    退出前留 400ms 是让安装器先把窗口建起来，避开 NSIS 检测旧进程占用的那一下。
  - `downloadUpdate()` 返回下载文件的绝对路径数组，取第一个存进 `updateState.installerPath`；
    只有拿不到路径（将来换了分发方式）才退回静默安装，保证更新不会卡在最后一步。
- 界面不再显示「下载源」那一行：后台照旧实测 GitHub 直连与两个国内镜像谁快并自动选最快的，
  但把「当前走的是哪个源」写出来，只会让用户以为这一步需要自己判断。只保留进度百分比、体积与实时速率。

## v3.11.2（2026-10-07，更新说明纯文本化的两处缺陷修复）

发布说明见 `docs/releases/v3.11.2.md`。提交 `750399b`（代码与测试）+ 本次版本号提交。

- `updateNotesToPlainText()` 的两处缺陷，**是拿 v3.11.1 自己的发布正文测出来的**（第一版实现随
  `v3.11.1` 的安装包已发出，所以那一版的说明面板在这两种句子上会显示不对，纯外观、不影响更新）：
  - 强调规则用了允许换行的字符类，前一个小标题的结尾 `**` 会和后一个小标题的开头 `**` 跨行配对，
    中间整段被当成加粗内容，末尾留下一个孤立的 `**`；
  - 行内代码里的 `*`、`#` 是字面量（正文就写过 "`**`" 来解释装饰符本身），必须先占位保护、最后还原，
    否则会被斜体规则啃成空串。
  - 修复后测试 67 → 69（两条新回归各自先在旧实现上判红）。

## v3.11.1（2026-10-07，修复软件内更新自 v3.8.0 起必然失败）

发布说明见 `docs/releases/v3.11.1.md`。

### 更新链（实测缺陷）

- **软件内「更新并重启」自 v3.8.0 起 100% 失败**，界面显示「更新失败 / Please check update first」。
  根因：`f2aeee7`（2026-09-27）把更新检查换成自研多源测速时删掉了 `autoUpdater.checkForUpdates()`，
  而 electron-updater 的 `downloadUpdate()` 依赖该调用缓存的 `updateInfoAndProvider`
  （`node_modules/electron-updater/out/AppUpdater.js` 里该字符串是这句话的唯一来源，
  且只有「确实有新版」时才会赋值）。`git tag --contains f2aeee7` 实测命中 v3.8.0 ~ v3.11.0 共 8 个已发布 tag；
  本机安装版 `resources/app.asar` 里 grep 到 `setFeedURL` + `await autoUpdater.downloadUpdate()` 而无 `checkForUpdates`，与线上代码一致。
- 修复：`startUpdateDownload()` 每次 `setFeedURL()` 换源之后先 `await autoUpdater.checkForUpdates()`，
  `isUpdateAvailable` 为假时降级到下一个下载源并给出人话提示（不能直接下载——`setFeedURL` 只换 provider，
  不会清掉上一次缓存的更新信息，跳过 check 会拿旧源的地址下载）。
- **更新说明面板不再吐 markdown**：新增 `electron/update-utils.cjs` 的 `updateNotesToPlainText()`，
  去掉 `###` / `**` / 行内反引号 / 围栏 / 分割线 / 引用竖线，链接保留文字（文字与地址不同时把地址放括号里），
  图片整段去掉。GitHub 上的 Release 正文照旧是 markdown（那边有渲染），只有软件内做降级。
  用线上 v3.11.0 的真实正文实测：1008 → 960 字符，装饰符零残留。
- 新增 `tests/update-notes.test.js` 6 条：纯文本化 5 条 + 一条静态守卫断言
  `main.js` 里 `autoUpdater.checkForUpdates()` 必须出现在 `autoUpdater.downloadUpdate()` 之前
  （对修复前的 `main.js` 该断言判红，实测 idx = -1）。测试总数 61 → 67。

## v3.11.0（2026-10-07，商业化收口 模块一 ~ 模块十一）

发布说明见 `docs/releases/v3.11.0.md`。

### 可靠性与数据（模块三 `c936873`）

- 数据文件损坏不再让服务起不来：`superstar-data.json` 为 `null` 时旧版**完全无法启动**（实测）；
  现在损坏文件（`null` / `[]` / 字符串 / 数字 / 截断 JSON）一律先复制为
  `superstar-data.json.corrupt-<时间>` 再以空数据启动，用户数据有回退路径。
- 落盘带 `__schema` 版本号；`checkinHistory` 字段被改坏（非列表/含坏元素）时备份原件后修复启动。
- 「清空记录」不再不可逆：清空前自动备份到 `data/history-backups/`（滚动保留 5 份），
  备份写不下去就拒绝清空。
- 新增 HTTP 入参校验层：账号/密码/备注/课程名限长并去控制字符，数值字段按区间拒绝并说明
  当前值与允许范围，免打扰时间必须是 `HH:MM`，代理只允许 http/https。
  13 处请求体解析统一为 400（坏 JSON / 空 body 原先回 500）。
- 修复：日报/预检查时间选 0 点会被 `Number(x) || 22` 吞成 22 点（实测）。
- 修复：布尔开关用 `!!` 判断，字符串 `"false"` 被当成真（叫它停止监听反而开始）。

### 界面与交互（模块二 `83d8cca`、模块四 `929fdfa`）

- 所有请求加 20 秒超时与可读错误文案，GET 失败自动重试一次；10 处失败提示补上具体原因。
- 触屏（`(pointer: coarse)` 判定，非窄窗口）命中区从 22–26px 抬到 40px：筛选 pill、
  日志级别按钮、开关（外观不变，透明伪元素扩区）、钉钉复选框 13→20px。
- 按视图记住滚动位置：保存设置等 11 处整页刷新后回到原处（实测 reload 935→935）。
- 免打扰时段非法值不再静默改窄窗口；PWA 形态下「开机自启」按钮明确禁用并说明原因。

### 安全（模块七 `6c7a5f2`、模块六 `b0a765e`）

- 全部响应加 CSP / X-Frame-Options / nosniff / Referrer-Policy（实测 3 视口×双主题界面无违规）。
- 钉钉 AppSecret 与账号密码同等待遇：DPAPI 加密落盘、载入时解密、旧明文自动迁移。
- 修复：AppSecret 留空保存会抹掉已存密钥（界面文案一直承诺「留空则不修改」）。
- 依赖核查：14 个运行时依赖全部有真实引用（无幻觉依赖）；`npm audit` 3 个 high 清零
  （nodemailer、undici 生产链路），axios/electron/pkg 在范围内更新。

### 性能（模块八 `9ff9e05`）

- IM/钉钉监听器改为按需动态加载：默认轮询模式不再加载 jsdom + 环信 SDK。
  实测 node 后端启动**中位 758ms → 260ms（−66%）**，3 次复测。
- `/api/logs` 改尾部读取：单次 IO 从最多 10MB 降到 512KB。

### 架构与测试（模块五 `348a5e6`、模块九 `2901e31`）

- 12 处重复的 config.yaml 读取模式收敛为 `readConfigDoc()`；开启 `noImplicitAny`；
  清死代码 13 处（含只写不读的 `pollListener`、冗余 `logFile` 字段）。
- 测试 27 → **61 条**（新增边界校验、存储容错、历史容错、真起 HTTP 的 API 契约测试），
  全套 4.1 秒；CI 在打包前强制 `npm test`，测试不过不出安装包。

### 交付（模块十 `975b642`）

- 安装版运行数据迁出程序目录到 `%APPDATA%\学习通自动签到`，旧数据首次启动自动搬运（实测）：
  卸载不再残留用户数据，重装数据还在。
- 更新安装改静默：`oneClick: false` 的安装包此前 `quitAndInstall(false, …)` 会弹 NSIS 向导，
  表现为「点了更新没反应」；现为 `quitAndInstall(true, true)`。

### 需求核对（模块一 `3f3eec3`、文案 `fbe0e2b`）

- 修实测发现的三处真缺陷；统一「重启后生效」话术并说清「刷新页面」与「退出重开」不是一回事。

---

## v3.10.1

- `8881495` 十维度自查后的安全加固与死代码清理。
- `9d6de82` 趋势图与进度条补齐可读性/无障碍语义（柱状图 `<title>`、进度条 `role`/`aria-*`）。
- `eb1ec23` 深色模式配色收敛，去掉没必要的光晕与呼吸动画。
- `82f478e` 修复 v3.9.x 启动闪退（更新状态变量在使用后才声明）；首次运行不再弹系统通知小窗。

## v3.9.2 / v3.9.1

- `098c994` v3.9.1 发布。
- `c7f9cfa` 登记 6 处与外部设计规范的有意偏离 + 语义色无障碍约束。
- `3aa2d10` 移除交接文档中硬编码的本机绝对路径。

## v3.9.0

- `8fedb0b` 控制台按设计文档全量重构（模块 1-14）：设计令牌双主题、六面板信息层级重排。

## v3.8.1

- `1264b40` 统一控制台状态与移动端导航。

## v3.8.0

- `f2aeee7` 更新改为「点击即确认安装重启」；图标分级重做；一批失效功能修复。
- `0092635` 免责声明加强并改为服务端持久化；新增手动立即扫描。
- `d6e1a6d` `8c210ea` 敏感信息检查器接入提交前钩子；交接文档补安全须知。
- `a757483` `1a3c49a` 一次性 git 历史密钥清理工具（已于 `1e66267` 用完移除）。
