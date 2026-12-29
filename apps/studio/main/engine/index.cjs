const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { modelSpecs } = require('../shared/model-specs.cjs')
const { agentTools } = require('../agent-tools.cjs')
const { launch, modelRef, runtime, version } = require('./runtime.cjs')
const { events, receiveEvents } = require('./events.cjs')
const { gateway } = require('./gateway.cjs')

const builtin = new Set([
  'read',
  'grep',
  'glob',
  'list',
  'find',
  'replace',
  'create',
  'patch',
  'run',
  'job',
])
const catalog = agentTools('edit', false, [
  { kind: 'connection' },
  { kind: 'web' },
  { kind: 'builtin', id: 'browser' },
  { kind: 'builtin', id: 'computer' },
]).filter((tool) => !builtin.has(tool.name))

function rules({ noFolder, mode, child, textOnly }) {
  const rule = (action, effect = 'allow', resource = '*') => ({ action, effect, resource })
  if (textOnly) return [rule('*', 'deny')]
  const list = [rule('*', 'deny'), rule('studio_*')]
  if (noFolder) return list
  list.push(rule('read'), rule('glob'), rule('grep'))
  for (const pattern of ['*.env', '*.env.*', '*.pem', '*.key', '*/.ssh/*', '*/.aws/*'])
    list.push(rule('read', 'deny', pattern))
  if (mode !== 'read' && !child)
    list.push(rule('edit', 'ask'), rule('shell', 'ask'), rule('external_directory', 'ask'))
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
      events(stream, this.active).then(lost, lost)
      return server
    } catch (error) {
      if (bridge && this.bridge !== bridge) bridge.close()
      if (this.startup === startup) this.close()
      throw error
    }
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
  async withServer(work) {
    clearTimeout(this.timer)
    this.users = (this.users || 0) + 1
    try {
      this.pending ??= this.start()
      return await work(await this.pending)
    } finally {
      if (!--this.users) {
        this.timer = setTimeout(() => this.close(), 5 * 60 * 1000)
        this.timer.unref()
      }
    }
  }
  warm(root) {
    return this.withServer(async (server) => {
      if (server.prepared === root) return
      if (server.warming?.root === root) return server.warming.request
      // Resolving the location starts its plugins without a session, a user
      // prompt or a model call. A real send still checks the bridge's state.
      const query = new URLSearchParams({ 'location[directory]': root })
      const request = server.api('location?' + query, undefined, AbortSignal.timeout(5000))
      server.warming = { root, request }
      try {
        await request
        server.prepared = root
      } finally {
        if (server.warming?.request === request) server.warming = null
      }
    })
  }
  run(options) {
    return this.withServer(({ api }) => this.prompt(api, options))
  }
  async prompt(api, options) {
    const { chat, root, pair, turn, signal, profile, noFolder, history, text, images, steering, mode } =
      options
    signal.throwIfAborted()
    const model = modelRef(
      options.textControls ? {} : pair,
      modelSpecs({ ...pair, id: chat.model }).context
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
    if (!reuse) this.forget(chat.id)
    const session = reuse
      ? previous
      : await api(
          'session',
          {
            location: { directory: root },
            title: chat.title,
            model,
            agent,
            permissions,
          },
          signal
        )
    const sessionID = session.id
    const route = 'session/' + sessionID
    // Plugin setup is asynchronous and location-scoped. Wait for this specific
    // bridge, bounded by the user's stop signal, before the first model request.
    if (!reuse) {
      const query = new URLSearchParams({ 'location[directory]': root })
      const ready = AbortSignal.any([signal, AbortSignal.timeout(15000)])
      for (let wait = 12; ; wait = Math.min(100, wait * 2)) {
        const plugins = await api('plugin?' + query, undefined, ready)
        const plugin = plugins.find((item) => item.id === 'openkey.studio')
        if (plugin?.state.status === 'active') break
        if (plugin?.state.status === 'failed') throw Error('The OpenKey Studio plugin could not load.')
        await delay(wait, undefined, { signal: ready })
      }
    }
    const finish = Promise.withResolvers()
    finish.promise.catch(() => {})
    const restore = reuse
      ? previous.restore
      : history().map((item) => ({
          role: item.role,
          content: [{ type: 'text', text: item.content }],
        }))
    const available = () =>
      options.textOnly ? [] : options.tools().filter((tool) => !builtin.has(tool.name))
    const run = {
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
      receive: receiveEvents({ ...options, available, api, sessionID, finish, reported: () => run.usage }),
      context: () => ({
        instructions: options.textOnly
          ? 'Answer the user directly in Markdown. No tools are available for this response. Never simulate a tool request.'
          : options.instructions,
        history: restore,
        folderless: !!noFolder || options.textOnly,
        allowed:
          options.textOnly || (pair.protocol === 'chatgpt' && noFolder && !options.selected)
            ? []
            : [
                ...(!noFolder ? ['read', 'glob', 'grep'] : []),
                ...(!noFolder && mode !== 'read' ? ['edit', 'write', 'patch'] : []),
                ...(!noFolder && mode !== 'read' && !options.cloudOnly ? ['shell'] : []),
                ...available().map((t) => 'studio_' + t.name),
              ],
      }),
      execute: async (name, input, messageID) => {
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
      await api(route + '/prompt', { text, files }, signal)
      steering.send = (value) => api(route + '/prompt', { text: value, delivery: 'steer' }, signal)
      for (const value of steering.pending.splice(0)) await steering.send(value)
      await finish.promise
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
        textOnly: options.textOnly,
        textControls: options.textControls,
        mode,
        restore,
      })
      if (this.sessions.size > 24) this.forget(this.sessions.keys().next().value)
    } catch (error) {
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
        options.callLimit > 1 &&
        run.invalidAction
      ) {
        options.emit('studio/progress', { message: 'Retrying the written answer without tools' })
        return this.prompt(api, { ...options, textOnly: true, callLimit: 1 })
      }
      if (run.failure) throw Error(run.failure)
      throw error
    } finally {
      signal.removeEventListener('abort', interrupt)
      this.active.delete(sessionID)
      if (!this.sessions.has(chat.id) || chat.memoryOff) {
        this.sessions.delete(chat.id)
        api(route, undefined, undefined, 'DELETE').catch(() => {})
      }
    }
  }
}
module.exports = { Engine }
