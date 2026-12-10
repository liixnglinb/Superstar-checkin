/**
 * 判断一条 IM 课程活动消息是否为签到（纯函数，可单元测试）。
 *
 * 2026-12-10：从 im-listener.ts 里拆出来。原因是 im-listener 顶层会 require 环信 SDK
 * （约 256 KB），而 im-groups / 移动端引擎只需要这个纯函数——拆开后它们不必把 SDK
 * 一起打进首屏包（移动端首屏改成按需加载 ImListener）。
 * im-listener.ts 仍然 re-export 本函数，桌面端与既有测试的导入路径不变。
 *
 * 判定规则（与 src/index.ts 的 onMessage 回调、mobile/src/engine.ts 共用）：
 * - `atype === 2`：签到；
 * - `atype === 74`：签到。2026-12-08 反编译核对（docs/IM-PROTOCOL.md §5.1）：
 *   官方 App 包的字符串表含 `atype` / `att_chat_course` / `atypeName`；同类开源项目
 *   aquamarine5/ChaoxingSignFaker 的 parseIMSignActivityInfo（公开代码）把 atype 2 与 74
 *   一并当作签到处理。官方 App 的 dex 经 Bangcle 加壳，74 的 App 代码级确认仍待真实课堂
 *   出现 74 消息时最终验证；在此之前按「74 是签到」处理——漏签到的代价远大于误判
 *   （误判的活动仍会进统一签到处理，由服务端 preSign 返回的类型决定实际行为）。
 * - `atype === 0`：启发式——pcUrl / url 含 `sign`，或 logo 含 `qd3.png`，或 title 含“签到”。
 * 其余 atype 一律不是签到。
 */
export function isImCheckinActivity(att: {
  atype: number
  atypeName?: string
  pcUrl?: string
  url?: string
  logo?: string
  title?: string
}): boolean {
  if (!att) return false
  if (att.atype === 2 || att.atype === 74) return true
  if (att.atype === 0) {
    return !!(
      att.pcUrl?.toLowerCase().includes('sign') ||
      att.url?.toLowerCase().includes('sign') ||
      att.logo?.toLowerCase().includes('qd3.png') ||
      att.title?.includes('签到')
    )
  }
  return false
}
