const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { aborted } = require('node:util')
const { modelSpecs } = require('../shared/model-specs.cjs')
const { agentTools } = require('../agent-tools.cjs')
const { launch, modelRef, runtime, version } = require('./runtime.cjs')
const { events, receiveEvents } = require('./events.cjs')
const { gateway } = require('./gateway.cjs')
const { commandPrefixes } = require('../command-rules.cjs')

const builtin = new Set([
  'read',
  'grep',
  'glob',
  'list',
  'find',
  'run',
  'job',
])
const catalog = agentTools('edit', false, [
  { kind: 'connection' },
  { kind: 'web' },
  { kind: 'builtin', id: 'browser' },
  { kind: 'builtin', id: 'computer' },
]).filter((tool) => !builtin.has(tool.name))

function instructions(options) {
  if (!options.textOnly) return options.instructions
  return [
    options.identity,
    'Answer the user directly in Markdown. No tools are available for this response. Never simulate a tool request.',
  ].filter(Boolean).join('\n\n')
}

function rules({ noFolder, mode, child, textOnly, speculation, fullAccess, commandAllow, commandDeny }) {
  const rule = (action, effect = 'allow', resource = '*') => ({ action, effect, resource })
  if (textOnly || speculation) return [rule('*', 'deny')]
  const list = [rule('*', 'deny'), rule('studio_*')]
  if (noFolder) return list
  list.push(rule('read'), rule('glob'), rule('grep'))
  const secrets = ['*.env', '*.env.*', '*.pem', '*.key', '*/.ssh/*', '*/.aws/*']
  for (const pattern of secrets) list.push(rule('read', 'deny', pattern))
  if (mode === 'read') return list
  // Unattended tasks get direct file edits only. Shell and outside folders stay denied.
  if (child) {
    list.push(rule('edit', fullAccess ? 'allow' : 'ask'))
    if (fullAccess) list.push(rule('shell', 'allow'))
    for (const prefix of commandPrefixes(commandDeny)) {
      list.push(rule('shell', 'deny', prefix), rule('shell', 'deny', prefix + ' *'))
    }
    for (const pattern of [...secrets, '.git', '.git/*', '*/.git', '*/.git/*'])
      list.push(rule('edit', 'deny', pattern))
  } else {
    list.push(rule('edit', 'ask'), rule('shell', 'ask'), rule('external_directory', 'ask'))
    if (mode === 'edit' && !fullAccess && !child) {
      for (const prefix of commandPrefixes(commandAllow)) {
        list.push(rule('shell', 'allow', prefix), rule('shell', 'allow', prefix + ' *'))
      }
      for (const prefix of commandPrefixes(commandDeny)) {
        list.push(rule('shell', 'deny', prefix), rule('shell', 'deny', prefix + ' *'))
      }
    }
  }
  return list
}

class Engine {
  constructor(home) {
    this.dir = path.join(home, 'engine')
    this.active = new Map()
    this.sessions = new Map()
  }
  status() {
    try {
      const { source } = runtime()
      return { source, version, active: this.active.size, running: !!this.server }
    } catch (error) {
      return { version, error: error.message }
    }
  }
  async start() {
    // A close during launch must not revive the old server or replace a
    // newer start. The subprocess may report readiness after the window exits.
    const startup = Symbol()
    this.startup = startup
    let bridge
    try {
      bridge = await gateway(this.active)
      if (this.startup !== startup) throw Error('OpenCode startup cancelled.')
      const server = await launch(this.dir, bridge.origin, bridge.token, catalog, () => {
        bridge.close()
        if (this.bridge === bridge) this.close()
      })
      if (this.startup !== startup) {
        server.close()
        throw Error('OpenCode startup cancelled.')
      }
      this.bridge = bridge
      this.server = server
      const stream = await server.api('event')
      if (this.startup !== startup) {
        stream.cancel().catch(() => {})
        throw Error('OpenCode startup cancelled.')
      }
      const lost = () => {
        if (this.server === server) this.close()
      }
      this.watch(server, stream).then(lost, lost)
      return server
    } catch (error) {
      if (bridge && this.bridge !== bridge) bridge.close()
      if (this.startup === startup) this.close()
      throw error
    }
  }
  watch(server, stream) {
    server.warming = new Map()
    server.prepared = new Set()
    return events(stream, this.active, (root) => {
      // Activating B can itself emit plugin.updated. Keep A ready unless
      // the event affects A or the server omitted the location entirely.
      if (root) server.prepared.delete(root)
      else server.prepared.clear()
      for (const [directory, job] of server.warming) {
        if (root && directory !== root) continue
        job.updated.resolve()
        job.updated = Promise.withResolvers()
      }
    })
  }
  close() {
    for (const run of this.active.values())
      run.finish.reject(Error('OpenCode disconnected. Send your message again.'))
    this.server?.close()
    this.bridge?.close()
    this.server = this.bridge = this.pending = this.startup = null
    this.sessions.clear()
    clearTimeout(this.timer)
  }
  forget(id) {
    const previous = this.sessions.get(id)
    this.sessions.delete(id)
    if (previous && !this.active.has(previous.id))
      this.server?.api('session/' + previous.id, undefined, undefined, 'DELETE').catch(() => {})
  }
  async withServer(work, signal) {
    signal?.throwIfAborted()
    clearTimeout(this.timer)
    this.users = (this.users || 0) + 1
    try {
      const ready = (this.pending ??= this.start())
      // A chat may be stopped while the shared process is still launching.
      // Leave the launch intact for the window and other active chats.
      if (signal && !this.server?.warming) {
        await Promise.race([ready, aborted(signal, ready)])
        signal.throwIfAborted()
      }
      return await work(await ready)
    } finally {
      if (!--this.users) {
        this.timer = setTimeout(() => this.close(), 5 * 60 * 1000)
        this.timer.unref()
      }
    }
  }
  warm(root) {
    return this.withServer((server) => this.prepare(server, root))
  }
  // The startup hint and concurrent chats share plugin discovery. A stopped
  // chat leaves immediately without cancelling another chat's preparation.
  async prepare(server, root, signal) {
    signal?.throwIfAborted()
    while (!server.prepared.has(root)) {
      if (!server.warming.has(root)) {
        const job = { updated: Promise.withResolvers() }
        server.warming.set(root, job)
        job.request = this.waitForPlugin(server, root, job).finally(() => server.warming.delete(root))
      }
      const { request } = server.warming.get(root)
      await (signal ? Promise.race([request, aborted(signal, request)]) : request)
      signal?.throwIfAborted()
    }
  }
  async waitForPlugin(server, root, job) {
    const signal = AbortSignal.timeout(15000)
    const query = new URLSearchParams({ 'location[directory]': root })
    for (;;) {
      signal.throwIfAborted()
      const updated = job.updated.promise
      const plugins = await server.api('plugin?' + query, undefined, signal).catch((error) => {
        if (updated === job.updated.promise) throw error
      })
      // An update while this read was in flight supersedes both success
      // and failure. Share the fresh read under the original deadline.
      if (updated !== job.updated.promise) continue
      const plugin = plugins.find((item) => item.id === 'openkey.studio')
      if (plugin?.state.status === 'active') {
        server.prepared.add(root)
        return
      }
      if (plugin?.state.status === 'failed') throw Error('The OpenKey Studio plugin could not load.')
      // The event usually arrives first. Keep a bounded fallback for
      // engines that do not announce an already-starting plugin.
      await Promise.race([updated, delay(500, undefined, { signal, ref: false })])
    }
  }
  run(options) {
    if (options.pair.protocol === 'gemini-acp')
      return options.pair.runGemini({ ...options, instructions: instructions(options) })
    return this.withServer((server) => this.prompt(server, options), options.signal)
  }
  async prompt(server, options) {
    const { api } = server
    const { chat, root, pair, turn, signal, profile, noFolder, history, text, images, steering, mode } =
      options
    signal.throwIfAborted()
    const model = modelRef(
      options.textControls ? {} : pair,
      modelSpecs({ ...pair, id: chat.model }).context,
      options.multiEdit
    )
    const permissions = rules(options)
    const agent = profile.id === 'plan' ? 'plan' : 'build'
    const previous = this.sessions.get(chat.id)
    const reuse =
      !options.textOnly &&
      previous &&
      !previous.textOnly &&
      !chat.memoryOff &&
      previous.root === root &&
      previous.turn === options.last &&
      previous.agent === agent &&
      previous.model === chat.model &&
      previous.mode === mode &&
      previous.textControls === options.textControls
    const { speculation } = options
    if (!reuse && !speculation) this.forget(chat.id)
    await this.prepare(server, root, signal)
    signal.throwIfAborted()
    // A draft may read a snapshot of a live conversation, never append to it.
    // Finish creation even on cancellation so we can delete the temporary session.
    const session = reuse
      ? speculation
        ? await api('session/' + previous.id + '/fork', {})
        : previous
      : await api(
          'session',
          {
            location: { directory: root },
            title: speculation ? 'Draft' : chat.title,
            model,
            agent,
            permissions,
          },
          speculation ? undefined : signal
        )
    const sessionID = session.id
    const route = 'session/' + sessionID
    const finish = Promise.withResolvers()
    finish.promise.catch(() => {})
    const restore = reuse
      ? previous.restore
      : history().map((item) => ({
          role: item.role,
          content: [{ type: 'text', text: item.content }],
        }))
    const available = () =>
      options.textOnly || speculation
        ? []
        : options.tools().filter(
            (tool) =>
              !builtin.has(tool.name) &&
              (!options.lookupOnly || !['create', 'replace', 'patch'].includes(tool.name))
          )
    const preload = speculation?.preload || options.candidate?.preload
    const run = {
      cacheID: reuse ? previous.id : sessionID,
      metrics: turn.performance,
      turn,
      fileOnly: options.fileOnly,
      speculation,
      candidate: options.candidate,
      compactTools: !!options.multiEdit,
      patchPaths:
        options.multiEdit &&
        preload &&
        (options.fileOnly || (preload.multiEdit && preload.files.length > 1)) &&
        (preload.singlePatch || (options.fileOnly && preload.targets)) &&
        !preload.related &&
        !preload.styles?.length &&
        !preload.rows.some((r) => r.batch)
          ? preload.targets || preload.files
          : undefined,
      pair,
      chat,
      signal,
      finish,
      steering,
      callLimit: options.callLimit,
      textControls: options.textControls,
      textOnly: options.textOnly,
      updates: options.updates,
      append: options.append,
      emit: options.emit,
      observations: [],
      receive: speculation
        ? () => {}
        : receiveEvents({ ...options, available, api, sessionID, finish, reported: () => run.usage }),
      context: () => ({
        instructions: instructions(options),
        history: restore,
        folderless: !!noFolder || options.textOnly,
        allowed:
          speculation ||
          options.textOnly ||
          (pair.protocol === 'chatgpt' && noFolder && !options.selected)
            ? []
            : [
                ...(!noFolder ? ['read', 'glob', 'grep'] : []),
                ...(!options.fileOnly &&
                !noFolder &&
                mode !== 'read' &&
                (!options.child || options.fullAccess) &&
                !options.cloudOnly
                  ? ['shell']
                  : []),
                ...available().map((t) => 'studio_' + t.name),
              ],
      }),
      execute: async (name, input, messageID) => {
        if (speculation) throw Error('Preemptive drafts cannot execute tools.')
        signal.throwIfAborted()
        const tools = available()
        if (!tools.some((tool) => tool.name === name))
          throw Error('This tool is not enabled for this chat.')
        const result = await options.execute(name, input, tools, messageID)
        if (result.end) {
          run.moved = true
          finish.resolve()
        }
        if (result.screenshot) run.observations.push(result.screenshot)
        return { content: result.content }
      },
    }
    this.active.set(sessionID, run)
    const interrupt = () => {
      finish.reject(Error('Stopped.'))
      api(route + '/interrupt', {}).catch(() => {})
    }
    signal.addEventListener('abort', interrupt, { once: true })
    try {
      signal.throwIfAborted()
      const files = images.map((img) => ({ uri: 'data:' + img.mimeType + ';base64,' + img.data }))
      // A preview switches the fork only. Preserve live context when the next
      // request needs a different native editing tool.
      if (reuse && previous.modelID !== model.id) await api(route + '/model', { model }, signal)
      await api(route + '/prompt', { text, files }, signal)
      steering.send = (value) => api(route + '/prompt', { text: value, delivery: 'steer' }, signal)
      for (const value of steering.pending.splice(0)) await steering.send(value)
      await finish.promise
      if (speculation) return
      if (run.moved) {
        this.sessions.delete(chat.id)
        await api(route + '/interrupt', {}).catch(() => {})
        return
      }
      if (run.failure) throw Error(run.failure)
      this.sessions.delete(chat.id)
      this.sessions.set(chat.id, {
        id: sessionID,
        root,
        turn: turn.id,
        agent,
        model: chat.model,
        modelID: model.id,
        textOnly: options.textOnly,
        textControls: options.textControls,
        mode,
        restore,
      })
      if (this.sessions.size > 24) this.forget(this.sessions.keys().next().value)
    } catch (error) {
      if (speculation) throw error
      this.sessions.delete(chat.id)
      if (!signal.aborted) await api(route + '/interrupt', {}).catch(() => {})
      // A writing request can recover once, before any action, in a fresh
      // session with no tools. Never repeat work or exceed the user's budget.
      if (
        options.writing &&
        !options.textOnly &&
        !signal.aborted &&
        !steering.generation &&
        run.step === 1 &&
        !run.repairs &&
        options.callLimit > 1 &&
        run.invalidAction
      ) {
        options.emit('studio/progress', { message: 'Retrying the written answer without tools' })
        return this.prompt(server, { ...options, textOnly: true, callLimit: 1 })
      }
      if (run.failure) throw Error(run.failure)
      throw error
    } finally {
      run.accountScope?.close?.()
      signal.removeEventListener('abort', interrupt)
      this.active.delete(sessionID)
      if (speculation || !this.sessions.has(chat.id) || chat.memoryOff) {
        if (!speculation) this.sessions.delete(chat.id)
        api(route, undefined, undefined, 'DELETE').catch(() => {})
      }
    }
  }
}
module.exports = { Engine, rules }
