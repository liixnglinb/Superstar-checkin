/**
 * 移动端版本号——唯一来源。
 *
 * app.ts（UI 展示）、engine.ts（诊断导出）、build-web.mjs（build-meta.json）、
 * set-android-version.mjs（Android versionName）都读这里；发新 beta 只改这一行。
 * versionCode（Android 递增整数）在 mobile/version.json 里单独管。
 */
export const APP_VERSION = '3.15.0-beta.4'
