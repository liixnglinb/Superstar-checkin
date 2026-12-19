/**
 * 打赏收款码保存到相册：Android 走原生 Donate 插件（MediaStore，无需存储权限）；
 * 浏览器预览环境回退为触发图片下载。
 */
import { registerPlugin } from '@capacitor/core'
import { platform } from './platform'

interface DonatePlugin {
  saveQr(options: { file: string }): Promise<{ ok?: boolean; message?: string }>
}

const Donate = registerPlugin<DonatePlugin>('Donate')

export async function saveDonateQr(file: string): Promise<string> {
  if (platform() === 'android') {
    const res = await Donate.saveQr({ file })
    return res?.message || '已保存到相册'
  }
  // 浏览器预览：直接下载图片
  const a = document.createElement('a')
  a.href = `./${file}`
  a.download = file
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return '已开始下载收款码图片'
}
