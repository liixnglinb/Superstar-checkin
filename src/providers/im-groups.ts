/**
 * 班级群（环信群聊）链路：枚举群 → 按群拉历史 → 解析签到活动。
 *
 * 背景：本应用只靠环信 WebSocket 实时推送（`onTextMessage`）收签到，从不枚举群、
 * 也从不拉历史。班级群里发的签到因此会永久错过（推送时刻不在线 / 群消息投递方式
 * 与单聊不同就收不到）。这里补上「进群拉历史」这条兜底链路，做法照
 * aquamarine5/ChaoxingSignFaker 公开代码（唯一已证实可行的路径）。
 *
 * 2026-12-08 抓包实测结论（真实账号、真实群）：
 *  1. 群签到消息附件**只有 `att_chat_course`**，11/11 条都没有 `att_chat_group`
 *     （APK 字符串表里有这个键，但活的签到消息不用它）。带 `att_chat_group` 的消息仍不静默丢弃，
 *     记一条只含附件键名与 atype 的诊断日志。
 *  2. 位置签到与二维码签到**都是 atype 2**；atype 74 本次没出现，仍按 2 / 74 都当签到处理。
 *  3. 鉴权 `Authorization: Bearer <token>` + UA `Easemob-SDK(Android) 4.9.0.1`；
 *     漫游消息是 **POST + JSON 体** `{end,queue,start}`，消息数组在 `data.msgs[]`；
 *     `joined_chatgroups` 的数组键是 `data`。
 *  4. 群描述 `description.courseInfo` 的课程 ID 键名是 `courseid `（带尾空格），与消息里的 `courseid` 不一致。
 *  5. 群描述 / 课程封面里的 `imageUrl` **无登录态打开返回 403**，不能当公开直链（需带 Cookie 加载）。
 *
 * 仍未实测：实时推送（`onTextMessage`）能否收到群消息；`clazz.chatid` 与环信群 ID 是否同一个值
 * （实测账号无课程数据可比）。
 *
 * 安全：诊断日志只写附件键名与 atype，绝不写消息正文、口令、token、密文。
 */
import axios from 'axios'
import { logger } from '../utils/logger'
import { isImCheckinActivity } from '../listeners/im-activity'
import { getProxyConfig } from './runtime-config'
import type { CourseInfo } from '../core/course'

/** 枚举已加入的群（ChaoxingSignFaker 的 URL_EASEMOB_IM_JOINED_GROUPS） */
const JOINED_GROUPS_URL = (uid: number | string): string =>
  `https://a1-vip6.easemob.com/cx-dev/cxstudy/users/${uid}/joined_chatgroups?detail=true&version=v3&pagenum=1&pagesize=200`

/** 按队列拉漫游消息（ChaoxingSignFaker 的 URL_MESSAGE_ROAMING） */
const MESSAGE_ROAMING_URL = (uid: number | string): string =>
  `https://a1-vip6.easecdn.com/cx-dev/cxstudy/users/${uid}/messageroaming`

/** 群队列地址：群 ID + conference 域（单聊是 chatId@easemob.com） */
export function groupQueue(groupId: string): string {
  return `${groupId}@conference.easemob.com`
}

export interface ImGroup {
  /** 环信群 ID */
  groupId: string
  name: string
  imageUrl?: string
  /** `description`（JSON 串）里解析出的 `courseInfo.coursename`，用于兜底群名 */
  courseName?: string
  /** `description.courseInfo` 里的课程 / 班级 ID（群描述自带，拼不上课程列表时兜底） */
  courseId?: string
  classId?: string
}

/** 群里解析出来的一条签到活动（结构与课程活动消息一致，群只是不同的投递容器） */
export interface GroupSignActivity {
  aid: string
  courseId: number
  classId: number
  courseName: string
  atypeName: string
  title: string
  groupId: string
  groupName: string
  /** 消息时间戳（Meta.timestamp），用于挑「群内最新签到」 */
  timestamp: number
}

/** 界面展示用：群 + 拼上的课程 + 群内最新签到 */
export interface ClassGroup {
  groupId: string
  name: string
  imageUrl?: string
  courseId?: string
  classId?: string
  courseName?: string
  latestActivity?: { aid: string; atypeName?: string; title?: string }
}

/** 取 JSON 的注入点（测试用；默认走 axios） */
export type JsonFetcher = (
  url: string,
  init: {
    headers: Record<string, string>
    params?: Record<string, string | number>
    /** 漫游消息接口是 POST + JSON 体（2026-12-08 抓包资料确认） */
    method?: 'GET' | 'POST'
    data?: any
  },
) => Promise<any>

export interface ImGroupsDeps {
  fetchJson?: JsonFetcher
  /** 环信 Protobuf 根（`conn.context.root`）；取不到时「按群拉历史」不可用，只做枚举与拼接 */
  pbRoot?: any
}

/** 官方 SDK 的 UA（环信 REST 侧按它识别客户端） */
const EASEMOB_UA = 'Easemob-SDK(Android) 4.9.0.1'

/** 环信 REST 鉴权头：`Authorization: Bearer <access_token>` */
function authHeaders(accessToken: string): Record<string, string> {
  const t = String(accessToken || '').trim()
  return { Authorization: /^Bearer\s/i.test(t) ? t : `Bearer ${t}` }
}

const defaultFetchJson: JsonFetcher = async (url, init) => {
  const cfg = { headers: init.headers, params: init.params, proxy: getProxyConfig(), timeout: 20000 }
  const res = init.method === 'POST' ? await axios.post(url, init.data, cfg) : await axios.get(url, cfg)
  return res.data
}

// ===================== Base64（不依赖 Buffer/atob，Node 与 WebView 通用） =====================

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 → 字节数组（纯函数，可单元测试；非法字符按 0 处理，不抛错） */
export function base64ToBytes(b64: string): Uint8Array {
  const s = String(b64 || '').replace(/[\r\n\s]/g, '').replace(/=+$/, '')
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (let i = 0; i < s.length; i++) {
    const idx = B64_CHARS.indexOf(s[i])
    if (idx < 0) continue
    buffer = (buffer << 6) | idx
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

// ===================== 内置最小 Protobuf 解码（不依赖环信连接的 pbRoot） =====================

/**
 * 字段号取自 Easemob Web SDK 的 easemob.pb 定义（2026-12-08 从 SDK 导出核对）：
 *   Meta        1 id 2 from(JID) 3 to(JID) 4 timestamp(uint64) 5 ns(enum) 6 payload(bytes) 7 routetype(enum)
 *   MessageBody 1 type 2 from 3 to 4 contents(repeated) 5 ext(repeated KeyValue) 6 ackMessageId 7 msgConfig 8 ackContent
 *   KeyValue    1 key(string) 2 type(enum) 3 varintValue 4 floatValue 5 doubleValue 6 stringValue
 *
 * 为什么要自己解：原来只复用环信连接的 `context.root`，一旦 IM 长连接没连上（握手失败 / 被系统掐断），
 * 班级群漫游消息就完全解不出来，群里发的签到永久漏掉（2026-12-08 用户实测：群里发二维码签到，App 毫无反应）。
 * 这里只解用得到的字段，其余按线格式跳过；解不出来返回 null，不抛错。
 */
const WIRE_VARINT = 0
const WIRE_FIXED64 = 1
const WIRE_LEN = 2
const WIRE_FIXED32 = 5

class WireReader {
  private pos = 0

  constructor(private buf: Uint8Array, private limit: number = buf.length) {}

  done(): boolean {
    return this.pos >= this.limit
  }

  /** 读一个 tag：field = tag >>> 3，wire = tag & 7 */
  tag(): number {
    return this.readVarint()
  }

  readVarint(): number {
    let result = 0
    let shift = 0
    while (this.pos < this.limit) {
      const b = this.buf[this.pos++]
      result += (b & 0x7f) * Math.pow(2, shift)
      if ((b & 0x80) === 0) return result
      shift += 7
      if (shift > 63) throw new Error('varint 过长')
    }
    throw new Error('varint 截断')
  }

  readBytes(): Uint8Array {
    const len = this.readVarint()
    if (len < 0 || this.pos + len > this.limit) throw new Error('长度越界')
    const out = this.buf.slice(this.pos, this.pos + len)
    this.pos += len
    return out
  }

  readString(): string {
    return new TextDecoder().decode(this.readBytes())
  }

  readFixed32(): number {
    if (this.pos + 4 > this.limit) throw new Error('fixed32 截断')
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 4).getUint32(0, true)
    this.pos += 4
    return v
  }

  readFixed64(): number {
    if (this.pos + 8 > this.limit) throw new Error('fixed64 截断')
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8).getFloat64(0, true)
    this.pos += 8
    return v
  }

  skip(wire: number): void {
    if (wire === WIRE_VARINT) this.readVarint()
    else if (wire === WIRE_FIXED64) this.readFixed64()
    else if (wire === WIRE_LEN) this.readBytes()
    else if (wire === WIRE_FIXED32) this.readFixed32()
    else throw new Error(`未知线格式 ${wire}`)
  }
}

/** KeyValue 的解码结果（形状与 protobufjs 解出来的一致，keyValueToJs 能直接用） */
function parseKeyValueLite(bytes: Uint8Array): any | null {
  try {
    const r = new WireReader(bytes)
    let key = ''
    let type = 0
    let varintValue: number | undefined
    let floatValue: number | undefined
    let doubleValue: number | undefined
    let stringValue: string | undefined
    while (!r.done()) {
      const t = r.tag()
      const field = Math.floor(t / 8)
      const wire = t % 8
      if (field === 1 && wire === WIRE_LEN) key = r.readString()
      else if (field === 2 && wire === WIRE_VARINT) type = r.readVarint()
      else if (field === 3 && wire === WIRE_VARINT) varintValue = r.readVarint()
      else if (field === 4 && wire === WIRE_FIXED32) floatValue = r.readFixed32()
      else if (field === 5 && wire === WIRE_FIXED64) doubleValue = r.readFixed64()
      else if (field === 6 && wire === WIRE_LEN) stringValue = r.readString()
      else r.skip(wire)
    }
    const value =
      stringValue !== undefined ? 'stringValue'
        : varintValue !== undefined ? 'varintValue'
          : doubleValue !== undefined ? 'doubleValue'
            : floatValue !== undefined ? 'floatValue'
              : undefined
    return { key, type, value, stringValue, varintValue, floatValue, doubleValue }
  } catch {
    return null
  }
}

function parseMessageBodyLite(bytes: Uint8Array): any | null {
  try {
    const r = new WireReader(bytes)
    const ext: any[] = []
    while (!r.done()) {
      const t = r.tag()
      const field = Math.floor(t / 8)
      const wire = t % 8
      if (field === 5 && wire === WIRE_LEN) {
        const kv = parseKeyValueLite(r.readBytes())
        if (kv) ext.push(kv)
      } else {
        r.skip(wire)
      }
    }
    return { ext }
  } catch {
    return null
  }
}

function parseMetaLite(bytes: Uint8Array): any | null {
  try {
    const r = new WireReader(bytes)
    let timestamp = 0
    let payload: Uint8Array | null = null
    while (!r.done()) {
      const t = r.tag()
      const field = Math.floor(t / 8)
      const wire = t % 8
      if (field === 4 && wire === WIRE_VARINT) timestamp = r.readVarint()
      else if (field === 6 && wire === WIRE_LEN) payload = r.readBytes()
      else r.skip(wire)
    }
    return { timestamp, payload }
  } catch {
    return null
  }
}

/** 一条漫游消息：Base64 → Meta → payload → MessageBody（内置解码，不依赖 pbRoot）；失败返回 null */
export function decodeRoamingMessageLite(msgBase64: string): { meta: any; body: any } | null {
  if (!msgBase64) return null
  const meta = parseMetaLite(base64ToBytes(msgBase64))
  if (!meta || !meta.payload) return null
  const body = parseMessageBodyLite(meta.payload)
  if (!body) return null
  return { meta, body }
}

// ===================== Protobuf 解码（复用 Easemob Web SDK 自带的 pb 根） =====================

/**
 * 解一条漫游消息：Base64 → `easemob.pb.Meta` → `easemob.pb.MessageBody`（Meta 的 field6 = payload）。
 *
 * Protobuf 取自仓库已引入的 Easemob Web SDK（`src/sdk/Easemob-chat-3.6.3.js`），
 * 通过环信连接的 `context.root` 拿到（`conn.open()` 之后可用，见 ImListener.getProtobufRoot），
 * 不另引解码库。
 */
export function decodeRoamingMessage(msgBase64: string, pbRoot: any): { meta: any; body: any } | null {
  if (!msgBase64 || !pbRoot || typeof pbRoot.lookup !== 'function') return null
  const Meta = pbRoot.lookup('easemob.pb.Meta')
  const MessageBody = pbRoot.lookup('easemob.pb.MessageBody')
  if (!Meta || !MessageBody) return null
  try {
    const meta = Meta.decode(base64ToBytes(msgBase64))
    // Meta 的 field6 即 payload（bytes），里面是 MessageBody
    const body = MessageBody.decode(meta.payload)
    return { meta, body }
  } catch {
    return null
  }
}

/** KeyValue.type 的枚举名（protobufjs 默认把枚举解成名字） */
const KV_TYPE_NAMES: Record<number, string> = {
  1: 'BOOL',
  2: 'INT',
  3: 'UINT',
  4: 'LLINT',
  5: 'FLOAT',
  6: 'DOUBLE',
  7: 'STRING',
  8: 'JSON_STRING',
}

function safeJsonParse(text: any): any {
  if (typeof text !== 'string') return text
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** 把一条 protobuf KeyValue 还原成普通 JS 值（纯函数，可单元测试） */
export function keyValueToJs(kv: any): any {
  if (!kv || typeof kv !== 'object') return undefined
  const typeName = typeof kv.type === 'string' ? kv.type : KV_TYPE_NAMES[Number(kv.type)] || ''
  // protobufjs 的 oneof：kv.value 是「当前落在哪个字段」的名字
  let which = typeof kv.value === 'string' ? kv.value : ''
  if (!which) {
    if (typeName === 'STRING' || typeName === 'JSON_STRING') which = 'stringValue'
    else if (typeName === 'FLOAT') which = 'floatValue'
    else if (typeName === 'DOUBLE') which = 'doubleValue'
    else which = 'varintValue'
  }
  let raw: any
  if (which === 'stringValue') raw = kv.stringValue
  else if (which === 'floatValue') raw = Number(kv.floatValue)
  else if (which === 'doubleValue') raw = Number(kv.doubleValue)
  else raw = Number(kv.varintValue)

  if (typeName === 'JSON_STRING') return safeJsonParse(raw)
  if (typeName === 'BOOL') return Number(raw) === 1
  return raw
}

/** MessageBody.ext（repeated KeyValue）→ 普通对象（纯函数，可单元测试） */
export function extToObject(ext: any): Record<string, any> {
  const out: Record<string, any> = {}
  if (!Array.isArray(ext)) return out
  for (const kv of ext) {
    const key = kv && typeof kv.key === 'string' ? kv.key : ''
    if (!key) continue
    out[key] = keyValueToJs(kv)
  }
  return out
}

// ===================== 解析规则（与实时推送同一套判定） =====================

export interface ParsedGroupMessage {
  /** 解析出的签到活动；不是签到时为 undefined */
  activity?: GroupSignActivity
  /** 附件里出现的全部键名（诊断用，不含消息正文） */
  attachmentKeys: string[]
  /** 附件里的 atype（诊断用；取不到为 undefined） */
  atype?: number
  /**
   * 带 `att_chat_group` 的消息：结构未知，不能静默丢弃，调用方据此记一条诊断日志。
   * 只带键名与 atype，不带正文与任何凭据。
   */
  hasAttChatGroup: boolean
}

/**
 * 解析一条 MessageBody（纯函数，可单元测试）。
 *
 * 规则（照 ChaoxingSignFaker 的 parseIMMessageBody，并与实时推送共用同一套判定）：
 * - `ext.attachment.attachmentType === 15` 才继续，否则不是课程/群活动附件；
 * - 取 `att_chat_course`；`aid == 0` 丢弃；
 * - 是否签到**复用 `isImCheckinActivity`**（atype 2 / 74 为签到，atype 0 走启发式），
 *   不另写一套判定——这样与桌面端 src/index.ts、移动端 engine.ts 的实时路径完全一致；
 * - 带 `att_chat_group` 的消息不静默丢弃，标记出来交给调用方记诊断日志。
 */
export function parseGroupMessageBody(
  body: any,
  group: { groupId: string; name: string },
  timestamp = 0,
): ParsedGroupMessage | null {
  const ext = extToObject(body?.ext)
  const att = ext.attachment
  if (!att || typeof att !== 'object') return null
  if (Number(att.attachmentType) !== 15) return null

  const attachmentKeys = Object.keys(att)
  const hasAttChatGroup = attachmentKeys.includes('att_chat_group')

  // 班级群里也可能直接发签到：优先课程附件，没有就按同形状兜底解析群附件
  //（att_chat_group 的真实结构未实测，解析不出 aid 就只记诊断，不会静默丢弃）
  const c =
    att.att_chat_course && typeof att.att_chat_course === 'object'
      ? att.att_chat_course
      : att.att_chat_group && typeof att.att_chat_group === 'object'
        ? att.att_chat_group
        : null
  if (!c) {
    return { attachmentKeys, atype: hasAttChatGroup ? toAtype(att.att_chat_group) : undefined, hasAttChatGroup }
  }

  const atype = toAtype(c)
  const aid = String(c.aid ?? '')
  if (!aid || aid === '0') return { attachmentKeys, atype, hasAttChatGroup }

  if (!isImCheckinActivity(c)) return { attachmentKeys, atype, hasAttChatGroup }

  const info = c.courseInfo || {}
  return {
    attachmentKeys,
    atype,
    hasAttChatGroup,
    activity: {
      aid,
      courseId: Number(info.courseid || 0),
      classId: Number(info.classid || 0),
      courseName: String(info.coursename || c.courseName || group.name || ''),
      atypeName: String(c.atypeName || ''),
      title: String(c.title || ''),
      groupId: group.groupId,
      groupName: group.name,
      timestamp,
    },
  }
}

function toAtype(c: any): number | undefined {
  if (!c || typeof c !== 'object') return undefined
  const n = Number(c.atype)
  return Number.isFinite(n) ? n : undefined
}

/** 诊断文案：只含附件键名与 atype（纯函数，可单元测试；绝不含消息正文与任何凭据） */
export function describeGroupAttachment(p: { attachmentKeys: string[]; atype?: number }): string {
  return `群消息附件键=[${p.attachmentKeys.join(',')}] atype=${p.atype ?? '未知'}`
}

/**
 * 从实时推送 / 任意来源的 attachment 对象上判断是否带 `att_chat_group`。
 * 带就返回诊断信息（键名 + atype），不带返回 null —— 供 onTextMessage 记诊断日志，
 * 不让这类消息被静默丢弃。
 */
export function detectAttChatGroup(att: any): { attachmentKeys: string[]; atype?: number } | null {
  if (!att || typeof att !== 'object') return null
  if (!Object.prototype.hasOwnProperty.call(att, 'att_chat_group')) return null
  const attachmentKeys = Object.keys(att)
  return { attachmentKeys, atype: toAtype(att.att_chat_group) }
}

// ===================== 枚举群 =====================

/**
 * 群 `description`（JSON 串）里 `courseInfo` 的解析结果（纯函数，可单元测试）。
 *
 * 2026-12-08 抓包实测：群描述里的课程 ID 键名是 **`courseid `（带一个尾空格）**，
 * 而消息附件里的 `courseInfo` 用的是 `courseid`（无空格）——两处键名不一致，
 * 只读 `courseid` 会读到空。这里两种写法都兼容。
 */
export interface GroupDescriptionInfo {
  courseName?: string
  courseId?: string
  classId?: string
  imageUrl?: string
}

function nonEmptyText(v: unknown): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined
  const s = String(v).trim()
  return s ? s : undefined
}

export function parseGroupDescription(description: unknown): GroupDescriptionInfo {
  if (typeof description !== 'string' || !description) return {}
  let parsed: any
  try {
    parsed = JSON.parse(description)
  } catch {
    return {}
  }
  const info = parsed?.courseInfo
  if (!info || typeof info !== 'object') return {}
  return {
    courseName: nonEmptyText(info.coursename),
    courseId: nonEmptyText(info['courseid '] ?? info.courseid ?? info.courseId),
    classId: nonEmptyText(info.classid ?? info.classId),
    imageUrl: nonEmptyText(info.imageUrl),
  }
}

/** 从 `description`（JSON 串）里取 `courseInfo.coursename`，兜底群名（纯函数，可单元测试） */
export function parseGroupDescriptionCourseName(description: unknown): string | undefined {
  return parseGroupDescription(description).courseName
}

/** 群列表响应里找数组：2026-12-08 抓包确认数组键名是 `data`；其余键名保留作兜底 */
function pickArray(data: any): any[] {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object') return []
  for (const k of ['data', 'entities', 'groups', 'chatgroups', 'list', 'result']) {
    if (Array.isArray(data[k])) return data[k]
  }
  return []
}

/** 群头像：优先 `imageUrl`，其次 `description`（JSON 串）里的 `courseInfo.imageUrl` */
function pickGroupImageUrl(raw: any, desc: GroupDescriptionInfo): string | undefined {
  if (typeof raw?.imageUrl === 'string' && raw.imageUrl) return raw.imageUrl
  return desc.imageUrl
}

/** 群实体 → ImGroup（只有名、ID、头像与群描述里的课程信息；群成员字段不存在，不要假设有） */
export function normalizeGroup(raw: any): ImGroup | null {
  if (!raw || typeof raw !== 'object') return null
  const groupId = String(raw.id ?? raw.groupId ?? raw.groupid ?? '')
  if (!groupId) return null
  const desc = parseGroupDescription(raw.description)
  const imageUrl = pickGroupImageUrl(raw, desc)
  return {
    groupId,
    name: String(raw.name || desc.courseName || groupId),
    imageUrl,
    courseName: desc.courseName,
    courseId: desc.courseId,
    classId: desc.classId,
  }
}

/**
 * 枚举当前账号已加入的群。
 * @param accessToken 复用 `fetchEasemobToken` 换来的环信 access_token
 */
export async function listJoinedGroups(
  uid: number | string,
  accessToken: string,
  deps: ImGroupsDeps = {},
): Promise<ImGroup[]> {
  const fetchJson = deps.fetchJson || defaultFetchJson
  const data = await fetchJson(JOINED_GROUPS_URL(uid), {
    headers: { ...authHeaders(accessToken), 'User-Agent': EASEMOB_UA },
  })
  return pickArray(data)
    .map(normalizeGroup)
    .filter((g): g is ImGroup => !!g)
}

// ===================== 按群拉历史 =====================

/** 漫游响应里取消息数组：2026-12-08 抓包确认是 `data.msgs[]`；其余形状作兜底 */
function collectRoamingItems(data: any): any[] {
  if (!data || typeof data !== 'object') return []
  const inner = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data
  if (Array.isArray(inner.msgs)) return inner.msgs
  return pickArray(data)
}

/** 单条漫游记录里取 Base64 消息体（字段名未实测，按多候选键名兼容读取） */
function pickRoamingMsg(item: any): string {
  if (!item || typeof item !== 'object') return ''
  for (const k of ['msg', 'message', 'body', 'payload', 'content']) {
    const v = item[k]
    if (typeof v === 'string' && v) return v
  }
  return ''
}

export interface GroupHistoryResult {
  activities: GroupSignActivity[]
  /** 带 `att_chat_group` 的消息条数（结构未知，只记诊断，不静默丢弃） */
  attChatGroupCount: number
  /** 成功解出但不是签到的消息条数 */
  otherAttachmentCount: number
  /** 没能解出来的消息条数（Base64/Protobuf 解码失败） */
  decodeFailedCount: number
}

/**
 * 按群拉历史消息并解析出签到活动。
 *
 * `pbRoot` 取不到（SDK 未加载 / 连接没起来）时返回空结果——**不自己造解析器**。
 */
export async function fetchGroupHistory(
  uid: number | string,
  accessToken: string,
  group: ImGroup,
  deps: ImGroupsDeps = {},
): Promise<GroupHistoryResult> {
  const result: GroupHistoryResult = {
    activities: [],
    attChatGroupCount: 0,
    otherAttachmentCount: 0,
    decodeFailedCount: 0,
  }
  // 取不到环信连接的 pbRoot 也不跳过：内置最小解码器照常能解（IM 长连接没连上时也要能发现群里的签到）
  if (!deps.pbRoot) {
    logger.info(`群 ${group.name}（${group.groupId}）：没有环信 Protobuf 根，改用内置解码器`)
  }
  const fetchJson = deps.fetchJson || defaultFetchJson
  // 2026-12-08 抓包确认：POST + JSON 体（不是 GET 查询串），Content-Type 照官方写法用 text/plain
  const data = await fetchJson(MESSAGE_ROAMING_URL(uid), {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'User-Agent': EASEMOB_UA,
      'Content-Type': 'text/plain;charset=UTF-8',
    },
    data: { end: '-1', queue: groupQueue(group.groupId), start: '-1' },
  })

  for (const item of collectRoamingItems(data)) {
    const b64 = pickRoamingMsg(item)
    if (!b64) continue
    const decoded = decodeRoamingMessageLite(b64) || (deps.pbRoot ? decodeRoamingMessage(b64, deps.pbRoot) : null)
    if (!decoded) {
      result.decodeFailedCount++
      continue
    }
    const ts = Number(decoded.meta?.timestamp ?? 0) || 0
    const parsed = parseGroupMessageBody(decoded.body, { groupId: group.groupId, name: group.name }, ts)
    if (!parsed) continue
    if (parsed.hasAttChatGroup) {
      result.attChatGroupCount++
      // 结构未知：不静默丢弃，记一条只含附件键名与 atype 的诊断日志
      logger.warn(`群 ${group.name}：${describeGroupAttachment(parsed)}（att_chat_group 结构未知，待实测）`)
    }
    if (parsed.activity) result.activities.push(parsed.activity)
    else result.otherAttachmentCount++
  }

  return result
}

// ===================== 群 ↔ 课程拼接 =====================

/**
 * 用课程列表（`backclazzdata`）里 clazz 自带的 `chatid` / `bbsid` 把群与课程拼起来。
 *
 * ⚠️ `chatid` 是否等于环信群 ID **未实测**；拼不上时只保留群自身信息，不编造课程。
 */
export function mergeGroupsWithCourses(groups: ImGroup[], courses: CourseInfo[]): ClassGroup[] {
  const byChatId = new Map<string, CourseInfo>()
  for (const c of courses || []) {
    const chatId = c.chatId
    if (chatId) byChatId.set(String(chatId), c)
  }
  return (groups || []).map((g) => {
    const course = byChatId.get(String(g.groupId))
    return {
      groupId: g.groupId,
      name: g.name,
      imageUrl: g.imageUrl,
      // 课程列表拼不上（clazz 没带 chatid / 账号无课程数据）时，用群描述自带的课程 / 班级 ID 兜底
      courseId: course?.courseId ?? g.courseId,
      classId: course?.classId ?? g.classId,
      courseName: course?.courseName || g.courseName,
    }
  })
}

/** 取一组活动里时间戳最新的一条（时间戳全为 0 时取最后一条） */
export function pickLatestActivity(
  activities: GroupSignActivity[],
): { aid: string; atypeName?: string; title?: string } | undefined {
  if (!activities.length) return undefined
  let best = activities[0]
  for (const a of activities) {
    if ((a.timestamp || 0) >= (best.timestamp || 0)) best = a
  }
  return { aid: best.aid, atypeName: best.atypeName || undefined, title: best.title || undefined }
}
