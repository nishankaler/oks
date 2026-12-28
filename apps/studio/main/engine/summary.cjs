const { randomUUID } = require('node:crypto')
const { publicDelta, redact, summaryText } = require('../stream.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')

// Each model step gets one replaceable row. Keep public summaries out of the
// model's next prompt and never use raw reasoning as a fallback.
function publicSummary(run) {
  const id = randomUUID()
  let text = ''
  let preview = ''
  let part
  const display = publicDelta((chunk) => {
    preview += chunk
    if (preview.trim() && !run.signal?.aborted)
      run.emit('studio/summary', { item: { type: 'summary', id, text: preview, live: true } })
  })
  return {
    write(chunk, index = 0) {
      if (typeof chunk !== 'string' || !chunk || text.length >= 4000) return
      const value = ((text && part !== index ? '\n' : '') + chunk).slice(0, 4000 - text.length)
      part = index
      text += value
      display(value)
    },
    finish(final) {
      if (run.signal?.aborted) return
      const value = redact(final || text).slice(0, 4000)
      if (value.trim() && !hasStudioAction(value))
        run.append({ type: 'summary', id, text: value, live: false })
      else if (preview) run.emit('item/discarded', { itemId: id })
    },
  }
}

// Pass the original bytes through to OpenCode. Only inspect the explicitly
// public summary frames, including providers that return a single JSON result.
async function* responseSummaries(source, run) {
  const summary = publicSummary(run)
  const decoder = new TextDecoder()
  let pending = ''
  const parts = new Map()
  function inspect(frame) {
    if (!frame.includes('summary') && !frame.includes('response.completed')) return
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return // OpenCode is responsible for protocol errors.
    }
    if (event.type === 'response.reasoning_summary_text.delta')
      summary.write(event.delta, [event.item_id, event.summary_index].join(':'))
    if (event.type === 'response.output_item.done' && event.item?.type === 'reasoning' && parts.size < 32)
      parts.set(event.item.id ?? event.output_index, summaryText(event.item.summary).slice(0, 4000))
    if (event.type === 'response.completed') {
      const output = Array.isArray(event.response?.output) ? event.response.output : []
      const final = output
        .filter((item) => item?.type === 'reasoning')
        .map((item) => summaryText(item.summary))
        .filter(Boolean)
        .join('\n')
      summary.finish(final || [...parts.values()].filter(Boolean).join('\n'))
    }
  }
  for await (const chunk of source) {
    pending += decoder.decode(chunk, { stream: true })
    const frames = pending.split(/\r?\n\r?\n/)
    pending = frames.pop()
    for (const frame of frames) inspect(frame)
    yield chunk
  }
  inspect(pending + decoder.decode())
}

module.exports = { publicSummary, responseSummaries }
