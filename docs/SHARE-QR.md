# 分享给同学（Share QR）— 设计文档

> 分支：`feat/share-qr`（自 `feat/ui-redesign` 的 `cff5155` 切出）
> 状态：已实现桌面端完整链路；手机 App 仅做入口与说明（见 §7 限制）

## 0. 一句话

老师发起二维码签到后，教室里任何一个同学拍下码、完成一次识别，
就能生成一个 10 分钟有效的分享链接发给其他同学；同学打开链接，
用**他自己的超星账号**登录签到，全程不碰分享者的账号与会话。

## 1. 触发条件：只在 IM 检测到的二维码签到活动上出现

- 检测通道：**IM 是唯一检测通道**（Kai 最新决策；轮询已被裁撤方向，
  见 `feat/prune-features` 的并行工作）。
- 触发点：`src/index.ts` 的 `processCheckin` 里，`getDetail` 返回
  `type === 'qr'` 时，调用 `setPendingQr(aid, { courseName })`，
  把活动登记进 `src/providers/sign-state.ts` 的待处理二维码队列
  （TTL 30 分钟，落盘 `sign-state.json`）。
- 「分享给同学」按钮只在以下位置出现，且只在**存在待处理二维码活动**时出现：
  - 桌面控制台：Today 页下一节课 Hero（待处理活动的课程名与当前/下一节课
    匹配时）+ 二维码签到弹窗（`#qrModal`）内的「分享给同学」区；
  - 手机 App：Today 页「扫码签到」卡片（`hasPendingQr` 为真时）+
    扫码弹层识别成功后。
- 别处不出现：普通签到、位置签到、手势/拍照签到都没有分享入口。

## 2. 前提（必须诚实写清）：没有识别过的码分享不了

IM 检测只给 `aid` + 课程名，**`enc` 只存在于二维码图片里**。
分享之前必须有人先拍下教室里的二维码、走一次现有识别流程：

- 手机：`/upload` 页或 App 内扫码弹层 → `POST /api/qr/decode`
  （只识别不签到，返回一次性 `qrToken` + 掩码 `encPreview`）；
- 桌面：控制台二维码弹窗拖入图片 → 同样走 `decodeQr`。

分享面板里把这一步写明白，并直接给拍照/上传入口。
**不要假装 IM 检测到活动就能直接分享**——没解过码的活动，
分享面板只显示「待识别」，不给创建按钮。

## 3. 分享链接的模型：分享的是活动引用，不是账号

```
分享链接 = getMobileBaseUrl + /share/{shareToken}
```

- `shareToken`：`crypto.randomUUID()`，不记名、不含任何账号信息。
- 链接分享的是**这次活动（`aid` + `enc` 的引用）**，绝不是分享者的
  账号凭据或会话。URL 里只有 `/share/{token}`，不带 `web.token`、
  不带 `enc`、不带 `aid`。
- 存储：新开 `src/server/share-qr.ts` 的 `ShareQrStore`，照
  `PendingQrStore` 的写法——**服务端内存**、TTL **10 分钟**、
  最多 **20 个有效分享**（满了以后新建会淘汰最旧的一条，
  并在日志里说明）、过期自动清、不写磁盘、不进日志。
- 创建时把 `{ aid, enc, courseName }` **复制一份**进去；
  创建后原 `qrToken` 不受影响（分享者仍可用它给自己的账号签到）。
- 撤销：分享者可随时撤销（接口 `POST /api/share/:token/revoke` +
  控制台分享面板里的撤销入口）。过期后链接失效，
  打开显示「分享已过期，请让同学重新分享」。

### 安全模型

| 风险 | 应对 |
|---|---|
| `enc` 泄露 | `enc` 只存服务端内存；任何响应、日志、页面（连掩码）都不输出它 |
| 分享者账号被盗用 | 同学签到全程用自己的账号登录；分享者的会话/密码不进链接、不进页面 |
| 同学密码泄露 | 密码只发给提供分享的这台电脑，在内存里登录一次、用完即丢弃；不写磁盘、不记日志、不保存成账号 |
| 链接被转发扩散 | 链接 10 分钟过期；可随时撤销；链接本身只授权「用你自己的账号签这一次活动」，拿不到分享者的任何东西 |
| 撞库 / 暴力试密码 | `POST /share/:token/sign` 限流 5/分钟/IP；`GET /share/:token` 限流 30/分钟/IP；控制台侧接口另有限流（见 §5） |

## 4. 同学的使用流程

1. 浏览器打开分享链接。
2. 看到二维码签到活动信息：课程名、剩余有效期倒计时。
3. 用他自己的超星账号登录（手机号 + 密码，只用于这一次签到）。
4. 点「用我的账号签到」，看到**他自己的**签到结果（成功/失败 + 原因）。

绝不能用分享者的会话替同学签到，也绝不能把分享者的账号密码放进链接或页面。

分享页文案里必须同时写明（设计文档与页面文案一致）：

> 你的密码只发给提供分享的这台电脑，在内存里登录一次、用完即丢弃，
> 不写磁盘、不记日志、不保存成账号。
> 不信任分享者就不要用这个链接登录。

## 5. 接口契约

| 接口 | 鉴权 | 限流 | 说明 |
|---|---|---|---|
| `POST /api/share/create` | 控制台 token | 5/分钟 | 入参二选一：JSON `{ qrToken }`（复用已解码凭证）；或直接上传一张二维码图片（raw body，`Content-Type: image/*`，桌面拖拽流程用这个，服务端当场解码）。出参 `{ ok, shareToken, shareUrl, expiresAt, courseName, lanReachable }` |
| `GET /api/share` | 控制台 token | — | 列出当前有效分享：`shareToken`（完整值，供撤销用；界面只显示前 8 位）、`tokenPreview`、`courseName`、`expiresAt`、`remainingMs`。响应里绝不含 `enc` |
| `POST /api/share/:token/revoke` | 控制台 token | — | 撤销指定分享；不存在/已过期回 404 |
| `GET /api/qr/pending` | 控制台 token | — | 列出待处理二维码活动：`{ aid, courseName, createdAt }`，供分享面板与 Today Hero 匹配课程用 |
| `GET /share/:token` | 公开（路径本身鉴权） | 30/分钟/IP | 服务端直出分享页（`getSharePage`，仿 `getUploadPage` 写法）；无效/过期显示「分享已过期，请让同学重新分享」；绝不输出 `enc`（连掩码也不输出） |
| `POST /share/:token/sign` | 公开（凭路径里的 `shareToken`） | 5/分钟/IP | JSON `{ username, password }`（`requiredText` 校验长度）。服务端 `login()` → `getUserInfo()` 取姓名 → 组一次性 `AccountMetaData`（不写 config、不进 `accountManager`、不落盘）→ `CheckinEngine.qrCheckin(meta, aid, enc)` → 返回 `{ ok, success, message, accountName }`。密码只存在于这一次请求处理中，任何日志、错误信息、返回值里都不出现密码 |

依赖注入（照 `dingtalk-server` 现有的 `decodeQr` / `signQrForAccounts`
注入方式，方便测试）：

- `shareBaseUrl`：`index.ts` 传入 `getMobileBaseUrl(config)`；
- `loginForShare` / `getUserInfoForShare` / `qrCheckinForShare`：
  `index.ts` 传入真实的 `login` / `getUserInfo` / `CheckinEngine.qrCheckin`；
  未注入时接口回 503「分享签到未接入」。

## 6. 网络现实：默认只做局域网

- 控制台默认局域网 + token 保护。同一 Wi-Fi 下的同学可以直接打开分享链接。
- 同学不在同一局域网时打不开——这是取舍，不是 bug。**默认只做局域网，
  不悄悄把服务暴露到公网。**
- 如果用户配了 `config.dingtalk.publicUrl`，分享链接就用它
  （`getMobileBaseUrl` 的既有优先级）。
- 如果 `web.host` 还是 `127.0.0.1`，分享链接只能是
  `http://127.0.0.1:端口/share/…`，分享面板会明确说：
  「这个链接同学的手机打不开，先把 `web.host` 改成 `0.0.0.0`」，
  并给出 `lanReachable: false` 标志供界面判断。

## 7. 手机 App 的限制（诚实说明）

手机 App（Capacitor）是**独立运行的完整引擎**，没有 HTTP 服务端
（`mobile/README.md`：桌面服务端渲染页不进包、钉钉通道不进包；
纯 Web 壳/远程 UI 方案已被否决）。因此：

- 手机 App **不能**向同学的浏览器提供分享页：它生成不了可用的分享链接，
  本实现不在手机上伪造链接。
- 手机上的「分享给同学」按钮打开的是说明弹层：显示当前待处理活动的
  课程名与识别状态，讲清「分享链接由电脑上的控制台提供」，并给出
  桌面端的准确操作路径（控制台 → 点「有二维码待签」→「分享给同学」，
  用同一张二维码创建分享）。
- 若 Kai 以后想让手机直接分享，需要给 Capacitor App 加一个
  HTTP 服务插件（原生能力），属于另一个任务，不在本分支做。

## 8. 前端落点

- 桌面 `src/server/console-ui.ts`：
  - 二维码弹窗新增「分享给同学」区：待识别活动列表、上传图片创建分享、
    有效分享列表（复制链接 / 撤销）、局域网说明；
  - Today 页 Hero：待处理活动的课程名与当前/下一节匹配时，
    在操作区加「分享给同学」按钮，点开二维码弹窗并定位到分享区。
  - 样式复用 `voyra-ui.ts` 的 token，不另起一套。
- 手机 `mobile/src/app.ts`：Today 页「扫码签到」卡片 + 扫码弹层
  （识别成功后）加按钮，打开说明弹层（见 §7）。
- 分享页 `getSharePage`：服务端直出，沿用重设计已定的视觉语言
  （`voyra-ui.ts` token：浅色 `#F2F6F5` / `#196454`，深色 `#10171B` /
  `#84D5BE`，系统字体）。

## 9. 与并行三组工作的重叠点（只记下，不强行解决）

- `feat/ui-redesign`（第三轮前端重设计）：同改 `console-ui.ts` 的
  Today Hero 与 `mobile/src/app.ts` 的 Today 页/扫码弹层——
  Hero 按钮位置与扫码弹层结构最可能冲突，合并时以第三轮的最终形态为准，
  再把分享按钮放回去。另：第三轮已于 2026-12-07 00:15 通过验收
  （HEAD 80a0c40），其界面仍含 Kai 23:31 删功能决策要删的项
  （检测模式开关、轮询兜底文案等），合并删功能分支后需再核对。
- 顺带修了一个基底就有的 bug（不在三组工作范围内，但挡住了本分支的
  界面验证）：控制台 URL 带 `#today` 等视图 hash 时首次加载会卡死在
  「正在读取今日课表…」——`console-ui.ts` 里 hash 处理那行在 IIFE
  求值中途直接 `show()`，而 `historyCache` 的 `var` 初始化在后面，
  `show('today') → loadToday → getHistoryData` 读到未初始化的
  `historyCache` 抛错，整个 IIFE 中断，`poll()`/`loadLogs()` 都不跑。
  修法：删掉那行多余的早期 `show()`（`activeView` 已由 hash 算出，
  底部 `show(activeView)` 会在初始化完成后渲染对应视图），一行改动，
  见 `console-ui.ts` 约 1845 行的注释。无 hash 时本来就是好的，
  所以真实使用中不常触发；但导航后刷新（`#today` 已写进地址栏）
  也会触发，修掉是应该的。合并第三轮时注意这行是否还在。
- `feat/app-updates`（三端更新）：若改动 `dingtalk-server.ts` 的启动接线
  或 `index.ts` 的 `DingTalkServer` 构造参数，需同步 `shareBaseUrl` 等
  新增注入项。
- `feat/prune-features`（删 11 项功能）：删除通知渠道与检测模式开关时，
  注意本分支新增的 `GET /api/qr/pending` 依赖 `sign-state.ts` 的
  待处理队列——该队列是 IM 检测的产物，不在删除清单内，但合并时需确认
  `setPendingQr` 调用点未被误删。

## 10. 测试与验证

- 新增 `tests/share-qr.test.js`，覆盖：`ShareQrStore` 的 TTL/撤销/上限；
  分享创建与解析；响应与日志里不含完整 `enc`；同学签到用注入的假
  `login`/`qrCheckin` 走通；过期与撤销后拒绝；限流。
- 验收：`npm run build`、`npm run typecheck`、`npm test`、
  `npm run security:check:all` 全部通过（已知 2 个 Linux DPAPI 失败是旧问题）。
- 完整流程模拟验证（无真机、无真实账号，明确标注「模拟」）：
  本地起服务，用注入的假依赖走通
  「检测到二维码活动 → 分享者识别 → 创建分享 → 同学打开链接登录签到 →
  看到结果 → 分享撤销/过期」，并截图。2026-12-06 模拟 8 步全部通过；
  模拟中还暴露并修掉了基底的 `#today` hash 首屏卡死 bug（见 §9）。
- 截图（`~/workspace/ui-redesign-shots/share-qr/`，不进仓库）：
  `desktop-today-hero-share.png`（周一 Hero，高等数学（上），
  「分享给同学」按钮）、`desktop-share-panel.png`（二维码弹窗分享区，
  含有效分享行 + 局域网提示）、`mobile-share-page.png`（390px 分享页，
  课程名 + 倒计时 + 登录表单 + 不信任提醒）、
  `mobile-console-share-panel.png`（390px 控制台分享区）、
  `mobile-app-today-demo.png`（手机 App 演示模式 Today 页——演示数据无
  待处理二维码，故无分享按钮，属预期状态；手机端分享按钮/弹层只做了
  代码检查 + 构建产物包含验证，未在真机上点到）。
- 真机验证：无（待 Kai 在真实课堂上验证）。
