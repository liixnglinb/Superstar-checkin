/**
 * os 最小替代（移动端）：chalk → supports-color 会动态 require('os')。
 *
 * platform() 给真实平台（iOS / Android），浏览器预览仍按旧的 'android' 兜底，
 * 避免 chalk 之类按平台字符串判断的依赖行为变化。
 */
import { platform as appPlatform } from '../platform'

export function platform(): string {
  return appPlatform() === 'ios' ? 'ios' : 'android'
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
