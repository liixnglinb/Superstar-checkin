/**
 * os 最小替代（移动端）：chalk → supports-color 会动态 require('os')；
 * 桌面 index.ts 的 getLanIp 也用 require('os')（移动端不进包，留着兜底）。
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
