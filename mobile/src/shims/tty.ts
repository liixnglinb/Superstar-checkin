/**
 * tty 最小替代（移动端）：chalk → supports-color 会动态 require('tty')。
 * WebView 不是 TTY，isatty 恒 false（日志不带 ANSI 颜色转义也有 console 兜底）。
 */

export function isatty(_fd: number): boolean {
  return false
}

export class WriteStream {
  isTTY = false
}

export default { isatty, WriteStream }
