// OpenKey sends Chat Completions events. Only display public answer text.
// Buffer possible tool envelopes and incomplete key prefixes across chunks.
const redact = (text) => text.replace(/(?:openkey_p1|ok_live_p1)\.[a-zA-Z0-9_-]+/g, '[hidden]')
// Hold back only an ambiguous boundary, never re-scan the whole reply for
// every token. A complete item replaces the preview when generation finishes.
const prefixes = ['openkey_p1.', 'ok_live_p1.']
function publicDelta(emit, { terminal = false } = {}) {
  let pending = '',
    start = !terminal,
    hidden = false,
    masking = false
  return (chunk) => {
    if (!emit || hidden || !chunk) return
    if (masking) {
      chunk = chunk.replace(/^[\w-]+/, '')
      if (!chunk) return
      masking = false
    }
    const text = pending + chunk
    pending = ''
    if (start) {
      // Don't render an opening fence or bracket before we know whether
      // it introduces a Studio tool call.
      const lead = text.trimStart()
      if (!lead || /^\[\s*$/.test(lead) || /^`{1,3}[\w-]*\s*$/.test(lead)) {
        pending = text
        return
      }
      start = false
      if (/^(?:```[\w-]*\s*)?(?:\[\s*)?\{/.test(lead)) {
        hidden = true
        return
      }
    }
    const action = terminal ? -1 : text.search(/[{,]\s*["']studio["']\s*:/i)
    if (action >= 0) {
      hidden = true
      if (action) emit(redact(text.slice(0, action)))
      return
    }
    let cut = text.length
    const sep = Math.max(text.lastIndexOf('{'), text.lastIndexOf(','))
    if (!terminal && sep >= 0) {
      const next = text
        .slice(sep + 1)
        .trim()
        .toLowerCase()
      if ('"studio"'.startsWith(next) || "'studio'".startsWith(next)) cut = sep
    }
    if (/(?:openkey_p1|ok_live_p1)\.[\w-]+$/.test(text)) {
      masking = true
    } else {
      for (const prefix of prefixes) {
        for (let i = prefix.length; i > 0; i--) {
          if (text.endsWith(prefix.slice(0, i))) {
            cut = Math.min(cut, text.length - i)
            break
          }
        }
      }
    }
    pending = text.slice(cut)
    if (cut) emit(redact(text.slice(0, cut)))
  }
}
// Only opt-in public summaries. Raw reasoning fields are deliberately never forwarded.
function summaryText(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value))
    return value
      .filter((p) => p?.type === 'summary_text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
  return ''
}
async function streamText(response, delta, usage, summary) {
  // One renderer update per incoming network buffer. A fast server may
  // deliver hundreds of tiny SSE events together, especially after resume.
  let pending = ''
  const display = publicDelta(
    delta &&
      ((text) => {
        pending += text
      })
  )
  // A live summary is a replaceable preview. Run it through the same
  // split-key and tool filtering as the answer, independently of its chunks.
  let publicSummary = '',
    preview = '',
    published = 0
  const displaySummary = publicDelta((text) => {
    preview = (preview + text).slice(0, 4000)
  })
  function flush() {
    // Preserve row order when the summary, answer and [DONE] arrive together.
    if (preview.length > published && preview.trim()) {
      published = preview.length
      summary(preview, true)
    }
    if (!pending) return
    delta(pending)
    pending = ''
  }
  function finish() {
    flush()
    if (publicSummary.trim()) summary?.(redact(publicSummary).slice(0, 4000))
    return redact(answer)
  }
  let buffer = '',
    answer = '',
    finished = false
  function event(block) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data) return false
    if (data.trim() === '[DONE]') return true
    const packet = JSON.parse(data),
      choice = packet.choices?.[0]
    if (packet.error || choice?.error || choice?.delta?.error || choice?.finish_reason === 'error')
      throw Error('Generation failed.')
    if (summary && publicSummary.length < 5000) {
      const part = summaryText(choice?.delta?.reasoning_summary).slice(0, 5000 - publicSummary.length)
      publicSummary += part
      displaySummary(part)
    }
    if (packet.usage) usage?.(packet.usage)
    if (choice?.finish_reason) finished = true
    // Compatible servers can return a complete chat message in a single event.
    // Only accept this on an otherwise empty stream and never use partial tool data.
    const content =
      choice?.delta?.content ??
      (!answer && choice?.finish_reason === 'stop' && !choice?.message?.tool_calls
        ? choice?.message?.content
        : undefined)
    if (typeof content === 'string') {
      answer += content
      display(content)
    }
    return false
  }
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += part
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop()
    for (const block of blocks) if (event(block)) return finish()
    flush()
  }
  if (event(buffer) || finished) return finish()
  throw Error('Incomplete stream.')
}
// Show the first token immediately. A burst of small deltas for the same row
// needs just one IPC message per frame. Always flush before a state change.
function paceUpdates(emit) {
  const turns = new Map()
  function flush(row) {
    clearTimeout(row.timer)
    row.timer = null
    if (!row.next) return
    const next = row.next
    row.next = null
    row.at = performance.now()
    emit(next)
  }
  return (event) => {
    const { method, params } = event
    const id = params.turnId
    if (!id) return emit(event)
    const key =
      method === 'studio/summary'
        ? params.item.id
        : method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta'
          ? params.itemId
          : undefined
    const row = turns.get(id)
    if (!key || row?.key !== key || row.method !== method) {
      if (row) flush(row)
      if (key) turns.set(id, { key, method, at: performance.now() })
      else turns.delete(id)
      return emit(event)
    }
    if (row.next && method !== 'studio/summary') row.next.params.delta += params.delta
    else row.next = { ...event, params: { ...params } }
    const wait = 16 - (performance.now() - row.at)
    if (wait <= 0) flush(row)
    else row.timer ??= setTimeout(() => flush(row), wait)
  }
}
module.exports = { redact, publicDelta, streamText, summaryText, paceUpdates }
