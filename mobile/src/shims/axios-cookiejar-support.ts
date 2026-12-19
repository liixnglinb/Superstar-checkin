/**
 * axios-cookiejar-support 最小替代（移动端）。
 *
 * 桌面版 wrapper() 会给 axios 实例装上请求/响应拦截器做 Cookie 存取；
 * 移动端这件事直接由 shims/axios.ts 在 doRequest 里做（config.jar），
 * 所以 wrapper 在这里只是透传。
 */

export function wrapper<T>(client: T): T {
  return client
}

export default wrapper
