// ACP v1 client. One process per approved prompt. No client filesystem or terminal capabilities.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { agentEnvironment } = require('./environment.cjs')
const { redact } = require('./stream.cjs')
const { capture } = require('./snapshots.cjs')
const { graphemePrefix } = require('./shared/graphemes.mjs')

function executable(input) {
  const { program, args = [], model = '' } = input
  if (typeof program !== 'string' || !path.isAbsolute(program) || /[\0\r\n]/.test(program))
    throw Error('Choose an installed executable by absolute path.')
  const real = fs.realpathSync(program)
  if (!fs.statSync(real).isFile()) throw Error('Choose a program file.')
  fs.accessSync(real, fs.constants.X_OK)
  if (
    !Array.isArray(args) ||
    args.length > 40 ||
    args.some((v) => typeof v !== 'string' || v.length > 2048 || /[\0\r\n]/.test(v)) ||
    typeof model !== 'string' ||
    model.length > 180 ||
    /[\0\r\n]/.test(model)
  )
    throw Error('Check the agent arguments and model ID.')
  if (redact(JSON.stringify(input)) !== JSON.stringify(input))
    throw Error('Keep OpenKey credentials out of external agents.')
  return { program: real, args, model: model.trim() }
}

// Keep agent-owned session IDs in the main process only. An undo, fork or later turn breaks the link.
const continuations = new WeakMap()
function continuation(agent, id) {
  if (!id) return
  const chat = agent.library.chat(id)
  const saved = continuations.get(chat)
  if (
    saved &&
    !chat.archived &&
    !agent.active.has(id) &&
    saved.project === chat.project &&
    agent.library.project(chat.project).root === saved.root &&
    agent.history(id).at(-1)?.id === saved.turnId
  )
    return saved
}
function resumeOptions(agent, id) {
  const saved = continuation(agent, id)
  if (saved) return { program: saved.spec.program, model: saved.spec.model }
}
async function promptAgent({
  program,
  args,
  model,
  cwd,
  prompt,
  signal,
  update,
  approve,
  resumeId,
  servers = [],
}) {
  signal.throwIfAborted()
  // Inherit only standard runtime and locale settings. Agent logins belong to their own CLI.
  const proc = spawn(program, args, {
    cwd,
    env: agentEnvironment(),
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: true,
  })
  const pending = new Map()
  let sessionId,
    serial = 0,
    buffer = '',
    finished = false,
    permission = false,
    bytes = 0,
    requests = 0
  const write = (payload) => {
    if (!finished && proc.stdin.writable)
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
  }
  function fail(e) {
    if (finished) return
    finished = true
    for (const item of pending.values()) item.reject(e)
    pending.clear()
  }
  const abort = () => {
    if (sessionId) write({ method: 'session/cancel', params: { sessionId } })
    if (proc.pid)
      try {
        process.kill(-proc.pid, 'SIGTERM')
      } catch {}
    fail(Error('External agent stopped.'))
  }
  function request(method, params) {
    if (finished) throw Error('The external agent disconnected.')
    return new Promise((resolve, reject) => {
      pending.set(++serial, { resolve, reject })
      write({ id: serial, method, params })
    })
  }
  async function receive(row) {
    if (finished || !row || row.jsonrpc !== '2.0') return
    const { id, method, params } = row
    if (!method) {
      const item = pending.get(id)
      if (!item) return
      pending.delete(id)
      if (row.error)
        item.reject(Error(redact(String(row.error.message || 'Agent request failed.')).slice(0, 500)))
      else item.resolve(row.result)
      return
    }
    const same = sessionId && params?.sessionId === sessionId
    if (method === 'session/update' && same && params.update && id == null) {
      update(params.update)
      return
    }
    if (id == null) return
    if (method !== 'session/request_permission' || !same) {
      write({ id, error: { code: -32601, message: 'Capability unavailable' } })
      return
    }
    const options = Array.isArray(params.options) ? params.options : []
    const once = (kind) => options.find((o) => o?.kind === kind && typeof o.optionId === 'string')
    let choice = once('reject_once')
    if (!permission && once('allow_once') && params.toolCall && ++requests <= 100) {
      permission = true
      try {
        const description = redact(JSON.stringify(params.toolCall, null, 2))
        if (description.length <= 32000 && (await approve(description)) === true)
          choice = once('allow_once')
      } finally {
        permission = false
      }
    }
    write({
      id,
      result: {
        outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' },
      },
    })
  }
  proc.on('error', fail)
  proc.stdin.on('error', fail)
  proc.stdout.on('error', fail)
  proc.on('close', () => fail(Error('Agent disconnected. Check the program, arguments and CLI sign-in.')))
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    if (finished) return
    buffer += chunk
    bytes += Buffer.byteLength(chunk)
    if (bytes > 8 * 1024 * 1024 || buffer.length > 1024 * 1024)
      return fail(Error('External agent output exceeded the limit.'))
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      try {
        receive(JSON.parse(line)).catch(fail)
      } catch {
        return fail(Error('Expected newline-delimited ACP messages on stdout.'))
      }
    }
  })
  const timer = setTimeout(() => fail(Error('External agent timed out.')), 15 * 60000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'OpenKey Studio', version: require('../package.json').version },
      clientCapabilities: {},
    })
    if (init?.protocolVersion !== 1) throw Error('This agent needs a different ACP version.')
    const mcpServers = init.agentCapabilities?.mcpCapabilities?.http
      ? servers.map(({ name, url, headers }) => ({
          type: 'http',
          name,
          url,
          headers: headers.map(({ key, value }) => ({ name: key, value })),
        }))
      : []
    const canLoad = init.agentCapabilities?.loadSession === true
    if (resumeId && !canLoad) throw Error('The agent can no longer load this session.')
    // During session/load the agent replays old messages. Only accept live updates after it resolves.
    const session = resumeId
      ? await request('session/load', { cwd, mcpServers, sessionId: resumeId })
      : await request('session/new', { cwd, mcpServers })
    sessionId = resumeId || session?.sessionId
    if (
      typeof sessionId !== 'string' ||
      !sessionId ||
      sessionId.length > 2048 ||
      /[\x00-\x1f]/.test(sessionId)
    )
      throw Error('No valid agent session returned.')
    if (model) {
      const option = session?.configOptions?.find((c) => c.category === 'model' && c.type === 'select')
      if (option)
        await request('session/set_config_option', { sessionId, configId: option.id, value: model })
      else await request('session/set_model', { sessionId, modelId: model })
    }
    const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] })
    return {
      stopReason: result?.stopReason,
      usage: result?.usage,
      resumeId: canLoad ? sessionId : undefined,
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    finished = true
    proc.stdin.end()
    if (proc.pid) {
      const kill = (how) => {
        try {
          process.kill(-proc.pid, how)
        } catch {}
      }
      kill('SIGTERM')
      if (proc.exitCode == null && proc.signalCode == null) {
        const grace = setTimeout(() => kill('SIGKILL'), 1200)
        grace.unref()
        proc.once('close', () => clearTimeout(grace))
      }
    }
  }
}

function handoff(turns) {
  const rows = turns
    .flatMap((t) => t.items)
    .flatMap((i) =>
      i.type === 'userMessage'
        ? ['User: ' + i.content[0].text]
        : i.type === 'agentMessage'
          ? ['Assistant: ' + i.text]
          : []
    )
  if (!rows.length) return ''
  return (
    'Earlier conversation (context only)\n' +
    redact(rows.slice(-16).join('\n\n').slice(-32000)) +
    '\n\nCurrent prompt\n'
  )
}

async function runExternal(agent, queue, input, ask, studio) {
  const { project, id, text, include } = input
  const { library } = agent
  const { root } = library.project(project)
  const cli = require('./cli-provider.cjs')
  const provider = input.provider || 'acp'
  const native = provider !== 'acp'
  const previous = input.resume ? continuation(agent, id) : null
  if (
    input.resume &&
    (!previous || native || include || previous.root !== root || previous.project !== project)
  )
    throw Error('This external session cannot be resumed in the current chat.')
  const config = native ? cli.configDirectory(input.config || studio?.claudeConfig?.()) : undefined
  const spec = previous
    ? executable(previous.spec)
    : native
      ? executable({
          program: input.program,
          model: input.model,
          args: cli.options(provider, input.model, input.effort),
        })
      : executable(input)
  const devin = !native && studio?.tools && cli.installed().devin
  const shared =
    devin && fs.realpathSync(devin) === spec.program && spec.args.length === 1 && spec.args[0] === 'acp'
  const name = native ? 'Claude Code' : shared ? 'Devin' : path.basename(spec.program)
  const request = native ? cli.runCLI : promptAgent
  if (typeof text !== 'string' || !text.trim() || text.length > 68000)
    throw Error('Enter a prompt up to 68,000 characters.')
  if (redact(text) !== text) throw Error('Keep OpenKey credentials out of external agents.')
  const existing = id ? library.chat(id) : null
  function check() {
    if (previous && continuation(agent, id) !== previous)
      throw Error('This session has changed. Review again.')
    if (config && cli.configDirectory(config) !== config) throw Error('The sign-in folder changed.')
    if (
      library.project(project).root !== root ||
      (existing &&
        (library.chat(id) !== existing ||
          existing.project !== project ||
          existing.archived ||
          agent.active.has(id) ||
          agent.consults.has(id) ||
          queue.rows.has(id)))
    )
      throw Error('Choose an idle chat in this project.')
  }
  check()
  const past = existing ? agent.history(id) : []
  const context = include ? handoff(past) : ''
  if (
    !(await ask(
      previous ? 'Resume external session?' : 'Launch external agent?',
      root +
        '\n' +
        JSON.stringify([spec.program, ...spec.args]) +
        '\n' +
        (spec.model || 'Agent default model') +
        (shared ? '\nDevin can discover Studio plugins and request approved tool calls.' : '') +
        (config ? '\nSign-in and configuration folder: ' + config : '') +
        '\n\nThis program runs as your Mac user with its own credentials and permissions. It can read or change files and send data without asking Studio. Studio can review only actions the agent requests over ACP. Provider fees may apply.\n\n' +
        (previous
          ? 'Resume the last session with its existing history and permissions.'
          : context
            ? 'Include up to 16 previous messages (32,000 characters).'
            : 'Send only this prompt.') +
        '\n' +
        text.slice(0, 500),
      'Run agent'
    ))
  )
    return
  check()
  if (existing && JSON.stringify(past) !== JSON.stringify(agent.history(id)))
    throw Error('Conversation changed. Review again.')
  const chat = existing || {
    id: 'local-' + randomUUID(),
    project,
    title: graphemePrefix(name + ' · ' + text.trim().replace(/\s+/g, ' '), 68),
    mode: 'read',
  }
  const threadId = chat.id
  if (existing) agent.disableFullAccess(id)
  chat.updated = Date.now()
  library.data.chats = [chat, ...library.data.chats.filter((c) => c.id !== threadId)]
  library.save()
  const controller = new AbortController()
  agent.active.set(threadId, controller)
  const { signal } = controller
  const turn = {
    id: randomUUID(),
    items: [],
    status: 'inProgress',
    project,
    started: Date.now(),
    profile: shared ? 'devin' : provider,
    model: spec.model || name,
  }
  const emit = (method, params) => agent.emit({ method, params: { threadId, turnId: turn.id, ...params } })
  const append = (item) => {
    turn.items.push(item)
    emit('item/completed', { item })
  }
  emit('turn/started', { turn })
  append({ type: 'userMessage', id: randomUUID(), content: [{ type: 'text', text }] })
  const activity = {
    id: randomUUID(),
    type: 'commandExecution',
    toolType: 'tool',
    operation: provider,
    command: 'External agent · ' + name,
    status: 'inProgress',
  }
  emit('item/started', { item: activity })
  let answer = '',
    reportAt = 0
  const message = { type: 'agentMessage', id: randomUUID(), text: '' }
  const update = (u) => {
    if (
      u.sessionUpdate === 'agent_message_chunk' &&
      u.content?.type === 'text' &&
      typeof u.content.text === 'string'
    ) {
      answer += u.content.text
      if (answer.length > 500000) throw Error('External reply too long.')
      if (Date.now() - reportAt >= 75) {
        reportAt = Date.now()
        emit('item/started', { item: { ...message, text: redact(answer) } })
      }
    } else if (u.sessionUpdate === 'tool_call' && typeof u.title === 'string' && turn.items.length < 200) {
      append({
        id: randomUUID(),
        type: 'commandExecution',
        toolType: 'tool',
        command: redact(u.title.slice(0, 300)),
        status: 'reported',
      })
    } else if (u.sessionUpdate === 'plan' && Array.isArray(u.entries) && turn.items.length < 200) {
      append({
        id: randomUUID(),
        type: 'tasks',
        entries: u.entries.slice(0, 80).map((row) => ({
          content: redact(String(row.content).slice(0, 500)),
          status: ['completed', 'in_progress'].includes(row.status) ? row.status : 'pending',
        })),
      })
    }
  }
  async function execute() {
    let gateway
    try {
      if (shared)
        gateway = await require('./openbot-models.cjs').openBotModels(
          { list: () => [] },
          studio.tools,
          studio.approve
        )
      const result = await capture(root, activity, () =>
        request({
          ...spec,
          provider,
          config,
          resumeId: previous?.sessionId,
          servers: gateway?.mcpServers(),
          cwd: root,
          prompt: context + text,
          signal,
          update,
          approve: (command) =>
            agent.interact(
              threadId,
              { command, cwd: root, reason: name + ' requested permission for this action.' },
              signal
            ),
        })
      )
      const usage = result?.usage
      if (usage) {
        for (const [key, field] of [
          ['input', 'inputTokens'],
          ['output', 'outputTokens'],
          ['tokens', 'totalTokens'],
        ])
          if (Number.isSafeInteger(usage[field]) && usage[field] >= 0) turn[key] = usage[field]
        emit('studio/usage', { input: turn.input, output: turn.output, tokens: turn.tokens })
      }
      if (result?.stopReason === 'cancelled' || signal.aborted) turn.status = 'interrupted'
      else if (result?.stopReason !== 'end_turn')
        throw Error('Agent ended with ' + String(result?.stopReason || 'no stop reason'))
      else {
        turn.status = 'completed'
        if (!native && result.resumeId)
          continuations.set(chat, { spec, project, root, turnId: turn.id, sessionId: result.resumeId })
      }
    } catch (e) {
      turn.status = signal.aborted ? 'interrupted' : 'failed'
      if (!signal.aborted) turn.error = { message: redact(e.message).slice(0, 800) }
    } finally {
      gateway?.close()
      controller.abort()
      activity.status = turn.status
      activity.aggregatedOutput = activity.checkpoints?.map((c) => c.path).join('\n') || ''
      append(activity)
      if (answer) append({ ...message, text: redact(answer) })
      turn.finished = Date.now()
      agent.active.delete(threadId)
      try {
        agent.saveHistory(threadId, [...past, turn])
      } finally {
        emit('turn/completed', { turn })
      }
    }
  }
  execute().catch((e) => emit('error', { error: { message: e.message } }))
  return { library: library.data, chat }
}
module.exports = { resumeOptions, runExternal, promptAgent, handoff, executable }
