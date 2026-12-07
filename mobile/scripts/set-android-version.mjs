#!/usr/bin/env node
/**
 * 把版本写进 Android 原生工程（CI 在 `npx cap sync android` 之后调用）。
 *
 * 背景：android/ 目录不进仓库（CI 现场 `cap add` 生成），build.gradle 里
 * 默认 versionCode 1、versionName "1.0"，每轮 CI 打出来的包版本号都一样，
 * 加上每轮 CI 的 debug keystore 都不同，覆盖安装会静默失败
 * （INSTALL_FAILED_UPDATE_INCOMPATIBLE）。
 *
 * 本脚本：versionCode 从 mobile/version.json 取（每次发 beta +1），
 * versionName 从 mobile/src/version.ts 的 APP_VERSION 取，写进
 * android/app/build.gradle 的 defaultConfig；找不到位置就直接报错，
 * 绝不静默发一个版本号错误的包。签名固定见 build-android.yml
 * （仓库里提交的 mobile/debug.keystore + injected signing 属性）。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const versionJson = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf-8'))
const versionCode = versionJson.versionCode
if (!Number.isInteger(versionCode) || versionCode < 1) {
  throw new Error(`version.json 的 versionCode 非法：${JSON.stringify(versionCode)}`)
}
const versionSrc = fs.readFileSync(path.join(root, 'src', 'version.ts'), 'utf-8')
const versionName = versionSrc.match(/APP_VERSION\s*=\s*'([^']+)'/)?.[1]
if (!versionName) throw new Error('version.ts 里找不到 APP_VERSION')

const gradlePath = path.join(root, 'android', 'app', 'build.gradle')
if (!fs.existsSync(gradlePath)) {
  throw new Error(`找不到 ${gradlePath}：请先跑 npx cap add android && npx cap sync android`)
}
let gradle = fs.readFileSync(gradlePath, 'utf-8')
if (!/versionCode\s+\d+/.test(gradle)) throw new Error('build.gradle 里找不到 versionCode 行')
if (!/versionName\s+"[^"]*"/.test(gradle)) throw new Error('build.gradle 里找不到 versionName 行')
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`)
fs.writeFileSync(gradlePath, gradle)
console.log(`[android-version] versionCode=${versionCode} versionName=${versionName} -> ${gradlePath}`)
