// 桌面首屏（v3.15.3 Windows lane）：今日课表、打开学习通、键盘操作。
// 只测桌面端 console-ui，不碰 mobile/*。今日课表用固定时间（周一 09:00）
// 跑在 JSDOM 里，避免随真实星期/时刻漂移。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')
const { getConsolePage } = require('../build/server/console-ui')

const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
  const times = [['07:30', '08:45'], ['08:45', '10:00'], ['10:00', '11:15'], ['11:15', '12:30'], ['14:00', '15:45'], ['15:45', '17:30'], ['17:30', '19:15'], ['19:15', '21:00']][i]
  return { index: i, half: i < 4 ? 'morning' : 'afternoon', label: '第' + (i + 1) + '节', startText: times[0], endText: times[1] }
})

function timetablePayload(filled) {
  const row = filled ? Array(8).fill('c1') : Array(8).fill(null)
  return {
    ok: true,
    table: { 1: row.slice(), 2: row.slice(), 3: row.slice(), 4: row.slice(), 5: row.slice() },
    slots: SLOTS,
    weekdays: [1, 2, 3, 4, 5].map((d) => ({ value: d, name: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d] })),
    courses: [{ courseId: 'c1', courseName: '高等数学', teacherName: '王老师' }],
    status: { total: 40, filled: filled ? 40 : 0, complete: filled },
  }
}

/** 搭一个只含首屏新功能所需元素的 JSDOM，并跑今日课表切片脚本。 */
function setup(options = {}) {
  const dom = new JSDOM(
    '<div id="todayMeta"></div><div id="todayList"></div><span id="todayNext"></span>' +
    '<button id="todayGoSchedule"></button><button id="btnOpenChaoxing"></button>' +
    '<div class="modal-mask" id="updateModal"></div><div class="modal-mask" id="qrModal"></div>',
    { runScripts: 'outside-only', url: 'http://127.0.0.1:3456/' },
  )
  const { window } = dom
  // 固定时间：2026-12-07 周一 09:00（第 2 节进行中，下一节 10:00 开始）。
  const RealDate = window.Date
  window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 7, 9, 0, 0])) }
    static now() { return new RealDate(2026, 11, 7, 9, 0, 0).getTime() }
  }
  window.$ = (id) => window.document.getElementById(id)
  window.esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const toasts = []
  window.toast = (msg) => { toasts.push(String(msg)) }
  const shown = []
  window.show = (v) => { shown.push(v) }
  window.hideUpdHover = () => {}
  const opened = []
  window.open = (url) => { opened.push(String(url)); return null }
  window.apiFetch = (url) => {
    if (url === '/api/timetable') {
      if (options.timetableFails) return Promise.reject(new Error('服务未响应'))
      return Promise.resolve({ json: async () => timetablePayload(options.filled !== false) })
    }
    if (url === '/api/schedule') return Promise.resolve({ json: async () => ({ ok: true, schedule: [{ courseId: 'c1', courseName: '高等数学' }] }) })
    throw new Error('Unexpected request: ' + url)
  }
  if (options.appCtl) window.appCtl = options.appCtl
  const source = fs.readFileSync(path.join(__dirname, '../src/server/console-ui.ts'), 'utf8')
  const script = source.slice(source.indexOf('  /* ===== 首屏今日课表'), source.indexOf('  /* ===== 软件更新 ===== */'))
  assert.ok(script.length > 1000, '今日课表切片未取到')
  window.eval(script)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  return { dom, window, toasts, shown, opened, settle }
}

test('首屏渲染出今日课表：当前节高亮、下一节带倒计时', async () => {
  const { window, settle } = setup()
  await settle()
  assert.match(window.$('todayMeta').textContent, /周一 · 已填 40\/40 格/)
  assert.match(window.$('todayList').textContent, /高等数学/)
  assert.match(window.$('todayList').textContent, /正在上课/)
  assert.match(window.$('todayNext').textContent, /正在上：高等数学（第2节，10:00 下课）/)
  const rows = window.document.querySelectorAll('.today-row')
  assert.equal(rows.length, 8)
  assert.ok(rows[1].classList.contains('is-now'))
  assert.ok(rows[2].classList.contains('is-next'))
})

test('首屏今日课表：未导入时给出去课表页的下一步，不展示空白时间轴', async () => {
  const { window, settle } = setup({ filled: false })
  await settle()
  assert.match(window.$('todayMeta').textContent, /未导入课表/)
  assert.match(window.$('todayList').textContent, /未导入课表/)
  assert.match(window.$('todayNext').textContent, /去课表页/)
})

test('首屏今日课表：加载失败时说明原因并指向课表页', async () => {
  const { window, settle } = setup({ timetableFails: true })
  await settle()
  assert.match(window.$('todayMeta').textContent, /加载失败/)
  assert.match(window.$('todayList').textContent, /今日课表加载失败/)
})

test('打开学习通（浏览器退路）：在系统浏览器打开官方登录页并提示去 App 本人签到', async () => {
  const { window, opened, toasts, settle } = setup()
  await settle()
  window.$('btnOpenChaoxing').click()
  assert.deepEqual(opened, ['https://i.chaoxing.com'])
  assert.match(toasts.join('\n'), /浏览器打开官方学习通网页版/)
})

test('打开学习通（Electron 桥）：经主进程打开成功后给反馈', async () => {
  const { window, toasts, settle } = setup({ appCtl: { openChaoxing: async () => ({ ok: true, url: 'https://i.chaoxing.com' }) } })
  await settle()
  window.$('btnOpenChaoxing').click()
  await settle()
  assert.match(toasts.join('\n'), /已打开官方学习通，请在里面本人完成签到/)
})

test('键盘操作：Alt+3 切到课表，Esc 关闭更新弹窗', async () => {
  const { window, shown, settle } = setup()
  await settle()
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '3', altKey: true, bubbles: true }))
  assert.deepEqual(shown, ['schedule'])
  window.$('updateModal').classList.add('show')
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(window.$('updateModal').classList.contains('show'), false)
})

test('首屏文案与结构：账号不在首屏，版本/诊断留在设置页，更新文案写明安装向导', () => {
  const html = getConsolePage({
    version: '3.15.2', mode: 'hybrid', port: 3456,
    accounts: [{ username: '13800000000', name: '测试账号', schoolname: '测试大学' }],
    courses: [], watchCourses: [], trend: [], recent: [],
    recordCount: 0, successCount: 0, failCount: 0,
    todayStats: { total: 0, success: 0, fail: 0 },
  }, 'test-token', { scriptNonce: 'test-nonce' })
  assert.ok(html.includes('id="btnOpenChaoxing"'), '有「打开学习通」主按钮')
  assert.ok(html.includes('id="todayList"'), '有今日课表容器')
  assert.ok(!html.includes('id="accountsBox"'), '首屏不再放账号卡片')
  assert.ok(html.includes('签到请在学习通 App 内本人完成'), '首屏写明签到由本人在官方 App 完成')
  assert.ok(html.includes('data-pane="account"'), '账号管理仍在设置页')
  assert.ok(html.includes('id="updateCheckBtn"'), '版本检查仍在设置页关于区')
  assert.ok(html.includes('打开安装向导'), '更新文案写明下载完成后打开安装向导')
  assert.ok(html.includes('正在检查更新'), '更新「检查中」状态有文案')
  assert.ok(html.includes('当前版本可继续使用'), '更新失败文案写明旧版本可继续使用')
  assert.ok(html.includes('Alt+1~6'), '导航注明键盘快捷键')
})
