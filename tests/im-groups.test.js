/**
 * 班级群链路（src/providers/im-groups.ts）的回归测试。
 *
 * 全部为纯函数 / 注入式测试，不依赖真实账号与网络：
 * - Protobuf 解码复用仓库已引入的 Easemob Web SDK（src/sdk/Easemob-chat-3.6.3.js）
 *   里的 `easemob.pb.Meta` / `easemob.pb.MessageBody`，通过环信连接的 `context.root` 拿到；
 * - 群枚举与按群拉历史用注入的假 fetch。
 *
 * ⚠️ 本测试只锁定「代码行为」，**不证明线上链路可用**：
 * 附件键是 att_chat_course 还是 att_chat_group、实时推送是否到达、按群拉历史能否拉到，
 * 三点均未实测。
 */
const test = require('node:test')
const assert = require('node:assert')

const {
  base64ToBytes,
  keyValueToJs,
  extToObject,
  decodeRoamingMessage,
  decodeRoamingMessageLite,
  parseGroupMessageBody,
  parseGroupDescriptionCourseName,
  normalizeGroup,
  detectAttChatGroup,
  describeGroupAttachment,
  listJoinedGroups,
  fetchGroupHistory,
  mergeGroupsWithCourses,
  pickLatestActivity,
  groupQueue,
} = require('../build/providers/im-groups.js')

// —— 取 SDK 的 Protobuf 根：加载 im-listener 会备好 jsdom window 与 Easemob SDK ——
// conn.open() 内部同步走 conn.login()，把 Protobuf 根挂到 conn.context.root；
// 握手随后失败也无所谓（测试只用根做编解码）。
require('../build/listeners/im-listener.js')

let cachedRoot = null
function getPbRoot() {
  if (cachedRoot) return cachedRoot
  const W = globalThis.window
  const conn = new W.WebIM.connection({
    appKey: 'cx-dev#cxstudy',
    isHttpDNS: false,
    isMultiLoginSessions: true,
    host: 'easemob.com',
    https: true,
    url: 'https://im-api-vip6-v2.easecdn.com/ws',
    apiUrl: 'https://a1-vip6.easecdn.com',
    isAutoLogin: false,
    heartBeatWait: 2000,
    autoReconnectNumMax: 0,
    autoReconnectInterval: 2,
    delivery: false,
    isDebug: false,
  })
  const noop = () => {}
  conn.listen({
    onOpened: noop, onClosed: noop, onTextMessage: noop, onError: noop,
    onEmojiMessage: noop, onPictureMessage: noop, onCmdMessage: noop,
    onAudioMessage: noop, onLocationMessage: noop, onFileMessage: noop,
    onVideoMessage: noop, onPresence: noop, onRoster: noop,
    onInviteMessage: noop, onOnline: noop, onOffline: noop, onBlacklistUpdate: noop,
  })
  conn.open({ apiUrl: 'https://a1-vip6.easecdn.com', user: '0', accessToken: 'x', appKey: 'cx-dev#cxstudy' })
  cachedRoot = conn.context.root
  try { conn.close() } catch { /* 忽略 */ }
  return cachedRoot
}

/** 用 SDK 的 Protobuf 编一条漫游消息（Meta.field6 = MessageBody），返回 Base64 */
function encodeRoamingMessage(attachment, timestamp = 0) {
  const root = getPbRoot()
  const Meta = root.lookup('easemob.pb.Meta')
  const MessageBody = root.lookup('easemob.pb.MessageBody')
  const KeyValue = root.lookup('easemob.pb.KeyValue')
  const kv = KeyValue.decode([])
  kv.key = 'attachment'
  kv.type = 8 // JSON_STRING
  kv.stringValue = JSON.stringify(attachment)
  const body = MessageBody.decode([])
  body.ext = [kv]
  const meta = Meta.decode([])
  meta.payload = MessageBody.encode(body).finish()
  if (timestamp) meta.timestamp = timestamp
  return Buffer.from(Meta.encode(meta).finish()).toString('base64')
}

const signAttachment = (over = {}) => ({
  attachmentType: 15,
  att_chat_course: {
    aid: 123456,
    atype: 74,
    atypeName: '签到',
    title: '课堂签到',
    logo: '',
    pcUrl: '',
    url: '',
    courseInfo: { bbsid: '1', classid: 100, courseid: '200', coursename: '高等数学' },
    ...over,
  },
})

// ===================== Base64 =====================

test('base64ToBytes：与 Buffer 解码结果一致', () => {
  const samples = ['aGVsbG8=', 'aGVsbG8', 'AAEC//8=', 'MTIzNDU2Nzg5']
  for (const s of samples) {
    assert.deepStrictEqual(
      Array.from(base64ToBytes(s)),
      Array.from(Buffer.from(s, 'base64')),
      `样本 ${s}`,
    )
  }
})

test('base64ToBytes：空串与非 base64 字符不抛错', () => {
  assert.strictEqual(base64ToBytes('').length, 0)
  assert.strictEqual(base64ToBytes('!!!').length, 0)
})

// ===================== KeyValue / ext =====================

test('keyValueToJs：JSON_STRING 会被解析成对象', () => {
  assert.deepStrictEqual(keyValueToJs({ key: 'attachment', type: 'JSON_STRING', value: 'stringValue', stringValue: '{"a":1}' }), { a: 1 })
})

test('keyValueToJs：STRING / INT / BOOL', () => {
  assert.strictEqual(keyValueToJs({ key: 'k', type: 'STRING', value: 'stringValue', stringValue: 'x' }), 'x')
  assert.strictEqual(keyValueToJs({ key: 'k', type: 'INT', value: 'varintValue', varintValue: 7 }), 7)
  assert.strictEqual(keyValueToJs({ key: 'k', type: 'BOOL', value: 'varintValue', varintValue: 1 }), true)
})

test('extToObject：缺 key 的条目被忽略，非数组返回空对象', () => {
  assert.deepStrictEqual(extToObject([{ key: 'a', type: 'STRING', value: 'stringValue', stringValue: '1' }, { type: 'STRING' }]), { a: '1' })
  assert.deepStrictEqual(extToObject(undefined), {})
})

// ===================== Protobuf 解码 + 解析规则 =====================

test('decodeRoamingMessage：SDK 的 Protobuf 能解出 MessageBody', () => {
  const b64 = encodeRoamingMessage(signAttachment())
  const decoded = decodeRoamingMessage(b64, getPbRoot())
  assert.ok(decoded, '应能解码')
  assert.ok(decoded.body, '应能解出 MessageBody')
  assert.strictEqual(extToObject(decoded.body.ext).attachment.attachmentType, 15)
})

test('decodeRoamingMessageLite：内置解码器不依赖 pbRoot 也能解出 attachment', () => {
  const b64 = encodeRoamingMessage(signAttachment({ atype: 2 }), 1700000000000)
  const decoded = decodeRoamingMessageLite(b64)
  assert.ok(decoded, '应能解出 Meta + MessageBody')
  assert.strictEqual(Number(decoded.meta.timestamp), 1700000000000)
  const att = extToObject(decoded.body.ext).attachment
  assert.strictEqual(att.attachmentType, 15)
  assert.strictEqual(att.att_chat_course.aid, 123456)
  // 坏数据不抛错
  assert.strictEqual(decodeRoamingMessageLite('!!!'), null)
  assert.strictEqual(decodeRoamingMessageLite(''), null)
})

test('decodeRoamingMessage：拿不到 Protobuf 根时返回 null（不自己造解析器）', () => {
  assert.strictEqual(decodeRoamingMessage('aGVsbG8=', null), null)
  assert.strictEqual(decodeRoamingMessage('aGVsbG8=', {}), null)
  assert.strictEqual(decodeRoamingMessage('', getPbRoot()), null)
})

test('parseGroupMessageBody：atype 74 的群签到被解析出来', () => {
  const b64 = encodeRoamingMessage(signAttachment())
  const { body } = decodeRoamingMessage(b64, getPbRoot())
  const parsed = parseGroupMessageBody(body, { groupId: 'g1', name: '班级群' }, 1700000000000)
  assert.ok(parsed.activity)
  assert.strictEqual(parsed.activity.aid, '123456')
  assert.strictEqual(parsed.activity.courseId, 200)
  assert.strictEqual(parsed.activity.classId, 100)
  assert.strictEqual(parsed.activity.courseName, '高等数学')
  assert.strictEqual(parsed.activity.atypeName, '签到')
  assert.strictEqual(parsed.activity.groupId, 'g1')
  assert.strictEqual(parsed.activity.timestamp, 1700000000000)
})

test('parseGroupMessageBody：atype 2 也是签到', () => {
  const { body } = decodeRoamingMessage(encodeRoamingMessage(signAttachment({ atype: 2 })), getPbRoot())
  assert.ok(parseGroupMessageBody(body, { groupId: 'g1', name: 'g' }).activity)
})

test('parseGroupMessageBody：atype 1（不是签到）不产出活动', () => {
  const { body } = decodeRoamingMessage(encodeRoamingMessage(signAttachment({ atype: 1 })), getPbRoot())
  const parsed = parseGroupMessageBody(body, { groupId: 'g1', name: 'g' })
  assert.strictEqual(parsed.activity, undefined)
  assert.strictEqual(parsed.atype, 1)
})

test('parseGroupMessageBody：aid 为 0 丢弃', () => {
  const { body } = decodeRoamingMessage(encodeRoamingMessage(signAttachment({ aid: 0 })), getPbRoot())
  assert.strictEqual(parseGroupMessageBody(body, { groupId: 'g1', name: 'g' }).activity, undefined)
})

test('parseGroupMessageBody：attachmentType 不是 15 直接返回 null', () => {
  const { body } = decodeRoamingMessage(encodeRoamingMessage({ attachmentType: 3, att_chat_course: {} }), getPbRoot())
  assert.strictEqual(parseGroupMessageBody(body, { groupId: 'g1', name: 'g' }), null)
})

test('parseGroupMessageBody：带 att_chat_group 的消息不静默丢弃', () => {
  const { body } = decodeRoamingMessage(
    encodeRoamingMessage({ attachmentType: 15, att_chat_group: { atype: 2 } }),
    getPbRoot(),
  )
  const parsed = parseGroupMessageBody(body, { groupId: 'g1', name: 'g' })
  assert.ok(parsed, '不应返回 null')
  assert.strictEqual(parsed.hasAttChatGroup, true)
  assert.deepStrictEqual(parsed.attachmentKeys, ['attachmentType', 'att_chat_group'])
  assert.strictEqual(parsed.atype, 2)
  assert.strictEqual(parsed.activity, undefined)
})

test('detectAttChatGroup / describeGroupAttachment：只含键名与 atype', () => {
  assert.strictEqual(detectAttChatGroup({ attachmentType: 15, att_chat_course: {} }), null)
  const d = detectAttChatGroup({ attachmentType: 15, att_chat_group: { atype: 74, secret: 'x' } })
  assert.deepStrictEqual(d.attachmentKeys, ['attachmentType', 'att_chat_group'])
  assert.strictEqual(d.atype, 74)
  const text = describeGroupAttachment(d)
  assert.ok(text.includes('att_chat_group'))
  assert.ok(text.includes('74'))
  assert.ok(!text.includes('secret'))
})

// ===================== 群实体 =====================

test('parseGroupDescriptionCourseName：description 是 JSON 串时取 courseInfo.coursename', () => {
  assert.strictEqual(
    parseGroupDescriptionCourseName(JSON.stringify({ courseInfo: { coursename: '线性代数' } })),
    '线性代数',
  )
  assert.strictEqual(parseGroupDescriptionCourseName('not json'), undefined)
  assert.strictEqual(parseGroupDescriptionCourseName(undefined), undefined)
})

test('normalizeGroup：只有名 / ID / 头像三字段，群名缺失时用 courseInfo.coursename 兜底', () => {
  const g = normalizeGroup({
    id: '1001',
    name: '',
    imageUrl: 'https://x/y.png',
    description: JSON.stringify({ courseInfo: { coursename: '大学英语' } }),
  })
  assert.strictEqual(g.groupId, '1001')
  assert.strictEqual(g.name, '大学英语')
  assert.strictEqual(g.courseName, '大学英语')
  assert.strictEqual(g.imageUrl, 'https://x/y.png')
  assert.strictEqual(normalizeGroup({ name: '无 ID' }), null)
})

test('listJoinedGroups：走注入的 fetch，带 Authorization，解析出群列表', async () => {
  const calls = []
  const groups = await listJoinedGroups(42, 'tok', {
    fetchJson: async (url, init) => {
      calls.push({ url, init })
      return {
        data: [
          { id: '1', name: '软件工程1班', imageUrl: 'https://x/1.png' },
          { id: '2', name: '', description: '{"courseInfo":{"coursename":"编译原理"}}' },
        ],
      }
    },
  })
  assert.strictEqual(calls.length, 1)
  assert.ok(calls[0].url.includes('/users/42/joined_chatgroups'))
  assert.ok(calls[0].url.includes('detail=true'))
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer tok')
  assert.deepStrictEqual(groups.map((g) => g.groupId), ['1', '2'])
  assert.strictEqual(groups[1].name, '编译原理')
})

test('groupQueue：群队列地址用 conference 域', () => {
  assert.strictEqual(groupQueue('123'), '123@conference.easemob.com')
})

// ===================== 按群拉历史 =====================

test('fetchGroupHistory：queue 参数正确，解析出群签到活动', async () => {
  const calls = []
  const result = await fetchGroupHistory(42, 'tok', { groupId: 'g1', name: '班级群' }, {
    pbRoot: getPbRoot(),
    fetchJson: async (url, init) => {
      calls.push({ url, init })
      return {
        data: [
          { msg: encodeRoamingMessage(signAttachment()) },
          { msg: encodeRoamingMessage({ attachmentType: 15, att_chat_group: { atype: 2 } }) },
          { msg: encodeRoamingMessage({ attachmentType: 3 }) },
          { msg: '!!!不是 base64!!!' },
        ],
      }
    },
  })
  assert.strictEqual(calls.length, 1)
  assert.ok(calls[0].url.includes('/users/42/messageroaming'))
  // 2026-12-08 抓包确认：POST + JSON 体（queue / start / end）
  assert.strictEqual(calls[0].init.method, 'POST')
  assert.strictEqual(calls[0].init.data.queue, 'g1@conference.easemob.com')
  assert.strictEqual(calls[0].init.data.start, '-1')
  assert.strictEqual(calls[0].init.data.end, '-1')
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer tok')
  assert.strictEqual(result.activities.length, 1)
  assert.strictEqual(result.activities[0].aid, '123456')
  assert.strictEqual(result.attChatGroupCount, 1)
})

test('fetchGroupHistory：响应是 data.msgs[] 时也能解出签到', async () => {
  const result = await fetchGroupHistory(42, 'tok', { groupId: 'g1', name: '班级群' }, {
    pbRoot: getPbRoot(),
    fetchJson: async () => ({
      data: { msgs: [{ msg: encodeRoamingMessage(signAttachment()) }] },
    }),
  })
  assert.strictEqual(result.activities.length, 1)
  assert.strictEqual(result.activities[0].aid, '123456')
})

test('fetchGroupHistory：没有 Protobuf 根时改用内置解码器，照常解出签到', async () => {
  let called = 0
  const result = await fetchGroupHistory(42, 'tok', { groupId: 'g1', name: 'g' }, {
    fetchJson: async () => {
      called++
      return { data: { msgs: [{ msg: encodeRoamingMessage(signAttachment()) }] } }
    },
  })
  assert.strictEqual(called, 1, '没有 pbRoot 也要发请求')
  assert.strictEqual(result.activities.length, 1)
  assert.strictEqual(result.activities[0].aid, '123456')
})

// ===================== 群 ↔ 课程拼接 =====================

test('mergeGroupsWithCourses：用 clazz 的 chatid 把群与课程拼起来', () => {
  const merged = mergeGroupsWithCourses(
    [
      { groupId: '9001', name: '班级群A', imageUrl: 'https://x/a.png', courseName: '高数' },
      { groupId: '9999', name: '班级群B' },
    ],
    [
      { courseId: '200', classId: '100', courseName: '高等数学', teacherName: '', imageUrl: '', chatId: '9001' },
    ],
  )
  assert.strictEqual(merged[0].courseId, '200')
  assert.strictEqual(merged[0].classId, '100')
  assert.strictEqual(merged[0].courseName, '高等数学')
  // 拼不上的群只保留自身信息，不编造课程
  assert.strictEqual(merged[1].courseId, undefined)
  assert.strictEqual(merged[1].name, '班级群B')
})

test('pickLatestActivity：取时间戳最新的一条；空列表返回 undefined', () => {
  assert.strictEqual(pickLatestActivity([]), undefined)
  const latest = pickLatestActivity([
    { aid: '1', atypeName: '签到', title: '旧', courseId: 0, classId: 0, courseName: '', groupId: '', groupName: '', timestamp: 10 },
    { aid: '2', atypeName: '签到', title: '新', courseId: 0, classId: 0, courseName: '', groupId: '', groupName: '', timestamp: 20 },
  ])
  assert.deepStrictEqual(latest, { aid: '2', atypeName: '签到', title: '新' })
})
