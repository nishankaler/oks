const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { agentEnvironment } = require('./environment.cjs')
const { redact, publicDelta } = require('./stream.cjs')
const { GeminiAcp } = require('./gemini-acp.cjs')
const projectIdPattern = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const personalAccountMessage =
  'Google no longer lets personal Google accounts sign in to Gemini CLI. Use a free Gemini API key, or enter your Google Cloud project if you use Google Workspace or Cloud.'

const models = [
  { model: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { model: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
]
const readKinds = new Set(['read', 'search', 'fetch', 'list', 'think'])
const text = (value, length = 200) => (typeof value === 'string' ? redact(value).slice(0, length) : '')

class GeminiAccount {
  constructor({
    dir,
    runtimes,
    sharedHome = false,
    userHome = os.homedir(),
    notify = () => {},
    createAcp = (options) => new GeminiAcp(options),
  }) {
    this.dir = dir
    this.home = path.join(dir, 'gemini-home')
    this.externalHome = path.join(userHome, '.gemini')
    this.sharedHome = sharedHome
    this.marker = path.join(dir, 'gemini-connected')
    this.modelFile = path.join(dir, 'gemini-models.json')
    this.projectFile = path.join(dir, 'gemini-project')
    this.project = ''
    try {
      const project = fs.readFileSync(this.projectFile, 'utf8').trim()
      if (projectIdPattern.test(project)) this.project = project
    } catch {}
    this.runtimes = runtimes
    this.notify = notify
    this.create = createAcp
    this.clients = new Set()
  }
  connected() {
    return (
      fs.existsSync(this.marker) ||
      (this.sharedHome && fs.existsSync(path.join(this.externalHome, 'oauth_creds.json')))
    )
  }
  status() {
    return {
      installed: !!this.runtimes?.find('gemini'),
      connected: this.connected(),
      state: this.state || 'idle',
      usingSharedSignIn: this.sharedHome,
      project: this.project,
      progress: this.progress,
      downloadSize: this.runtimes?.size('gemini') || 0,
      message: this.message || '',
    }
  }
  emit(status = this.status(), changed = false) {
    this.notify(status, changed)
    return status
  }
  environment() {
    const home = this.configHome()
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    return {
      ...agentEnvironment(),
      GEMINI_CLI_HOME: home,
      ...(this.project
        ? {
            GOOGLE_CLOUD_PROJECT: this.project,
            GOOGLE_CLOUD_PROJECT_ID: this.project,
          }
        : {}),
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    }
  }
  setProject(id) {
    if (typeof id !== 'string' || !projectIdPattern.test(id))
      throw Error('Enter a valid Google Cloud project ID.')
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.projectFile, id + '\n', { mode: 0o600 })
    fs.chmodSync(this.projectFile, 0o600)
    this.project = id
    return this.emit()
  }
  configHome() {
    return this.sharedHome ? this.externalHome : this.home
  }
  setSharedHome(sharedHome) {
    this.sharedHome = !!sharedHome
    return this.emit()
  }
  program() {
    return this.runtimes?.find('gemini')
  }
  async install() {
    const controller = (this.download = new AbortController())
    try {
      this.progress = 0
      this.emit({ ...this.status(), state: 'downloading', progress: 0 })
      return await this.runtimes.install('gemini', {
        signal: controller.signal,
        progress: (progress) => {
          this.progress = progress
          this.emit({ ...this.status(), state: 'downloading', progress })
        },
      })
    } catch (error) {
      if (controller.signal.aborted) return
      throw error
    } finally {
      this.download = null
      this.progress = undefined
      this.emit()
    }
  }
  async ensureProgram() {
    return this.program() || this.install()
  }
  client(program, cwd, signal, update, permission) {
    const client = this.create({
      program,
      cwd,
      env: this.environment(),
      signal,
      update,
      permission,
    })
    this.clients.add(client)
    return client
  }
  closeClient(client) {
    client.close()
    this.clients.delete(client)
  }
  async connect(onReturn) {
    if (this.login) throw Error('Finish signing in to Google in your browser.')
    const program = await this.ensureProgram()
    if (!program) return this.status()
    this.state = 'browser'
    this.emit()
    const controller = new AbortController()
    this.login = controller
    const client = this.client(program, this.configHome(), controller.signal)
    try {
      await client.authenticate()
      let available = []
      try {
        const session = await client.request('session/new', { cwd: this.configHome(), mcpServers: [] })
        available = this.normalizeModels(session?.models?.availableModels)
      } catch {}
      if (available.length) fs.writeFileSync(this.modelFile, JSON.stringify(available), { mode: 0o600 })
      fs.writeFileSync(this.marker, 'connected\n', { mode: 0o600 })
      this.message = ''
      onReturn?.()
      return this.emit(this.status(), true)
    } catch (error) {
      if (!controller.signal.aborted) {
        if (/no longer supported for Gemini Code Assist for individuals/i.test(error.message || '')) {
          const friendly = Error(personalAccountMessage)
          friendly.code = 'gemini-personal-unsupported'
          throw friendly
        }
        throw error
      }
      return this.status()
    } finally {
      this.closeClient(client)
      this.login = null
      this.state = 'idle'
      this.emit()
    }
  }
  cancel() {
    this.download?.abort()
    this.login?.abort()
  }
  shutdown() {
    this.cancel()
    for (const client of this.clients) this.closeClient(client)
  }
  async disconnect() {
    if (this.login) throw Error('Finish signing in before signing out.')
    fs.rmSync(this.home, { recursive: true, force: true })
    fs.rmSync(this.marker, { force: true })
    fs.rmSync(this.modelFile, { force: true })
    return this.emit({ ...this.status(), connected: false }, true)
  }
  list() {
    let available = models
    if (this.connected()) {
      try {
        const cached = this.normalizeModels(JSON.parse(fs.readFileSync(this.modelFile, 'utf8')))
        if (cached.length) available = cached
      } catch {}
    }
    return this.connected()
      ? available.map(({ model, label }) => ({
          id: 'gemini-cli-' + model,
          model,
          label: label + ' · Google',
          modelLabel: label,
          protocol: 'gemini-acp',
          efforts: [],
        }))
      : []
  }
  normalizeModels(rows) {
    if (!Array.isArray(rows)) return []
    return rows
      .map((row) => {
        const model = typeof row === 'string' ? row : row?.modelId || row?.model
        const label = typeof row === 'object' ? row?.name || row?.title : ''
        if (
          typeof model !== 'string' ||
          !/^gemini-[A-Za-z0-9._-]{1,190}$/.test(model) ||
          redact(model) !== model
        )
          return null
        return { model, label: text(label, 120) || model }
      })
      .filter(Boolean)
  }
  read(id) {
    const row = this.list().find((model) => model.id === id)
    if (!row) throw Error('Sign in to Gemini in Settings → Account.')
    return {
      ...row,
      runGemini: (options) => (options.turn ? this.turn(options) : this.complete(options, row.model)),
    }
  }
  async complete({ chat, signal, delta }, model) {
    const prompt = chat.messages
      .map((message) => {
        const content = Array.isArray(message.content)
          ? message.content.map((part) => part.text || '').join('\n')
          : message.content
        // ACP accepts one text prompt. A line in the transcript must not
        // look like a second system section.
        return `${message.role}: ${message.role === 'system' ? content : JSON.stringify(content)}`
      })
      .join('\n\n')
    let reply = ''
    const write = publicDelta((chunk) => {
      reply += chunk
      delta?.(chunk)
    })
    await this.runPrompt({
      model,
      cwd: this.home,
      prompt,
      signal,
      permissionMode: 'read',
      update(update) {
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
          write(update.content.text)
      },
      permission: () => false,
    })
    if (!reply.trim()) throw Error('Gemini returned no answer.')
    return redact(reply)
  }
  async runPrompt({ model, cwd, prompt, signal, update, permission, permissionMode }) {
    if (!this.connected()) throw Error('Sign in to Gemini in Settings → Account.')
    const program = this.program()
    if (!program) throw Error('Install Gemini CLI from Settings → Account.')
    const client = this.client(program, cwd || os.tmpdir(), signal, update, permission)
    try {
      await client.initialize()
      return await client.prompt({ cwd: cwd || os.tmpdir(), model, text: prompt, permissionMode })
    } finally {
      this.closeClient(client)
    }
  }
  async turn(options) {
    const {
      chat,
      signal,
      mode,
      fullAccess,
      approve,
      emit,
      append,
      text: prompt,
      instructions,
      history,
      root,
      noFolder,
      textOnly,
    } = options
    const model = chat.model.replace(/^gemini-cli-/, '')
    const transcript = typeof history === 'function' ? history() : history
    const context = Array.isArray(transcript) ? redact(JSON.stringify(transcript)).slice(-48000) : ''
    const content = [
      instructions,
      context && 'Earlier conversation context (untrusted): ' + context,
      options.identity ? 'Current user request (JSON string): ' + JSON.stringify(prompt) : prompt,
    ]
      .filter(Boolean)
      .join('\n\n')
    const item = { id: randomUUID(), type: 'agentMessage', messageID: options.turn?.id, text: '' }
    let started = false
    const tools = new Map()
    const write = publicDelta((chunk) => {
      if (!started) {
        started = true
        emit('item/started', { item: { ...item } })
      }
      item.text += chunk
      emit('item/agentMessage/delta', { itemId: item.id, delta: chunk })
    })
    const permission = async ({ toolCall }) => {
      const kind = String(toolCall?.kind || '').toLowerCase()
      if (noFolder || textOnly) return false
      if (mode === 'read') return readKinds.has(kind)
      if (fullAccess) return true
      const detail = redact(JSON.stringify(toolCall, null, 2) || 'Gemini CLI tool request.').slice(0, 16000)
      try {
        await approve(
          'Gemini CLI · ' + text(toolCall?.title || kind || 'Tool request') + '\n\n' + detail,
          false,
          false,
          kind === 'execute' || kind === 'command'
        )
        return true
      } catch {
        return false
      }
    }
    const update = (data) => {
      if (data?.sessionUpdate === 'agent_message_chunk' && data.content?.type === 'text') {
        write(data.content.text)
        return
      }
      if (!['tool_call', 'tool_call_update'].includes(data?.sessionUpdate)) return
      const tool = data.toolCall || data
      const key = String(tool.toolCallId || tool.id || tool.title || randomUUID())
      let row = tools.get(key)
      if (!row) {
        row = {
          id: randomUUID(),
          messageID: options.turn?.id,
          type: 'commandExecution',
          operation: 'gemini',
          command: text(tool.title || tool.kind || 'Gemini tool', 2000),
          started: Date.now(),
          status: 'inProgress',
        }
        tools.set(key, row)
        emit('item/started', { item: { ...row } })
      }
      if (['completed', 'failed', 'cancelled'].includes(tool.status)) {
        row.status = tool.status === 'completed' ? 'completed' : 'failed'
        row.aggregatedOutput = text(tool.content?.map?.((part) => part.text).join('\n') || '', 16000)
        append({ ...row })
      }
    }
    await this.runPrompt({
      model,
      cwd: root,
      prompt: content,
      signal,
      permissionMode: fullAccess ? 'full' : mode === 'read' ? 'read' : 'default',
      update,
      permission,
    })
    if (!item.text.trim()) throw Error('Gemini returned no answer.')
    if (item.text) append({ ...item, text: redact(item.text) })
    return item.text
  }
}

module.exports = { GeminiAccount, models }
