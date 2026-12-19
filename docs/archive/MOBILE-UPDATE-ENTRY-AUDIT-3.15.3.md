# 移动端更新入口审计 · v3.15.3（分支 feat/ux-v3153）

> 审计基线：分支 `feat/ux-v3153`，提交 `eb3d327`（release/v3.15.2 的构建提交）。
> 审计时间：2026-12-07。只审计、不改代码；落地改动以本文 §3 的 patch 规格为准，由整合员统一应用。
> 范围：移动端「我的」页「关于与更新」组（`mobile/src/app.ts` 的 `renderMine()` 与绑定逻辑）及相关构建脚本、CI 工作流。
> 不在范围：桌面端更新（electron-updater / `latest.yml`，见发布元数据核对清单）、`feat/app-updates` 分支的真实更新检查实现（未合入，仅作对照）。

## 1. 审计结论（一句话）

「关于与更新」组里只有「检查更新」这一行是占位：它长得像可点、可进下一页的功能行（`<button>` + 右箭头 + 按压态），点下去却只弹一条提到内部分支名的 Toast；Android 调试包没有标「测试包」，iOS 未签名包没有任何安装条件说明。其他两行（版本 + 复制、开源地址）是真实可用的，不动。

## 2. 逐处审计

### 2.1 「检查更新」行是占位按钮（P1，必须改）

- 现状：`mobile/src/app.ts:789`，`<button class="grow" id="btn-check-update">`，带右箭头 `chev`（`${ICON_CHEV_16}`）。
- 可点击样式三重叠加：
  1. 元素本身是 `<button>`（全局 `button { cursor: pointer }`，`mobile/src/styles.css:174`）；
  2. `button.grow:active { background: var(--bg-surface-hover); }`（`styles.css:208`），按下有按压态；
  3. 行尾右箭头是全 App 通用的「可进入下一页」视觉信号（同页「添加账号」「开源地址」都用它表示真的能点开）。
- 实际行为：`app.ts:1461–1467` 的 handler 只弹 Toast，不检查、不跳转、不打开下载页。
- 处理：改成不可点击的静态信息行（见 patch P-C、P-D）。标题改为「获取更新」，内容只写当前版本、渠道和实际可用的更新方式（到 GitHub Releases 手动下载）。

### 2.2 内部分支名暴露给用户（P1，必须改）

- 现状：Toast 文案（`app.ts:1465`）写着「检查更新未包含在本版本中（在 feat/app-updates 分支）」——用户看到的是内部开发分支名，既看不懂，也泄露了未合入分支的存在。
- 同一分支名还出现在两处代码注释：`app.ts:713`（renderMine 上方）和 `app.ts:1461`（handler 上方）。注释不显示给用户，但同样要清掉，避免以后被复制进用户可见文案。
- 处理：三处全部改写，用户可见文案里不出现任何分支名（见 patch P-A、P-C、P-D）。

### 2.3 渠道只分「测试版 / 稳定版」，分不清调试包与正式包（P2，必须改）

- 现状：`app.ts:722`，`updateChannel = APP_VERSION.includes('-') ? '测试版' : '稳定版'`。`3.15.2` 不含 `-`，一律显示「稳定版」。
- 问题：Android 正式版挂的其实是 **debug 构建**（`assembleDebug` + 固定 debug keystore，见 `build-android.yml`），iOS 是 **Debug 配置未签名构建**（`CODE_SIGNING_ALLOWED=NO`，见 `build-ios.yml`）。按版本号推导渠道，永远看不出「这是测试包 / 未签名包」。
- 处理：渠道行保留「稳定版 / 测试版」判断，另加一行按平台写的安装条件（见 patch P-B、P-C）。平台判定用 `Capacitor.getPlatform()`——本分支 `mobile/src/` 里目前没有任何 `getPlatform` 调用，`@capacitor/core` 已是依赖（`mobile/package.json`：`^7.6.11`），只需加 import。

### 2.4 Android 调试构建未标「测试包」（P2，必须改）

- 现状：界面上没有任何地方说明 APK 是 debug 签名测试包。唯一相关的真实信息在构建侧：`build-android.yml`（固定 `mobile/debug.keystore`，标准 Android debug 凭证 `androiddebugkey`，v3.15.1 起固定签名）、`mobile/scripts/set-android-version.mjs`（注释写明「仅测试包用」）。
- 风险：用户把 debug 包当成正式签名包；换签名后覆盖安装会静默失败（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`），用户不知道原因。
- 处理：Android 下「获取更新」行副文案写明「测试包 · debug 签名，可直接安装；覆盖安装需同一签名」（见 patch P-C）。

### 2.5 iOS 未签名构建未标安装条件（P2，必须改）

- 现状：界面上没有任何地方说明 IPA 未签名、要自签、证书 7 天过期。真实信息只在构建侧与发布页：`build-ios.yml`（Debug 配置 + `CODE_SIGNING_ALLOWED=NO`）、`docs/release-notes-3.15.2.md`、README 三端下载表。
- 风险：用户下载 IPA 后双击安装失败，或 7 天后 App 打不开却不知道要重签。
- 处理：iOS 下副文案写明「未签名 IPA：需用 AltStore / Sideloadly 自签安装，免费 Apple ID 证书 7 天过期，到期重签」（见 patch P-C）。

### 2.6 「上次检查：未检查过」是无意义的状态（P2，必须改）

- 现状：`app.ts:789` 第三行副文案「上次检查：未检查过 · 检查更新功能未包含在本版本中」。
- 问题：没有检查功能，就没有「上次检查」这个概念；前半句诚实，后半句是写给开发者的说明，不是对用户的指引。
- 处理：整行副文案换成按平台的安装条件（见 patch P-C），不保留「上次检查」。

### 2.7 不用改的地方（已核对）

| 行 | 现状 | 结论 |
|---|---|---|
| 版本行（`app.ts:786`） | 显示 `build-meta.json` 的版本 + 构建时间 + `app.js` 哈希，读不到时回退到 `APP_VERSION`；「复制」按钮复制同一份水印（`app.ts:1468–1485`，`fmtBuildMeta()`，`app.ts:348–356`） | 真实可用，不动 |
| 开源地址行（`app.ts:790`） | `<button class="grow" id="btn-open-repo">`，点开 `github.com/liixnglinb/Superstar-checkin`（`app.ts:1486–1492`） | 真实可用，不动 |
| 「提醒与外观」组（`app.ts:748–765`） | 只显示配置值、不造假开关（提醒开关、响铃未接线，见 §4 后端缺口） | 显示逻辑诚实，不动；缺口记清单，不在本 lane 改 |
| 页脚（`app.ts:811`） | `学习通自动签到 ${APP_VERSION} · 纯开源…` | 不动 |

### 2.8 对照：`feat/app-updates` 分支已有的真实实现（未合入，仅供整合员参考）

- 该分支（本地存在，未合入本分支）有 `mobile/src/update-check.ts`：渠道按 `APP_VERSION` 推导、稳定版查 `/releases/latest`、测试版查 prerelease 列表、按平台匹配资产、缺资产报 `not-published`、用 `Capacitor.getPlatform()` 判平台、iOS 注明未上架 App Store 与自签方式；About 页接线显示 checking / latest / newer / not-published / error 五态。
- 本 patch 规格是**合入前的过渡态**：先把占位行改成诚实的静态说明；`feat/app-updates` 合入时，用它的真实检查流程替换本 patch 的静态行（标题、文案、状态机都要以那分支为准，不要两套文案并存）。
- 该分支的已知缺口（`docs/UPDATE-CONTRACT.md` 待办 T2）：移动端检查只读 `tag_name`，不校验资产 SHA-256；GitHub API 资产对象自带 `digest`（SHA-256）字段，现成但未用。见 §4。

## 3. Patch 规格（由整合员应用；本 lane 不直接改 `app.ts`）

> 约定：行号以 `eb3d327` 的 `mobile/src/app.ts` 为准；旧文本必须逐字匹配锚点行，改完跑 `npm run typecheck`（mobile）与相关测试。
> `styles.css` 不需要改：`div.grow` 本来就没有 `:active` 按压态（按压态只在 `button.grow:active`，`styles.css:208`），把 `<button>` 换成 `<div>` 即自动去掉可点击样式；`button { cursor: pointer }`（`styles.css:174`）也不再命中。

### P-A：清掉 renderMine 上方的内部分支名注释

- 文件：`mobile/src/app.ts`，锚点：第 713 行。
- 旧文本：
  ```ts
  // 检查更新功能在 feat/app-updates 分支，未合入本分支——本页只显示真实状态（版本/渠道/未检查过）。
  ```
- 新文本：
  ```ts
  // 本分支不含应用内检查更新——本页只显示真实状态（版本/渠道/安装方式），新版本请用户到 GitHub Releases 手动下载。
  ```

### P-B：加平台判定（供安装条件文案用）

- 文件：`mobile/src/app.ts`，锚点：第 32 行附近的 import 区。
- 旧文本：
  ```ts
  import { APP_VERSION } from './version'
  ```
- 新文本：
  ```ts
  import { APP_VERSION } from './version'
  import { Capacitor } from '@capacitor/core'
  ```
- 锚点：第 722 行附近（`renderMine()` 内 `updateChannel` 定义处）。
- 旧文本：
  ```ts
    const updateChannel = (APP_VERSION || '').includes('-') ? '测试版' : '稳定版'
  ```
- 新文本：
  ```ts
    const updateChannel = (APP_VERSION || '').includes('-') ? '测试版' : '稳定版'
    // 平台决定安装条件文案：同一份 www 同时进 APK 与 IPA，构建期无法区分，只能运行时判定。
    // getPlatform() 在真机返回 'android' / 'ios'，浏览器预览返回 'web'。
    const platform = Capacitor.getPlatform()
    const installNote =
      platform === 'android'
        ? '测试包 · debug 签名，可直接安装；覆盖安装需同一签名'
        : platform === 'ios'
          ? '未签名 IPA：需用 AltStore / Sideloadly 自签安装，免费 Apple ID 证书 7 天过期，到期重签'
          : '浏览器预览：请到 GitHub Releases 下载对应安装包'
  ```
- 依据：`@capacitor/core` 已在 `mobile/package.json` 依赖中（`^7.6.11`）；本分支 `mobile/src/` 目前无任何 `getPlatform` 调用，需新增。

### P-C：把「检查更新」占位按钮改成静态信息行

- 文件：`mobile/src/app.ts`，锚点：第 789 行。
- 旧文本：
  ```tsx
      <button class="grow" id="btn-check-update"><div class="grow-main"><div class="grow-t">检查更新</div><div class="grow-s">当前 ${esc(APP_VERSION)} · ${updateChannel}</div><div class="grow-s">上次检查：未检查过 · 检查更新功能未包含在本版本中</div></div><span class="chev">${ICON_CHEV_16}</span></button>
  ```
- 新文本：
  ```tsx
      <div class="grow"><div class="grow-main"><div class="grow-t">获取更新</div><div class="grow-s">当前 ${esc(APP_VERSION)} · ${updateChannel}</div><div class="grow-s">新版本请到 GitHub Releases 下载 · ${esc(installNote)}</div></div></div>
  ```
- 改动点（逐项核对）：
  1. `<button class="grow" id="btn-check-update">` → `<div class="grow">`（去掉可点击元素与 id；`div.grow` 无按压态、无指针手势）；
  2. 删行尾 `<span class="chev">${ICON_CHEV_16}</span>`（右箭头是「可进入下一页」的信号，静态行不用）；
  3. 标题「检查更新」→「获取更新」（没有检查功能，不用这个标题）；
  4. 删「上次检查：未检查过 · 检查更新功能未包含在本版本中」，换成「新版本请到 GitHub Releases 下载 · + 按平台的安装条件」（`installNote`，见 P-B）。

### P-D：删掉占位按钮的点击 handler 与分支名 Toast

- 文件：`mobile/src/app.ts`，锚点：第 1461–1467 行。
- 旧文本：
  ```ts
    // 我的：关于与更新（检查更新行：本分支未包含该功能，只显示真实状态）
    const checkUpd = $('#btn-check-update')
    if (checkUpd) {
      checkUpd.addEventListener('click', () => {
        toast(`检查更新未包含在本版本中（在 feat/app-updates 分支）；当前版本 ${APP_VERSION}`)
      })
    }
  ```
- 新文本：（整段删除，不留空 handler；`toast` 本身仍被其他地方使用，不用动。）
- 注意：删 handler 的同时，P-C 已删掉 `id="btn-check-update"`，两处必须一起落地，否则残留无主 id 或无主 handler。

### 落地后验收（整合员执行）

1. `mobile` 下 `npm run typecheck` 通过；`node --test` 相关移动端测试通过（本 patch 只改渲染与文案，不改引擎；`tests/mobile-*.test.js` 应无回归）。
2. 真机 / 模拟器核对「我的」页「关于与更新」组：
   - Android：行是静态的（点按无反应、无按压态、无右箭头），副文案含「测试包 · debug 签名」；
   - iOS：同上，副文案含「未签名 IPA」「AltStore / Sideloadly」「7 天过期」；
   - 浏览器预览：副文案为浏览器预览提示；
   - 全局搜 `feat/app-updates` 在 `mobile/src/` 无残留（注释 + 用户可见文案）。
3. 截图：Android / iOS 各一张「我的」页「关于与更新」组（390px 浅色 + 深色各一，如沿用重设计截图规范）。

## 4. 后端缺口清单（本 lane 只记录，不改后端）

| # | 缺口 | 证据 | 影响 | 归属 |
|---|---|---|---|---|
| B1 | 移动端应用内检查更新未合入 | 本分支无 `update-check` 逻辑；真实实现在 `feat/app-updates`（`mobile/src/update-check.ts` + About 页接线 + `tests/mobile-update.test.js` 13 个测试），未合入 | 更新入口本版只能是静态说明；合入后替换 P-C 的静态行 | 整合员 / app-updates 分支负责人 |
| B2 | 移动端更新检查不校验资产 SHA-256 | `docs/UPDATE-CONTRACT.md`（`feat/app-updates` 分支）待办 T2：只读 `tag_name`，不读资产、不校验；GitHub API 资产 `digest` 字段现成但未用 | 用户手动下载的 APK/IPA 无应用内校验手段；发布流程也不在正文写校验值 | 更新检查合入时一起做 |
| B3 | 提醒通知开关、签到响铃移动端未接线 | `app.ts:711–712` 注释、`:762` 说明：只显示配置值（`notify.desktop`、`notify.ringOnNewSignin`）；响铃只在桌面端生效，移动端按系统通知权限实际发送 | 「提醒与外观」组只能显示、不能真正开关；新版课表与提醒功能需要后端接口（本地通知定时触发 + 配置同步） | 后端 lane |
| B4 | 定位绕检后端未删 | 界面已移除相关设置与说明（`app.ts:711` 注释「后端不动」），后端漂移半径 / GPS 漂移 / 位置签到报送逻辑仍在 | 界面与后端不一致；留着是死代码与误触发风险 | 另开任务删后端（记忆中已有此待办） |
| B5 | 无自托管更新清单 | 移动端更新检查直接读 GitHub Releases API（`/releases/latest` / prerelease 列表），无自家 manifest；桌面端有 `latest.yml`（electron-updater）但移动端不共用 | GitHub API 限流（403）时移动端检查直接失败；无统一的版本-资产-哈希清单可供三端共用 | 更新检查合入时评估（是否复用 `latest.yml` 思路出移动端清单） |
| B6 | 版本号多处硬编码，靠人工同步 | `build-android.yml` 硬编码 `3.15.2`（产物文件名、aapt2 的 `versionName='3.15.2'` 断言、artifact 名）；`build-ios.yml` 硬编码 `3.15.2`（IPA 文件名、artifact 名）；`publish-mobile-stable-3.15.2.yml` 全文件以 `3.15.2` 命名 | 每次发版漏改一处就会发错版本包或校验失败；见发布元数据核对清单 §4 | 发布流程 lane（3.15.3 需逐项改） |

## 5. 已知缺口记录（README 落后，整合员处理）

- 标签树（`eb3d327`，即 v3.15.2 的构建提交）的 README 完全不提 `3.15.2`（grep 计数 0），其三端下载表仍写 v3.15.0。
- `origin/main` 的 README 有 5 处 `3.15.2`（第 24、25、26、412、414 行，含三端下载表与更新日志）。
- `eb3d327..origin/main` 共 5 个提交，其中 3 个改 README.md：`0068e4f`（美化 + v3.15.0 三端介绍）、`04a4eae`（下载表到 v3.15.1）、`f90c5b7`（下载表与更新日志到 v3.15.2），另有 `dfc75ad` 与合并提交 `8c05636`。
- 结论：从 `eb3d327` 切分支意味着 README 比 main 落后上述改动；后续需把 main 的 README 改动合进来，由整合员做，本 lane 只记录。
