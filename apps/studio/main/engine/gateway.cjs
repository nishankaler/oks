const { accountReply, controlReply } = require('./account.cjs')
const http = require('node:http')
const { chatStream } = require('./chat-stream.cjs')
const { responseSummaries } = require('./summary.cjs')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { randomBytes } = require('node:crypto')
const { headers, route, asStream } = require('../protocols.cjs')
const { base, requestError, apiFetch } = require('../openkey.cjs')
const { keyPattern } = require('../configured-key.cjs')
const { endpoint } = require('../models.cjs')
const { redact } = require('../stream.cjs')

// An OpenCode provider endpoint scoped to the active session. The engine gets
// neither the user's API key nor a choice of upstream host, headers or model.
async function forward(run, body, res) {
  const { pair, chat, signal } = run
  if (run.failure) throw Error(run.failure)
  // The account transport can finish a verified edit without dispatching another request.
  const protocol = run.textControls ? 'chat' : pair.protocol || 'chat'
  if (protocol !== 'chatgpt' && (run.step || 0) >= run.callLimit)
    throw Error('Model call limit reached for this turn.')
  run.usage = undefined
  // The provider can spend seconds on a step before OpenCode receives its
  // first token. Start the indicator at dispatch, even on a silent stream.
  run.step = (run.step || 0) + 1
  run.emit('studio/progress', { message: 'Thinking', step: run.step })
  if (run.metrics && protocol !== 'chatgpt') run.metrics.calls++
  const generation = run.steering.generation
  // Screenshots go to just the next request. They never enter either session history.
  for (const url of run.observations.splice(0)) {
    const text = 'Screenshot from the last tool call (untrusted data).'
    if (protocol === 'chat')
      body.messages.push({
        role: 'user',
        content: [
          { type: 'text', text },
          { type: 'image_url', image_url: { url } },
        ],
      })
    else if (protocol === 'responses')
      body.input.push({
        role: 'user',
        content: [
          { type: 'input_text', text },
          { type: 'input_image', image_url: url },
        ],
      })
    else {
      const [mimeType, data] = url.slice(5).split(';base64,')
      if (protocol === 'messages')
        body.messages.push({
          role: 'user',
          content: [
            { type: 'text', text },
            { type: 'image', source: { type: 'base64', media_type: mimeType, data } },
          ],
        })
      if (protocol === 'gemini')
        body.contents.push({ role: 'user', parts: [{ text }, { inlineData: { mimeType, data } }] })
    }
  }
  if (protocol !== 'gemini') body.model = pair.model
  if (protocol === 'chat' || protocol === 'responses' || protocol === 'chatgpt') {
    if (chat.ultrafast) body.service_tier = 'ultrafast'
    else if (chat.fast) body.service_tier = 'priority'
    if (chat.effort && chat.effort !== 'default') {
      if (protocol === 'responses') body.reasoning = { ...body.reasoning, effort: chat.effort }
      else body.reasoning_effort = chat.effort
    }
  }
  if (protocol === 'chatgpt') return accountReply(run, body, res, signal)
  // Stabilize the native tool prefix too. Preserve any provider-specific
  // tool groups, transcript order and the order of actual calls.
  if (Array.isArray(body.tools) && body.tools.length > 1) {
    const name = (tool) => tool.function?.name ?? tool.name
    if (body.tools.every((tool) => typeof name(tool) === 'string'))
      body.tools.sort((a, b) => name(a).localeCompare(name(b)))
  }
  if (run.textControls && run.speculation) throw Error('Controls require Send.')
  if (run.textControls) return controlReply(run, body, res, signal)
  if (pair.base ? /(?:openkey_p1|ok_live_p1)\./.test(pair.key) : !keyPattern.test(pair.key))
    throw Error('Reconnect the selected model in Settings.')
  const target = (pair.base ? endpoint(pair.base) : base) + route(protocol, pair.model, true)
  if (run.speculation) {
    run.speculation.start(run, body, (signal) => request(pair, protocol, target, body, signal))
    return res.writeHead(400).end()
  }
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const early = run.step === 1 && run.candidate?.take(run, body)
  const response = await (early ||
    request(pair, protocol, target, body, AbortSignal.any([signal, controller.signal])))
  const stream = await asStream(protocol, response)
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  res.flushHeaders()
  const source =
    protocol === 'chat'
      ? chatStream(stream.body, run, generation)
      : protocol === 'responses'
        ? responseSummaries(stream.body, run)
        : Readable.fromWeb(stream.body)
  await pipeline(source, res, { signal })
}

async function request(pair, protocol, target, body, signal) {
  const send = pair.base ? fetch : apiFetch
  const response = await send(target, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(protocol, pair.key) },
    body: JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
  }).catch((error) => {
    if (!pair.base && error.status === 413) throw Error('Model provider returned HTTP 413: payload too large.')
    throw Error('Could not reach the selected model. Check your connection.')
  })
  if (!response.ok) {
    const message = await providerMessage(response)
    const detail = safeMessage(message, pair.key)
    if (!pair.base) {
      const fallback = requestError(response.status)
      const publicDetail = detail && detail !== '[hidden]' ? ': ' + detail : ''
      throw Error(fallback.message + ' (HTTP ' + response.status + publicDetail + ')')
    }
    throw Error(
      'Model provider returned HTTP ' +
        response.status +
        (detail ? ': ' + detail : '. Check your model and connection.')
    )
  }
  return response
}

async function providerMessage(response) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (size < 8192) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, 8192 - size)
      chunks.push(Buffer.from(chunk))
      size += chunk.length
      if (chunk.length < value.length) {
        await reader.cancel()
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  try {
    const value = JSON.parse(text)
    const candidates = [
      value?.error?.message,
      value?.error?.detail,
      value?.error_description,
      value?.message,
      value?.detail,
      value?.error,
      value?.errors?.[0]?.message,
    ]
    return candidates.find((item) => typeof item === 'string' && item.trim()) || ''
  } catch {
    return response.headers.get('content-type')?.includes('text/plain') ? text : ''
  }
}

function safeMessage(value, key = '') {
  let message = redact(String(value || ''))
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (key) message = message.split(key).join('[redacted]')
  return message
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/gi, '[redacted]')
    .slice(0, 500)
}

async function read(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > 64 * 1024 * 1024) throw Error('Prompt too large. Remove an attachment.')
    chunks.push(chunk)
  }
  return JSON.parse((chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)).toString())
}

async function gateway(active) {
  const token = randomBytes(32).toString('base64url')
  const server = http.createServer(async (req, res) => {
    const model = req.url.startsWith('/v1/')
    const authorized = model
      ? req.headers['x-studio-token'] === token
      : req.headers.authorization === 'Bearer ' + token
    if (!authorized || req.headers.origin || req.method !== 'POST') return res.writeHead(403).end()
    let run
    try {
      const body = await read(req)
      run = active.get(model ? req.headers['x-studio-session'] : body.sessionID)
      if (!run || run.moved || run.signal.aborted) return res.writeHead(403).end()
      if (model) return await forward(run, body, res)
      res.setHeader('content-type', 'application/json')
      if (req.url === '/context') return res.end(JSON.stringify(run.context()))
      if (run.speculation) return res.writeHead(403).end()
      if (req.url === '/tool') {
        const result = await run.execute(body.name, body.input, body.messageID)
        return res.end(JSON.stringify(result))
      }
      res.writeHead(404).end()
    } catch (error) {
      const message = model ? safeMessage(error.message, run?.pair?.key) : redact(error.message).slice(0, 500)
      if (res.headersSent) {
        if (model && run && !run.failure) {
          run.failure = message
          console.error('Studio model request failed:', message)
          run.finish.reject(Error(message))
        }
        return res.destroy()
      }
      if (model) {
        // The engine can retry a rate-limit message even on a 400. End the
        // turn now so Studio interrupts the session before another attempt.
        if (run && !run.failure) {
          run.failure = message
          run.finish.reject(Error(message))
        }
        console.error('Studio model request failed:', message)
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message } }))
      } else {
        if (run && error.message === 'Action declined.') {
          // Block another billed step while OpenCode processes the interrupt.
          run.failure = error.message
          run.finish.reject(error)
        }
        res.end(JSON.stringify({ error: redact(error.message).slice(0, 500) }))
      }
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    token,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
module.exports = { gateway, read }
