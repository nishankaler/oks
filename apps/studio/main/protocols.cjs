const { redact } = require('./stream.cjs')

function route(protocol = 'chat', model, stream = false) {
  switch (protocol) {
    case 'chat':
      return '/chat/completions'
    case 'responses':
      return '/responses'
    case 'messages':
      return '/messages'
    case 'gemini':
      if (!/^[A-Za-z0-9._-]+$/.test(model)) throw Error('Use a Gemini model ID without the models/ prefix.')
      return '/models/' + model + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent')
    default:
      throw Error('Choose a supported API format.')
  }
}
function headers(protocol, key) {
  if (protocol === 'messages')
    return { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
  if (!key) return {}
  return protocol === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key }
}
function parts(content, protocol) {
  const values = typeof content === 'string' ? [{ type: 'text', text: content }] : content
  return values.map((v) => {
    if (v.type === 'text')
      return protocol === 'gemini'
        ? { text: v.text }
        : { type: protocol === 'responses' ? 'input_text' : 'text', text: v.text }
    const match = v.image_url?.url?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw Error('Check the attached image.')
    const [, mimeType, data] = match
    if (protocol === 'responses') return { type: 'input_image', image_url: v.image_url.url }
    if (protocol === 'gemini') return { inlineData: { mimeType, data } }
    return { type: 'image', source: { type: 'base64', media_type: mimeType, data } }
  })
}
function payload(protocol, chat) {
  if (!protocol || protocol === 'chat') return chat
  const { model, messages, reasoning_effort, service_tier } = chat
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n')
  const input = messages.filter((m) => m.role !== 'system')
  if (protocol === 'responses')
    return {
      model,
      store: false,
      instructions: system,
      input: input.map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : parts(m.content, protocol),
      })),
      ...(reasoning_effort ? { reasoning: { effort: reasoning_effort } } : {}),
      service_tier,
    }
  if (reasoning_effort || service_tier) throw Error('Choose default effort and speed for this API format.')
  if (protocol === 'messages')
    return {
      model,
      system,
      max_tokens: 8192,
      messages: input.map((m) => ({ role: m.role, content: parts(m.content, protocol) })),
    }
  if (protocol === 'gemini')
    return {
      systemInstruction: { parts: [{ text: system }] },
      contents: input.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: parts(m.content, protocol),
      })),
    }
  throw Error('Unknown API format.')
}

function answer(protocol, data, usage, summary) {
  const u = data.usage || data.usageMetadata
  if (u)
    usage?.({
      prompt_tokens:
        protocol === 'messages'
          ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)
          : (u.input_tokens ?? u.promptTokenCount),
      prompt_tokens_details: {
        cached_tokens:
          u.input_tokens_details?.cached_tokens ?? u.cachedContentTokenCount ?? u.cache_read_input_tokens,
      },
      completion_tokens: u.output_tokens ?? u.candidatesTokenCount,
      total_tokens: u.total_tokens ?? u.totalTokenCount,
      ...(u.modelContextWindow || u.context_window || u.context_length
        ? { modelContextWindow: u.modelContextWindow ?? u.context_window ?? u.context_length }
        : {}),
    })
  let text
  if (protocol === 'messages') text = data.content?.filter((c) => c.type === 'text').map((c) => c.text)
  if (protocol === 'gemini')
    text = data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
  if (protocol === 'responses') {
    if (data.status && data.status !== 'completed')
      throw Error('The provider returned an incomplete response.')
    text = data.output
      ?.filter((o) => o.type === 'message')
      .flatMap((o) => o.content.filter((p) => p.type === 'output_text').map((p) => p.text))
    const note = data.output
      ?.filter((o) => o.type === 'reasoning')
      .flatMap((o) => o.summary?.filter((p) => p.type === 'summary_text').map((p) => p.text) || [])
      .join('\n')
    if (note) summary?.(redact(note).slice(0, 4000))
  }
  const result = text?.join('\n')
  if (!result?.trim()) throw Error('The model returned no text.')
  return redact(result)
}

// Some compatible gateways answer a streaming request with one JSON document.
// Feed that response into the same OpenCode decoder, without another network request.
function frames(protocol, data) {
  if (data.error) throw Error('Generation failed.')
  if (protocol === 'chat') {
    const choice = data.choices[0]
    const delta = choice.message
    if (choice.error || delta.error) throw Error('Generation failed.')
    if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((call, index) => ({ ...call, index }))
    return [{ choices: [{ delta, finish_reason: choice.finish_reason || 'stop' }], usage: data.usage }]
  }
  if (protocol === 'responses') {
    if (data.status && data.status !== 'completed') throw Error('Incomplete response.')
    return [
      ...data.output.map((item, index) => ({
        type: 'response.output_item.done',
        output_index: index,
        item: { id: 'item_' + index, ...item },
      })),
      {
        type: 'response.completed',
        response: { usage: data.usage, output: data.output.filter((item) => item.type === 'reasoning') },
      },
    ]
  }
  if (protocol === 'messages')
    return [
      { type: 'message_start', message: { usage: data.usage } },
      ...data.content.flatMap((content_block, index) => [
        { type: 'content_block_start', index, content_block },
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: data.stop_reason || 'end_turn' } },
      { type: 'message_stop' },
    ]
  return [data]
}
async function asStream(protocol, response) {
  if (!response.ok || response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream'))
    return response
  const events = frames(protocol, await response.json())
  return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}
module.exports = { route, headers, payload, answer, asStream }
