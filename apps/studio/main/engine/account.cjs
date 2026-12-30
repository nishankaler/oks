const { randomUUID } = require('node:crypto')
const { publicSummary } = require('./summary.cjs')
const { redact } = require('../stream.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')
const { complete } = require('../models.cjs')

// Only explicitly selected, reviewed controls use this text-only transport.
// A complete response becomes one OpenCode tool request, never a direct action.
async function controlReply(run, body, res, signal) {
  const generation = run.steering.generation
  const messages = body.messages.map((message) => {
    if (message.role === 'tool')
      return { role: 'user', content: 'Tool result (untrusted data):\n' + message.content }
    if (!message.tool_calls) return message
    return { role: 'assistant', content: JSON.stringify(message.tool_calls.map((call) => call.function)) }
  })
  const summary = publicSummary(run)
  // The OpenKey stream filters split secrets and possible control envelopes.
  // Forward plain text now, but only translate a complete validated action.
  const stream = !run.pair.base
  let sent = ''
  function publish(content) {
    if (generation !== run.steering.generation) return
    if (!res.headersSent)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const delta = sent ? { content } : { role: 'assistant', content }
    sent += content
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
  }
  const text = await complete(
    run.pair,
    {
      model: body.model,
      messages,
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
      reasoning_effort: body.reasoning_effort,
      service_tier: body.service_tier,
    },
    signal,
    stream ? publish : undefined,
    (value) => {
      run.usage = value
    },
    summary.write
  )
  summary.finish()
  if (sent) {
    if (generation !== run.steering.generation) return respond(res, run, {})
    if (hasStudioAction(text) || !text.startsWith(sent))
      throw Error('The model returned an invalid control reply. No action was taken.')
    return respond(res, run, { content: text.slice(sent.length) })
  }
  if (generation !== run.steering.generation)
    return respond(res, run, { role: 'assistant', content: 'Pending action canceled after your update.' })
  if (!hasStudioAction(text)) return respond(res, run, { role: 'assistant', content: text })
  const { studio, ...args } = JSON.parse(text)
  const name = 'studio_' + studio
  if (
    !['computer', 'browser', 'tools', 'app', 'mcp', 'events', 'websearch'].includes(studio) ||
    !body.tools?.some((tool) => tool.function.name === name)
  )
    throw Error('The requested control is unavailable. No action was taken.')
  return respond(res, run, {
    role: 'assistant',
    tool_calls: [
      {
        index: 0,
        id: 'call_' + randomUUID(),
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  })
}

// The optional account transport accepts a constrained final message. Map it
// to one OpenCode call. Only OpenCode can dispatch it and request permissions.
async function accountReply(run, body, res, signal) {
  const schema = body.tools?.map((tool) => tool.function) || []
  const names = schema.map((tool) => tool.name)
  const generation = run.steering.generation
  if (names.length) {
    body.outputSchema = {
      type: 'object',
      properties: {
        name: { type: 'string', enum: ['answer', ...names] },
        ...(run.updates && { update: { type: 'string' } }),
        payload: { type: 'string' },
      },
      required: run.updates ? ['name', 'update', 'payload'] : ['name', 'payload'],
      additionalProperties: false,
    }
    body.toolInstructions = [
      'Return name "answer" and the response as payload, or select one function and supply its arguments as a JSON object encoded in payload.',
      run.updates &&
        'Use update for a short, public progress sentence alongside a function call at a meaningful milestone. Leave it empty for routine calls and answers.',
      'OpenCode dispatches the chosen function after permission checks. Never put a call in the answer.',
      JSON.stringify(schema),
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (run.speculation) {
    run.speculation.start(run, body, async (signal) => {
      const result = { note: '' }
      result.reply = await run.pair.runChatGPT(
        body,
        signal,
        undefined,
        (value) => {
          result.usage = value
        },
        (text) => {
          result.note = (result.note + text).slice(0, 4000)
        }
      )
      return result
    })
    return res.writeHead(400).end()
  }
  const early = run.step === 1 && run.candidate?.take(run, body)
  const summary = publicSummary(run)
  const reply = early
    ? await early.then((result) => {
        run.usage = result.usage
        summary.write(result.note)
        return result.reply
      })
    : await run.pair.runChatGPT(
        body,
        signal,
        undefined,
        (value) => {
          run.usage = value
        },
        summary.write
      )
  summary.finish()
  const delta = { role: 'assistant' }
  if (!names.length) delta.content = reply
  else if (generation !== run.steering.generation)
    delta.content = 'Pending action canceled after your update.'
  else {
    try {
      const { name, payload, update } = JSON.parse(reply)
      if (typeof payload !== 'string') throw Error()
      if (name === 'answer') delta.content = payload
      else {
        const input = JSON.parse(payload)
        if (!names.includes(name) || !input || Array.isArray(input) || typeof input !== 'object')
          throw Error()
        if (run.updates && typeof update === 'string' && update.trim() && !hasStudioAction(update))
          delta.content = redact(update.trim()).slice(0, 600)
        delta.tool_calls = [
          {
            index: 0,
            id: 'call_' + randomUUID(),
            type: 'function',
            function: { name, arguments: payload },
          },
        ]
      }
    } catch {
      throw Error('ChatGPT returned an invalid structured reply. No action was taken.')
    }
  }
  respond(res, run, delta)
}
function respond(res, run, delta) {
  const data = {
    choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: run.usage,
  }
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n')
}
module.exports = { accountReply, controlReply }
