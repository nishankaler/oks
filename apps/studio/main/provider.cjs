const { ai, Message, openaiCompatible, anthropicCompatible, google } = require(
  process.versions.electron ? '../build/ai-sdk.cjs' : './ai-sdk.mjs'
)
const { asStream } = require('./protocols.cjs')
const { redact, publicDelta, summaryText } = require('./stream.cjs')

function providerModel(protocol, id, settings) {
  if (protocol === 'messages') return anthropicCompatible(settings).model(id)
  if (protocol === 'gemini') return google(settings).model(id)
  // Some compatible hosts send only [DONE]. Check for either terminal
  // marker ourselves so a dropped connection can never authorize a tool.
  return openaiCompatible(settings).model(
    id,
    protocol === 'responses' ? { api: 'responses' } : { compatibility: { requireFinishReason: false } }
  )
}

function message(input) {
  if (input.role === 'tool') return Message.tool(input.content)
  if (input.role !== 'user' || typeof input.content === 'string') return Message.make(input)
  return Message.user(
    input.content.map((part) => {
      if (part.type === 'text') return part
      const url = part.image_url?.url
      if (!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(url))
        throw Error('Check the attached image.')
      return { type: 'media', media: url }
    })
  )
}

async function streamReply({
  baseURL,
  target,
  protocol,
  key,
  chat,
  signal,
  delta,
  usage,
  summary,
  httpError,
  transport = fetch,
}) {
  signal?.throwIfAborted()
  const model = providerModel(protocol, chat.model, { baseURL, apiKey: key || false })
  let status
  const send = async (url, options) => {
    if (String(url) !== target || options.method !== 'POST') throw Error('Provider endpoint changed.')
    const { authorization, ...headers } = options.headers
    if (authorization) headers.Authorization = authorization
    const response = await transport(target, {
      ...options,
      headers,
      body: new TextDecoder().decode(options.body),
      redirect: 'error',
      cache: 'no-store',
    })
    status = response.status
    return asStream(protocol, response)
  }
  const request = {
    model,
    system: chat.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n'),
    messages: chat.messages.filter((m) => m.role !== 'system').map(message),
    tools: chat.tools,
    ...(protocol === 'messages' && { maxTokens: 8192 }),
    native: {
      ...(chat.service_tier && { serviceTier: chat.service_tier }),
      ...(chat.reasoning_effort && { reasoningEffort: chat.reasoning_effort }),
    },
    http: { fetch: send, timeout: 120000 },
    includeRaw: protocol === 'chat' || protocol === 'responses',
  }
  const write = publicDelta(delta)
  let preview = ''
  const displaySummary = publicDelta(
    summary &&
      ((text) => {
        preview = (preview + text).slice(0, 4000)
        if (preview.trim()) summary(preview, true)
      })
  )
  let finish,
    note = '',
    ended = protocol !== 'chat',
    invalid = false
  try {
    for await (const event of ai.stream(request, { signal })) {
      signal?.throwIfAborted()
      if (event.type === 'text-delta') write(event.text)
      if (event.type === 'tool-input-error') invalid = true
      if (event.type === 'finish') finish = event
      if (event.type !== 'raw') continue
      const frame = event.data
      if (protocol === 'chat') {
        const choice = frame?.choices?.[0]
        if (frame?.error || choice?.error || choice?.delta?.error) throw Error('Generation failed.')
        if (choice?.finish_reason || frame === '[DONE]') ended = true
        if (summary && note.length < 5000) {
          const part = summaryText(choice?.delta?.reasoning_summary).slice(0, 5000 - note.length)
          note += part
          displaySummary(part)
        }
      } else if (frame?.type === 'response.completed') {
        note = (frame.response?.output || [])
          .filter((item) => item.type === 'reasoning')
          .map((item) => summaryText(item.summary))
          .join('\n')
      }
    }
  } catch (error) {
    signal?.throwIfAborted()
    // Provider errors can contain the request, key, or private model output.
    if (status && status >= 300) throw httpError(status)
    if (error.reason?._tag === 'Timeout') throw Error('The model request timed out.')
    if (status) throw Error('The provider returned an incomplete or unreadable reply.')
    throw Error('Could not reach the model provider. Submitted messages can still consume quota.')
  }
  signal?.throwIfAborted()
  if (!ended || !finish) throw Error('Incomplete stream.')
  const u = finish.usage
  if (u)
    usage?.({
      prompt_tokens: u.inputTokens,
      completion_tokens: u.outputTokens,
      total_tokens: u.totalTokens,
      prompt_tokens_details: { cached_tokens: u.cacheReadInputTokens },
    })
  if (note.trim()) summary?.(redact(note).slice(0, 4000))
  if (finish.reason === 'length') throw Error('The reply reached the model’s output limit.')
  const text = redact(Message.text(finish.message))
  const calls = Message.toolCalls(finish.message).filter((call) => !call.providerExecuted)
  if (invalid || (calls.length && finish.reason !== 'tool-calls' && finish.reason !== 'stop'))
    throw Error('The provider returned an incomplete tool request. No action ran.')
  if (!calls.length && !text.trim()) throw Error('The model returned no text.')
  return { text, calls: calls.length ? JSON.parse(redact(JSON.stringify(calls))) : [] }
}
module.exports = { streamReply }
