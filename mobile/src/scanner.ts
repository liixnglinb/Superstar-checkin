/**
 * 扫码签到：全屏取景框 + 自动识别（对齐微信扫一扫）。
 *
 * 以前是「三个按钮」：开始扫描 / 从相册选择 / 收起扫码台——点一次拍一张，
 * 每次都要手动对焦再确认。改成打开即取景、识别到就停，底部弹出确认卡。
 *
 * 相机走 WebView 的 getUserMedia（Capacitor 的 BridgeWebChromeClient 会把
 * VIDEO_CAPTURE 转成 Android 相机权限申请；清单里已声明 CAMERA）。
 *
 * 识别走 jsQR，逐帧解码，命中签到码立刻停止扫描。解码放在 Web Worker 里
 * （见 qr-worker.ts）：主线程每帧只做一次 createImageBitmap 并 transfer 过去，
 * drawImage / getImageData / jsQR 全在 Worker 的 OffscreenCanvas 上完成；
 * 上一帧没解完就直接跳过下一帧（背压），不堆帧。Worker 不可用时回落到主线程解码。
 */
import jsQR from 'jsqr'
import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { createQrWorker, type QrInversion, type QrWorker } from './qr-worker'
import { hapticsEnabled } from './ui-navigation'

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
  /** 账号（手机号 / 学号）：签到成功后要能一眼看出是哪个号签的 */
  username?: string
  ok: boolean
  message: string
  /** 学习通头像地址（没有就显示首字母） */
  avatar?: string
  /** 签到的课程名 */
  courseName?: string
  /** 签到地点（课程预设位置的地址；没有就显示「未指定地点」） */
  address?: string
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
  /** 每帧耗时埋点（取帧 / 取图 / 解码毫秒数），界面写进诊断日志；不传时行为不变 */
  onDiag?: (msg: string) => void
  /**
   * 用识别到的 aid 换课程名（app.ts 传 engine.peekPendingQr 取真实课名）。
   * 不传 / 抛错 / 返回空串时确认卡不显示课程名（保持原样）。
   */
  getCourseName?: (aid: string) => string
}

/** 识别节流：约 9 帧/秒，够用且不烫手 */
const THROTTLE_MS = 110
/** 解码下采样上限（长边）。720 → 480：jsQR 的耗时大致跟像素数成正比 */
const DECODE_MAX = 480
/** 连续扫码开关；与 app.ts 通用设置里的同一个键（'1' 为开，其它值 / 缺省都是关） */
const CONTINUOUS_SCAN_KEY = 'voyra-continuous-scan'

const ICON_BACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>'
const ICON_ALBUM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-9 9"/></svg>'

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function buzz(): void {
  // 通用设置里关掉了「触感反馈」：不震
  if (!hapticsEnabled()) return
  try {
    void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {})
  } catch {
    /* 震动只是反馈，不影响识别 */
  }
}

/** 连续扫码：只在 localStorage 明确是 '1' 时算开；读不到（隐私模式等）按关处理 */
function continuousScanOn(): boolean {
  try {
    return localStorage.getItem(CONTINUOUS_SCAN_KEY) === '1'
  } catch {
    return false
  }
}

let activeScannerClose: (() => void) | null = null

/** 打开全屏扫码页；同一时间只允许一个（连点两下会先关闭旧实例，不泄漏相机/Worker/rAF） */
export function openScanner(opts: ScannerOptions): void {
  if (activeScannerClose) {
    const prevClose = activeScannerClose
    activeScannerClose = null
    try {
      prevClose()
    } catch {
      /* 旧实例关闭异常不阻断新实例 */
    }
  }
  document.querySelectorAll('.scan-layer').forEach((el) => el.remove())
  const layer = document.createElement('div')
  layer.className = 'scan-layer'
  layer.innerHTML = `
    <video class="scan-video" playsinline muted autoplay></video>
    <div class="scan-sweep" aria-hidden="true"></div>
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
      <div class="scan-hint" id="scan-hint">把签到码对准屏幕任意位置</div>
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
  /** 连续扫码时刚确认成功的那张码：续扫时先跳过，避免对着同一张反复弹确认卡 */
  let skipText: string | null = null
  let lastText = ''
  /** 背压：上一帧还没解完就跳过下一帧 */
  let busy = false
  /** 每次 startCamera 自增；旧会话的回调一律作废（续扫时不会互相放掉 busy） */
  let session = 0
  let frameNo = 0
  let worker: QrWorker | null = null
  let useWorker = false
  let workerErrors = 0
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  const diag = (msg: string): void => {
    if (!opts.onDiag) return
    try {
      opts.onDiag(msg)
    } catch {
      /* 埋点不能影响扫码 */
    }
  }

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
    if (activeScannerClose === close) activeScannerClose = null
    stopCamera()
    worker?.terminate()
    worker = null
    useWorker = false
    layer.remove()
    opts.onClose()
  }
  activeScannerClose = close

  const setHint = (text: string): void => {
    if (hint) hint.textContent = text
  }

  /** 第一帧到了才把视频显示出来：WebView 会给「没出画面」的视频画一个播放按钮 + 圆环（见 scan.css） */
  const markLive = (): void => {
    if (video.classList.contains('is-live')) return
    video.classList.add('is-live')
    setHint('把签到码对准屏幕任意位置')
  }
  video.addEventListener('loadeddata', markLive)
  video.addEventListener('playing', markLive)

  // —— 识别成功后：底部滑出确认卡 ——
  const showConfirm = (p: QrPreview, text: string): void => {
    preview = p
    lastText = text
    stopCamera()
    layer.classList.add('is-idle')
    buzz()
    const confirm = document.createElement('div')
    confirm.className = 'scan-confirm'
    // 课程名：app.ts 用 aid 去待处理项里取真实课名；没给回调 / 取不到就不显示（保持原样）
    let courseName = ''
    if (p.aid && opts.getCourseName) {
      try {
        courseName = String(opts.getCourseName(p.aid) || '')
      } catch {
        courseName = ''
      }
    }
    confirm.innerHTML = `
      <h3>识别成功</h3>
      ${courseName ? `<div class="s">课程：${esc(courseName)}</div>` : ''}
      <div class="s">选择要用哪些账号签到</div>
      ${opts.accounts
        .map(
          (a) =>
            `<label class="check"><input type="checkbox" data-acc="${esc(a.username)}" checked /> ${esc(a.name)}<span class="check-sub">${esc(a.username)}</span></label>`,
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
      // 手动重扫：用户明确要看同一张码，清掉跳过记录
      skipText = null
      void startCamera()
    })

    /**
     * 结果卡：账号头像 / 账号名 / 课程 / 地点一行不少；只有存在失败账号时才给「用失败的账号再试一次」。
     * 卡片不会自动收起（成功提示必须让用户看清是哪个号、哪门课、在哪签的）。
     */
    const renderResult = (lines: ScannerResultLine[], ok: boolean): void => {
      const failedUsers = lines.filter((l) => !l.ok && l.username).map((l) => l.username!)
      confirm.innerHTML = `
          <h3>${ok ? '签到完成' : '部分账号没签上'}</h3>
          ${lines
            .map(
              (l) => `
            <div class="list-item scan-result-row">
              <div class="mine-avatar scan-result-avatar">
                <span class="avatar-fallback">${esc(String(l.name || '?').slice(0, 1))}</span>
                ${l.avatar ? `<span class="avatar-photo" style="background-image:url('${esc(l.avatar)}')"></span>` : ''}
              </div>
              <div class="scan-result-main">
                <div class="t">${esc(l.name)} <span class="pill ${l.ok ? 'pill-ok' : 'pill-bad'}">${l.ok ? '成功' : '失败'}</span></div>
                ${l.username ? `<div class="s">${esc(l.username)}</div>` : ''}
                <div class="s">${esc(l.courseName || '二维码签到')} · ${l.address ? esc(l.address) : '未指定地点'}</div>
                ${l.message ? `<div class="s">${esc(l.message)}</div>` : ''}
              </div>
            </div>`,
            )
            .join('')}
          <div class="form-err" id="scan-retry-err" hidden></div>
          <div class="sheet-foot">
            ${failedUsers.length ? `<button type="button" class="btn btn-solid btn-block" id="scan-retry-failed">用失败的账号再试一次</button>` : ''}
            <button type="button" class="btn btn-soft btn-block" id="scan-done">完成</button>
          </div>`
      confirm.querySelector('#scan-done')?.addEventListener('click', close)
      confirm.querySelector('#scan-retry-failed')?.addEventListener('click', () => {
        void retryFailed(lines, failedUsers)
      })
    }

    /** 只重签失败的那几个账号：已经成功的账号不再提交；结果卡原地更新，不自动收起 */
    const retryFailed = async (prev: ScannerResultLine[], users: string[]): Promise<void> => {
      const retryBtn = confirm.querySelector('#scan-retry-failed') as HTMLButtonElement | null
      const retryErr = confirm.querySelector('#scan-retry-err') as HTMLElement | null
      if (retryBtn) {
        retryBtn.disabled = true
        retryBtn.textContent = '重试中…'
      }
      if (retryErr) retryErr.hidden = true
      try {
        const res = await opts.onConfirm(preview!.token, users)
        const fresh = new Map<string, ScannerResultLine>()
        for (const l of res.lines) if (l.username) fresh.set(l.username, l)
        const merged = prev.map((l) => (l.username && fresh.has(l.username) ? fresh.get(l.username)! : l))
        renderResult(merged, merged.every((l) => l.ok))
      } catch (e: any) {
        if (retryErr) {
          retryErr.textContent = e?.message || '重试失败'
          retryErr.hidden = false
        }
        if (retryBtn) {
          retryBtn.disabled = false
          retryBtn.textContent = '用失败的账号再试一次'
        }
      }
    }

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
        renderResult(res.lines, res.ok)
        if (!res.ok) return
        if (continuousScanOn()) {
          // 连续扫码：不收场，1.2 秒后自动重启相机接着扫下一张，直到用户手动停
          skipText = lastText
          window.setTimeout(() => {
            if (closed) return
            confirm.remove()
            preview = null
            void startCamera()
          }, 1200)
        }
        // 非连续扫码：结果卡片留着让用户看清「哪个账号、哪门课、在哪签的」，由用户点「完成」关闭
      } catch (e: any) {
        err.textContent = e?.message || '提交失败'
        err.hidden = false
        submit.disabled = false
        submit.textContent = '确认签到'
      }
    })
  }

  /** 识别到内容：换签到会话；不是签到码就提示一句继续扫 */
  const onCode = (text: string): void => {
    if (closed || !scanning) return
    if (skipText && text === skipText) {
      setHint('这张刚签过，换下一张签到码')
      return
    }
    try {
      showConfirm(opts.onDetect(text), text)
    } catch {
      setHint('这不是学习通的签到码')
    }
  }

  /** 回落路径：Worker / createImageBitmap 不可用时才在主线程解码 */
  const decodeOnMainThread = (w: number, h: number, inversion: QrInversion): void => {
    if (!ctx) return
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const t0 = performance.now()
    ctx.drawImage(video, 0, 0, w, h)
    const t1 = performance.now()
    const img = ctx.getImageData(0, 0, w, h)
    const t2 = performance.now()
    const code = jsQR(img.data, w, h, { inversionAttempts: inversion })
    const t3 = performance.now()
    diag(
      `扫码帧 ${w}×${h} ${inversion}（主线程）：取帧 ${(t1 - t0).toFixed(1)}ms / 取图 ${(t2 - t1).toFixed(1)}ms / 解码 ${(t3 - t2).toFixed(1)}ms${code?.data ? ' → 命中' : ''}`,
    )
    if (code?.data) onCode(String(code.data))
  }

  // —— 逐帧识别 ——
  const tick = (): void => {
    if (closed || !scanning) return
    raf = requestAnimationFrame(tick)
    const now = performance.now()
    if (now - lastTry < THROTTLE_MS) return // 约 9 帧/秒，够用且不烫手
    lastTry = now
    if (busy) return // 背压：上一帧没解完，这帧直接跳过
    if (video.readyState < 2 || !video.videoWidth) return
    markLive()
    const scale = Math.min(1, DECODE_MAX / Math.max(video.videoWidth, video.videoHeight))
    const w = Math.max(1, Math.round(video.videoWidth * scale))
    const h = Math.max(1, Math.round(video.videoHeight * scale))
    // 按帧交替「单次快速过 / 两种都试」，不每帧都双解
    const inversion: QrInversion = frameNo++ % 2 === 0 ? 'dontInvert' : 'attemptBoth'
    const mySession = session

    if (worker?.broken && useWorker) {
      useWorker = false
      diag('扫码：Worker 已不可用，回落主线程解码')
    }
    if (!useWorker || !worker || typeof createImageBitmap !== 'function') {
      decodeOnMainThread(w, h, inversion)
      return
    }

    busy = true
    const t0 = performance.now()
    /** 取帧耗时（createImageBitmap 完成那一刻），不含 Worker 排队和解码 */
    let capMs = 0
    const onFrame = (r: { data: string | null; drawMs: number; grabMs: number; decodeMs: number; error?: string }): void => {
      if (closed || mySession !== session) return
      busy = false
      if (r.error) {
        if (++workerErrors >= 3) {
          useWorker = false
          diag(`扫码：Worker 解码连续报错（${r.error}），回落主线程解码`)
        }
        return
      }
      workerErrors = 0
      diag(
        `扫码帧 ${w}×${h} ${inversion}：取帧 ${capMs.toFixed(1)}ms / 取图 ${(r.drawMs + r.grabMs).toFixed(1)}ms / 解码 ${r.decodeMs.toFixed(1)}ms${r.data ? ' → 命中' : ''}`,
      )
      if (r.data) onCode(r.data)
    }
    try {
      createImageBitmap(video)
        .then((bitmap) => {
          capMs = performance.now() - t0
          if (closed || !scanning || mySession !== session) {
            bitmap.close?.()
            return
          }
          worker!.post(bitmap, w, h, inversion, onFrame)
        })
        .catch(() => {
          if (closed || mySession !== session) return
          busy = false
          useWorker = false
          diag('扫码：createImageBitmap 取帧失败，回落主线程解码')
          decodeOnMainThread(w, h, inversion)
        })
    } catch {
      busy = false
      useWorker = false
      diag('扫码：createImageBitmap 不可用，回落主线程解码')
      decodeOnMainThread(w, h, inversion)
    }
  }

  /** 相机约束：把分辨率压在 1280×720 以内（max）；机型给不出这个档位就退回不带尺寸约束 */
  const openStream = async (): Promise<MediaStream> => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280, max: 1280 },
          height: { ideal: 720, max: 720 },
        },
        audio: false,
      })
    } catch {
      return await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
    }
  }

  /** 相机没打开 / 没出画面时的提示块（带重试），不让用户对着黑屏猜 */
  const showCameraTrouble = (message: string): void => {
    layer.classList.add('is-idle')
    frame.style.display = 'none'
    center.querySelectorAll('.scan-perm').forEach((el) => el.remove())
    const perm = document.createElement('div')
    perm.className = 'scan-perm'
    perm.innerHTML = `
      <div style="margin-bottom:12px">${esc(message)}</div>
      <button type="button" class="btn btn-soft btn-block" id="scan-retry">重试</button>`
    center.appendChild(perm)
    perm.querySelector('#scan-retry')?.addEventListener('click', () => {
      perm.remove()
      frame.style.display = ''
      void startCamera()
    })
    setHint('')
  }

  const startCamera = async (): Promise<void> => {
    const mySession = ++session
    stopCamera()
    busy = false
    scanning = true
    // 每次开相机都先把视频收起来（新画面到了再淡入），扫描线重新开始
    layer.classList.remove('is-idle')
    video.classList.remove('is-live')
    setHint('正在打开相机…')
    try {
      const s = await openStream()
      if (closed || !scanning || mySession !== session) {
        // 等相机授权期间用户已关掉扫码页 / 选了相册图 / 重试了新一轮：立刻停掉旧流，避免后台泄漏
        s.getTracks().forEach((t) => t.stop())
        return
      }
      stream = s
      video.srcObject = stream
      await video.play()
      if (closed || !scanning || mySession !== session) {
        stopCamera()
        return
      }
      raf = requestAnimationFrame(tick)
      // 出画面看门狗：2.5 秒后还拿不到画面就明确提示（WebView 此时会画一个播放按钮 + 圆环，
      // 看着像「奇怪的图片」，其实就是相机没出画面）
      window.setTimeout(() => {
        if (closed || !scanning || mySession !== session) return
        if (video.videoWidth > 0 && video.readyState >= 2) return
        showCameraTrouble(
          '相机没出画面。请确认已给「学习通签到助手」相机权限，并退出其它正在用相机的应用，然后点「重试」；也可以直接从相册选签到码截图。',
        )
      }, 2500)
    } catch {
      stopCamera()
      if (closed || mySession !== session) return
      // 没权限 / 没有相机：给一条能看懂的话和两个能走的出口
      showCameraTrouble('相机没打开。请在系统设置里给「学习通签到助手」相机权限，或直接从相册选签到码截图。')
    }
  }

  worker = createQrWorker()
  useWorker = !!worker && typeof createImageBitmap === 'function'
  diag(useWorker ? '扫码：jsQR 跑在 Web Worker（内联 Blob）' : '扫码：Worker 不可用，回落主线程解码')

  layer.querySelector('#scan-close')?.addEventListener('click', close)
  layer.querySelector('#scan-album')?.addEventListener('click', async () => {
    try {
      const p = await opts.onPickAlbum()
      if (p) showConfirm(p, '')
    } catch (e: any) {
      setHint(e?.message || '识别失败')
    }
  })

  void startCamera()
}
