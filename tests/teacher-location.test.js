/**
 * 「老师最近发布签到的位置」回归测试：
 * 1. 位置签到被发现时把老师发布的坐标记下来（每门课只留最近一次）；
 * 2. 待处理卡片点「选择位置」时，地图以老师的位置为中心并标出来；
 * 3. 课程里设置预设位置时，显示最近老师发布的位置，可一键填入。
 *
 * 不联网、不碰真实账号：存储用临时目录实测，引擎与界面用源码断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const build = (...p) => path.join(repoRoot, 'build', ...p)
const mobileSrc = (...p) => path.join(repoRoot, 'mobile', 'src', ...p)

const readSource = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cx-teacher-'))
}

const teacher = require(build('providers', 'teacher-locations.js'))

test('老师位置：记录后能按课程读回，同一门课只留最近一次', () => {
  const dir = tempDir()
  assert.equal(teacher.getTeacherLocation(dir, 606), null)

  assert.equal(
    teacher.recordTeacherLocation(dir, {
      courseId: 606,
      courseName: '606',
      aid: '3000188825850',
      lat: 27.7,
      lon: 112.0,
      address: '教学楼 A',
      range: '50',
    }),
    true,
  )
  const first = teacher.getTeacherLocation(dir, 606)
  assert.ok(first)
  assert.equal(first.address, '教学楼 A')
  assert.equal(first.range, '50')
  assert.equal(first.aid, '3000188825850')
  // 数字与字符串课程编号互通
  assert.ok(teacher.getTeacherLocation(dir, '606'))

  // 同一门课再发一次：只留最近这一条
  teacher.recordTeacherLocation(dir, { courseId: '606', courseName: '606', aid: '3000188807523', lat: 27.8, lon: 112.1 })
  const latest = teacher.getTeacherLocation(dir, 606)
  assert.equal(latest.aid, '3000188807523')
  assert.equal(latest.lat, 27.8)
  assert.equal(teacher.listTeacherLocations(dir).length, 1)

  // 另一门课各记各的
  teacher.recordTeacherLocation(dir, { courseId: 707, lat: 28, lon: 113 })
  assert.equal(teacher.listTeacherLocations(dir).length, 2)
  assert.equal(teacher.getTeacherLocation(dir, 606).aid, '3000188807523')
})

test('老师位置：坐标非法直接拒绝，不写盘', () => {
  const dir = tempDir()
  assert.equal(teacher.recordTeacherLocation(dir, { courseId: 1, lat: NaN, lon: 112 }), false)
  assert.equal(teacher.recordTeacherLocation(dir, { courseId: 1, lat: 27.7, lon: 999 }), false)
  assert.equal(teacher.recordTeacherLocation(dir, { courseId: '', lat: 27.7, lon: 112 }), false)
  assert.equal(teacher.listTeacherLocations(dir).length, 0)
  assert.equal(fs.existsSync(path.join(dir, 'teacher-locations.json')), false)
})

test('老师位置：文件损坏时从空记录开始并保留原件', () => {
  const dir = tempDir()
  const file = path.join(dir, 'teacher-locations.json')
  fs.writeFileSync(file, '{ 不是 JSON')
  assert.deepEqual(teacher.listTeacherLocations(dir), [])
  assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('teacher-locations.json.corrupt-')))
})

test('mobile/src/engine.ts：发现位置签到时记下老师发布的坐标', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes("from '../../src/providers/teacher-locations'"))
  assert.ok(source.includes('export function getTeacherLocation('), '界面要能按课程读到老师的位置')
  assert.ok(source.includes('recordTeacherLocation(DATA_DIR'), '发现位置签到时要记下来')
  assert.ok(
    source.includes("if (checkinInfo.type === 'location' || checkinInfo.requireLocation) {"),
    '位置签到与要求位置的二维码签到要记老师发布的信息（普通签到不记）',
  )
  assert.ok(
    source.includes('...(g ? { lat: g.lat, lon: g.lon } : {})'),
    '老师没选点（只有地址）时不带坐标，只记地址与范围',
  )
  assert.ok(source.includes('bd09ToGcj02(t.lat, t.lon)'), '服务端下发的百度坐标要换算成高德口径再存')
})

test('mobile/src/engine.ts：启动时给待处理签到补记老师地址与范围', () => {
  const source = readSource(mobileSrc('engine.ts'))
  assert.ok(source.includes('export async function hydratePendingTeacherInfo('), '要有补记老师信息的入口')
  assert.ok(source.includes('void hydratePendingTeacherInfo()'), '启动后要补记一次')
  assert.ok(source.includes('detail.teacherAddress || loc?.address'), '补记要读老师地址')
  assert.ok(source.includes('detail.teacherRange || loc?.range'), '补记要读可签到范围')
  // 已经有地址或范围的不用再读详情
  assert.ok(source.includes('if (known && (known.address || known.range)) continue'), '已有老师信息不重复补记')
})

test('mobile/src/location-picker.ts：地图标出参考点（老师的位置）并能一键对准', () => {
  const source = readSource(mobileSrc('location-picker.ts'))
  assert.ok(source.includes('reference?:'), '选点器要支持参考点')
  assert.ok(source.includes('lp-ref'), '地图上要有参考点标记')
  assert.ok(source.includes('data-lp-ref'), '列表里要有「对准这里」那一行')
  assert.ok(source.includes('overlaysEl.append(pin, dot, refDot, locateBtn, attrib)'), '参考点标记要挂到地图浮层上')
  // 没有 initial 时以参考点为中心开图，且不先跑去定位
  assert.ok(source.includes('if (!opts.initial && !opts.device && !ref && opts.requestDevice)'))
})

test('mobile/src/app.ts：卡片选位置与课程预设都带上老师的位置', () => {
  const source = readSource(mobileSrc('app.ts'))
  const pending = source.slice(source.indexOf('async function pickLocationForPending'), source.indexOf('function renderCheckin'))
  assert.ok(pending.includes('teacherReference(item?.courseId)'), '卡片选位置要取这门课老师的位置')
  assert.ok(pending.includes('reference: ref'), '选点器要收到参考点')
  assert.ok(pending.includes('initial: ref ?'), '地图以老师的位置为中心打开')
  assert.ok(source.includes('id="btn-preset-use-teacher"'), '课程预设页要有「用这个位置」')
  assert.ok(source.includes('最近老师发布签到的位置'), '课程预设页要显示老师的位置')
  assert.ok(source.includes("teacherReference(sheetState.courseId)"), '课程预设的地图也要标出老师的位置')
})
