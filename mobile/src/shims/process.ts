/**
 * process 最小替代（移动端）。
 * 引擎用到：process.env.CONFIG_FILE（config.ts）、process.pid（utils/fs 临时文件名）、
 * process.on('SIGINT'/'SIGTERM')（storage.ts）、process.exit（仅信号处理里）。
 * 移动端没有信号与退出语义，全部空实现；env 为空对象。
 */

const proc: any = {
  env: {},
  pid: 1,
  platform: 'mobile',
  version: 'v18.0.0',
  argv: [],
  cwd: () => '/app-data',
  on: () => proc,
  once: () => proc,
  off: () => proc,
  exit: () => {},
  nextTick: (fn: (...args: any[]) => void, ...args: any[]) => setTimeout(() => fn(...args), 0),
  hrtime: () => [Math.floor(Date.now() / 1000), (Date.now() % 1000) * 1e6],
}

export const env = proc.env
export const pid = proc.pid
export const platform = proc.platform
export const version = proc.version
export const argv = proc.argv
export const cwd = proc.cwd
export const on = proc.on
export const exit = proc.exit
export const nextTick = proc.nextTick

export default proc
