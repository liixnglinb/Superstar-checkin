# 学习通自动签到 v3.15.1（正式版）

> 发布：2026-12-07。内容与 v3.15.0-beta.4 相同，直接作为正式版发布（Kai 新规矩：不再发测试版，每次直接发正式版）。

## 本次内容

- **安卓黑屏修复（beta.4 的 D1–D5）**：看门狗移到启动第一行（8 秒出“启动缓慢”横幅、30 秒判卡住给重试/安全模式按钮）；本地初始化拆成 4 个子步、每步 5 秒超时；首屏渲染不再等引擎建完；卡住死亡计入 BootGuard；「我的」页显示版本水印（版本 + 构建时间 + app.js 哈希）与诊断日志。
- **Android versionCode 递增到 5**；签名固定为仓库里的 debug keystore（指纹 `89d1c6ab…`），以后正式版可直接覆盖安装。
- **移动端资产改名**：`SuperstarCheckin-3.15.1-stable-android.apk` / `SuperstarCheckin-3.15.1-stable-ios.ipa`（不再用 `-test-` / `-beta.N-` 旧名）。

## 安装注意

- **安卓**：手机里如果装的是旧包（beta.1，签名不同），请先卸载旧 App 再装 v3.15.1；从这次起正式版签名固定，以后可直接覆盖安装。
- **iOS**：未签名 IPA，需用 AltStore / Sideloadly 自签安装；免费 Apple ID 证书 7 天过期，到期重签一次。
- **Windows**：下载 `SuperstarCheckin-Setup-3.15.1.exe` 安装；软件内自动更新走 `latest.yml`。

## 未验证（实话）

- 真机未验证：黑屏是否消失、真实课堂 IM 检测、扫码拍照签到，仍待 Kai 在真机上确认。
- 移动端更新检查目前只读 `/releases/latest` 的 tag，不校验资产 SHA-256（见 UPDATE-CONTRACT.md 待办 T2）。
