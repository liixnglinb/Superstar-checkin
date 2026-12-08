/**
 * 扫码签到：全屏取景框 + 自动识别（对齐微信扫一扫）。
 *
 * 以前是「三个按钮」：开始扫描 / 从相册选择 / 收起扫码台——点一次拍一张，
 * 每次都要手动对焦再确认。改成打开即取景、识别到就停，底部弹出确认卡。
 *
 * 相机走 WebView 的 getUserMedia（Capacitor 的 BridgeWebChromeClient 会把
 * VIDEO_CAPTURE 转成 Android 相机权限申请；清单里已声明 CAMERA）。
 * 识别走 jsQR，逐帧解码，命中签到码立刻停止扫描。
 */
import jsQR from 'jsqr'
import { Haptics, ImpactStyle } from '@capacitor/haptics'

export interface ScannerAccount {
  username: string
  name: string
}

export interface QrPreview {
  token: string
  aid?: string
  encMasked: string
}

export interface ScannerResultLine {
  name: string
  ok: boolean
  message: string
}

export interface ScannerOptions {
  accounts: ScannerAccount[]
  /** 把识别到的文本换成签到会话；不是签到码时抛错（继续扫描） */
  onDetect: (text: string) => QrPreview
  /** 从相册选图识别；用户取消返回 null */
  onPickAlbum: () => Promise<QrPreview | null>
  /** 用选中的账号提交签到 */
  onConfirm: (token: string, usernames: string[]) => Promise<{ ok: boolean; lines: ScannerResultLine[] }>
  onClose: () => void
}

const ICON_BACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>'
const ICON_ALBUM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-9 9"/></svg>'

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function buzz(): void {
  try {
    void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
  } catch {
    /* 震动只是反馈，不影响识别 */
  }
}

/** 打开全屏扫码页；同一时间只允许一个（连点两下不会叠两层） */
export function openScanner(opts: ScannerOptions): void {
  document.querySelectorAll('.scan-layer').forEach((el) => el.remove())
  const layer = document.createElement('div')
  layer.className = 'scan-layer'
  layer.innerHTML = `
    <video class="scan-video" playsinline muted autoplay></video>
    <div class="scan-top">
      <button type="button" class="scan-icon-btn" id="scan-close" aria-label="返回">${ICON_BACK}</button>
      <div class="scan-title">扫码签到</div>
      <span style="width:40px"></span>
    </div>
    <div class="scan-center">
      <div class="scan-frame">
        <span class="scan-corner tl"></span><span class="scan-corner tr"></span>
        <span class="scan-corner bl"></span><span class="scan-corner br"></span>
        <div class="scan-line"></div>
      </div>
      <div class="scan-hint" id="scan-hint">把签到码放进取景框</div>
    </div>
    <div class="scan-foot">
      <button type="button" class="scan-tool" id="scan-album"><span>${ICON_ALBUM}</span><span>相册</span></button>
    </div>`
  document.body.appendChild(layer)

  const video = layer.querySelector('.scan-video') as HTMLVideoElement
  const hint = layer.querySelector('#scan-hint') as HTMLElement
  const center = layer.querySelector('.scan-center') as HTMLElement
  const frame = layer.querySelector('.scan-frame') as HTMLElement

  let stream: MediaStream | null = null
  let raf = 0
  let closed = false
  let scanning = true
  let lastTry = 0
  let preview: QrPreview | null = null
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  const stopCamera = (): void => {
    scanning = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    if (stream) {
      stream.getTracks().forEach((t) => t.stop())
      stream = null
    }
  }

  const close = (): void => {
    if (closed) return
    closed = true
    stopCamera()
    layer.remove()
    opts.onClose()
  }

  const setHint = (text: string): void => {
    if (hint) hint.textContent = text
  }

  // —— 识别成功后：底部滑出确认卡 ——
  const showConfirm = (p: QrPreview): void => {
    preview = p
    stopCamera()
    buzz()
    const all = opts.accounts.map((a) => a.username)
    const confirm = document.createElement('div')
    confirm.className = 'scan-confirm'
    confirm.innerHTML = `
      <h3>识别成功</h3>
      <div class="s">选择要用哪些账号签到</div>
      ${opts.accounts
        .map(
          (a) =>
            `<label class="check"><input type="checkbox" data-acc="${esc(a.username)}" checked /> ${esc(a.name)}</label>`,
        )
        .join('')}
      <div class="form-err" id="scan-err" hidden></div>
      <div class="sheet-foot">
        <button type="button" class="btn btn-solid btn-block" id="scan-submit">确认签到</button>
        <button type="button" class="btn btn-soft btn-block" id="scan-again">重新扫描</button>
      </div>`
    layer.appendChild(confirm)

    const err = confirm.querySelector('#scan-err') as HTMLElement
    const submit = confirm.querySelector('#scan-submit') as HTMLButtonElement
    confirm.querySelector('#scan-again')?.addEventListener('click', () => {
      confirm.remove()
      preview = null
      void startCamera()
    })
    submit?.addEventListener('click', async () => {
      const users = Array.from(confirm.querySelectorAll<HTMLInputElement>('[data-acc]:checked')).map(
        (el) => el.getAttribute('data-acc')!,
      )
      if (!users.length) {
        err.textContent = '至少选一个账号'
        err.hidden = false
        return
      }
      err.hidden = true
      submit.disabled = true
      submit.textContent = '提交中…'
      try {
        const res = await opts.onConfirm(preview!.token, users)
        confirm.innerHTML = `
          <h3>${res.ok ? '签到完成' : '部分账号没签上'}</h3>
          ${res.lines
            .map(
              (l) =>
                `<div class="list-item" style="padding:10px 0"><div class="t">${esc(l.name)} <span class="pill ${l.ok ? 'pill-ok' : 'pill-bad'}">${l.ok ? '成功' : '失败'}</span></div>${l.message ? `<div class="s">${esc(l.message)}</div>` : ''}</div>`,
            )
            .join('')}
          <div class="sheet-foot"><button type="button" class="btn btn-soft btn-block" id="scan-done">完成</button></div>`
        confirm.querySelector('#scan-done')?.addEventListener('click', close)
        if (res.ok) window.setTimeout(close, 1200)
      } catch (e: any) {
        err.textContent = e?.message || '提交失败'
        err.hidden = false
        submit.disabled = false
        submit.textContent = '确认签到'
      }
    })
  }

  // —— 逐帧识别 ——
  const tick = (): void => {
    if (closed || !scanning) return
    raf = requestAnimationFrame(tick)
    const now = performance.now()
    if (now - lastTry < 110) return // 约 9 帧/秒，够用且不烫手
    lastTry = now
    if (!ctx || video.readyState < 2 || !video.videoWidth) return
    const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight))
    const w = Math.max(1, Math.round(video.videoWidth * scale))
    const h = Math.max(1, Math.round(video.videoHeight * scale))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    ctx.drawImage(video, 0, 0, w, h)
    const img = ctx.getImageData(0, 0, w, h)
    const code = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' })
    if (!code?.data) return
    try {
      showConfirm(opts.onDetect(code.data))
    } catch {
      setHint('这不是学习通的签到码')
    }
  }

  const startCamera = async (): Promise<void> => {
    scanning = true
    setHint('把签到码放进取景框')
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      video.srcObject = stream
      await video.play()
      raf = requestAnimationFrame(tick)
    } catch {
      // 没权限 / 没有相机：给一条能看懂的话和两个能走的出口
      frame.style.display = 'none'
      const perm = document.createElement('div')
      perm.className = 'scan-perm'
      perm.innerHTML = `
        <div style="margin-bottom:12px">相机没打开。请在系统设置里给「学习通自动签到」相机权限，或直接从相册选签到码截图。</div>
        <button type="button" class="btn btn-soft btn-block" id="scan-retry">重试</button>`
      center.appendChild(perm)
      perm.querySelector('#scan-retry')?.addEventListener('click', () => {
        perm.remove()
        frame.style.display = ''
        void startCamera()
      })
      setHint('')
    }
  }

  layer.querySelector('#scan-close')?.addEventListener('click', close)
  layer.querySelector('#scan-album')?.addEventListener('click', async () => {
    try {
      const p = await opts.onPickAlbum()
      if (p) showConfirm(p)
    } catch (e: any) {
      setHint(e?.message || '识别失败')
    }
  })

  void startCamera()
}
