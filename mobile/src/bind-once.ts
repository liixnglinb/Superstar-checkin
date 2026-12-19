/**
 * 「同一个节点 + 同一个 key + 同一类事件」只绑一次。
 *
 * 设置页 / 分组页 / 签到列表的容器是「内容变了才重建 DOM」渲染的，而 bindPanels() 会被反复调用
 * （打开设置、引擎事件、返回分组页……）。内容没变时 DOM 不重建，再绑一遍就是往同一批节点上重复挂监听：
 * 开关点一下翻两次（看着像失灵）、重新连接 / 刷新课程跑好几遍、去扫码多次申请相机。
 *
 * 节点是 WeakMap 的键：DOM 重建后是新节点，自然重新绑；旧节点被回收后记录也跟着消失。
 */
const bound = new WeakMap<object, Set<string>>()

export interface EventTargetLike {
  addEventListener(type: string, listener: (ev: any) => void): void
}

/**
 * @param el      用来记「绑过没有」的节点
 * @param key     调用点标识（一般用选择器）：同一个节点上不同调用点各绑各的
 * @param type    事件名
 * @param fn      监听器
 * @param target  真正挂监听的对象，缺省就是 el（q() 的守卫会把它包一层再传进来）
 * @returns 是否真的绑上了（false = 之前已经绑过）
 */
export function bindOnce<E extends EventTargetLike>(
  el: E | null | undefined,
  key: string,
  type: string,
  fn: (ev: any) => void,
  target?: EventTargetLike,
): boolean {
  if (!el) return false
  let keys = bound.get(el)
  if (!keys) bound.set(el, (keys = new Set()))
  const id = `${type}:${key}`
  if (keys.has(id)) return false
  keys.add(id)
  ;(target || el).addEventListener(type, fn)
  return true
}
