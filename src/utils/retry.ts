import { logger } from './logger'

export interface RetryOptions {
  maxAttempts?: number
  delayMs?: number
  backoff?: 'fixed' | 'exponential'
  label?: string
  onRetry?: (error: Error, attempt: number) => void
  /**
   * 返回 false 时立刻放弃重试。
   * 用于「请求已经到达服务端」的错误（HTTP 4xx/5xx 等）：再提交就是重复提交。
   */
  shouldRetry?: (error: any) => boolean
}

/**
 * 通用重试装饰器
 */
export async function retry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const {
    maxAttempts = 3,
    delayMs = 3000,
    backoff = 'exponential',
    label = 'operation',
    onRetry,
  } = options

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (e: any) {
      if (attempt === maxAttempts || (options.shouldRetry && !options.shouldRetry(e))) {
        logger.error(`${label} 在 ${attempt} 次尝试后仍然失败${options.shouldRetry && !options.shouldRetry(e) ? '（不再重试：请求已到达服务端）' : ''}`)
        throw e
      }

      const wait = backoff === 'exponential'
        ? delayMs * Math.pow(2, attempt - 1) + Math.random() * 1000
        : delayMs + Math.random() * 1000

      logger.warn(`${label} 第 ${attempt}/${maxAttempts} 次失败: ${e.message}, ${Math.round(wait)}ms 后重试`)
      onRetry?.(e, attempt)
      await new Promise(r => setTimeout(r, wait))
    }
  }

  throw new Error('unreachable')
}
