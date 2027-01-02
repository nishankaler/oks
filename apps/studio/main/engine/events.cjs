const { digest, read } = require('../checkpoints.cjs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { publicDelta, redact } = require('../stream.cjs')
const { checkKind, testCounts } = require('../shared/checks.cjs')
const { usageContext } = require('../shared/model-specs.cjs')

// One event subscription per server, even when multiple chats are running.
async function events(stream, active, invalidate) {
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
      if (event.type === 'plugin.updated' || event.type === 'location.shutdown')
        invalidate(event.location?.directory)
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
// OpenCode streams the command into a location-scoped buffer. Only page the
// active command, and stop reading as soon as its authoritative result lands.
async function previewShell(api, root, shell, signal, emit) {
  const write = publicDelta(emit, { terminal: true })
  const route = 'shell/' + encodeURIComponent(shell) + '/output?'
  const query = new URLSearchParams({ 'location[directory]': root })
  let cursor = 0
  for (let wait = 100; cursor < 16000;) {
    await delay(wait, undefined, { signal })
    query.set('cursor', cursor)
    query.set('limit', 16000 - cursor)
    const page = await api(route + query, undefined, signal)
    if (signal.aborted || !Number.isSafeInteger(page.cursor) || page.cursor < cursor) return
    wait = page.cursor === cursor ? Math.min(1000, wait * 2) : 125
    cursor = page.cursor
    write(page.output)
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
  conserveMemory = process.platform === 'darwin' && require('node:os').totalmem() <= 8 * 1024 ** 3,
}) {
  const messages = new Map()
  const tools = new Map()
  const edits = new Map()
  const previews = new Map()
  const checks = new Map()
  let ended = false
  let accounted
  function recordUsage(input, cached, output, report) {
    accounted = report
    turn.input = (turn.input || 0) + input
    turn.cached = (turn.cached || 0) + cached
    turn.output = (turn.output || 0) + output
    turn.tokens = turn.input + turn.output
    // The pricing threshold applies to one call, never the sum of a chat.
    if (turn.performance && input > 272000) {
      const long = (turn.performance.long ??= { input: 0, cached: 0, output: 0 })
      long.input += input
      long.cached += cached
      long.output += output
    }
    // The last step determines the current context, even for a cumulative bill.
    turn.context = usageContext({ ...pair, id: turn.model }, { total_tokens: input + output, ...report })
    emit('studio/usage', {
      tokens: turn.tokens,
      input: turn.input,
      output: turn.output,
      cached: turn.cached,
      performance: turn.performance,
      context: turn.context,
    })
  }
  const stop = () => {
    ended = true
    for (const check of checks.values()) check.resolve()
    checks.clear()
    for (const controller of previews.values()) controller.abort()
    previews.clear()
  }
  finish.promise.then(stop, () => {
    stop()
    // Declining a tool can interrupt the step before its usage event. The
    // account transport already returned a distinct report for this call.
    const last = pair?.protocol === 'chatgpt' && reported?.()
    if (last && last !== accounted)
      recordUsage(
        last.prompt_tokens,
        last.prompt_tokens_details.cached_tokens,
        last.completion_tokens,
        last
      )
  })
  async function permission(data) {
    let decision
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
      if (signal.aborted) return
      decision = 'reject'
    }
    // A parallel lint and typecheck can hold two copies of the source tree
    // while the preview server compiles. Keep the model batch, approvals and
    // lightweight checks parallel, but stagger these two on an 8 GB Mac.
    const id = data.source?.id
    if (
      conserveMemory &&
      data.action === 'shell' &&
      !checks.has(id) &&
      ['lint', 'types'].includes(tools.get(id)?.check)
    ) {
      const previous = [...checks.values()].at(-1)
      checks.set(id, Promise.withResolvers())
      if (previous) {
        if (turn.performance) turn.performance.staggered = (turn.performance.staggered || 0) + 1
        await previous.promise
      }
    }
    if (signal.aborted || ended) return
    await api(
      'session/' + sessionID + '/permission/' + data.id + '/reply',
      {
        decision,
        ...(decision === 'reject' && { message: 'The user declined this action. Continue without it.' }),
      },
      signal
    )
  }
  return (type, data) => {
    if (signal.aborted) return
    const key = data.assistantMessageID + ':' + data.ordinal
    switch (type) {
      case 'session.reasoning.started':
        // The native reasoning stream can include private text. Only provider
        // summary events from the gateway can populate the summary row.
        emit('studio/progress', { message: 'Thinking' })
        break
      case 'session.text.started': {
        const item = {
          id: randomUUID(),
          type: 'agentMessage',
          messageID: data.assistantMessageID,
          text: '',
        }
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
        const item = messages.get(key)?.item || {
          id: randomUUID(),
          type: 'agentMessage',
          messageID: data.assistantMessageID,
        }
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
          messageID: data.assistantMessageID,
          type: 'commandExecution',
          operation: data.name,
          started: Date.now(),
          status: 'inProgress',
        })
        break
      case 'session.tool.called': {
        const item = tools.get(data.id)
        if (!item) break
        const input = data.input || {}
        const target = [input.pattern, input.filePath || input.path, input.command]
          .filter((value) => typeof value === 'string' && value)
          .join(' · ')
        item.command = redact([item.operation, target].filter(Boolean).join(' · ')).slice(0, 2000)
        if (item.operation === 'shell') item.check = checkKind(input.command)
        if (item.operation === 'shell' && typeof input.workdir === 'string')
          item.workdir = redact(input.workdir).slice(0, 500)
        emit('item/started', { item: { ...item } })
        break
      }
      case 'session.tool.progress': {
        const item = tools.get(data.id)
        const shell = data.metadata?.shellID
        if (item?.operation !== 'shell' || previews.has(data.id) || typeof shell !== 'string') break
        item.started = Date.now()
        const controller = new AbortController()
        previews.set(data.id, controller)
        const pending = AbortSignal.any([signal, controller.signal])
        previewShell(api, root, shell, pending, (delta) =>
          emit('item/commandExecution/outputDelta', { itemId: item.id, delta })
        ).catch(() => {}) // A preview failure never interrupts the actual command.
        break
      }
      case 'session.tool.failed':
      case 'session.tool.success': {
        checks.get(data.id)?.resolve()
        checks.delete(data.id)
        const item = tools.get(data.id)
        if (!item) break
        previews.get(data.id)?.abort()
        previews.delete(data.id)
        if (item.operation === 'shell') {
          if (Number.isInteger(data.metadata?.exit)) item.exit = data.metadata.exit
          if (data.metadata?.status === 'running') item.background = true
        }
        const output =
          data.error?.message ||
          data.content
            ?.filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n') ||
          ''
        const files = data.metadata?.files
        if (item.check === 'test' && !item.background && Number.isInteger(item.exit))
          item.tests = testCounts(output)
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
          status:
            type === 'session.tool.failed' ||
            data.error ||
            item.exit ||
            (item.operation === 'shell' && data.metadata?.signal)
              ? 'failed'
              : 'completed',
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
        if (!usage || ended) break
        recordUsage(
          usage.input + usage.cache.read + usage.cache.write,
          usage.cache.read,
          usage.output + usage.reasoning,
          reported()
        )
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
