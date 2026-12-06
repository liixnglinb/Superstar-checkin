/**
 * 移动端 UI 入口（4 个 Tab：签到 / 课程 / 扫码 / 我的）。
 * FlClash 风格深色界面。所有业务走 ./engine.ts（桌面同款引擎）。
 */
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import * as engine from './engine'
import {
  SLOTS,
  WEEKDAYS,
  WEEKDAY_NAMES,
  suggestFromObservations,
} from '../../src/providers/timetable'
import { getObservations } from '../../src/providers/signin-window'

type Tab = 'sign' | 'courses' | 'qr' | 'mine'

let tab: Tab = 'sign'
let qrToken: string | null = null
let qrAid = ''
let qrEncMasked = ''
let qrImageUrl = ''
let qrSelected = new Set<string>()
let busy = false

const $ = (sel: string) => document.querySelector(sel) as HTMLElement
const page = () => $('#page') as HTMLElement

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function toast(msg: string): void {
  const el = $('#toast') as HTMLElement
  el.textContent = msg
  el.hidden = false
  setTimeout(() => {
    el.hidden = true
  }, 2600)
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

// —— 状态栏 ——
function renderStatus(): void {
  const st = engine.getStatus()
  const dot = $('#status-dot')
  const text = $('#status-text')
  if (!st.booted) {
    dot.className = 'dot dot-off'
    text.textContent = '启动中…'
    return
  }
  const parts: string[] = [`${engine.MODE_LABEL[st.mode]}`]
  if (st.mode === 'hybrid' || st.mode === 'im') {
    parts.push(st.imConnected ? 'IM 已连接' : 'IM 未连接')
  }
  if (st.pollRunning) parts.push('轮询运行中')
  parts.push(`${st.accounts} 个账号 · ${st.courses} 门课`)
  text.textContent = parts.join(' · ')
  dot.className = 'dot ' + (st.imConnected || st.pollRunning ? 'dot-on' : 'dot-warn')
}

// —— 签到页 ——
function renderSign(): string {
  const st = engine.getStatus()
  const cfg = engine.getConfig()
  const history = engine.getHistory().slice(0, 10)
  const logs = engine.getLogs().slice(0, 30)
  const modes: engine.DetectionMode[] = ['hybrid', 'poll', 'im', 'timetable']
  return `
  ${st.mode === 'im' ? `<div class="warn-box">仅 IM 推送模式：环信直连刚恢复、未经真实账号验证。若收不到签到，请切回「混合」或「仅轮询」。</div>` : ''}
  ${st.hasPendingQr ? `<div class="warn-box">有二维码签到待处理，请到「扫码」页拍照。</div>` : ''}
  <div class="card">
    <h3>检测方式</h3>
    <div class="seg">
      ${modes.map((m) => `<button class="btn ${st.mode === m ? 'btn-on' : ''}" data-mode="${m}">${engine.MODE_LABEL[m]}</button>`).join('')}
    </div>
    <p>混合 = IM 推送 + 轮询兜底（默认）。IM 未验证通过前，轮询是唯一已验证通道；课表模式到上课时段才扫描。</p>
    <p>注意：App 切到后台后系统会挂起定时器，首版只保证前台运行可靠；发现签到会发本地通知提醒。</p>
  </div>
  <div class="card">
    <h3>状态</h3>
    <div class="kv"><span>IM 连接</span><span>${st.imConnected ? '已连接' : st.imAvailable ? '未连接' : '不可用'}</span></div>
    <div class="kv"><span>轮询</span><span>${st.pollRunning ? '运行中' : '未运行'}</span></div>
    <div class="kv"><span>上次扫描</span><span>${st.lastScanAt ? fmtTime(st.lastScanAt) : '—'}</span></div>
    ${st.lastScanError ? `<div class="kv"><span>扫描异常</span><span>${esc(st.lastScanError)}</span></div>` : ''}
    <button class="btn btn-primary btn-block" id="btn-scan" ${busy ? 'disabled' : ''}>立即扫描全部课程</button>
    <button class="btn btn-block" id="btn-refresh-courses">刷新课程列表</button>
  </div>
  <div class="card">
    <h3>最近签到</h3>
    ${history.length ? history.map((r) => `
      <div class="list-item">
        <div class="t">${esc(r.courseName || '签到')} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div>
        <div class="s">${esc(r.accountName || r.account)} · ${esc(r.message || '')} · ${r.timestamp ? fmtTime(r.timestamp) : ''}</div>
      </div>`).join('') : '<p>暂无记录</p>'}
  </div>
  <div class="card">
    <h3>运行日志</h3>
    <div class="log">${logs.map((l) => `<div><b>${fmtTime(l.at)}</b> ${esc(l.text)}</div>`).join('') || '—'}</div>
  </div>
  <div class="card"><p>版本 3.15.0-test · 账号 ${cfg?.accounts?.length || 0} 个 · 监听 ${st.courses} 门课</p></div>`
}

// —— 课程页 ——
function renderCourses(): string {
  const courses = engine.getCourses()
  const cfg = engine.getConfig()
  const windows = engine.getWindowSummaryInfo()
  const watch = new Set(cfg?.watchCourses || [])
  return `
  <div class="card">
    <h3>课程（${courses.length} 门）</h3>
    <p>取消勾选 = 不监听该课。已结课的课程桌面端会自动停用，手机端同样以课程列表为准。</p>
    ${courses.length ? courses.map((c) => {
      const w = (windows as any)[String(c.courseId)]
      return `
      <div class="list-item">
        <div class="row">
          <div>
            <div class="t">${esc(c.courseName)}</div>
            <div class="s">${esc(c.teacherName || '')} · ${esc(c.courseId)} / ${esc(c.classId)}${w?.text ? ` · ${esc(w.text)}` : ''}</div>
          </div>
          <input type="checkbox" data-watch="${esc(c.courseId)}" ${watch.size === 0 || watch.has(c.courseId) ? 'checked' : ''} style="width:20px;height:20px" />
        </div>
      </div>`
    }).join('') : '<p>暂无课程：请先在「我的」添加账号，然后点「刷新课程列表」。</p>'}
    <button class="btn btn-block" id="btn-refresh-courses">刷新课程列表</button>
  </div>`
}

// —— 扫码页 ——
function renderQr(): string {
  const cfg = engine.getConfig()
  const accounts = cfg?.accounts || []
  return `
  <div class="card">
    <h3>二维码签到</h3>
    <p>拍教室里的学习通签到码：先识别（只显示活动编号，不直接签），确认账号后点「确认签到」。二维码会话只放内存，10 分钟过期。</p>
    <button class="btn btn-primary btn-block" id="btn-qr-camera">拍照签到</button>
    <button class="btn btn-block" id="btn-qr-album">从相册选择</button>
    ${qrImageUrl ? `<img class="qr-preview" src="${qrImageUrl}" />` : ''}
    ${qrToken ? `
      <div class="kv"><span>活动编号</span><span>${esc(qrAid || '（码里没有 aid，按待处理签到匹配）')}</span></div>
      <div class="kv"><span>会话密钥</span><span>${esc(qrEncMasked)}</span></div>
      <label>用以下账号签到</label>
      ${accounts.map((a) => `
        <label class="check"><input type="checkbox" data-qr-acc="${esc(a.username)}" ${qrSelected.has(a.username) ? 'checked' : ''} /> ${esc((a as any).name || a.username)}（${esc(a.username)}）</label>`).join('')}
      <button class="btn btn-primary btn-block" id="btn-qr-confirm">确认签到</button>
    ` : ''}
    <div id="qr-result"></div>
  </div>
  <div class="card">
    <h3>说明</h3>
    <p>位置签到、手势签到不在扫码页处理：位置签到由检测到活动后自动按教师坐标 + 漂移提交；手势/拍照签到请在学习通 App 里手动完成。</p>
  </div>`
}

// —— 我的页 ——
function renderMine(): string {
  const cfg = engine.getConfig()
  const accounts = cfg?.accounts || []
  const locs = engine.getCommonLocations()
  const tt = engine.getTimetableInfo()
  const ttStatus = engine.getTimetableStatusInfo()
  const courses = engine.getCourses()
  return `
  <div class="card">
    <h3>账号</h3>
    ${accounts.map((a) => `
      <div class="list-item">
        <div class="row">
          <div><div class="t">${esc((a as any).name || a.username)}</div><div class="s">${esc(a.username)}${(a as any).schoolname ? ` · ${esc((a as any).schoolname)}` : ''}</div></div>
          <button class="btn btn-danger" data-del-acc="${esc(a.username)}">删除</button>
        </div>
      </div>`).join('') || '<p>尚未添加账号</p>'}
    <label>手机号 / 学号</label>
    <input id="acc-user" placeholder="学习通账号" autocomplete="off" />
    <label>密码</label>
    <input id="acc-pass" type="password" placeholder="学习通密码（加密存储，不上传）" />
    <button class="btn btn-primary btn-block" id="btn-add-acc">添加账号并登录</button>
    <p>密码经 AES 加密后存 config.yaml，密钥在系统安全存储（Keychain / Keystore）。桌面 DPAPI 密文在手机上读不出来，需重新输入一次密码。</p>
  </div>
  <div class="card">
    <h3>常用位置（位置签到优先用）</h3>
    ${locs.map((l) => `
      <div class="list-item"><div class="row">
        <div><div class="t">${esc(l.name)}</div><div class="s">${esc(l.address || '')} · ${l.lat}, ${l.lon}</div></div>
        <button class="btn btn-danger" data-del-loc="${esc(l.id)}">删除</button>
      </div></div>`).join('') || '<p>暂无常用位置</p>'}
    <label>名称</label><input id="loc-name" placeholder="如：教学楼 A101" />
    <label>地址</label><input id="loc-addr" placeholder="地址（可空）" />
    <div class="row">
      <div style="flex:1"><label>纬度</label><input id="loc-lat" placeholder="lat" inputmode="decimal" /></div>
      <div style="flex:1"><label>经度</label><input id="loc-lon" placeholder="lon" inputmode="decimal" /></div>
    </div>
    <button class="btn btn-block" id="btn-loc-gps">用本机 GPS 填充经纬度</button>
    <button class="btn btn-primary btn-block" id="btn-add-loc">添加常用位置</button>
  </div>
  <div class="card">
    <h3>课表（课表模式用）</h3>
    <p>已填 ${ttStatus.filled}/${ttStatus.total} 格${ttStatus.complete ? '（已填满）' : `，还差 ${ttStatus.total - ttStatus.filled} 格；未填满的课表不会保存（填一半比没填更危险）`}</p>
    <div class="tt-grid">
      <div class="h"></div>${WEEKDAYS.map((d) => `<div class="h">${WEEKDAY_NAMES[d]}</div>`).join('')}
      ${SLOTS.map((s) => `
        <div class="tt-slot">${s.label}<br/>${s.startText}</div>
        ${WEEKDAYS.map((d) => {
          const cur = (tt[String(d)] || [])[s.index] || ''
          return `<select data-tt="${d}:${s.index}">
            <option value="">—</option>
            ${courses.map((c) => `<option value="${esc(c.courseId)}" ${String(cur) === String(c.courseId) ? 'selected' : ''}>${esc(c.courseName)}</option>`).join('')}
          </select>`
        }).join('')}
      `).join('')}
    </div>
    <button class="btn btn-block" id="btn-tt-save">保存课表</button>
    <button class="btn btn-block" id="btn-tt-autofill">按签到观测自动填充剩余空格</button>
  </div>
  <div class="card">
    <h3>设置</h3>
    <label>轮询间隔（秒，默认 30）</label>
    <input id="set-poll" type="number" min="10" value="${Math.round(((cfg?.listener as any)?.pollInterval || 30000) / 1000)}" />
    <label class="check"><input type="checkbox" id="set-drift" ${(cfg?.checkin as any)?.antiDetect?.gpsDrift ? 'checked' : ''} /> 位置签到 GPS 漂移（防检测）</label>
    <button class="btn btn-block" id="btn-save-settings">保存设置（重启监听生效）</button>
    <p>移动端不支持代理：config 里的代理设置会被忽略。</p>
  </div>
  <div class="card">
    <h3>关于</h3>
    <p>学习通自动签到 3.15.0-test · 纯开源，无广告、无会员、无付费墙。</p>
    <p>签到引擎与桌面版共用同一份代码；检测不到签到时请先确认：账号 Cookie 有效、课程在监听列表、检测模式正确。</p>
  </div>`
}

function render(): void {
  // 正在输入时不重绘，避免焦点丢失
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) return
  renderStatus()
  const el = page()
  el.innerHTML =
    tab === 'sign' ? renderSign() : tab === 'courses' ? renderCourses() : tab === 'qr' ? renderQr() : renderMine()
  bindPage()
}

function bindPage(): void {
  // 检测模式切换
  page().querySelectorAll('[data-mode]').forEach((b) => {
    b.addEventListener('click', async () => {
      const m = (b as HTMLElement).dataset['mode'] as engine.DetectionMode
      busy = true
      render()
      try {
        await engine.setMode(m)
        toast(`已切换：${engine.MODE_LABEL[m]}`)
      } catch (e: any) {
        toast(`切换失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  })
  // 立即扫描
  const scanBtn = $('#btn-scan')
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      busy = true
      render()
      try {
        await engine.scanOnce('手动扫描')
        toast('扫描完成')
      } catch (e: any) {
        toast(`扫描失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 刷新课程
  page().querySelectorAll('#btn-refresh-courses').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await engine.refreshCourses()
        toast('课程列表已刷新')
      } catch (e: any) {
        toast(`刷新失败：${e.message}`)
      }
      render()
    })
  })
  // 课程监听开关
  page().querySelectorAll('[data-watch]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const id = (cb as HTMLElement).dataset['watch']!
      const checked = (cb as HTMLInputElement).checked
      const set = new Set(cfg.watchCourses || [])
      if (checked) set.add(id)
      else set.delete(id)
      cfg.watchCourses = [...set]
      engine.saveConfig()
      toast(checked ? '已加入监听' : '已取消监听')
    })
  })
  // 扫码
  const camBtn = $('#btn-qr-camera')
  if (camBtn) camBtn.addEventListener('click', () => void pickQr(CameraSource.Camera))
  const albumBtn = $('#btn-qr-album')
  if (albumBtn) albumBtn.addEventListener('click', () => void pickQr(CameraSource.Photos))
  page().querySelectorAll('[data-qr-acc]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const u = (cb as HTMLElement).dataset['qr-acc']!
      if ((cb as HTMLInputElement).checked) qrSelected.add(u)
      else qrSelected.delete(u)
    })
  })
  const confirmBtn = $('#btn-qr-confirm')
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      if (!qrToken) return
      const users = [...qrSelected]
      if (!users.length) {
        toast('请至少选一个账号')
        return
      }
      busy = true
      render()
      try {
        const results = await engine.confirmQrSign(qrToken, users)
        const box = $('#qr-result')
        if (box) {
          box.innerHTML = results.map((r) => `<div class="list-item"><div class="t">${esc(r.accountName)} <span class="pill ${r.success ? 'pill-ok' : 'pill-bad'}">${r.success ? '成功' : '失败'}</span></div><div class="s">${esc(r.message)}</div></div>`).join('')
        }
        if (results.every((r) => r.success)) {
          qrToken = null
          qrAid = ''
          qrEncMasked = ''
        }
      } catch (e: any) {
        toast(`签到失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  // 我的：账号
  const addAcc = $('#btn-add-acc')
  if (addAcc) {
    addAcc.addEventListener('click', async () => {
      const u = ($('#acc-user') as HTMLInputElement).value.trim()
      const p = ($('#acc-pass') as HTMLInputElement).value
      if (!u || !p) {
        toast('请填写账号和密码')
        return
      }
      busy = true
      render()
      try {
        const name = await engine.addAccount(u, p)
        toast(`已添加：${name}`)
      } catch (e: any) {
        toast(`登录失败：${e.message}`)
      } finally {
        busy = false
        render()
      }
    })
  }
  page().querySelectorAll('[data-del-acc]').forEach((b) => {
    b.addEventListener('click', async () => {
      await engine.removeAccount((b as HTMLElement).dataset['del-acc']!)
      toast('账号已删除')
      render()
    })
  })
  // 我的：常用位置
  const gpsBtn = $('#btn-loc-gps')
  if (gpsBtn) {
    gpsBtn.addEventListener('click', async () => {
      const pos = await engine.getDevicePosition()
      if (!pos) {
        toast('定位失败：请检查定位权限')
        return
      }
      ;($('#loc-lat') as HTMLInputElement).value = String(pos.lat)
      ;($('#loc-lon') as HTMLInputElement).value = String(pos.lon)
      toast('已填入本机 GPS')
    })
  }
  const addLoc = $('#btn-add-loc')
  if (addLoc) {
    addLoc.addEventListener('click', () => {
      const name = ($('#loc-name') as HTMLInputElement).value.trim()
      const lat = parseFloat(($('#loc-lat') as HTMLInputElement).value)
      const lon = parseFloat(($('#loc-lon') as HTMLInputElement).value)
      const address = ($('#loc-addr') as HTMLInputElement).value.trim()
      if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
        toast('请填写名称和正确的经纬度')
        return
      }
      engine.addCommonLocationInput({ name, address, lat, lon })
      toast('常用位置已添加')
      render()
    })
  }
  page().querySelectorAll('[data-del-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      engine.removeCommonLocation((b as HTMLElement).dataset['del-loc']!)
      toast('已删除')
      render()
    })
  })
  // 我的：课表
  const ttSave = $('#btn-tt-save')
  if (ttSave) {
    ttSave.addEventListener('click', () => {
      const input: Record<string, (string | null)[]> = {}
      for (const d of WEEKDAYS) input[String(d)] = SLOTS.map(() => null)
      page().querySelectorAll('[data-tt]').forEach((sel) => {
        const [d, s] = (sel as HTMLElement).dataset['tt']!.split(':')
        const v = (sel as HTMLSelectElement).value || null
        input[d][Number(s)] = v
      })
      const r = engine.saveTimetableInput(input)
      toast(r.message || (r.ok ? '课表已保存' : '保存失败'))
      render()
    })
  }
  const ttAuto = $('#btn-tt-autofill')
  if (ttAuto) {
    ttAuto.addEventListener('click', () => {
      const courses = engine.getCourses()
      const nameOf = (id: string) => courses.find((c) => String(c.courseId) === id)?.courseName || id
      const r = suggestFromObservations(getObservations(), nameOf)
      const res = engine.saveTimetableInput(r.table)
      toast(`${res.message || ''}（本次填了 ${r.filled} 格）`)
      render()
    })
  }
  // 我的：设置
  const saveSet = $('#btn-save-settings')
  if (saveSet) {
    saveSet.addEventListener('click', async () => {
      const cfg = engine.getConfig()
      if (!cfg) return
      const sec = parseInt(($('#set-poll') as HTMLInputElement).value, 10)
      if (!Number.isNaN(sec) && sec >= 10) (cfg.listener as any).pollInterval = sec * 1000
      ;(cfg.checkin as any).antiDetect.gpsDrift = ($('#set-drift') as HTMLInputElement).checked
      engine.saveConfig()
      await engine.setMode(engine.getStatus().mode)
      toast('设置已保存')
      render()
    })
  }
}

async function pickQr(source: CameraSource): Promise<void> {
  try {
    const photo = await Camera.getPhoto({
      quality: 85,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source,
    })
    if (!photo.base64String) {
      toast('未拿到图片')
      return
    }
    const bin = atob(photo.base64String)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    qrImageUrl = `data:image/${photo.format || 'jpeg'};base64,${photo.base64String}`
    const prev = await engine.decodeQrImage(bytes.buffer)
    qrToken = prev.token
    qrAid = prev.aid || ''
    qrEncMasked = prev.encMasked
    const cfg = engine.getConfig()
    qrSelected = new Set((cfg?.accounts || []).map((a) => a.username))
    render()
  } catch (e: any) {
    if (String(e?.message || '').includes('cancel')) return
    toast(`识别失败：${e.message}`)
    render()
  }
}

async function boot(): Promise<void> {
  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => {
      tab = (b as HTMLElement).dataset['tab'] as Tab
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b))
      render()
    })
  })
  engine.onEngineChange(() => render())
  try {
    await engine.bootEngine()
  } catch (e: any) {
    const text = $('#status-text')
    if (text) text.textContent = `启动失败：${e.message}`
    console.error(e)
  }
  render()
}

document.addEventListener('DOMContentLoaded', () => {
  void boot()
})
