const { spawn } = require('node:child_process')
const { redact } = require('./stream.cjs')

class GeminiAcp {
  constructor({
    program,
    node = process.execPath,
    cwd,
    env,
    signal,
    spawnProcess = spawn,
    update,
    permission,
  }) {
    this.proc = spawnProcess(node, [program, '--acp'], {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    this.pending = new Map()
    this.serial = 0
    this.buffer = ''
    this.bytes = 0
    this.closed = false
    this.update = update || (() => {})
    this.permission = permission || (async () => false)
    this.proc.stdout.setEncoding('utf8')
    this.proc.stdout.on('data', (chunk) => this.receive(chunk))
    this.proc.once('error', (error) => this.fail(error))
    this.proc.once('close', () => this.fail(Error('Gemini CLI disconnected.')))
    this.proc.stdin.on('error', (error) => this.fail(error))
    this.abort = () => this.close()
    signal?.addEventListener('abort', this.abort, { once: true })
    this.signal = signal
  }
  write(message) {
    if (!this.closed && this.proc.stdin.writable)
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  fail(error) {
    if (this.closed) return
    this.closed = true
    this.signal?.removeEventListener('abort', this.abort)
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
    if (this.proc.pid) {
      try {
        process.kill(-this.proc.pid, 'SIGTERM')
      } catch {}
      const kill = setTimeout(() => {
        if (this.proc.exitCode !== null || this.proc.signalCode) return
        try {
          process.kill(-this.proc.pid, 'SIGKILL')
        } catch {}
      }, 1500)
      kill.unref()
    }
  }
  receive(chunk) {
    if (this.closed) return
    this.buffer += chunk
    this.bytes += Buffer.byteLength(chunk)
    if (this.bytes > 8 * 1024 * 1024 || this.buffer.length > 1024 * 1024)
      return this.fail(Error('Gemini CLI output exceeded the limit.'))
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return this.fail(Error('Gemini CLI returned invalid ACP data.'))
      }
      this.handle(message).catch((error) => this.fail(error))
    }
  }
  async handle(message) {
    if (message.jsonrpc !== '2.0') return
    if (message.method === 'session/update' && message.id == null) {
      this.update(message.params?.update)
      return
    }
    if (message.method && message.id != null) {
      if (message.method !== 'session/request_permission') {
        this.write({ id: message.id, error: { code: -32601, message: 'Capability unavailable.' } })
        return
      }
      const options = Array.isArray(message.params?.options) ? message.params.options : []
      const allow = options.find((option) => option?.kind === 'allow_once')
      const reject = options.find((option) => option?.kind === 'reject_once')
      const approved = await this.permission(message.params)
      const selected = approved ? allow : reject
      this.write({
        id: message.id,
        result: {
          outcome: selected
            ? { outcome: 'selected', optionId: selected.optionId }
            : { outcome: 'cancelled' },
        },
      })
      return
    }
    const request = this.pending.get(message.id)
    if (!request) return
    this.pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error)
      request.reject(
        Error(redact(String(message.error.message || 'Gemini CLI request failed.')).slice(0, 500))
      )
    else request.resolve(message.result)
  }
  request(method, params, timeout = 120000) {
    this.signal?.throwIfAborted()
    if (this.closed) throw Error('Gemini CLI disconnected.')
    const id = ++this.serial
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error('Gemini CLI timed out.'))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ id, method, params })
    })
  }
  async initialize() {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'OpenKey Studio', version: '1.0.0' },
      clientCapabilities: {},
    })
    if (result?.protocolVersion !== 1) throw Error('Gemini CLI needs an unsupported ACP version.')
    return result
  }
  async authenticate() {
    const initialized = await this.initialize()
    const method = initialized.authMethods?.find((entry) =>
      /google/i.test(String(entry?.name || '') + ' ' + String(entry?.description || ''))
    )
    if (!method || typeof method.id !== 'string') throw Error('Gemini CLI did not offer Google sign-in.')
    await this.request('authenticate', { methodId: method.id }, 5 * 60 * 1000)
    return method
  }
  async prompt({ cwd, model, text, permissionMode }) {
    const session = await this.request('session/new', { cwd, mcpServers: [] })
    if (typeof session?.sessionId !== 'string') throw Error('Gemini CLI did not create a session.')
    const modes = session.modes?.availableModes || []
    const selectedMode =
      permissionMode === 'read'
        ? modes.find(
            (mode) => /read.only/i.test(mode.description || '') || /plan|read.only/i.test(mode.name || '')
          )
        : permissionMode === 'full'
          ? modes.find(
              (mode) =>
                /auto.approves all tools/i.test(mode.description || '') ||
                /full|yolo/i.test(mode.name || '')
            )
          : modes.find((mode) => /^default$/i.test(mode.name || ''))
    if (selectedMode?.id)
      await this.request('session/set_mode', { sessionId: session.sessionId, modeId: selectedMode.id })
    if (model) {
      const option = session.configOptions?.find(
        (entry) => entry.category === 'model' && entry.type === 'select'
      )
      if (option)
        await this.request('session/set_config_option', {
          sessionId: session.sessionId,
          configId: option.id,
          value: model,
        })
      else await this.request('session/set_model', { sessionId: session.sessionId, modelId: model })
    }
    return this.request(
      'session/prompt',
      {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text }],
      },
      15 * 60 * 1000
    )
  }
  close() {
    if (this.closed) return
    this.fail(Error('Gemini CLI stopped.'))
  }
}

module.exports = { GeminiAcp }
