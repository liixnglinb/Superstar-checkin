/**
 * jsdom 最小替代（移动端）：im-listener 为了给 Easemob SDK 造 window/document/
 * navigator/WebSocket 才引入 jsdom；Capacitor WebView 里这些全是真实存在的，
 * 所以 new JSDOM() 直接返回真实 window。
 */

export class JSDOM {
  window: any
  constructor(_html?: string, _options?: any) {
    this.window = typeof window !== 'undefined' ? window : globalThis
  }
}

export default { JSDOM }
