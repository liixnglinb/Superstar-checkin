import type { Attachment, Config, Delta, Message, Provider } from './types'

declare const __WORKSPACE_AI_DEFAULTS__: Record<string, string | undefined>
const env = typeof __WORKSPACE_AI_DEFAULTS__ === 'undefined' ? {} : __WORKSPACE_AI_DEFAULTS__
export const defaultProvider: Provider = env.AI_PROVIDER === 'openai' || env.AI_PROVIDER === 'gemini' ? env.AI_PROVIDER : 'mock'

export const defaults: Record<Provider, Config> = {
  mock: { provider: 'mock', base: '', model: '本地演示', key: '' },
  openai: { provider: 'openai', base: env.AI_OPENAI_BASE_URL || 'https://api.openai.com/v1', model: env.AI_OPENAI_MODEL || 'gpt-4o-mini', key: '' },
  gemini: { provider: 'gemini', base: env.AI_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta', model: env.AI_GEMINI_MODEL || 'gemini-2.5-flash', key: '' },
}
export async function* readSse(stream: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let event: string[] = []
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      pending += done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true })
      let newline = pending.indexOf('\n')
      while (newline !== -1) {
        const line = pending.slice(0, newline).replace(/\r$/, '')
        pending = pending.slice(newline + 1)
        if (line.startsWith('data:')) event.push(line.slice(5).replace(/^ /, ''))
        if (!line && event.length) { yield event.join('\n'); event = [] }
        newline = pending.indexOf('\n')
      }
      if (done) return
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function fileText(files: Attachment[] = []) {
  return files.flatMap(file => file.text === undefined ? [] : ['\n\n附件 ' + file.name + '\n' + file.text]).join('')
}

export function makeRequest(config: Config, messages: Message[]) {
  const url = new URL(config.base.trim())
  if (url.username || url.password || url.search || url.hash) throw new Error('请输入不含凭据、查询参数或片段的接口地址。')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:' && !config.key)) {
    throw new Error('请使用 HTTPS 接口。无密钥的本机接口可以使用 HTTP。')
  }
  const model = config.model.trim()
  if (!model) throw new Error('请在设置中填写模型名称。')
  const base = url.toString().replace(/\/+$/, '')
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  const usable = messages.filter(message => message.role === 'user' || message.text.trim())
  if (config.provider === 'gemini') {
    if (config.key) headers['x-goog-api-key'] = config.key
    return {
      url: base + '/models/' + encodeURIComponent(model.replace(/^models\//, '')) + ':streamGenerateContent?alt=sse',
      headers, body: { contents: usable.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text + fileText(m.files) }, ...(m.files ?? []).flatMap(f => f.data ? [{
          inlineData: { mimeType: f.mime, data: f.data.slice(f.data.indexOf(',') + 1) },
        }] : [])].filter(part => !('text' in part) || part.text),
      })) },
    }
  }
  if (config.key) headers.Authorization = 'Bearer ' + config.key
  return {
    url: base.endsWith('/chat/completions') ? base : base + '/chat/completions',
    headers, body: { model, stream: true, messages: usable.map(m => {
      const text = m.text + fileText(m.files)
      const images = (m.files ?? []).flatMap(f => f.data ? [{ type: 'image_url', image_url: { url: f.data } }] : [])
      return { role: m.role, content: images.length ? [...(text ? [{ type: 'text', text }] : []), ...images] : text }
    }) },
  }
}

type Chunk = {
  error?: { message?: string }
  choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string; reasoning_summary?: string }; finish_reason?: string }[]
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
  promptFeedback?: { blockReason?: string }
}
const examples = String.raw`**我们可以先把任务拆成三步**，再用一个小例子核对结果。

| 步骤 | 目标 |
| --- | --- |
| 1. 列出已知 | 明确输入和限制 |
| 2. 制定做法 | 用最小示例验证 |
| 3. 检查结果 | 确认边界与下一步 |

### 一个可运行的示例

~~~typescript
const scores = [82, 91, 88, 95]
const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length

console.log(mean(scores))
~~~

如果用 $x_i$ 表示每个数据点，平均值写作：

$$
\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i
$$

你可以把自己的材料发过来，我们再针对内容缩小范围。`

async function* mock(messages: Message[], signal: AbortSignal): AsyncGenerator<Delta> {
  yield { thinking: '演示摘要：先识别任务目标，再用步骤、示例和可核查的公式组织回答。' }
  const input = messages[messages.length - 1]?.text.trim()
  const response = (input ? '收到。我会围绕你的问题整理一个起点。\n\n' : '我收到了你的附件。\n\n') + examples
  for (const part of response.match(/.{1,12}|\n/g) ?? []) {
    signal.throwIfAborted()
    await new Promise(resolve => setTimeout(resolve, 21))
    signal.throwIfAborted()
    yield { text: part }
  }
}

export async function* streamChat(config: Config, messages: Message[], signal: AbortSignal): AsyncGenerator<Delta> {
  if (config.provider === 'mock') { yield* mock(messages, signal); return }
  const request = makeRequest(config, messages)
  let response: Response
  try {
    response = await fetch(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal, redirect: 'error', credentials: 'omit' })
  } catch {
    signal.throwIfAborted()
    throw new Error('无法连接模型服务。请检查接口地址、网络和该接口的跨域设置。')
  }
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? '请检查密钥与接口权限。' : response.status === 429 ? '请求过多或额度不足，请稍后重试。' : '请检查模型名称、服务地址或附件格式。'
    throw new Error('模型接口返回 HTTP ' + response.status + '。' + hint)
  }
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    throw new Error('接口未返回 SSE 流，请检查模型服务的流式输出配置。')
  }
  let received = false
  for await (const frame of readSse(response.body, signal)) {
    if (frame === '[DONE]') break
    const chunk: Chunk = JSON.parse(frame)
    if (chunk.error || chunk.promptFeedback?.blockReason) throw new Error('模型服务未能完成该请求。')
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason === 'content_filter') throw new Error('模型服务拒绝生成此回复。')
    const delta = choice?.delta
    if (delta?.content) { received = true; yield { text: delta.content } }
    const reasoning = delta?.reasoning_summary ?? delta?.reasoning_content ?? delta?.reasoning
    if (reasoning) yield { thinking: reasoning }
    const candidate = chunk.candidates?.[0]
    if (candidate?.finishReason && ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(candidate.finishReason)) throw new Error('模型服务拒绝生成此回复。')
    for (const part of candidate?.content?.parts ?? []) {
      if (!part.text) continue
      if (part.thought) yield { thinking: part.text }
      else { received = true; yield { text: part.text } }
    }
  }
  if (!received) throw new Error('模型服务没有返回正文。请重试或检查模型配置。')
}
