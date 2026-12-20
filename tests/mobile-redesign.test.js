/**
 * 移动端重设计回归测试（2026-12-07，v4.0 靛蓝设计系统 · 3 Tab）。
 *
 * 断言重设计的关键结构确实进了打包产物：模式切换 UI 已删（IM-only）、
 * 深/浅两档主题、底部弹层与确认弹窗、课程配色、导航标签与监听状态。
 * 办法与 mobile-beta3-polish.test.js 一致：先 build-web 打出真实 www/ 再断言。
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const mobileRoot = path.join(repoRoot, 'mobile')

function buildWebOnce() {
  const build = spawnSync(process.execPath, ['scripts/build-web.mjs'], {
    cwd: mobileRoot,
    encoding: 'utf-8',
  })
  assert.equal(build.status, 0, `build-web 失败：${build.stderr || build.stdout}`)
  const rawJs = fs.readFileSync(path.join(mobileRoot, 'www', 'app.js'), 'utf-8')
  // 2026-12-10 起产物是 ESM 分包：断言要覆盖入口 + 全部 chunk
  const js = fs
    .readdirSync(path.join(mobileRoot, 'www'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(mobileRoot, 'www', f), 'utf-8'))
    .join('\n')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  void rawJs
  return {
    css: fs.readFileSync(path.join(mobileRoot, 'www', 'styles.css'), 'utf-8'),
    html: fs.readFileSync(path.join(mobileRoot, 'www', 'index.html'), 'utf-8'),
    js,
    // 2026-12-10 起正式版开了 JS 压缩：函数名会被混淆，逻辑类断言改读源码，
    // 产物里只断言压缩后仍然存在的字符串（文案、DOM 契约、选择器、存储键）。
    engineSrc: fs.readFileSync(path.join(mobileRoot, 'src', 'engine.ts'), 'utf-8'),
    appSrc: fs.readFileSync(path.join(mobileRoot, 'src', 'app.ts'), 'utf-8'),
    navSrc: fs.readFileSync(path.join(mobileRoot, 'src', 'ui-navigation.ts'), 'utf-8'),
  }
}

let out
test('重设计：检测方式单选 UI 已删（IM-only），底层 setMode 不动', () => {
  out = buildWebOnce()
  assert.ok(!out.js.includes('[data-mode]'), 'bundle 里还有 [data-mode] 绑定（模式切换 UI 没删干净）')
  assert.ok(!out.js.includes('data-mode="'), 'bundle 里还有 data-mode 属性（模式切换 UI 没删干净）')
  // 注意：「检测方式」四个字还在安全模式提示文案里（“把检测方式重置为混合”），那是事实陈述，不是切换 UI，不断言
  // 底层不动：engine.setMode 还在（设置保存后重启监听还在用）
  assert.ok(out.js.includes('setMode'), 'bundle 里找不到 setMode（底层被误删了）')
})

test('重设计：深/浅两档主题（data-theme + localStorage voyra-theme）', () => {
  assert.ok(out.css.includes('[data-theme="dark"]'), 'styles.css 没有深色档 [data-theme="dark"]')
  assert.ok(out.css.includes('--bg-canvas: #FFFFFF'), 'styles.css 没有浅色档画布')
  assert.ok(out.js.includes('voyra-theme'), 'bundle 里没有 voyra-theme 主题存储键')
  assert.ok(out.js.includes('data-theme'), 'bundle 里没有 data-theme 切换逻辑')
  assert.ok(out.html.includes('theme-init.js'), 'index.html 没有首屏前主题预设脚本')
  assert.ok(out.js.includes('跟随系统'), 'bundle 里没有「跟随系统」主题档')
})

test('重设计：底部弹层与确认弹窗结构在产物里', () => {
  // 壳层是静态骨架，弹层根节点由 app.ts 运行时创建（index.html 里不再有 #sheet-root）
  assert.ok(out.js.includes('sheet-root'), 'bundle 里没有 #sheet-root 弹层根节点创建逻辑')
  assert.ok(out.css.includes('.sheet-handle'), 'styles.css 没有弹层把手 .sheet-handle')
  assert.ok(out.css.includes('.sheet-foot'), 'styles.css 没有弹层吸底按钮区 .sheet-foot')
  assert.ok(out.css.includes('.modal-card'), 'styles.css 没有确认弹窗 .modal-card')
  assert.ok(out.js.includes('删除账号？'), 'bundle 里没有删除账号确认弹窗文案')
  assert.ok(out.js.includes('删除预设位置？'), 'bundle 里没有删除预设位置确认弹窗文案')
})

test('重设计：主色 token 与课程配色', () => {
  for (const c of ['#1a73e8', '#a8c7fa', '#5558cf', '#10b981', '#0ea5e9', '#f59e0b', '#ef4444']) {
    assert.ok(out.css.toLowerCase().includes(c), `styles.css 缺少色值 ${c}`)
  }
  assert.ok(out.js.includes('--course-c'), 'bundle 里没有课程色变量 --course-c')
  // 2026-12-08：课程页只留课程列表，「今日课表」整块删掉（用户明确要求）
  for (const gone of ['今日课表', '今天没课', 'data-countdown', '分钟后开始', '编辑课表']) {
    assert.ok(!out.js.includes(gone), `bundle 里还残留「${gone}」（今日课表应已删除）`)
  }
  assert.ok(out.js.includes('运行日志'), 'bundle 里没有归入诊断的「运行日志」')
  // 签到优先：首页两大签到入口在壳里，监听状态在 bundle 里
  for (const s of ['课程签到位置', '扫码签到']) {
    assert.ok(out.html.includes(s), `index.html 缺少签到页关键入口：${s}`)
  }
  for (const s of ['正在守护签到', '签到通道还没连上']) {
    assert.ok(out.js.includes(s), `bundle 里缺少签到页关键逻辑：${s}`)
  }
  // 扫码：全屏取景框 + 自动识别（微信式），不再是三个按钮
  assert.ok(out.js.includes('getUserMedia'), 'bundle 里没有实时取景（getUserMedia）')
  assert.ok(out.js.includes('scan-confirm'), 'bundle 里没有识别成功后的确认卡')
  assert.ok(!out.js.includes('收起扫码台'), 'bundle 里还有「收起扫码台」（旧的三按钮扫码台应已删除）')
  // 添加账号：居中对话框 + 密码显隐
  assert.ok(out.js.includes('btn-pass-toggle'), 'bundle 里没有密码显隐切换')
  assert.ok(out.css.includes('.dialog'), 'styles.css 没有居中对话框 .dialog')
  // 只走 IM 推送：不轮询、不课表触发，也没有「立即检测待签任务」
  assert.ok(!out.html.includes('立即检测待签任务'), 'index.html 还有「立即检测待签任务」按钮')
  assert.ok(!out.js.includes('立即检测待签任务'), 'bundle 里还有「立即检测待签任务」')
  assert.ok(!out.js.includes('PollListener'), 'bundle 里还打包了轮询监听器（移动端应只走 IM）')
  assert.ok(!out.js.includes('scanOnce'), 'bundle 里还有手动扫描入口')
  assert.ok(out.js.includes('检测方式：IM 推送'), 'bundle 里没有 IM-only 的启动日志')
  // 普通签到与拍照签到已彻底去掉：界面与包里都不许再有入口或引导
  assert.ok(!out.html.includes('拍照签到'), 'index.html 还有拍照签到入口')
  assert.ok(!out.html.includes('普通 / 扫码 / 签到码'), 'index.html 还有普通签到入口')
  assert.ok(!out.js.includes('本应用不代签'), 'bundle 里还有拍照签到引导弹层')
  assert.ok(!out.js.includes('chaoxing://'), 'bundle 里还有学习通跳转链接（拍照签到引导应已移除）')
  // 引擎层：只代签位置与二维码；普通、拍照、手势等不支持的类型一律不处理（不签、不提醒）
  assert.ok(out.js.includes('是普通签到，本应用不处理'), 'bundle 里没有普通签到拦截逻辑')
  assert.ok(out.js.includes('是拍照签到，本应用不处理'), 'bundle 里没有拍照签到拦截逻辑')
  // 手势签到已下线：不保留微信端取码、待确认卡片、九宫格入口与样式
  assert.ok(!out.js.includes('mobilewx.chaoxing.com'), 'bundle 不应再包含微信端手势页')
  assert.ok(!out.js.includes('data-pending-gesture'), 'bundle 不应残留手势签到按钮')
  assert.ok(!out.js.includes('开始手势签到'), 'bundle 不应残留手势签到文案')
  assert.ok(!out.js.includes('输入手势') && !out.js.includes('确认并签到'), 'bundle 不应残留手势输入弹层')
  assert.ok(!out.css.includes('.gesture-pad'), 'styles.css 不应残留手势九宫格样式')
  assert.ok(!out.engineSrc.includes('signPendingGesture'), 'engine.ts 不应残留手势签到入口')
  assert.ok(!out.engineSrc.includes('gestureCheckin'), 'engine.ts 不应残留手势签到流程')
  assert.ok(!out.appSrc.includes('startPendingGesture'), 'app.ts 不应残留手势签到处理逻辑')
  assert.ok(!out.js.includes('手势签到需确认') && !out.js.includes('手势需确认'), 'bundle 文案不应再宣称手势需确认后签到')
  assert.ok(!out.js.includes('立即扫描'), 'bundle 里还有「立即扫描」（应用内自动签到流程没拆掉）')
})

test('位置预设：全屏地图选点（对齐微信「发送位置」）', () => {
  // 两个表单（课程预设 / 常用位置）都有打开选点器的入口
  assert.ok(out.js.includes('data-loc-pick'), 'bundle 里没有「打开地图选点」入口')
  assert.ok(out.js.includes('lp-sheet'), 'bundle 里没有全屏选点器骨架')
  // 全屏骨架：顶部取消 / 完成、中心图钉、底部搜索与列表
  for (const s of ['lp-cancel', 'lp-done', 'lp-pin', 'lp-search', 'lp-list', 'lp-device-dot']) {
    assert.ok(out.js.includes(s), `bundle 里缺少全屏选点器的 ${s}`)
  }
  // 高德免 key 瓦片（国内 CDN；之前用的 Esri 深灰底图国内加载太慢）+ 搜索/反查数据源
  assert.ok(out.js.includes('is.autonavi.com'), 'bundle 里没有高德瓦片源')
  assert.ok(!out.js.includes('World_Dark_Gray_Base'), 'bundle 里还在用 Esri 深灰底图（国内加载太慢，已换成高德瓦片）')
  assert.ok(!out.js.includes('basemaps.cartocdn.com'), 'bundle 里还在用 CARTO（现在返回 API KEY REQUIRED 占位图）')
  assert.ok(out.js.includes('nominatim.openstreetmap.org'), 'bundle 里没有地点搜索服务')
  // 位置只支持地图选点：手输经纬度的备用入口与「用本机 GPS 填充」都已去掉（2026-12-11 用户要求），
  // 选点结果写回隐藏的坐标字段
  assert.ok(!out.js.includes('手动输入经纬度'), 'bundle 里还有手输经纬度的备用入口')
  assert.ok(!out.js.includes('用本机 GPS 填充'), 'bundle 里还有「用本机 GPS 填充经纬度」')
  assert.ok(out.js.includes('preset-lat') && out.js.includes('loc-lat'), 'bundle 里没有承接选点结果的坐标字段')
  // 旧的内嵌小地图已彻底移除
  assert.ok(!out.js.includes('createMapPicker'), 'bundle 里还有旧的内嵌小地图 createMapPicker')
  assert.ok(out.css.includes('.lp-pin'), 'styles.css 没有全屏选点器的图钉样式')
  assert.ok(out.css.includes('.lp-sheet'), 'styles.css 没有全屏选点器的底部面板样式')
  assert.ok(!out.css.includes('.map-picker'), 'styles.css 还有旧内嵌地图样式')
})

test('定位与地图加载：安卓走系统 LocationManager，定位失败说清原因，底图换成高德瓦片', () => {
  const javaDir = path.join(repoRoot, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'liixnglinb', 'chaoxingcheckin')
  const pluginPath = path.join(javaDir, 'LocationPlugin.java')
  assert.ok(fs.existsSync(pluginPath), '缺少 LocationPlugin.java（没有 GMS 的手机定位不了）')
  const plugin = fs.readFileSync(pluginPath, 'utf-8')
  const main = fs.readFileSync(path.join(javaDir, 'MainActivity.java'), 'utf-8')
  const pickerSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'location-picker.ts'), 'utf-8')
  const tileSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'tile-map.ts'), 'utf-8')
  const mapViewSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'map-view.ts'), 'utf-8')

  // 原生插件：系统 LocationManager，不碰 Google Play Services 的融合定位
  assert.ok(plugin.includes('LocationManager'), 'LocationPlugin 没有用系统 LocationManager')
  assert.ok(!plugin.includes('LocationServices'), 'LocationPlugin 还在依赖 Google Play Services')
  assert.ok(main.includes('registerPlugin(LocationPlugin.class)'), 'MainActivity 没有注册 LocationPlugin')

  // 引擎：安卓先走自带插件，失败原因归成四类，权限 / 定位开关这类硬错误不再白等融合定位
  assert.ok(out.engineSrc.includes("registerPlugin<NativeLocationPlugin>('Location')"), 'engine.ts 没有接自带定位插件')
  assert.ok(out.engineSrc.includes('export async function locateDevice'), 'engine.ts 没有 locateDevice（界面拿不到失败原因）')
  assert.ok(out.engineSrc.includes('PERMISSION') && out.engineSrc.includes('TIMEOUT'), 'engine.ts 没有把定位错误归类')
  assert.ok(out.engineSrc.includes('export async function openLocationSettings'), 'engine.ts 没有打开系统设置的入口')

  // 选点器：不再等定位超时才开图；定位失败说清原因并给「去开启」；反查地址有超时上限
  assert.ok(!pickerSrc.includes('LOCATE_TIMEOUT'), '选点器还在等定位超时才开图')
  assert.ok(pickerSrc.includes('LOCATE_GRACE'), '选点器没有「先给定位一小会儿」的宽限')
  assert.ok(pickerSrc.includes('REVERSE_TIMEOUT'), '选点器反查地址没有超时（国内访问 Nominatim 会一直转圈）')
  assert.ok(pickerSrc.includes('data-lp-fix'), '定位失败没有「去开启」入口')
  assert.ok(out.css.includes('.lp-fix'), 'styles.css 没有「去开启」按钮样式')

  // 瓦片：高德（GCJ-02，和对外坐标口径一致），视图层不再做 WGS-84 转换
  assert.ok(tileSrc.includes('is.autonavi.com'), 'tile-map.ts 没有用高德瓦片')
  assert.ok(!tileSrc.includes('arcgisonline.com'), 'tile-map.ts 还在用 Esri 瓦片')
  assert.ok(!mapViewSrc.includes('gcj02ToWgs84'), 'map-view.ts 还在给瓦片视图做 WGS-84 转换（高德瓦片本身就是 GCJ-02）')
})

test('签到提交与卡片布局：按签到页 POST 提交，被定位校验拦下要说清原因；最新签到默认排最上面', () => {
  const engineCore = fs.readFileSync(path.join(repoRoot, 'src', 'core', 'checkin-engine.ts'), 'utf-8')
  const mobileEngine = fs.readFileSync(path.join(mobileRoot, 'src', 'engine.ts'), 'utf-8')
  const appSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'app.ts'), 'utf-8')
  const html = fs.readFileSync(path.join(mobileRoot, 'src', 'index.html'), 'utf-8')

  // 提交方式：签到页是 POST 表单 + Referer + 一组防作弊字段，缺一个就回「签到环境异常」
  assert.ok(engineCore.includes('client.post(API.SIGN_AJAX'), '签到提交还在用 GET（签到页已改成 POST）')
  for (const f of ['locationResult', 'deviceCode', 'vpProbability', 'vpStrategy', 'faceFailConfirmed', 'X-Requested-With']) {
    assert.ok(engineCore.includes(f), `提交参数缺少 ${f}`)
  }
  assert.ok(engineCore.includes('export function humanizeSignResult'), '没有把平台返回翻成人话')

  // 引擎：被客户端定位校验拦下要立刻提醒，并且不再重试 / 不再等随机延迟
  assert.ok(mobileEngine.includes('locationAuthBlocked'), '移动端引擎没有记录「位置签到被平台校验拦截」')
  assert.ok(mobileEngine.includes('位置签到需手动完成'), '被拦下时没有提醒用户去学习通 App 签到')

  // 界面：收到签到的卡片放到「最近签到」里（不再压在「位置签到」上方）；2026-12-16 起最新签到排最上面
  const actionAt = html.indexOf('class="action-row"')
  const headAt = html.indexOf('class="section-head"')
  const pendingAt = html.indexOf('id="pendingList"')
  assert.ok(actionAt >= 0 && headAt > actionAt && pendingAt > headAt, '待处理签到卡片没有挪到「最近签到」下面')
  assert.ok(!appSrc.includes('.reverse()'), '签到记录不应再 reverse 成旧的在上')
  assert.ok(appSrc.includes('Number(b.createdAt || 0) - Number(a.createdAt || 0)'), '待处理卡片没有按最新在前排序')
})

test('回归：登录态缺失与通知刷屏（2026-12-07 手机通知栏被「签到异常」刷屏）', () => {
  // 没有可用 cookie 时：只提醒一次、不重试，并后台尝试恢复登录态
  assert.ok(out.js.includes('本地没有可用登录态'), 'bundle 里没有登录态缺失的保护逻辑')
  assert.ok(out.js.includes('需要重新登录'), 'bundle 里没有「需要重新登录」提醒')
  // 通知节流：同一条 10 分钟内不重复、异常类限流、同一 aid 只提醒一次
  // （压缩后常量名会被混淆，逻辑断言读源码；产物里断言压缩后仍在的文案）
  assert.ok(out.engineSrc.includes('NOTIFY_DEDUPE_MS'), 'engine.ts 里没有通知去重窗口')
  assert.ok(out.engineSrc.includes('ABNORMAL_MAX_PER_WINDOW'), 'engine.ts 里没有异常通知限流')
  assert.ok(out.engineSrc.includes('notifiedAids'), 'engine.ts 里没有按 aid 去重')
  assert.ok(out.js.includes('签到异常'), 'bundle 里没有签到异常提醒文案')
  // 启动与运行时新增账号都要把 cookie 灌进本地存储（getMeta 读 storage，不读 config）
  assert.ok(out.js.includes('registerSession'), 'bundle 里没有把 cookie 灌进本地存储的逻辑')
})

test('重设计：带连字符的 data-* 属性必须用 getAttribute 读（dataset 驼峰陷阱回归）', () => {
  // 2026-12-07 交互验证发现：el.dataset['del-loc'] 在浏览器里是 undefined
  // （dataset 只认驼峰名 delLoc），导致 beta.4 的删除账号/位置、预设编辑、
  // 扫码选账号全部静默失效。属性名本身是契约不能改，改的是读取方式。
  // 注意：esbuild 打包后字符串统一用双引号，所以断言里也用双引号形式
  // 2026-12-08：今日课表与扫码台已删，data-course-day / data-qr-acc 随之消失；
  // 扫码选账号改在 scanner.ts 里用 data-acc（同样走 getAttribute）。
  for (const a of ['data-course-detail', 'data-preset-edit', 'data-del-acc', 'data-del-loc', 'data-acc']) {
    assert.ok(out.js.includes(`getAttribute("${a}")`), `bundle 里没有 getAttribute("${a}")`)
    assert.ok(!out.js.includes(`dataset["${a}"]`), `bundle 里还有 dataset["${a}"]（浏览器里读出来是 undefined）`)
  }
  // 2026-12-16：课程页「监听」勾选框（data-watch）已删除 —— 引擎从不读 watchCourses，
  // 勾选与取消都是空操作，界面上的开关是假的（修复计划 P1-6），所以不再断言它。
  // 上面那批带连字符的属性仍然必须走 getAttribute（dataset 驼峰陷阱）。
})

test('重设计：Tab 与页眉（签到/课程/我的，3 栏 + 监听状态胶囊）', () => {
  assert.equal((out.html.match(/class="nav-label"/g) || []).length, 3, '应有 3 个导航标签')
  assert.ok(out.html.includes('>签到<'), '首个导航标签不是「签到」')
  assert.ok(out.html.includes('>课程<'), '缺少「课程」导航标签')
  assert.ok(out.html.includes('>我的<'), '缺少「我的」导航标签')
  assert.ok(out.html.includes('id="engineStatusPill"'), 'index.html 没有 #engineStatusPill 监听状态胶囊')
  assert.ok(out.js.includes('.bottom-nav .nav-item'), 'bundle 里没有底部导航绑定（选择器）')
  assert.ok(out.navSrc.includes('bindMobileShellNavigation'), 'ui-navigation.ts 里没有 bindMobileShellNavigation')
  // 版本与 D1–D5 启动修复原样保留
  assert.ok(out.js.includes('3.26.12'), 'APP_VERSION 不是 3.26.12')
  assert.ok(out.js.includes('watchdog-slow'), 'bundle 里没有 8 秒看门狗')
  // 安全模式跳转落点、表单行内报错、长课程名不撑破布局
  // 2026-12-08：诊断搬进右上角三个杠的设置页（折叠分组），不再是页内锚点
  assert.ok(out.js.includes('data-set-section'), 'bundle 里没有设置页的折叠分组（data-set-section）')
  assert.ok(out.js.includes('settingsPage'), 'bundle 里没有打开设置页的入口')
  assert.ok(out.html.includes('btnOpenSettings'), 'index.html 没有右上角三个杠设置入口')
  assert.ok(out.js.includes('btn-safe-diag'), 'bundle 里没有安全模式提示条的跳转')
  assert.ok(out.css.includes('.form-err'), 'styles.css 没有表单行内报错 .form-err')
  assert.ok(
    out.css.includes('.course-body {') && out.css.includes('min-width: 0'),
    'styles.css 没有长课程名换行保护（.course-body min-width: 0）',
  )
})
