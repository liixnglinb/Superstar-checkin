/**
 * 从扫码文本里提取 aid + enc（纯函数，可单元测试）。
 *
 * 2026-12-10：从 qr-decoder.ts 里拆出来。qr-decoder 顶层会引 jsQR / jpeg-js / axios
 * （约 300 KB），而移动端实时扫码与扫码结果确认只需要这个纯函数——拆开后首屏不必
 * 把图片解码那一坨一起解析。qr-decoder.ts 仍然 re-export 本函数，导入路径不变。
 */
import { QR_REGEX } from '../constants'

export function extractPayload(text: string): { aid?: string; enc: string } | null {
  const content = String(text || '').trim()
  try {
    const url = new URL(content)
    const enc = url.searchParams.get('enc') || ''
    const aid = url.searchParams.get('activeId') || url.searchParams.get('aid') || url.searchParams.get('id') || undefined
    if (enc) return { aid: aid || undefined, enc }
  } catch {
    /* 非 URL 内容，继续使用签到串解析 */
  }

  const signinMatch = content.match(/SIGNIN:.*?aid=(\d+).*?enc=([\dA-Fa-f]+)/i)
  if (signinMatch) return { aid: signinMatch[1], enc: signinMatch[2] }

  const urlMatch = content.match(/[?&](?:activeId|aid|id)=(\d+).*?[?&]enc=([\dA-Fa-f]+)/i)
  if (urlMatch) return { aid: urlMatch[1], enc: urlMatch[2] }

  const legacy = content.match(QR_REGEX)
  if (legacy) return { aid: legacy[3] || undefined, enc: legacy[5] || legacy[1] }

  const encOnly = content.match(/enc=([\dA-Fa-f]+)/i)
  return encOnly ? { enc: encOnly[1] } : null
}
