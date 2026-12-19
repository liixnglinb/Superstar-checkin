/**
 * 安卓图标构建：4 张 SVG 母版 → PNG（旧版方形 / 圆形 / 自适应前景 / 自适应背景）。
 *
 * 为什么分四层：Android 8.0+ 用自适应图标（前景 + 背景由启动器裁切），
 * 只覆盖旧版 ic_launcher.png 的话，新系统上显示的仍是 Capacitor 默认图标。
 * 这四张一起覆盖，才能让所有机型都用上同一套新图标。
 *
 * 用法: node scripts/build-android-icons.js
 */
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')

const ROOT = path.join(__dirname, '..')
const ASSETS = path.join(ROOT, 'assets')
const SIZE = 512

const jobs = [
  ['android-icon.svg', 'android-icon.png'],
  ['android-icon-round.svg', 'android-icon-round.png'],
  ['android-icon-foreground.svg', 'android-icon-foreground.png'],
  ['android-icon-background.svg', 'android-icon-background.png'],
]

async function main() {
  for (const [src, out] of jobs) {
    const svg = fs
      .readFileSync(path.join(ASSETS, src), 'utf8')
      .replace(/width="\d+"/, `width="${SIZE}"`)
      .replace(/height="\d+"/, `height="${SIZE}"`)
    const buf = await sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer()
    fs.writeFileSync(path.join(ASSETS, out), buf)
    console.log(`PNG  ${out.padEnd(32)} ${SIZE}x${SIZE}  ${buf.length} bytes`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
