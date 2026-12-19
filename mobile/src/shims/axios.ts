/**
 * axios 最小替代（移动端）。
 *
 * 为什么不能直接用 axios：WebView 里 XHR/fetch 受 CORS 限制，学习通接口不返回
 * CORS 头，且签到请求需要显式发 `Cookie` 头。改走原生 CapacitorHttp：
 * 不走 WebView 网络栈，无 CORS 限制，可设任意请求头。
 *
 * 兼容面（只实现引擎实际用到的）：axios.get/post、axios.create({jar, timeout})、
 * config.params / data / headers / timeout、res.{data,status,headers}、
 * 非 2xx 抛带 .response 的错误（引擎靠 e.response?.status 判瞬时错误）。
 * 不支持：proxy（原生 HTTP 不支持，静默忽略一次告警）、拦截器、取消令牌、
 * 响应流、FormData 文件上传（扫码图片走 ArrayBuffer + Content-Type 头）。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { CookieJar } from './tough-cookie'

export interface AxiosLikeResponse<T = any> {
  data: T
  status: number
  headers: Record<string, string>
  config: any
}

export interface AxiosLikeError extends Error {
  response?: AxiosLikeResponse
  config?: any
  status?: number
  code?: string
}

export interface RequestConfig {
  method?: string
  url?: string
  headers?: Record<string, string>
  params?: Record<string, any>
  data?: any
  timeout?: number
  jar?: CookieJar
  proxy?: any
  responseType?: string
  [key: string]: any
}

let proxyWarned = false

function appendParams(url: string, params?: Record<string, any>): string {
  if (!params) return url
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    qs.append(k, String(v))
  }
  const s = qs.toString()
  if (!s) return url
  return url + (url.includes('?') ? '&' : '?') + s
}

function parseBody(text: string): any {
  const s = text.trim()
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  return text
}

async function doRequest(config: RequestConfig): Promise<AxiosLikeResponse> {
  const method = (config.method || 'get').toUpperCase()
  let url = appendParams(config.url || '', config.params)
  const headers: Record<string, string> = { ...(config.headers || {}) }

  // CookieJar：先把已存 Cookie 拼进请求头（显式 Cookie 头优先追加）
  const jar = config.jar instanceof CookieJar ? config.jar : null
  if (jar) {
    const stored = jar.getCookieString(url)
    if (stored) {
      const existing = headers['Cookie'] || headers['cookie']
      headers['Cookie'] = existing ? `${existing}; ${stored}` : stored
      delete headers['cookie']
    }
  }

  if (config.proxy && !proxyWarned) {
    proxyWarned = true
    console.warn('[mobile] 代理配置在移动端不支持（原生 HTTP），已忽略 proxy 设置')
  }

  let data = config.data
  if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    }
    data = data.toString()
  } else if (
    data !== undefined &&
    data !== null &&
    typeof data === 'object' &&
    !(data instanceof Uint8Array) &&
    !(data instanceof ArrayBuffer) &&
    !(typeof FormData !== 'undefined' && data instanceof FormData)
  ) {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json'
    }
    data = JSON.stringify(data)
  }

  // 字符串请求体必须带 Content-Type：Android 原生层（CapacitorHttpUrlConnection.setRequestBody）
  // 在 Content-Type 为空时直接 return，请求体会被静默丢弃。表单串按 urlencoded 兜底。
  if (typeof data === 'string' && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
  }

  let status = 0
  let parsedData: any = ''
  let hasParsedObject = false
  let rawText = ''
  let resHeaders: Record<string, string> = {}

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      method: method as any,
      url,
      headers,
      data: data ?? undefined,
      responseType: 'text',
      connectTimeout: config.timeout,
      readTimeout: config.timeout,
    } as any)
    status = res.status
    if (res.data !== null && typeof res.data === 'object') {
      // 原生层已解析好的 JSON 对象直接复用，避免 JSON.stringify 再 JSON.parse 往返开销
      parsedData = res.data
      hasParsedObject = true
    } else {
      rawText = typeof res.data === 'string' ? res.data : String(res.data ?? '')
    }
    resHeaders = (res.headers || {}) as Record<string, string>
  } else {
    // 非原生环境（本地冒烟测试）：走 fetch，与原生路径语义一致
    const ctrl = new AbortController()
    const timer =
      config.timeout && config.timeout > 0
        ? setTimeout(() => ctrl.abort(), config.timeout)
        : null
    try {
      const r = await fetch(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : data,
        signal: ctrl.signal,
      })
      status = r.status
      rawText = await r.text()
      // 注意：Headers.forEach 会把多条 Set-Cookie 互相覆盖（只剩最后一条），
      // 必须用 getSetCookie()（undici / 现代浏览器都有）单独取。
      const anyHeaders = r.headers as any
      if (typeof anyHeaders.getSetCookie === 'function') {
        const cookies: string[] = anyHeaders.getSetCookie()
        if (cookies.length) resHeaders['set-cookie'] = cookies as any
      }
      r.headers.forEach((v, k) => {
        if (k.toLowerCase() === 'set-cookie') return // 已由 getSetCookie 处理
        resHeaders[k] = v
      })
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        const err: AxiosLikeError = new Error(`timeout of ${config.timeout}ms exceeded`)
        err.code = 'ECONNABORTED'
        err.config = config
        throw err
      }
      throw e
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  if (jar) jar.storeFromHeaders(resHeaders as any, url)

  const out: AxiosLikeResponse = {
    data: hasParsedObject ? parsedData : parseBody(rawText),
    status,
    headers: resHeaders,
    config,
  }
  if (status >= 200 && status < 300) return out
  const err: AxiosLikeError = new Error(`Request failed with status code ${status}`)
  err.response = out
  err.config = config
  err.status = status
  throw err
}

function mergeConfig(defaults: RequestConfig, cfg: RequestConfig): RequestConfig {
  return {
    ...defaults,
    ...cfg,
    headers: defaults.headers || cfg.headers ? { ...(defaults.headers || {}), ...(cfg.headers || {}) } : undefined,
    params: defaults.params || cfg.params ? { ...(defaults.params || {}), ...(cfg.params || {}) } : undefined,
  }
}

function createInstance(defaults: RequestConfig = {}) {
  const inst = {
    defaults,
    request: (cfg: RequestConfig) => doRequest(mergeConfig(defaults, cfg)),
    get: (url: string, cfg: RequestConfig = {}) =>
      doRequest(mergeConfig(defaults, { ...cfg, method: 'get', url })),
    post: (url: string, data?: any, cfg: RequestConfig = {}) =>
      doRequest(mergeConfig(defaults, { ...cfg, method: 'post', url, data })),
    put: (url: string, data?: any, cfg: RequestConfig = {}) =>
      doRequest(mergeConfig(defaults, { ...cfg, method: 'put', url, data })),
    delete: (url: string, cfg: RequestConfig = {}) =>
      doRequest(mergeConfig(defaults, { ...cfg, method: 'delete', url })),
  }
  return inst
}

const axios = {
  ...createInstance({}),
  create: (cfg: RequestConfig = {}) => createInstance(cfg),
  isAxiosError: (e: any) => !!e && typeof e === 'object' && 'response' in e,
}

export default axios
