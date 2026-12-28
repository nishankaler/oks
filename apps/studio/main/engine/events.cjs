const { digest, read } = require('../checkpoints.cjs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { publicDelta, redact } = require('../stream.cjs')
const { usageContext } = require('../shared/model-specs.cjs')

// One event subscription per server, even when multiple chats are running.
async function events(stream, active) {
  let buffer = ''
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const data = frame.split('\n').find((line) => line.startsWith('data:'))
      if (!data) continue
      const event = JSON.parse(data.slice(5))
      active.get(event.data.sessionID)?.receive(event.type, event.data)
    }
  }
}

// Snapshot only the files OpenCode asks to edit, before granting permission.
// Exclude external paths, linked files and text containing prepaid credentials.
function snapshot(project, root, file) {
  const name = path.resolve(root, file)
  try {
    const { text, mode } = read(project, name)
    if (text !== null && (text.includes('\0') || redact(text) !== text)) return
    return { path: path.relative(project, name), text, mode }
  } catch {
    return
  }
}
function checkpoint(project, before) {
  const after = snapshot(project, project, before.path)
  if (!after || after.text === before.text) return
  const first = before.text || ''
  const last = after.text || ''
  let start = 0
  while (start < Math.min(first.length, last.length) && first[start] === last[start]) start++
  let end = 0
  while (end < Math.min(first.length, last.length) - start && first.at(-end - 1) === last.at(-end - 1))
    end++
  return {
    path: before.path,
    offset: start,
    mode: before.mode,
    before: digest(before.text),
    after: digest(after.text),
    removed: first.slice(start, first.length - end),
    inserted: last.slice(start, last.length - end),
  }
}
function receiveEvents({
  api,
  sessionID,
  root,
  projectRoot,
  available,
  reported,
  emit,
  append,
  pair,
  turn,
  approve,
  signal,
  finish,
}) {
  const messages = new Map()
  const tools = new Map()
  const edits = new Map()
  let step = 0
  async function permission(data) {
    let decision = 'reject'
    const files = data.metadata?.files || []
    const detail =
      files.map((file) => file.patch).join('\n') ||
      data.metadata?.diff ||
      data.metadata?.patch ||
      data.metadata?.command ||
      ''
    const label = [data.action, ...data.resources, data.message, detail].filter(Boolean).join('\n')
    try {
      await approve(redact(label), false, data.action === 'edit', data.action === 'external_directory')
      if (data.action === 'edit' && data.source?.id) {
        const before = files.map((file) => snapshot(projectRoot, root, file.file)).filter(Boolean)
        edits.set(data.source.id, before)
      }
      decision = 'once'
    } catch {
      if (!signal.aborted) {
        finish.reject(Error('Action declined.'))
        await api('session/' + sessionID + '/interrupt', {}).catch(() => {})
      }
      return
    }
    if (signal.aborted) return
    await api('session/' + sessionID + '/permission/' + data.id + '/reply', { decision }, signal)
  }
  return (type, data) => {
    if (signal.aborted) return
    const key = data.assistantMessageID + ':' + data.ordinal
    switch (type) {
      case 'session.step.started':
        emit('studio/progress', { step: ++step, message: step === 1 ? 'Thinking' : 'Reviewing results' })
        break
      case 'session.text.started': {
        const item = { id: randomUUID(), type: 'agentMessage', text: '' }
        emit('item/started', { item })
        messages.set(key, {
          item,
          write: publicDelta((delta) => emit('item/agentMessage/delta', { itemId: item.id, delta })),
        })
        break
      }
      case 'session.text.delta':
        messages.get(key)?.write(data.delta)
        break
      case 'session.text.ended': {
        const item = messages.get(key)?.item || { id: randomUUID(), type: 'agentMessage' }
        if (data.text.trim()) append({ ...item, text: redact(data.text) })
        else emit('item/discarded', { itemId: item.id })
        messages.delete(key)
        break
      }
      case 'session.tool.input.started':
        // Enabled bridge tools report their own events with app-specific detail.
        // Keep native feedback for disabled tools rejected before the bridge.
        if (data.name.startsWith('studio_') && available().some((t) => 'studio_' + t.name === data.name))
          break
        tools.set(data.id, {
          id: randomUUID(),
          type: 'commandExecution',
          operation: data.name,
          status: 'inProgress',
        })
        break
      case 'session.tool.called': {
        const item = tools.get(data.id)
        if (!item) break
        const input = data.input || {}
        item.command = redact(
          [item.operation, input.filePath || input.path || input.command || input.pattern]
            .filter(Boolean)
            .join(' · ')
        ).slice(0, 2000)
        emit('item/started', { item: { ...item } })
        emit('studio/progress', { message: item.command, step })
        break
      }
      case 'session.tool.failed':
      case 'session.tool.success': {
        const item = tools.get(data.id)
        if (!item) break
        const output =
          data.error?.message ||
          data.content
            ?.filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n') ||
          ''
        const files = data.metadata?.files
        if (!data.error && files?.length && ['edit', 'write', 'patch'].includes(item.operation)) {
          const before = edits.get(data.id) || []
          const changes = files.map((file) => ({
            path: path.relative(projectRoot, path.resolve(root, file.file)),
            diff: redact(file.patch || ''),
          }))
          const saved = before.map((entry) => checkpoint(projectRoot, entry)).filter(Boolean)
          item.type = 'fileChange'
          item.changes = changes
          if (saved.length === files.length) {
            if (saved.length === 1) item.checkpoint = saved[0]
            else item.checkpoints = saved
          }
        }
        edits.delete(data.id)
        append({
          ...item,
          status: data.error ? 'failed' : 'completed',
          aggregatedOutput: redact(output).slice(0, 16000),
        })
        tools.delete(data.id)
        break
      }
      case 'permission.asked':
        permission(data).catch(finish.reject)
        break
      case 'session.step.ended': {
        const usage = data.tokens
        if (!usage) break
        const input = usage.input + usage.cache.read + usage.cache.write
        const output = usage.output + usage.reasoning
        turn.input = (turn.input || 0) + input
        turn.cached = (turn.cached || 0) + usage.cache.read
        turn.output = (turn.output || 0) + output
        turn.tokens = turn.input + turn.output
        // A provider may count several internal steps toward billing, but only
        // its last step occupies the current context window.
        turn.context = usageContext(
          { ...pair, id: turn.model },
          { total_tokens: input + output, ...reported() }
        )
        emit('studio/usage', {
          tokens: turn.tokens,
          input: turn.input,
          output: turn.output,
          context: turn.context,
        })
        break
      }
      case 'session.execution.succeeded':
        finish.resolve()
        break
      case 'session.execution.interrupted':
        finish.reject(Error('OpenCode interrupted this session.'))
        break
      case 'session.execution.failed':
        finish.reject(
          Error(redact(data.error?.message || 'OpenCode could not complete this request.').slice(0, 600))
        )
    }
  }
}
module.exports = { events, receiveEvents }
