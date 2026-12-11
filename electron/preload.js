// 预加载脚本：向内置控制台安全暴露窗口控制能力（无边框自绘标题栏用）
// 仅暴露最小化/最大化切换/关闭/开机自启，不开放 Node 能力
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('winCtl', {
  minimize: () => ipcRenderer.send('win-minimize'),
  maximizeToggle: () => ipcRenderer.send('win-maximize-toggle'),
  close: () => ipcRenderer.send('win-close'),
  isMaximized: () => ipcRenderer.invoke('win-is-maximized'),
})

contextBridge.exposeInMainWorld('appCtl', {
  getAutoLaunch: () => ipcRenderer.invoke('auto-launch-get'),
  setAutoLaunch: (v) => ipcRenderer.invoke('auto-launch-set', v),
  quit: () => ipcRenderer.send('app-quit'),
  // 打开官方学习通（v3.15.3 桌面）：主进程用系统浏览器打开官方登录页，
  // 签到由本人在官方客户端完成。浏览器里打开控制台时无此桥，由界面退回 window.open。
  openChaoxing: () => ipcRenderer.invoke('open-chaoxing'),
})

contextBridge.exposeInMainWorld('updateCtl', {
  check: () => ipcRenderer.invoke('update-check'),
  download: () => ipcRenderer.invoke('update-download'),
  install: () => ipcRenderer.invoke('update-install'),
  // 主进程是更新状态的唯一真源：界面进来先拉一次，之后靠推送
  getState: () => ipcRenderer.invoke('update-state'),
  // 更新后首次启动：列出「上一版 → 这一版」之间各版本改了什么（只给一次）
  whatsNew: () => ipcRenderer.invoke('update-whats-new'),
  onState: (cb) => ipcRenderer.on('update-state', (_e, d) => cb(d)),
  onProgress: (cb) => ipcRenderer.on('update-progress', (_e, d) => cb(d)),
})
