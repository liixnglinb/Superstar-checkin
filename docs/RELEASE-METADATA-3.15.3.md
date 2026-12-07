# 发布元数据核对清单 · v3.15.3

> 用途：发 v3.15.3 正式版之前，逐项打勾的唯一核对表。同一组元数据（版本号、文件名、渠道、签名、构建提交、哈希）必须在 tag、Windows 程序版本、移动端界面版本、Android versionCode、iOS 构建号五处对上。
> 基线：上一正式版 v3.15.2（构建提交 `eb3d327`，分支 `release/v3.15.2`）。本版从 `release/v3.15.2` 的 `eb3d327` 派生，绝不从 main 构建。
> 配套文档：移动端更新入口审计见 `docs/MOBILE-UPDATE-ENTRY-AUDIT-3.15.3.md`；正式签名迁移验证计划见 `docs/SIGNING-MIGRATION-PLAN-3.15.3.md`（只写计划，不执行）。

## 0. 本版元数据总表（发版时先填好这张表，再逐项核对）

| 元数据 | v3.15.3 应填的值 | 来源 / 唯一来源文件 |
|---|---|---|
| Tag | `v3.15.3` | 打 tag 时定；`build-release.yml` 只接受 `v[0-9]+.[0-9]+.[0-9]+` |
| Windows 程序版本 | `3.15.3` | 根 `package.json` 的 `version`（`build-release.yml` 校验 tag 版本与它一致） |
| 移动端界面版本 | `3.15.3` | `mobile/src/version.ts` 的 `APP_VERSION`（唯一来源；`app.ts` 展示、`build-web.mjs` 写 `build-meta.json`、Android versionName、iOS `CFBundleShortVersionString` 都读它） |
| Android versionCode | `7` | `mobile/version.json`（每次发版 +1，只能涨不能降；v3.15.2 是 6） |
| iOS 构建号 | `7` | `mobile/version.json` 的 versionCode（`build-ios.yml` 用 PlistBuddy 写进 `CFBundleVersion`；v3.15.2 是 6） |
| 构建提交 | （填发版构建的 release 分支 HEAD SHA） | 必须是 release 分支的提交，绝不是 main 的 HEAD；记录完整 SHA，不只写分支名 |
| 渠道 | 稳定版（正式版） | Kai 2026-12-07 新规矩：不再发 beta / 预发布，每次直接发正式版 |

v3.15.2 参考值（核对时对照格式，不照抄数字）：tag `v3.15.2`；Windows `SuperstarCheckin-Setup-3.15.2.exe` 111,403,302 B，SHA-256 `e0b9800c…`；APK versionCode 6 / versionName `3.15.2`，SHA-256 `0272f03c…`；IPA CFBundleVersion 6 / CFBundleShortVersionString `3.15.2`，SHA-256 `87a1db77…`；`latest.yml` version `3.15.2`；APK 内 `build-meta.json` 的 `appJsHash` 为 `448f9b1b`。

## 1. 三端资产核对表（每行都要填实测值，不许写「同上」）

| 平台 | 文件名 | 版本 | 渠道 | 签名状态 | 构建提交 | 大小 | SHA-256 |
|---|---|---|---|---|---|---|---|
| Windows x64 | `SuperstarCheckin-Setup-3.15.3.exe` | 3.15.3 | 稳定 | （填：electron-builder 是否配代码签名证书——本次审计未确认，发版时核对 `package.json` 的 `build` 配置并如实写） | （填 HEAD SHA） | （填字节数） | （填完整 SHA-256） |
| Windows x64 | `SuperstarCheckin-Setup.exe`（固定名副本） | 3.15.3 | 稳定 | 同上 | 同上 | 必须与带版本号文件**字节完全一致** | 必须与带版本号文件**完全一致** |
| Windows x64 | `latest.yml` | `version: 3.15.3` | 稳定 | —（清单文件） | 同上 | — | 清单内 `sha512` 必须与 exe 的 SHA-512 一致（`scripts/verify-release.js` 会校验：`latest.yml` 版本、安装包路径、SHA-512 三项） |
| Windows x64 | `SuperstarCheckin-Setup-3.15.3.exe.blockmap` | 3.15.3 | 稳定 | — | 同上 | — | 差分更新用；缺失则退化为整包下载（`build-release.yml` 会报错拦截） |
| Android | `SuperstarCheckin-3.15.3-stable-android.apk` | versionName 3.15.3 / versionCode 7 | 稳定 | **测试包 · debug 签名**（仓库提交的固定 `mobile/debug.keystore`，`androiddebugkey`；v3.15.1 起固定，装了 3.15.2 的手机可直接覆盖安装） | （填 HEAD SHA） | （填字节数） | （填完整 SHA-256） |
| iOS | `SuperstarCheckin-3.15.3-stable-ios.ipa` | CFBundleShortVersionString 3.15.3 / CFBundleVersion 7 | 稳定 | **未签名**（Debug 配置 + `CODE_SIGNING_ALLOWED=NO`；需用户 AltStore / Sideloadly 自签，免费 Apple ID 证书 7 天过期） | （填 HEAD SHA） | （填字节数） | （填完整 SHA-256） |

核对方法（每项都有现成工具，不许只看文件名）：
- Windows：`scripts/verify-release.js dist-electron 3.15.3`（`build-release.yml` 的「校验更新资产一致性」步骤已跑；人工复核输出）。
- Android：`aapt2 dump badging` 看 `package: name='com.liixnglinb.chaoxingcheckin' versionCode='7' versionName='3.15.3'`（`build-android.yml` 内有同款断言）；`apksigner verify --print-certs` 的证书 SHA-256 必须等于 `mobile/debug.keystore` 的指纹；解包读 `build-meta.json`，`version` 必须是 `3.15.3`（`publish-mobile-stable-*.yml` 的核对步骤有同款做法）。
- iOS：解包读 `Payload/App.app/Info.plist`，`CFBundleShortVersionString` 必须是 `3.15.3`，`CFBundleVersion` 必须是 `7`，`CFBundleIdentifier` 必须是 `com.liixnglinb.chaoxingcheckin`。
- 移动端界面版本：装机后「我的」页版本水印显示的版本 + 构建时间 + `app.js` 哈希，必须与 APK/IPA 内 `build-meta.json` 一致（水印逻辑见 `mobile/src/app.ts` 的 `loadBuildMeta()` / `fmtBuildMeta()`）。

## 2. 下载链接规则

### 2.1 固定下载入口只引用固定文件名

- 全仓库只有 Windows 有固定名文件：`SuperstarCheckin-Setup.exe`。
- 固定下载入口（README 三端下载表、下载页 `https://lxlrwxs.top/checkin/`、Release 摘要）只允许引用：
  - `https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-Setup.exe`
  - 国内镜像同款：`https://gh-proxy.com/https://github.com/liixnglinb/Superstar-checkin/releases/latest/download/SuperstarCheckin-Setup.exe`
- 移动端 APK / IPA **没有固定名文件**，文件名含版本号（`SuperstarCheckin-3.15.3-stable-android.apk`）。因此：
  - 固定入口不许写死移动端文件名；要么链接到 tag 发布页（见 §2.2），要么每次发版同步改链接里的版本号；
  - v3.15.2 的教训：`origin/main` 的 README 三端下载表把移动端链接写成 `releases/latest/download/SuperstarCheckin-3.15.2-stable-android.apk`（带版本号），发 3.15.3 时不断更就会 404——发版核对必须包含「README 移动端链接版本号已同步」这一项。

### 2.2 带版本号的下载链接指向对应 tag

- 带版本号的直链一律用 tag 形式，不用 `latest`：
  - `https://github.com/liixnglinb/Superstar-checkin/releases/tag/v3.15.3`
  - 该 tag 页上的资产即 §1 的 6 个文件（Windows 4 件 + APK + IPA）。
- `releases/latest/download/<带版本号文件名>` 只作过渡引用，正式文档（README、发布正文）优先写 tag 页链接。

### 2.3 链接核对（发版后逐条点开）

- [ ] `releases/latest/download/SuperstarCheckin-Setup.exe` 能下载，文件大小与 SHA-256 与 §1 一致。
- [ ] tag 页 `v3.15.3` 存在，`isPrerelease=false`、`isDraft=false`（正式版；`publish-mobile-stable-*.yml` 会校验 prerelease 状态）。
- [ ] tag 页 6 个资产齐全，无多余旧资产（尤其不许残留上个版本的同名文件）。
- [ ] README 三端下载表三行链接逐条点开：Windows 固定链接、Android、iOS 均 200 且是 3.15.3 的包。
- [ ] `latest.yml` 从 `releases/latest/download/latest.yml` 能取到，`version` 为 `3.15.3`。

## 3. 发布正文要求（`docs/release-notes-3.15.3.md`，再同步到 Release 正文）

正文必须写出以下五部分，缺一不可（参照 `docs/release-notes-3.15.2.md` 的结构）：

1. **各端改动**：分 Windows / Android / iOS 三段写，每段只写该端实际进的改动；移动端界面改动以整合后的实际内容为准，不许把其他 lane 未落地的改动写进去。
2. **安装条件**（三端分开写，不许合并成一句）：
   - Windows：下载 `SuperstarCheckin-Setup-3.15.3.exe` 安装；软件内自动更新走 `latest.yml`（差分下载）。
   - Android：**测试包（debug 签名），可直接安装**；装了 3.15.2 的手机可直接覆盖安装（签名相同）；手机里如果还是 beta.1 旧包（签名不同），请先卸载再装。
   - iOS：**未签名 IPA**，需用 AltStore / Sideloadly 自签安装；免费 Apple ID 证书 7 天过期，到期重签一次。
3. **已验证项目**：逐条列实测通过的项（构建成功、版本号断言、签名指纹、覆盖安装、界面截图等），每条写清验证方式（CI / 真机 / 模拟器 / Web 预览），不许把「CI 通过」写成「真机验证通过」。
4. **待验证项目**：如实列未验证的项（模板句式：「真机未验证：……，仍待 Kai 在真机上确认」）；移动端更新检查目前只读 `/releases/latest` 的 tag、不校验资产 SHA-256 的现状也要写（见更新入口审计 §4 B2）。
5. **版本号与资产清单**：贴 §1 的文件名 + 版本 + SHA-256（至少贴 APK / IPA / exe 三个 SHA-256 前 8 位以上，建议贴完整值）。

## 4. 发版前必须同步改的硬编码版本号（3.15.3 专属，最容易漏）

> 这些文件里写死了 `3.15.2`，不是读 `APP_VERSION` / `package.json` 的。发 3.15.3 时逐文件改，改完 grep `3.15.2` 确认无残留（README 的更新日志段除外，那里保留历史版本号）。

| 文件 | 硬编码位置 | 改成 |
|---|---|---|
| `mobile/src/version.ts` | `APP_VERSION = '3.15.2'` | `'3.15.3'` |
| `mobile/version.json` | `versionCode: 6` | `7` |
| 根 `package.json` | `"version": "3.15.2"` | `"3.15.3"` |
| `.github/workflows/build-android.yml` | 产物文件名 `SuperstarCheckin-3.15.2-stable-android.apk`；aapt2 断言 `versionName='3.15.2'`；artifact 名 `SuperstarCheckin-3.15.2-stable-android` | 全部改 `3.15.3`（另：该文件的 push 触发分支列表含 `release/v3.15.2`，需加 `release/v3.15.3`） |
| `.github/workflows/build-ios.yml` | IPA 文件名 `SuperstarCheckin-3.15.2-stable-ios.ipa`；artifact 名 `SuperstarCheckin-3.15.2-stable-ios` | 全部改 `3.15.3`（另：push 触发分支列表需加 `release/v3.15.3`） |
| `.github/workflows/publish-mobile-stable-3.15.2.yml` | 整个文件以 `3.15.2` 命名与写死（工作流名、触发分支、gh 命令里的 `v3.15.2`、artifact 名、版本断言 `3.15.2` / build `6`） | 新建 `publish-mobile-stable-3.15.3.yml`（或改造成本版通用）；旧文件随旧分支保留，不删 |
| `docs/release-notes-3.15.2.md` | — | 不改；新建 `docs/release-notes-3.15.3.md` |
| `README.md` | 三端下载表与更新日志 | 下载表三行改 3.15.3（见 §2）；更新日志加 `### v3.15.3` 一节（注意 §5 的 README 落后问题，先合 main 的改动再改版本号） |
| `CHANGELOG.md` | 顶部 3.15.2 条目 | 顶部加 3.15.3 条目 |

发版后复核命令（在 release 分支上跑）：
```bash
grep -rn "3\.15\.2" mobile/src/version.ts mobile/version.json package.json \
  .github/workflows/build-android.yml .github/workflows/build-ios.yml \
  .github/workflows/publish-mobile-stable-3.15.3.yml
# 期望：无输出（README / CHANGELOG / 旧 release-notes 里的历史版本号除外）
```

## 5. 已知缺口：README 落后（整合员处理，本 lane 只记录）

- 标签树（`eb3d327`）的 README 完全不提 `3.15.2`（grep 计数 0），三端下载表仍写 v3.15.0。
- `origin/main` 的 README 有 5 处 `3.15.2`（第 24、25、26、412、414 行，含三端下载表与更新日志）。
- `eb3d327..origin/main` 共 5 个提交，其中 3 个改 README.md（`0068e4f`、`04a4eae`、`f90c5b7`），另有 `dfc75ad` 与合并提交 `8c05636`。
- 处理：发 3.15.3 之前，整合员先把 main 的 README 改动合进来，再按 §4 改版本号；不要在落后的 README 上直接改版本号（会丢 main 的三端下载表结构）。

## 6. 发版检查单（执行顺序）

### 发版前
- [ ] §0 总表已填：tag、五个版本号、构建提交 SHA、渠道。
- [ ] §4 硬编码版本号已全部改完并 grep 复核。
- [ ] 三端构建成功：Windows（`build-release.yml`）、Android、iOS 的 CI 均为成功，且构建提交是 §0 填的 SHA。
- [ ] §1 六个资产逐项核对：文件名、版本、签名、大小、SHA-256（方法见 §1 末尾）。
- [ ] `verify-release.js` 通过；`latest.yml` 版本与 SHA-512 与 exe 一致。
- [ ] README 已合入 main 的改动（§5），三端下载表版本号已同步到 3.15.3。
- [ ] `docs/release-notes-3.15.3.md` 已按 §3 五部分写好；Release 正文与它一致。
- [ ] 移动端更新入口 patch（见更新入口审计 §3）已落地并验收；界面上无内部分支名、无占位可点击按钮。

### 发版后
- [ ] §2.3 五条链接逐条点开验证。
- [ ] tag 页资产数 = 6，无多余、无缺失；`isPrerelease=false`。
- [ ] 在一台装有 3.15.2 的 Android 手机上覆盖安装 3.15.3 的 APK，成功进入且版本号显示 3.15.3（或明确记录「未做真机覆盖安装测试」进待验证项目）。
- [ ] 把 §0、§1 的实测值（大小、SHA-256、构建提交）回填进本文档，提交到 release 分支留档。
