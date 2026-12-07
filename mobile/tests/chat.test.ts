import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { defaults, makeRequest, readSse, streamChat } from '../src/chat/chatService'
import type { Message } from '../src/chat/types'

const sample: Message = { id: 'user', role: 'user', text: '解释一道题' }
const encoder = new TextEncoder()
async function collect<T>(iter: AsyncIterable<T>) {
  const values: T[] = []
  for await (const value of iter) values.push(value)
  return values
}
async function json(req: IncomingMessage) {
  let body = ''
  for await (const chunk of req) body += chunk
  return JSON.parse(body)
}
test('SSE assembles UTF-8 sequences, CRLF and multi-line data', async () => {
  const raw = encoder.encode(': ping\r\ndata: 帧\r\ndata: 一\r\n\r\ndata: [DONE]\n\n')
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { for (const byte of raw) controller.enqueue(Uint8Array.of(byte)); controller.close() },
  })
  assert.deepEqual(await collect(readSse(stream, new AbortController().signal)), ['帧\n一', '[DONE]'])
})
test('provider formats preserve attachment type and keep keys out of URLs', () => {
  const file = { id: 'image', name: '题.png', mime: 'image/png', data: 'data:image/png;base64,AA==', size: 1 }
  const gemini = makeRequest({ ...defaults.gemini, key: 'fixture-key' }, [{ ...sample, files: [file] }])
  assert.equal(gemini.headers['x-goog-api-key'], 'fixture-key')
  assert.ok(!gemini.url.includes('fixture-key'))
  assert.match(JSON.stringify(gemini.body), /inlineData.*image\/png/)
  const openai = makeRequest({ ...defaults.openai, key: 'fixture-key' }, [{ ...sample, files: [file] }])
  assert.equal(openai.headers.Authorization, 'Bearer fixture-key')
  assert.match(JSON.stringify(openai.body), /image_url.*data:image\/png/)
  assert.throws(() => makeRequest({ ...defaults.openai, base: 'http://example.org' }, [sample]), /HTTPS/)
})
test('local HTTP fixtures stream OpenAI and Gemini replies and surface provider errors', async t => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const server = createServer(async (req, res) => {
    const url = req.url || ''
    requests.push({ url, body: await json(req) })
    if (url.startsWith('/denied')) { res.writeHead(401); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (url.startsWith('/gemini')) {
      for (const part of [{ text: '摘要', thought: true }, { text: '回答' }]) res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [part] } }] }) + '\n\n')
      res.end()
      return
    }
    for (const delta of [{ reasoning_content: '摘要' }, { content: '回答' }]) res.write('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  for (const provider of ['openai','gemini'] as const) {
    const deltas = await collect(streamChat({ ...defaults[provider], base: base + '/' + provider }, [sample], new AbortController().signal))
    assert.deepEqual(deltas, [{ thinking: '摘要' }, { text: '回答' }])
  }
  assert.equal(requests[0].url, '/openai/chat/completions')
  assert.equal(requests[0].body.stream, true)
  assert.match(requests[1].url, /streamGenerateContent\?alt=sse$/)
  assert.deepEqual(requests[1].body.contents, [{ role: 'user', parts: [{ text: sample.text }] }])
  await assert.rejects(collect(streamChat({ ...defaults.openai, base: base + '/denied' }, [sample], new AbortController().signal)), /HTTP 401/)
})
test('mock generation is cancellable', async () => {
  const controller = new AbortController()
  const stream = streamChat(defaults.mock, [sample], controller.signal)
  assert.ok((await stream.next()).value?.thinking)
  controller.abort()
  await assert.rejects(stream.next(), { name: 'AbortError' })
})
