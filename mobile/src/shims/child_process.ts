/**
 * child_process 最小替代（移动端）：手机上没有 PowerShell/子进程。
 * 唯一调用方是 utils/crypto.ts 的 DPAPI 路径；移动端注册了 MOB-AES 后端后
 * 根本不会走到这里，shim 只是让 import 不炸、调用返回失败（触发原有降级）。
 */

export function spawnSync(_cmd: string, _args?: string[], _options?: any): any {
  return {
    status: 1,
    stdout: '',
    stderr: 'child_process 不可用（移动端）',
    error: new Error('child_process 不可用（移动端）'),
  }
}

export function spawn(): any {
  throw new Error('child_process 不可用（移动端）')
}

export function execSync(): any {
  throw new Error('child_process 不可用（移动端）')
}

export default { spawnSync, spawn, execSync }
