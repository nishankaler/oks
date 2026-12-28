const { randomUUID } = require('node:crypto')
const { publicSummary } = require('./summary.cjs')
const { redact } = require('../stream.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')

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
  const summary = publicSummary(run)
  const reply = await run.pair.runChatGPT(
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
  const data = {
    choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: run.usage,
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n')
}
module.exports = { accountReply }
