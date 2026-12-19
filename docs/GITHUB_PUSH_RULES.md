# 上传 GitHub 规则（推送失败过很多次，按这个来）

## 1. 推送前必做：清掉本机代理环境变量

本机 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` 指向 `127.0.0.1:7897`。
代理软件没开时，`git push` / `gh` 会报：

```
Failed to connect to github.com port 443 via 127.0.0.1
```

**每次推送前先清空再推**（PowerShell，只对当前窗口生效）：

```powershell
$env:HTTP_PROXY=$null; $env:HTTPS_PROXY=$null; $env:ALL_PROXY=$null; $env:NO_PROXY=$null
git push
```

## 2. 凭据

- 推送**工作流文件**（`.github/workflows/*`）需要带 `workflow` scope 的凭据，否则会被拒。
- 仓库有 pre-commit 敏感信息检查（`scripts/check-secrets.js`）：命中就提交失败。
  任何凭据一律从 `config.yaml` 或环境变量读，**绝不硬编码**；需要提交的验证脚本用占位符。

## 3. ⚠️ `data/` 目录会被 git 忽略

根目录 `.gitignore` 有一条 `data/`（原本是忽略运行期数据目录），它**按目录名匹配任意层级**，
所以 `android-native/app/src/**/data/`（`data/net`、`data/session`、`data/store`）也被忽略了：

- `git status` 看不到这些文件；
- `git add -A` 不会带上它们，CI 也就拿不到。

二选一：

```powershell
# 方案 A：临时强制添加（不改配置）
git add -f android-native/app/src/main/java/com/liixnglinb/chaoxingcheckin/data
git add -f android-native/app/src/test/java/com/liixnglinb/chaoxingcheckin/data

# 方案 B：在 .gitignore 的 data/ 后面加一行，只放行原生源码里的 data 包
!android-native/app/src/**/data/
```

## 4. 不要提交的东西

- `android-native/` 下的构建产物（已加 `android-native/.gitignore`：`build/`、`.gradle/`、`local.properties`、`*.apk`）。
- 根目录这些未跟踪目录：`.trae/`、`.qoder-credits/`、`.trae-html-share-packages/`、`dist-electron-*`、`docs/ui-refactor-brief-deepdesk.md`。
- 任何账号、密码、Cookie、token、enc、密钥。

## 5. 提交规范

- conventional commits：`feat(android-native): …` / `fix(android-native): …` / `chore(ci): …` / `docs: …`。
- **不要 `--force` 推 main/master**，也不要绕过钩子（`--no-verify`）。
- 大文件（APK、exe）不要走 `git push`，用 `gh release upload <tag> <文件> --clobber`。

## 6. CI 会跑什么

`.github/workflows/build-android-native.yml`（push 到 `main` 且改动 `android-native/**` 时触发，或手动 `workflow_dispatch`）：

1. JDK 21 + 现场下载 Gradle 8.9（仓库里**没有** Gradle Wrapper）
2. `gradle :app:testDebugUnitTest`（JUnit 单测）
3. `gradle :app:assembleDebug`（固定 `mobile/debug.keystore` 签名）
4. 校验包名 / versionCode / versionName 与签名指纹，不一致直接判失败
5. 上传 artifact `SuperstarCheckin-<版本>-native-android.apk`

本机没有 JDK / Android SDK，**Kotlin 编译与单测只能在 CI 验证**；本地只能跑 `npm run build` / `npm run validate:ui` / `npm test`。

## 7. 发版

版本号要同步 8 处（`package.json`、`mobile/src/version.ts`、`mobile/version.json`、`mobile/package.json`、相关测试、GitHub Actions 工作流、`README.md` 等），漏一处 CI 会失败。
流程：改版本号 → 写 `docs/releases/vX.Y.Z.md` → 提交并打 tag 推送 → GitHub Actions 构建 → 建 Release 上传资产。
细节见 `docs/HANDBOOK_HANDOVER.md` 第 3 节。

## 8. 推送失败时的排查顺序

1. 是不是代理没清？（第 1 节）
2. 是不是凭据缺 `workflow` scope？（第 2 节）
3. 是不是 pre-commit 敏感信息检查拦下了？（看报错里的规则名）
4. `git push` 仍失败就隔一会儿重试，**不要改成 `--force`**；大文件改走 `gh release upload`。
5. 长期不通再考虑换 SSH 远端（属于改用户环境，先问过再动）。
