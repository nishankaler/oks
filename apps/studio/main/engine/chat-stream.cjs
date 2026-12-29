const { summaryText } = require('../stream.cjs')
const { publicSummary } = require('./summary.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')

// Keep prose streaming. Release a batch of tool calls to OpenCode only once
// the upstream has confirmed it finished and the entire batch is well formed.
async function* chatStream(stream, run, generation) {
  const calls = new Map()
  const summary = publicSummary(run)
  let text = '',
    writing = false,
    preparing = false,
    buffer = '',
    finished = false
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
    const delta =
      choice?.delta ||
      (!text &&
      !calls.size &&
      choice?.finish_reason === 'stop' &&
      !choice.message?.tool_calls &&
      typeof choice.message?.content === 'string'
        ? { content: choice.message.content }
        : {})
    if (frame.error || choice?.error || delta.error) throw Error('Model request failed.')
    if (!choice) return frame
    if (finished) throw Error('Unexpected data after completion.')
    const note = summaryText(delta.reasoning_summary)
    if (note) summary.write(note)
    if (Array.isArray(delta.reasoning_details)) {
      if (!note) {
        for (const detail of delta.reasoning_details) {
          if (detail?.type === 'reasoning.summary' || detail?.type === 'summary')
            summary.write(detail.summary, detail.index)
        }
      }
      const opaque = delta.reasoning_details.filter(
        (d) => d?.type === 'reasoning.encrypted' || d?.type === 'encrypted'
      )
      if (opaque.length) delta.reasoning_details = opaque
      else delete delta.reasoning_details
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
      if (!preparing && !choice.finish_reason) {
        preparing = true
        const name = current.function.name
        const message =
          name === 'shell'
            ? 'Preparing command'
            : ['edit', 'write', 'patch'].includes(name)
              ? 'Preparing edits'
              : name === 'studio_skill'
                ? 'Preparing skill'
                : 'Preparing tools'
        run.emit('studio/progress', { message })
      }
      if (current.function.arguments.length > 4e6 || calls.size > 100)
        throw Error('Tool request too large.')
      calls.set(index, current)
    }
    delete delta.tool_calls
    if (!choice.finish_reason && !frame.usage && !Object.keys(delta).length) return
    if (choice.finish_reason) {
      finished = true
      if (hasStudioAction(text) || (run.textOnly && calls.size)) {
        run.invalidAction = true
        throw Error('The model printed a command as plain text. No action was taken.')
      }
      if (choice.finish_reason === 'length') throw Error('The reply reached its output limit.')
      summary.finish()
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
      // A single network read may contain hundreds of tokens. Coalesce only
      // adjacent plain answer fragments within it. Never wait for another read
      // or merge across a tool, role, usage record or finish marker.
      let pending
      for (const block of frames) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        const frame = decode(data)
        if (!frame) continue
        const choice = frame.choices?.[0]
        if (!writing && choice?.delta?.content) {
          writing = true
          yield 'data: ' + JSON.stringify(frame) + '\n\n'
          continue
        }
        const plain =
          frame.choices?.length === 1 &&
          !frame.usage &&
          !choice?.finish_reason &&
          !choice?.logprobs &&
          typeof choice?.delta?.content === 'string' &&
          !!choice.delta.content &&
          Object.keys(choice.delta).length === 1
        if (pending && plain && pending.id === frame.id && pending.choices[0].index === choice.index) {
          pending.choices[0].delta.content += choice.delta.content
          continue
        }
        if (pending) yield 'data: ' + JSON.stringify(pending) + '\n\n'
        pending = plain ? frame : undefined
        if (!plain) yield 'data: ' + JSON.stringify(frame) + '\n\n'
      }
      if (pending) yield 'data: ' + JSON.stringify(pending) + '\n\n'
    }
    if (!finished) throw Error('The model stopped sending data before the reply finished.')
    yield 'data: [DONE]\n\n'
  } catch (error) {
    if (error instanceof SyntaxError) run.failure = 'Malformed model stream.'
    else if (error.message === 'terminated' || error.cause?.code === 'UND_ERR_SOCKET')
      run.failure = 'The connection to the model dropped before the reply finished.'
    else run.failure = error.message
    run.finish.reject(Error(run.failure))
    throw error
  }
}
module.exports = { chatStream }
