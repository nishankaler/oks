const { randomUUID } = require('node:crypto')
const { publicDelta, redact, summaryText } = require('../stream.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')

// Keep prose streaming. Release a batch of tool calls to OpenCode only once
// the upstream has confirmed it finished and the entire batch is well formed.
async function* chatStream(stream, run, generation) {
  const calls = new Map()
  const id = randomUUID()
  let text = '',
    summary = '',
    preview = '',
    buffer = '',
    finished = false
  const show = publicDelta((value) => {
    preview = (preview + value).slice(0, 4000)
    if (preview.trim())
      run.emit('studio/summary', { item: { type: 'summary', id, text: preview, live: true } })
  })
  function decode(data) {
    if (data === '[DONE]') {
      if (finished) return
      data = JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: calls.size ? 'tool_calls' : 'stop' }],
      })
    }
    const frame = JSON.parse(data)
    if (frame.usage) run.usage = frame.usage
    const choice = frame.choices?.[0]
    const delta = choice?.delta || {}
    if (frame.error || choice?.error || delta.error) throw Error('Model request failed.')
    if (!choice) return frame
    if (finished) throw Error('Unexpected data after completion.')
    const extra = summaryText(delta.reasoning_summary)
    if (extra && summary.length < 4000) {
      summary += extra
      show(extra)
    }
    delete delta.reasoning_summary
    delete delta.reasoning_content
    delete delta.reasoning
    if (typeof delta.content === 'string') text += delta.content
    for (const item of delta.tool_calls || []) {
      const index = item.index ?? 0
      const current = calls.get(index) || { index, type: 'function', function: { name: '', arguments: '' } }
      if (item.id && current.id && current.id !== item.id) throw Error('Conflicting tool requests.')
      current.id ||= item.id
      current.function.name += item.function?.name || ''
      current.function.arguments += item.function?.arguments || ''
      if (current.function.arguments.length > 4e6 || calls.size > 100)
        throw Error('Tool request too large.')
      calls.set(index, current)
    }
    delete delta.tool_calls
    if (choice.finish_reason) {
      finished = true
      if (hasStudioAction(text))
        throw Error('The model printed a command as plain text. No action was taken.')
      if (choice.finish_reason === 'length') throw Error('The reply reached its output limit.')
      if (summary.trim())
        run.append({ type: 'summary', id, text: redact(summary).slice(0, 4000), live: false })
      if (calls.size && run.steering.generation === generation) {
        const ids = new Set()
        for (const call of calls.values()) {
          if (!call.id || !call.function.name || ids.has(call.id))
            throw Error('Invalid or duplicate tool request.')
          ids.add(call.id)
          const input = JSON.parse(call.function.arguments || '{}')
          if (!input || Array.isArray(input) || typeof input !== 'object')
            throw Error('Invalid tool arguments.')
        }
        delta.tool_calls = [...calls.values()]
        choice.finish_reason = 'tool_calls'
      } else if (calls.size) {
        // OpenCode retries a completely empty response before delivering the
        // queued steer. Record why the pending tool batch was discarded.
        if (!text.trim()) delta.content = 'Pending action canceled after your update.'
        choice.finish_reason = 'stop'
      }
    }
    choice.delta = delta
    return frame
  }
  try {
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()
      for (const block of frames) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        const frame = decode(data)
        if (frame) yield 'data: ' + JSON.stringify(frame) + '\n\n'
      }
    }
    if (!finished) throw Error('Incomplete model stream.')
    yield 'data: [DONE]\n\n'
  } catch (error) {
    run.failure = error instanceof SyntaxError ? 'Malformed model stream.' : error.message
    run.finish.reject(Error(run.failure))
    throw error
  }
}
module.exports = { chatStream }
