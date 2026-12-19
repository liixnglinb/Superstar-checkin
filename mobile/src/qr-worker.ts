/**
 * 扫码解码 Worker：jsQR 搬进 Web Worker，主线程只负责取帧。
 *
 * 为什么要 Worker：原来的识别循环在主线程做 drawImage + getImageData + jsQR，
 * 三件事串在 UI 线程上，取景框动画和确认卡都会跟着掉帧。搬进 Worker 后
 * 主线程每帧只剩一次 createImageBitmap（异步、零拷贝 transfer）。
 *
 * 打包方式（mobile/scripts/build-web.mjs 是 esbuild、platform: browser、format: iife，
 * 只有一个入口，esbuild 不会替我们打包 Worker，也没有 loader 能把 jsQR 的源码
 * 当字符串交出去）：所以走「内联 Blob Worker」——jsQR 的压缩 UMD 以文本形式
 * 内联（见 qr-worker-source.txt），和下面这段 Worker 主逻辑拼成一个 Blob，
 * 再 new Worker(blobUrl)。不需要新依赖，也不改打包脚本。
 *
 * 背压：调用方（scanner.ts）自己在 post 之前判断上一帧有没有解完；
 * 这里额外保证一帧只回一次结果，Worker 内部不排队（每帧都是收到就解）。
 */
import jsQrSource from './qr-worker-source.txt'

/** jsQR 的 inversionAttempts：dontInvert = 单次快速过，attemptBoth = 两种都试 */
export type QrInversion = 'dontInvert' | 'attemptBoth'

export interface QrFrameResult {
  /** 解出来的文本；没解到为 null */
  data: string | null
  /** Worker 里 drawImage 到 OffscreenCanvas 的毫秒数 */
  drawMs: number
  /** Worker 里 getImageData 的毫秒数 */
  grabMs: number
  /** jsQR 解码的毫秒数 */
  decodeMs: number
  /** Worker 内部报错（此时 data 为 null），调用方据此决定是否回落主线程 */
  error?: string
}

export interface QrWorker {
  /** Worker 已不可用（创建失败 / 运行时报错），调用方应回落到主线程解码 */
  readonly broken: boolean
  /**
   * 把一帧交给 Worker 解码。bitmap 会被 transfer 走（Worker 里用完即 close），
   * 调用方不要再碰它。onResult 一定且只会回调一次。
   */
  post(
    bitmap: ImageBitmap,
    width: number,
    height: number,
    inversion: QrInversion,
    onResult: (r: QrFrameResult) => void,
  ): void
  terminate(): void
}

/**
 * Worker 里的主逻辑（字符串，拼在 jsQR 源码之后）。
 * 只用 Worker 作用域里一定有的东西：self / OffscreenCanvas / performance。
 */
const WORKER_MAIN = `
var qrCanvas = null;
var qrCtx = null;
self.onmessage = function (ev) {
  var msg = ev.data || {};
  var bitmap = msg.bitmap;
  var w = msg.width | 0;
  var h = msg.height | 0;
  var t0 = performance.now();
  var t1 = t0;
  var t2 = t0;
  try {
    if (!qrCanvas) qrCanvas = new OffscreenCanvas(w, h);
    if (qrCanvas.width !== w) qrCanvas.width = w;
    if (qrCanvas.height !== h) qrCanvas.height = h;
    if (!qrCtx) qrCtx = qrCanvas.getContext('2d', { willReadFrequently: true });
    qrCtx.drawImage(bitmap, 0, 0, w, h);
    t1 = performance.now();
    var img = qrCtx.getImageData(0, 0, w, h);
    t2 = performance.now();
    var code = self.jsQR(img.data, w, h, { inversionAttempts: msg.inversion });
    var t3 = performance.now();
    self.postMessage({
      id: msg.id,
      data: code && code.data ? String(code.data) : null,
      drawMs: t1 - t0,
      grabMs: t2 - t1,
      decodeMs: t3 - t2
    });
  } catch (e) {
    self.postMessage({
      id: msg.id,
      data: null,
      drawMs: t1 - t0,
      grabMs: t2 - t1,
      decodeMs: 0,
      error: String((e && e.message) || e)
    });
  }
  if (bitmap && bitmap.close) { try { bitmap.close(); } catch (e2) {} }
};
`

/**
 * 起一个解码 Worker；环境不支持（没有 Worker / OffscreenCanvas，或 CSP 挡住 blob:）
 * 时返回 null，调用方回落到主线程解码。
 */
export function createQrWorker(): QrWorker | null {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null

  let url = ''
  let worker: Worker
  try {
    const blob = new Blob([jsQrSource, '\n', WORKER_MAIN], { type: 'text/javascript' })
    url = URL.createObjectURL(blob)
    worker = new Worker(url)
  } catch {
    if (url) URL.revokeObjectURL(url)
    return null
  }

  let broken = false
  let seq = 0
  const pending = new Map<number, (r: QrFrameResult) => void>()

  const settle = (id: number, r: QrFrameResult): void => {
    const cb = pending.get(id)
    if (!cb) return
    pending.delete(id)
    cb(r)
  }

  /** Worker 挂了：把还在等结果的帧立刻结算掉，调用方好把「忙」标志放掉 */
  const failAll = (): void => {
    broken = true
    const waiters = [...pending.values()]
    pending.clear()
    for (const cb of waiters) cb({ data: null, drawMs: 0, grabMs: 0, decodeMs: 0, error: 'worker error' })
  }

  worker.onmessage = (ev: MessageEvent) => {
    const msg = (ev.data || {}) as {
      id?: number
      data?: string | null
      drawMs?: number
      grabMs?: number
      decodeMs?: number
      error?: string
    }
    if (typeof msg.id !== 'number') return
    settle(msg.id, {
      data: msg.data ?? null,
      drawMs: msg.drawMs ?? 0,
      grabMs: msg.grabMs ?? 0,
      decodeMs: msg.decodeMs ?? 0,
      error: msg.error,
    })
  }
  worker.onerror = (ev) => {
    ev.preventDefault?.()
    failAll()
  }

  return {
    get broken(): boolean {
      return broken
    },
    post(bitmap, width, height, inversion, onResult) {
      if (broken) {
        bitmap.close?.()
        onResult({ data: null, drawMs: 0, grabMs: 0, decodeMs: 0, error: 'worker broken' })
        return
      }
      const id = ++seq
      pending.set(id, onResult)
      try {
        worker.postMessage({ id, bitmap, width, height, inversion }, [bitmap])
      } catch (e: any) {
        pending.delete(id)
        bitmap.close?.()
        onResult({ data: null, drawMs: 0, grabMs: 0, decodeMs: 0, error: String(e?.message || e) })
      }
    },
    terminate() {
      broken = true
      pending.clear()
      worker.terminate()
      if (url) URL.revokeObjectURL(url)
      url = ''
    },
  }
}
