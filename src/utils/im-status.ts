/**
 * IM 状态相关的纯函数（桌面与移动端共用，可单元测试）。
 *
 * 背景（2026-12-10，真实账号连不上 IM 时查出来的）：
 *  1) 界面把**任何含 “token” 的报错**都翻译成「登录态失效，请重新登录该账号」，
 *     而环信换 token 被拒的报错本身就带 token —— 用户按提示重新登录也修不好，
 *     因为学习通会话可能完全正常；
 *  2) 引擎把 `password-format`（每次换 token 都会发的过程信息）当成失败原因，
 *     握手超时后界面显示的是「IM 口令格式：hex，长度 32 字符……」，看不出真正原因。
 */

/** 只是过程记录、不算失败的诊断码：不能拿来当失败原因，也不该把账号翻成 failed */
const PROCESS_DIAGNOSTIC_CODES = ['password-format', 'token-ok', 'open-called', 'opened', 'reconnect']

/** 这个诊断码是不是失败（界面展示失败原因、引擎翻账号状态只认失败类） */
export function isImFailureDiagnostic(code: string): boolean {
  return !PROCESS_DIAGNOSTIC_CODES.includes(String(code || ''))
}

/**
 * 重新拉 IM 口令时的错误是不是「学习通会话已死」（需要重新登录，而不是等下次重试）。
 *
 * 超时 / 断网属于暂态失败：这次拿不到口令，下次再试就行，不能去动密码登录
 * （学习通对密码登录的风控更严，乱重登反而可能把可用会话挤掉）。
 */
export function isSessionInvalidError(message: string): boolean {
  const s = String(message || '').trim()
  if (!s) return false
  if (/timeout|ETIMEDOUT|ESOCKETTIMEDOUT|timed out/i.test(s)) return false
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|network|fetch failed|Failed to fetch|offline/i.test(s))
    return false
  return /获取用户信息失败|登录态|会话已失效|unauthor|cookie|401|403/i.test(s)
}

/**
 * 把底层报错翻译成一句人话（纯函数）。
 *
 * 分支顺序很关键：**环信拒绝 IM 口令**必须排在「会话失效」前面 ——
 * 那条报错里同时有 “token”“失效”“登录” 字样，排在后面就会被误判成登录态失效。
 */
export function humanizeImError(raw: any): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/timeout|ETIMEDOUT|ESOCKETTIMEDOUT|timed out/i.test(s)) return '连接超时，请点「重新连接」重试'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|network|fetch failed|Failed to fetch|offline/i.test(s))
    return '网络不通，请检查网络后重试'
  // 环信拒绝了 IM 口令（HTTP 400/401、invalid_grant、「被拒 / 拒绝」）
  if (/环信|easemob/i.test(s) && /被拒|拒绝|invalid_grant|400|401/i.test(s)) {
    return '环信那边拒绝了这个账号的 IM 口令，点「重新连接」重试；多次失败请重新登录一次账号'
  }
  // 换 token 的接口本身没通（网络 / 环信服务问题），不是口令被拒
  if (/换取环信 token 失败|token 接口请求失败/i.test(s)) {
    return '换取 IM 凭证失败（网络或环信服务问题），正在自动重试'
  }
  if (/401|403|unauthor|登录态|cookie|会话已失效|获取用户信息失败/i.test(s)) {
    return '登录态失效，请重新登录该账号'
  }
  // IM 口令格式不对（non-hex 之类）：不把底层术语甩给用户
  if (/口令|non-hex|hex/i.test(s)) return '签到推送通道暂时连不上，正在自动重试'
  // 兜底：界面上不出现英文（用户看不懂），只保留中文部分
  const zh = s
    .replace(/[A-Za-z][A-Za-z0-9_.\-]*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，:：、]+|[\s,，:：、]+$/g, '')
    .trim()
  return zh.length >= 4 ? zh : '连接失败，请点「重新连接」重试'
}
