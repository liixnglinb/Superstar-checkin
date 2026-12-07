# 学习通 IM 协议（环信 Easemob）— 协议文档

> 状态：**定稿（2026-12-08）**。分支 `feat/im-protocol`，基线 `release/v3.15.2`（`eb3d327`）。
> 本稿基于：仓库现有实现的只读盘点 + 环信官方公开文档 + 开源项目 ChaoxingSignFaker 的公开代码交叉验证 + **官方学习通 Android APK 7.0.6 的反编译核对**（2026-12-08，见 §6.4 与 §8）。
> 敏感值处理：本文档不贴 DES 密钥原文、不贴任何 token/口令原文。密钥只写算法与获取方式。

## 0. 结论先行

- 学习通的 IM 通道本质是**环信（Easemob）IM**：App 侧用 Easemob SDK，服务端把 IM 账号口令以 DES 加密形式随登录下发，客户端解密后向环信换 `access_token`，再用 WebSocket 连环信网关收消息。
- 仓库的 release 线（基线 `release/v3.15.2`）已经完整实现了这条链路：登录取口令 → DES 解密 → token 直连 → WebSocket → 签到消息解析 → 调统一签到处理。实现与环信官方文档、ChaoxingSignFaker 公开代码在** token 接口形态、App Key、网关地址**上一致。
- **反编译核对结论（2026-12-08，本次定稿新增）**：
  - **DES 密钥：已确认与官方 App 一致。**仓库的 8 字节 DES 密钥常量在官方 APK 的 `lib/arm64-v8a/libencrypt.so` 中原样出现（恰好 1 次），同一库导出 JNI `desDecrypt` 并含 `DES/ECB/PKCS7Padding`（与 PKCS5Padding 等价）字符串。见 §5.3。
  - **App Key：已确认。**`cx-dev#cxstudy` 在官方 App 的 dex 字符串表中出现（4 次）。
  - **token 端点：已确认。**`POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token` 与环信官方文档形态、ChaoxingSignFaker 公开代码一致；2026-12-06 探针称接口在线。该主机名未以字面形式出现在 APK 中（应由 SDK/配置拼装），见 §6.4。
  - **消息格式：已确认。**官方 App 字符串表含 `att_chat_course`、`atype`、`atypeName`、`att_ClockIn`；Hyphenate（Easemob）SDK 类名在 dex 中出现 122 次；`libhyphenate.so` 存在。
  - **`atype 74：已定论——是签到。**证据链见 §5.1。本分支已补上处理分支（`isImCheckinActivity`）并加 10 个单元测试，全部通过。残留：因 App 加壳，74 未在 App 代码级直接确认；最终确认需真实课堂出现 atype 74 消息。
  - **反编译局限：官方 APK 经 Bangcle（SecNeo）加壳**，dex 代码段无法静态反编译（apktool 只解出 17 个 smali 文件，均为加壳桩与生成代码）。核对结论建立在字符串表与 native 库的证据上，见 §8。
- **唯一未验证的关口仍是真实账号端到端**：Kai 用真实账号在 Windows 上跑一次，启动日志出现“IM 协议连接成功”，真实课堂签到时出现“IM 收到签到”。此前从未验证过。
- **构建与测试（2026-12-08，本分支实测）**：`npm run build` 通过；全套测试 189 个，187 通过；仅有的 2 个失败是已知的 Linux DPAPI 失败（与未改动的基线逐项一致）；新增的 10 个 atype 判定测试全部通过。见 §6.5。

## 1. 整体流程

```
1. 登录学习通
   POST passport2-api.chaoxing.com/v11/loginregister
   { uname, code }  →  Cookie（含 UID）+ fid
        │
2. 取 IM 加密口令（登录态）
   GET sso.chaoxing.com/apis/login/userLogin4Uname.do
   →  msg.accountInfo.imAccount.password（DES 加密的十六进制串）
        │
3. DES 解密出口令明文（本地纯函数）
   DES / ECB / PKCS5Padding，8 字节常量密钥
   （密钥已用官方 APK 验证与 App 一致，见 §2.3；明文只存内存，不写日志、不落盘）
        │
4. 向环信换 access_token
   POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token
   { grant_type: 'password', username: <uid>, password: <明文口令> }
   →  { access_token, user: { uuid, username } }
        │
5. WebSocket 连环信网关（Easemob Web SDK 3.6.3，仓库内 vendor）
   wss 网关：im-api-vip6-v2.easecdn.com/ws
   App Key：cx-dev#cxstudy
   conn.open({ apiUrl, user: <uid>, accessToken, appKey })
        │
6. 收 onTextMessage → 解析 ext.attachment
   attachmentType === 15 → 活动消息
   att_chat_course.atype 判定是否为签到（2 与 74 为签到，0 走启发式）
   → 调统一签到处理 processCheckin
        │
7. 维持连接：心跳（SDK 内置）+ token 定时刷新（20 分钟）+ 断线退避重连
```

旧路径（已废弃，不再走）：`GET https://im.chaoxing.com/webim/me`，用 cheerio 抓 `#myToken`。学习通约 2026 年 7 月前后关闭该域名；2026-09-19 实测带有效 Cookie 仍返回「系统维护中，功能暂时无法使用」页。仓库里 `detectPlatformDownPage` 只保留作旧维护页的回归检测，不在热路径上。

## 2. 各环节详解

### 2.1 登录与取 IM 口令

- 登录：`POST https://passport2-api.chaoxing.com/v11/loginregister`，表单 `uname=<账号>`、`code=<密码>`，UA 为桌面 Chrome。成功后从 Cookie 取 `UID`（数字，即环信侧用户名）与 `fid`。
- 取口令：登录态下 `GET https://sso.chaoxing.com/apis/login/userLogin4Uname.do`（同一接口也用于 Cookie 有效性校验：`result === 1` 为有效）。响应 `msg.accountInfo.imAccount.password` 即 DES 加密口令（十六进制串）。任一环节缺失时返回空，IM 通道降级为不可用，签到检测由轮询承担，不阻塞启动。
- 实现位置：`src/core/login.ts`（`login`、`getUserInfo`、`extractImEncryptedPassword`、`checkCookie`）；调用点 `src/index.ts` 启动时只对主账号拉一次，内存保存。

### 2.2 口令密文格式

- 服务端下发的 `imAccount.password` 是十六进制字符串，DES 密文。
- 明文口令只在内存里短暂存在：解密 → 立即用于 token 请求 → 不写日志、不写磁盘。`imEncryptedPassword` 本身按与 Cookie 同级对待。

### 2.3 DES 解密

- 算法：DES / ECB / PKCS5Padding（代码用 CryptoJS 的 `DES.decrypt`，`mode: ECB`，`padding: Pkcs7`，与 PKCS5Padding 等价）。
- 密钥：8 字节常量。来源标注（仓库注释）：公开项目 ChaoxingSignFaker 代码中的常量，标注为“学习通 App 同款”。**2026-12-08 已用官方 APK 验证该“同款”属实**：密钥字节序列在官方 APK 的 `lib/arm64-v8a/libencrypt.so`（225,968 字节）中原样出现恰好 1 次（偏移 63612），在 `classes.dex` 与 `assets/RiskStub.dex` 中均不出现；同一库导出 JNI `Java_com_chaoxing_libencrypt_Encrypt_desDecrypt` 与 `native_init`，含数据符号 `DES_MODE` / `DES_TYPE` 与字符串 `desDecryptStr`、`DES/ECB/PKCS7Padding`（PKCS7Padding 与 PKCS5Padding 对 DES 等价）。即官方 App 用同一密钥、同一算法解密 IM 口令。密钥原文不在本文档中。
- 实现位置：`src/providers/im-token.ts`（`decryptImPassword`，纯函数，可单元测试）。
- 测试覆盖（见 §6）：`tests/im-token.test.js` 有 OpenSSL 独立生成的 DES 向量交叉验证；2026-12-08 本分支实测 6 个用例全部通过。

### 2.4 环信 token 接口

- `POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token`
- 请求头：`Content-Type: application/json`，`User-Agent: Easemob-SDK(Android) 4.9.0.1`（该 UA 串与 ChaoxingSignFaker 公开代码一致）。
- 请求体：`{ grant_type: 'password', username: '<uid>', password: '<明文口令>' }`。
- 响应：`{ access_token, expires_in, user: { uuid, username } }`。实现只取 `access_token`、`uuid`、`username`，**未使用 `expires_in`**（见 §5.5）。
- 域名注意：**必须走 `a1-vip6.easemob.com`**。同一路径在 `a1-vip6.easecdn.com` 上返回 400（仓库注释记录的 2026-12-06 实测）。
- 实现位置：`src/providers/im-token.ts`（`fetchEasemobToken`，`fetchFn` 可注入，便于测试）。
- 与环信官方文档的对照：Easemob 公开文档（docs-im.easemob.com《使用环信用户 token 鉴权》）规定的正是 `POST https://{host}/{org_name}/{app_name}/token`，`grant_type: password`，返回 `access_token` / `expires_in` / `user`。`{host}=a1-vip6.easemob.com`、`{org_name}=cx-dev`、`{app_name}=cxstudy` 与实现完全一致。官方文档另说明 `ttl` 默认 60 天、VIP5 集群单位为毫秒——实现未传 `ttl`，取服务端默认。
- 2026-12-06 探针结果（仓库注释记录，未由本次工作复测）：POST 任意 uid/口令返回 HTTP 200 + `access_token`（Easemob 侧对该应用开启了自动建号；探针用的假 uid 在 Easemob 侧建了一个无任何个人信息的空账号，请勿复用该 token）。`wss` 网关 `im-api-vip6-v2.easecdn.com/ws` 可达（GET 200）。
- 反编译补充（2026-12-08）：主机名 `a1-vip6` / `easecdn` / `im-api-vip6` 未以字面形式出现在官方 APK 的 dex 字符串表与全部 native 库中，应由 Easemob SDK 内部或服务端配置拼装；但 App Key `cx-dev#cxstudy` 在 dex 中出现 4 次，且 token 端点与官方文档、公开代码三方一致，端点结论不受影响。

### 2.5 WebSocket 连接

- SDK：仓库内 vendor 的环信 Web SDK `src/sdk/Easemob-chat-3.6.3.js`（256 KB，压缩版）。构建时由 `npm run build` 拷入 `build/sdk/`。
- 连接配置（`src/listeners/im-listener.ts` 的 `setupWebIM`）：
  - `xmppURL: https://im-api-vip6-v2.easecdn.com/ws`
  - `apiURL: https://a1-vip6.easecdn.com`
  - `appkey: cx-dev#cxstudy`
  - `Host: easemob.com`，`https: true`，`isHttpDNS: false`
  - `isMultiLoginSessions: true`（多端同时在线），`isAutoLogin: true`（配置项；实际 `conn.open` 时 `isAutoLogin: false`，由调用方显式 open）
  - `autoReconnectNumMax: Infinity`，`autoReconnectInterval: 2`（秒，SDK 内置重连；监听器另有自己的退避重连，见 §2.7）
  - `heartBeatWait: 2000`（毫秒，SDK 内置心跳等待）
  - `isWebRTC: true`，`delivery: false`，`isDebug: false`
- 打开连接：`conn.open({ apiUrl, user: <uid>, accessToken, appKey })`。
- 传输层（从 SDK 压缩代码中可辨认）：SDK 在 WebSocket 上走 **Protobuf**（`easemob.pb.MSync` / `CommSyncUL` / `Meta` 等消息体），不是明文 XMPP 文本。心跳、消息同步、回执都在该 Protobuf 层内完成；具体帧格式需反编译官方 App 或抓包才能逐字节确认，**本次未验证**（见 §5.4）。
- 桌面端需要 jsdom 造假 `window` / `document` / `navigator` / `WebSocket` 供 SDK 使用；移动端 WebView 里这些是真实存在的，直接用。实现里明确要求只用 `globalThis`、不在模块顶层引用裸 `global`（2026-12-06 实测教训：顶层引用曾导致安卓 App 黑屏）。
- SDK 加载失败时 IM 监听不可用，但进程仍可启动（轮询不受影响）。

### 2.6 消息结构与签到判定

- SDK 回调 `onTextMessage(message)`，消息体（`src/types/index.ts` 的 `ImMessage`）：
  - `id`、`type`、`from`、`to`、`data`
  - `ext.attachment.attachmentType`（数字；`15` = 课程活动消息）
  - `ext.attachment.att_chat_course`：`aid`（活动 ID）、`atype`（活动类型码）、`atypeName`（活动类型名）、`courseInfo: { bbsid, classid, courseid, coursename }`、`logo`、`pcUrl`、`title`、`url`
- 签到判定（`src/listeners/im-listener.ts` 的 `isImCheckinActivity`，`src/index.ts` 的 `onMessage` 回调调用它；2026-12-08 本分支把原来内联在 `index.ts` 的判定抽成纯函数，见 §5.1）：
  - 先过滤：无 `ext.attachment` 或 `attachmentType !== 15` 直接丢弃。
  - 是签到，当且仅当：`atype === 2` 或 `atype === 74`；或 `atype === 0` 且（`pcUrl` / `url` 含 `sign`，或 `logo` 含 `qd3.png`，或 `title` 含“签到”）。
  - 是签到时记日志“IM 收到签到：<课程名> (aid: <aid>)”，调统一签到处理 `processCheckin(aid, courseId, classId, courseName)`（与轮询通道共用同一处理入口）；非签到但有 `atypeName` 时记“IM 收到活动”。
  - 其他回调（`onEmojiMessage` / `onPictureMessage` / `onCmdMessage` / `onPresence` 等）均为空实现，不处理。
- 反编译补充（2026-12-08）：官方 App 字符串表含 `att_chat_course`（1 次）、`atypeName`（2 次）、`att_ClockIn`，与上述消息格式一致。

### 2.7 心跳、token 刷新与重连

- 心跳：SDK 内置（`heartBeatWait: 2000`），监听器不另发心跳；具体心跳帧格式未从代码层面验证（Protobuf 层内，见 §5.4）。
- token 刷新：每 20 分钟（`tokenRefreshMs`，默认 20×60×1000）调一次 `fetchToken`，**只刷新缓存、不重复调 `conn.open`**（注释说明重复 open 会触发环信异常）。未连接时跳过，交给重连逻辑。
- 断线重连：`onClosed` / `onError` 后调度重连，退避为 `delayMs × 2^attempt`（上限 60 秒）；连续失败超过 5 次后降为 30 分钟一次。`onError` 的 `type === 40`（身份验证失败）时先 `conn.close()` 再 2 秒后重连。
- 平台侧不可用时：拿不到 IM 口令、或 token 被拒 / 解密失败时，标记 `platformDown`，重连降为 **6 小时固定探测**，签到检测由轮询承担；恢复后自动接回。启动时若 `isPlatformDown()` 为真，明确打日志告知用户最长延迟（上课时段 / 白天 / 夜间），不当成错误刷屏。
- 状态跟踪：`isConnected()`、`onStatusChange` 回调供看门狗用；记录最近一次成功连接时间。

### 2.8 签到提交（IM 之外，供对照）

IM 只负责“发现签到”。提交走 HTTP：`preSign`（`mobilelearn.chaoxing.com/newsign/preSign`）→ `stuSignajax`（`mobilelearn.chaoxing.com/pptSign/stuSignajax`，参数含 `activeId`、`uid`、`fid`、`appType=15`；位置签到另带 `ifTiJiao=1`、二维码另带 `enc`、拍照另带 `objectId`）。提交成功后调 `getPPTActiveInfo` 二次核对。实现位置：`src/core/checkin-engine.ts`。本节不属于 IM 协议本身，只作链路对照。

## 3. 现有实现对照表

核对方式：只读盘点 + 本分支实测。`feat/share-qr` 工作区与 `feat/ux-v3153` 工作区（基线 `release/v3.15.2`）的下列文件逐字节一致，说明 Easemob 路线已在 release 线上。

| # | 环节 | 实现位置 | 状态 |
|---|---|---|---|
| 1 | 登录取 UID/fid | `src/core/login.ts` `login()` | 已实现；真实账号登录未由本次验证 |
| 2 | 取 IM 加密口令 | `src/core/login.ts` `extractImEncryptedPassword()`（`msg.accountInfo.imAccount.password`） | 已实现（纯函数，有单元测试）；真实账号返回值未验证 |
| 3 | DES 解密 | `src/providers/im-token.ts` `decryptImPassword()` | 已实现；OpenSSL 向量交叉验证通过（本分支实测）；密钥已用官方 APK 验证一致（§2.3） |
| 4 | token 直连 | `src/providers/im-token.ts` `fetchEasemobToken()`；常量 `src/constants.ts` `EASEMOB` | 已实现；与环信官方文档、ChaoxingSignFaker 公开代码一致；2026-12-06 探针称接口在线（未由本次复测） |
| 5 | WebSocket 连接 | `src/listeners/im-listener.ts` `setupWebIM()` + `openWithFreshToken()`；SDK `src/sdk/Easemob-chat-3.6.3.js` | 已实现；真实账号握手未验证 |
| 6 | 消息解析 | `src/types/index.ts` `ImMessage`；`src/index.ts` `onMessage` 回调 | 已实现；`atype === 74` 已处理（本分支，见 §5.1） |
| 7 | 签到判定 | `src/listeners/im-listener.ts` `isImCheckinActivity()`（`atype === 2` 或 `74`；`atype === 0` + 启发式） | 已实现；10 个单元测试全部通过（本分支新增） |
| 8 | 心跳 | SDK 内置（`heartBeatWait: 2000`） | 已配置；帧格式未验证 |
| 9 | token 刷新 | `src/listeners/im-listener.ts` `startTokenRefresh()`（20 分钟，只刷新缓存） | 已实现；`expires_in` 未使用（见 §5.5） |
| 10 | 断线重连 | `src/listeners/im-listener.ts` `scheduleReconnect()`（退避 + 6 小时平台探测） | 已实现；未做真实断线演练 |
| 11 | 移动端复用 | `mobile/src/engine.ts` 复用同一 `ImListener` | 已实现；真机未验证 |
| 12 | 旧 `/webim/me` 路径 | 已下线；`detectPlatformDownPage` 仅作回归检测保留 | 已废弃；不在热路径上 |
| 13 | `main` 分支 | 已核对（2026-12-08）：`main`（3.14.0）**没有** `src/providers/im-token.ts`，即没有 Easemob 路线 | 已确认缺失；不影响 release 线结论 |
| 14 | `feat/im-easemob-token` 分支 | 已核对（2026-12-08）：其 `im-token.ts` 与 release 线逐字节一致；`im-listener.ts` 与 release 线仅差 jsdom `globalThis` 修复（2026-12-06 安卓黑屏修复），无功能性差异 | 无独有内容 |
| 15 | 官方 App 反编译对照 | 已做（2026-12-08）：APK 7.0.6 下载并核对版本与签名；但 App 经 Bangcle 加壳，dex 代码段无法静态反编译，核对以字符串表 + native 库证据为准（§6.4、§8） | 部分完成；代码级确认受限 |

## 4. 与公开资料的交叉验证

| 结论 | 仓库实现 | 独立来源 | 一致性 |
|---|---|---|---|
| token 接口形态 `POST /{org}/{app}/token`，`grant_type=password` | `a1-vip6.easemob.com/cx-dev/cxstudy/token` | 环信官方文档 docs-im.easemob.com《使用环信用户 token 鉴权》 | 一致 |
| 响应含 `access_token` / `expires_in` / `user{uuid, username}` | 只取三项 | 同上 | 一致 |
| App Key `cx-dev#cxstudy`，网关 `im-api-vip6-v2.easecdn.com/ws` | 常量 `EASEMOB` | ChaoxingSignFaker 公开代码（`ChaoxingIMHelper` / `ChaoxingEasemobIMConfig`） | 一致 |
| DES 解密 IM 口令后换 token；UA `Easemob-SDK(Android) 4.9.0.1` | `im-token.ts` | ChaoxingSignFaker 公开代码（`desDecrypt` + 密钥常量，同一 UA） | 一致 |
| `/webim/me` 已废弃，改走直连 | 注释 + issue #188 引用 | ChaoxingSignFaker issue #188（仓库注释引用） | 一致 |
| 官方 APK 下载渠道 | — | `app.chaoxing.com`（超星官方下载页；各高校使用指南亦指向该地址或品牌应用市场） | 已下载核对（§6.4）：学习通 7.0.6，签名为北京世纪超星 |
| DES 密钥与官方 App 一致 | 8 字节常量 | 官方 APK `lib/arm64-v8a/libencrypt.so`：同一字节序列原样出现 1 次，同库含 JNI `desDecrypt` 与 `DES/ECB/PKCS7Padding` | 一致 |
| atype 2 与 74 均为签到 | `isImCheckinActivity`（本分支） | ChaoxingSignFaker 公开代码 `parseIMSignActivityInfo`（2026-12-08 纯文本复核）；官方 App 字符串表含 `atype` / `att_chat_course` / `atypeName` | 一致（App 代码级确认仍待真实 74 消息，见 §5.1） |

## 5. 发现的差异与缺口

### 5.1 `atype === 74`：已定论——是签到（本分支已修复）

- 旧状态：`src/providers/im-token.ts` 文件头注释写“`atype 2/74` 为签到”，但签到判定代码（`src/index.ts`）只处理 `atype === 2`，另加 `atype === 0` 的启发式；`atype === 74` 在全仓库无任何处理分支。`docs/ARCHITECTURE.md` 也只写 `0` / `2`。74 若是签到，旧实现会漏掉这类签到。
- 定论证据（2026-12-08）：
  1. 同类开源项目 ChaoxingSignFaker 的公开代码 `ChaoxingIMHelper.parseIMSignActivityInfo`（2026-12-08 以纯文本方式复核其 main 分支）：`attachmentType === 15` → 取 `att_chat_course` → `aid != 0` → **atype 必须为 2 或 74，否则直接 return null（不是签到）**。74 与 2 在同一判断里并列。
  2. 该项目对 App IM 实现的复刻可信度已由官方 APK 独立验证：它用的 DES 密钥与算法、token 端点、App Key、UA，与官方 App 实测一致（密钥在官方 `libencrypt.so` 中原样出现；App Key 在官方 dex 字符串表中出现）。同一来源的 atype 规则因此高度可信。
  3. 官方 App 字符串表含 `atype` / `att_chat_course` / `atypeName`，消息格式与判定字段一致。
  4. 局限：App dex 经 Bangcle 加壳，代码段无法静态反编译，74 **未在 App 代码级直接确认**；最终确认需真实课堂出现 atype 74 消息（见 §7.1 第 3 步补充）。
- 修复（本分支，已完成，未合入 main、未发版）：
  - `src/listeners/im-listener.ts` 新增纯函数 `isImCheckinActivity(att)`：`atype === 2 || atype === 74` 为签到；`atype === 0` 保留原启发式；其余一律不是签到。`src/index.ts` 的 `onMessage` 回调改用该函数（原内联判定删除，行为除 74 外不变）。
  - `tests/im-checkin-detect.test.js` 新增 10 个用例（2、74、74 无签到标记、0 的四种启发式命中、0 无标记、1、3），全部通过。
  - `docs/ARCHITECTURE.md` §2.3 同步为“`2` 与 `74` 确认是签到”。
  - 决策理由：在 App 代码级最终确认前按 74 是签到来处理——漏签到的代价远大于误判（误判的活动仍会进 `processCheckin`，由服务端 `preSign` 返回的类型决定实际行为）。

### 5.2 SDK 版本号不一致（小）

- vendor 的是 Web SDK `3.6.3`；token 请求的 UA 却自称 `Easemob-SDK(Android) 4.9.0.1`（照搬 ChaoxingSignFaker 的 UA）。目前 token 接口接受该 UA，无实际影响；但 UA 与实际 SDK 不符，严格说是伪装。建议：保持现状（换 UA 可能触发服务端校验变化），在文档里注明即可。

### 5.3 DES 密钥来源——已验证（2026-12-08）

- 旧状态：密钥常量来自公开项目 ChaoxingSignFaker，仓库注释标注为“学习通 App 同款”，尚未用官方 App 验证。
- 现状：**已验证**。官方 APK `lib/arm64-v8a/libencrypt.so` 中密钥字节序列原样出现恰好 1 次；同库导出 JNI `desDecrypt`、含 `DES/ECB/PKCS7Padding`。若官方 App 未来换密钥，解密会静默失败（`decryptImPassword` 抛“解密失败”），IM 通道直接不可用——届时按 §8 的方法重核 `libencrypt.so`。

### 5.4 Protobuf 帧格式未验证

- vendored SDK 在 WebSocket 上走 Protobuf（`easemob.pb.MSync` 等），心跳、同步、回执都在该层内。仓库代码只调 SDK 的高级接口，未逐字节验证帧格式。官方 App 用的是原生 Android Easemob SDK（dex 中 Hyphenate 类名 122 次，`libhyphenate.so` 存在），帧格式应与 Web SDK 同源（同一 MSync 协议），但未验证。反编译时核对 App 内 Easemob SDK 版本与 `MSync` 调用点即可，不必重写帧解析——因加壳未做到，仍待动态分析或抓包。

### 5.5 `expires_in` 未使用

- token 接口返回 `expires_in`，实现不读它，刷新周期固定 20 分钟。环信默认 ttl 为 60 天，20 分钟刷新远小于有效期，无实际风险；只是实现上没有按服务端返回的有效期自适应。若将来服务端缩短 ttl，固定 20 分钟仍大概率安全。建议：不改；文档注明。

### 5.6 `main` 分支与 `feat/im-easemob-token` 分支——已核对（2026-12-08）

- `main` 是 3.14.0、无 `mobile/`，与 release 线在较早提交分叉，之后只合入 5 个 README 提交。核对结果：`main` **没有** `src/providers/im-token.ts`，即没有 Easemob 路线。
- `feat/im-easemob-token`：其 `im-token.ts` 与 release 线逐字节一致；`im-listener.ts` 与 release 线仅差 jsdom `globalThis` 修复（2026-12-06 安卓黑屏修复），无功能性差异。该分支没有未合入 release 线的独有内容。
- 结论：分支差异不影响“release 线已有完整实现”的结论。

### 5.7 移动端与桌面端共用同一监听器

- `mobile/src/engine.ts` 复用 `src/listeners/im-listener.ts`。桌面端用 jsdom 补 `window`，移动端用真实 WebView。两端共用同一份连接、心跳、重连逻辑，改一处两端生效；但真机验证（尤其是 App 切后台后 WebSocket 是否存活）尚未做。

## 6. 验证结果

### 6.1 已验证（只读盘点 + 公开资料 + 反编译，2026-12-08 定稿时）

- release 线含有完整 Easemob 路线：`feat/share-qr` 与 `feat/ux-v3153`（基线 `release/v3.15.2`）的 `im-token.ts`、`im-listener.ts`、`constants.ts`、`login.ts` 四个文件逐字节一致。
- token 接口形态与环信官方公开文档一致（§4）。
- App Key、网关地址、UA 与 ChaoxingSignFaker 公开代码一致（§4）。
- 签到判定逻辑已读全：`attachmentType === 15` → `att_chat_course` → `atype` 判定（§2.6）；74 已定论并修复（§5.1）。
- 官方 APK 下载渠道已确认：`app.chaoxing.com`（超星官方下载页）；APK 版本与签名已核对（§6.4）。
- DES 密钥与算法已用官方 APK 验证与 App 一致（§2.3、§6.4）。
- `main` 与 `feat/im-easemob-token` 分支已核对（§5.6）。

### 6.2 已有测试覆盖（本分支实测，见 §6.5）

- `tests/im-token.test.js`：DES 解密（OpenSSL 独立向量交叉验证 + 加解密往返 + 空口令/非法十六进制抛错）、`extractImEncryptedPassword`（正常/缺失返回 `undefined`）、`fetchEasemobToken`（注入假 fetch：解析 `access_token`/`uuid`/`username`；无 `access_token` 抛错；401 提示重登）。全部不依赖真实账号与网络。
- `tests/im-checkin-detect.test.js`（本分支新增）：atype 判定 10 个用例，全部通过。
- 缺口：无 WebSocket 握手测试、无 `onTextMessage` 端到端解析测试（判定函数已有纯函数测试）、无断线重连演练。

### 6.3 待验证（需真实账号，留给 Kai）

- 真实账号端到端：Windows 上用真实账号启动，日志出现“IM 协议连接成功”；真实课堂签到时日志出现“IM 收到签到”，且签到被正常提交（见 §7.1）。
- `atype === 74` 的最终确认：真实课堂出现一条 atype 74 消息，看日志是否出现“IM 收到签到”且签到被提交（App 代码级确认受加壳限制，见 §5.1）。
- 真实断线/弱网下的重连表现；App 切后台后连接是否存活（移动端）。

### 6.4 官方 APK 反编译核对（2026-12-08，本次完成）

- 下载：`https://app.chaoxing.com/apis/apk/apk.jspx?apkid=com.chaoxing.mobile`，重定向至 `https://x.ananas.chaoxing.com/apk/release/study_7.0.6_11041025.apk`；270,724,998 字节；SHA-256 `b1d19bd79d1a98c0e68da9672ec9377409ae3b4f74878f2b033d0cde04dba8d9`。
- 版本与签名：包名 `com.chaoxing.mobile`，versionName **7.0.6**，versionCode **10997**（文件名另带构建号 11041025）。签名者**北京世纪超星信息技术发展有限公司**（CN=chaoxing，序列号 1320377766，SHA-256 指纹 `1E:27:06:87:98:B6:69:78:21:AB:BE:B4:4A:17:DA:54:83:C4:FB:7F:AD:7B:9C:E7:89:04:65:ED:04:D0:CB:E0`，证书有效期 2011–2061）。签名与发布者一致，非第三方重打包。
- 加壳（关键限制）：APK 经 **Bangcle（SecNeo）加壳**。apktool 2.9.3 只解出 17 个 smali 文件（ARouter 生成类 + `com/secneo/apkwrapper/` 桩 Application）；桩 `classes.dex` 头部仅声明 17 个类、356 个字符串、215 个方法，数据区止于文件偏移 24844，其余约 119MB 为附加 blob。完整 jadx 反编译不可行（本机内存不足，且代码段未以明文形式存在）。核对以下结论均建立在**字符串表与 native 库**证据上，见 §8。
- 字符串级发现（dex blob 明文部分）：
  - App Key `cx-dev#cxstudy`：4 次。
  - `userLogin4Uname.do`：2 次；`imAccount`：2 次。
  - `att_chat_course`：1 次（文件偏移 71183714）；`atypeName`：2 次；`att_ClockIn` 存在于 `att_*` 键集合中。
  - Hyphenate（Easemob）SDK 类名：122 次；`easemob_app_key` 存在。
  - 主机名 `a1-vip6` / `easecdn` / `im-api`：在 dex 中 0 次（应由 SDK 或配置拼装，非字面量）。
  - `DES/ECB/PKCS5Padding`：在 dex 中 0 次；`DES/ECB/NoPadding` 出现 1 次，位于通用 JCE 提供者字符串中，非 App 代码。
- Native 库发现：
  - DES 密钥字节序列：在 `lib/arm64-v8a/libencrypt.so`（225,968 字节）中原样出现**恰好 1 次**（偏移 63612），在 `classes.dex` 与 `assets/RiskStub.dex` 中 0 次。
  - 同库导出 JNI `Java_com_chaoxing_libencrypt_Encrypt_desDecrypt`、`Java_com_chaoxing_libencrypt_Encrypt_native_1init`，含数据符号 `DES_MODE` / `DES_TYPE` 与字符串 `desDecryptStr`、`DES/ECB/PKCS7Padding`。
  - `libhyphenate.so`（Easemob 原生库）存在；全部 `.so` 中无 `a1-vip6` / `im-api-vip6` / `easecdn` 字面量；`cx-dev` 仅在加壳运行时库 `libdexjni.so` 中出现 1 次。
  - AndroidManifest 与 `res/values/*.xml` 中无 easemob 相关元数据与网关字符串。
- 逐项结论：DES 密钥与算法（§2.3）已确认；App Key 已确认；token 端点与消息格式与公开资料三方一致（主机名字面量缺失不影响结论）；atype 74 的定论见 §5.1（证据链含本节字符串发现）。

### 6.5 构建与测试（2026-12-08，本分支实测）

- 构建：`npm run build`（`tsc` + 拷 SDK + `embed-config.js`）**通过**。
- 全套测试：`npm test`（`node --test "tests/*.test.js"`），**189 个测试，187 通过，2 失败**。
  - 2 个失败均为**已知的 Linux DPAPI 失败**，与未改动的基线逐项一致：`tests/storage.test.js` 的 `cookie_ 键：存明文自动加密，读出仍是明文（DPAPI 往返）` 与 `tests/dingtalk-stream.test.js` 的 `钉钉 AppSecret：落盘 DPAPI 加密、留空保持、不回显`。基线对照（本分支改动 stash 后重跑）：179 个测试，177 通过，2 失败——同一 2 项。Linux 下无 DPAPI，属环境限制，与本次改动无关。
  - 本次新增：`tests/im-checkin-detect.test.js` 10 个用例，全部通过；`tests/im-token.test.js` 6 个用例（DES 向量与 token）全部通过；两者合计 16/16。
  - 注意：新鲜检出的工作区需先装移动端依赖（`mobile/` 下 `npm install`），否则 `scripts/build-web.mjs` 因缺模块失败、移动端 bundle 相关测试会连带失败。这是 2026-12-07 已知的 CI 坑（当时修法就是加移动端依赖安装步骤），与本次改动无关；本次实测已装好依赖，移动端 bundle 构建通过（2600 KiB，自检通过）。

## 7. 需要 Kai 做的事

### 7.1 真实账号验证（必须 Kai 本人做，Muse 不登录他的账号）

在 Windows 上，用真实账号跑一次：

1. 启动软件（release/v3.15.2 正式版即可），确认登录成功。
2. 看启动日志，找一行“IM 协议连接成功”。有 = IM 通道已通；没有 = 往下看第 4 步。
3. 等一节真实课堂上老师发起签到，看日志是否出现“IM 收到签到：<课程名> (aid: <数字>)”，以及签到是否被正常提交。
   - 补充（atype 74 最终确认）：如果某次课堂签到是 atype 74 类型（日志行本身不显示 atype；只要签到被正常发现与提交即算确认），请告知 Muse“74 已在真实课堂确认”，Muse 会把 §5.1 的“残留”一项划掉。若出现签到未被发现的情况，同样贴日志。
4. 如果没出现“IM 协议连接成功”：把启动日志里含 `IM` 的行（注意：**不要把完整 Cookie、口令明文、access_token 发出来**，只发含 `IM` 字样的日志行和报错信息）贴给 Muse，Muse 再定位。
5. 如果出现“IM 收到签到”但签到没提交：同样贴日志，问题可能在 `processCheckin` 而不在 IM。

### 7.2 本次工作的批准与完成情况（已闭环，不需再批）

- 2026-12-08 00:25 Kai 已批准“同意，继续做 IM 协议反编译”。本次已完成：新建工作分支 `feat/im-protocol`（基线 `release/v3.15.2`）、从 `app.chaoxing.com` 下载官方 APK 并核对版本与签名、装 Java + apktool 反编译核对、把本文档定稿放入仓库 `docs/IM-PROTOCOL.md`、运行构建与测试、补上 atype 74 处理分支与测试。
- 未做的事：未合入 main、未发版、未做 GitHub 仓库维护。分支推送后由 Kai 审阅改动与证据再定夺。

## 8. 反编译方法与局限（诚实记录）

- 工具链：Temurin JRE 17（本机原无 Java）、apktool 2.9.3、androguard 4.1.4（Python venv；系统 pip 被 PEP 668 锁定）。baksmali 独立版下载 404，用的 apktool 内置 baksmali。jadx 未装：本机内存 7.7Gi、可用仅约 267–550Mi，完整反编译 119MB dex 不可行；且加壳使代码段本就不可静态反编译，装 jadx 也无用。
- 方法：apktool 解包（资源 + 清单 + 桩 smali）；`classes.dex` 字符串表全量提取与逐项检索；native 库（`.so`）字节序列检索（DES 密钥、主机名、App Key）；`apksigner verify` + `keytool` 核对签名；`androguard` 读包名与版本。
- 局限：
  - **Bangcle（SecNeo）加壳**：原始 dex 的代码段（method_ids / code_item）未以明文形式存在于包内；字符串表虽以明文附加在 blob 中，但 `string_ids` / 方法表不在明文里，无法把字符串定位到具体方法。因此：DES 密钥的调用点未追踪到 Java 层（结论建立在“同一库 + 同一算法 + 同一密钥 + 同一端点/App Key”的组合证据上）；atype 74 未在 App 代码级直接确认（证据链见 §5.1）；Protobuf 帧格式未逐字节确认（§5.4）。
  - 未做动态分析：本机无 Android 模拟器与 Android SDK，无法跑 App 让加壳器在内存中解密 dex 后转储（frida / BlackDex 路线）；也未抓包。若将来要做代码级确认，两条路：(a) 模拟器 + 内存 dex 转储；(b) 真实课堂的 atype 74 消息（见 §7.1 第 3 步补充）。
  - ChaoxingSignFaker 的本地克隆在本次工作中途被执行风险检查拦截后即搁置未再使用；其 `parseIMSignActivityInfo` 的 atype 规则是 2026-12-08 以纯文本方式从公开仓库页面复核的（未执行克隆内容）。

## 附录

### A. 关键端点与常量（不含敏感值）

| 项 | 值 |
|---|---|
| 登录 | `POST https://passport2-api.chaoxing.com/v11/loginregister` |
| 取用户信息 / IM 口令 | `GET https://sso.chaoxing.com/apis/login/userLogin4Uname.do` |
| 环信 token | `POST https://a1-vip6.easemob.com/cx-dev/cxstudy/token` |
| 环信 API 域名 | `https://a1-vip6.easecdn.com` |
| 环信 WS 网关 | `https://im-api-vip6-v2.easecdn.com/ws` |
| App Key | `cx-dev#cxstudy` |
| DES 算法 | DES / ECB / PKCS5Padding（密钥为 8 字节常量，原文不在本文档中；已用官方 APK 验证与 App 一致） |
| token 请求 UA | `Easemob-SDK(Android) 4.9.0.1` |
| SDK | 环信 Web SDK 3.6.3（仓库内 vendor，`src/sdk/Easemob-chat-3.6.3.js`，256 KB） |
| 官方 APK 下载 | `https://app.chaoxing.com/apis/apk/apk.jspx?apkid=com.chaoxing.mobile`（2026-12-08 下载：学习通 7.0.6 / versionCode 10997，270,724,998 字节，SHA-256 `b1d19bd79d1a98c0e68da9672ec9377409ae3b4f74878f2b033d0cde04dba8d9`，签名者北京世纪超星信息技术发展有限公司） |
| token 刷新周期 | 20 分钟（只刷新缓存） |
| 平台不可用探测 | 6 小时 |
| 重连退避 | 指数退避，上限 60 秒；连续失败 >5 次后 30 分钟 |

### B. 文件索引（仓库内）

- `src/providers/im-token.ts` — DES 解密 + token 直连
- `src/listeners/im-listener.ts` — WebSocket 连接、心跳、刷新、重连 + `isImCheckinActivity`（签到判定）
- `src/core/login.ts` — 登录、取 IM 加密口令、Cookie 校验
- `src/constants.ts` — `EASEMOB`（网关/API/App Key/token 地址）、`API`（登录/用户信息）
- `src/index.ts`（约 879 行起）— `onMessage` 回调、签到判定调用、`processCheckin` 调用
- `src/types/index.ts`（`ImMessage`）— 消息结构类型
- `src/sdk/Easemob-chat-3.6.3.js` — vendor 的环信 Web SDK（Protobuf MSync）
- `src/core/checkin-engine.ts` — 签到提交（`preSign` / `stuSignajax` / 二次核对）
- `tests/im-token.test.js` — DES + token 的单元/回归测试（不依赖真实账号与网络）
- `tests/im-checkin-detect.test.js` — atype 签到判定的单元测试（本分支新增，不依赖真实账号与网络）
- `docs/ARCHITECTURE.md`（§2.3）— 仓库内已有的 IM 协议小节（已同步 74）
- `mobile/src/engine.ts` — 移动端复用同一 `ImListener`

### C. 本稿的产出位置

- 草稿：`~/workspace/im-protocol/IM-PROTOCOL-DRAFT.md`（仓库外，2026-12-08 只读盘点稿）
- 定稿：工作分支 `feat/im-protocol`（基线 `release/v3.15.2`）下的 `docs/IM-PROTOCOL.md`（本文件）
- 反编译工作文件（APK、字符串表、工具链）：`~/workspace/im-protocol/`（仓库外，不入库）
