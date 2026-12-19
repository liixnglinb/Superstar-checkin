/**
 * os 最小替代（移动端）：chalk → supports-color 会动态 require('os')。
 * 仅保留安卓外壳与浏览器预览，platform() 恒返回 android 以保持依赖行为稳定。
 */
export function platform(): string {
  return 'android'
}

export function release(): string {
  return ''
}

export function type(): string {
  return 'Linux'
}

export function hostname(): string {
  return 'localhost'
}

export function tmpdir(): string {
  return '/tmp'
}

export function networkInterfaces(): Record<string, unknown> {
  return {}
}

export const EOL = '\n'

export default { platform, release, type, hostname, tmpdir, networkInterfaces, EOL }
