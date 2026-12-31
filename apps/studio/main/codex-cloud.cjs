const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')
const { launchOptions } = require('./chatgpt-rpc.cjs')
const { redact } = require('./stream.cjs')

const environmentId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const maxPrompt = 32000
const maxOutput = 1024 * 1024
const setupUrl = 'https://chatgpt.com/codex/settings/environments'
const setupMessage =
  'This project needs a GitHub origin and Codex Cloud setup. Configure it at ' + setupUrl
const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const clean = (value, limit = 2000) =>
  typeof value === 'string'
    ? redact(value)
        .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|ok_live_p1\.[\w-]+|openkey_p1\.[\w-]+)\b/g, '[redacted]')
        .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
        .slice(0, limit)
    : ''

function needsApproval(mode, fullAccess) {
  if (mode === 'read') throw Error('Codex Cloud is unavailable in Read Only.')
  return !fullAccess
}

function hasGitHubOrigin(cwd) {
  let remote
  try {
    remote = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim()
  } catch {
    return false
  }
  if (remote.startsWith('git@github.com:'))
    return /^git@github\.com:[^/]+\/[^/]+(?:\.git)?$/.test(remote)
  try {
    const url = new URL(remote)
    return (
      ['https:', 'ssh:'].includes(url.protocol) &&
      url.hostname.toLowerCase() === 'github.com' &&
      /^\/[^/]+\/[^/]+(?:\.git)?\/?$/.test(url.pathname)
    )
  } catch {
    return false
  }
}

function cloudSetupError(stderr) {
  return /(?:repository|repo|github).*(?:not|missing|unknown|unavailable|does not exist|isn't configured)|(?:not|missing|unknown|unavailable).*(?:repository|repo|github)/i.test(
    stderr
  )
}

class CodexCloud {
  constructor({ dir, runtimes, chatgpt, notify = () => {}, spawnProcess = spawn }) {
    this.dir = dir
    this.runtimes = runtimes
    this.chatgpt = chatgpt
    this.notify = notify
    this.spawnProcess = spawnProcess
    this.runs = new Map()
  }
  available() {
    return !!this.chatgpt?.account
  }
  validate({ cwd, prompt, env }) {
    if (!this.available()) throw Error('Connect ChatGPT in Settings → Account.')
    if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd))
      throw Error('Choose an absolute project folder.')
    if (!fs.statSync(cwd).isDirectory()) throw Error('Choose an existing project folder.')
    if (!hasGitHubOrigin(cwd)) throw Error(setupMessage)
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > maxPrompt)
      throw Error('Enter a prompt of up to 32,000 characters.')
    if (env !== undefined && (typeof env !== 'string' || !environmentId.test(env)))
      throw Error('Invalid Codex Cloud environment ID.')
  }
  public(run) {
    return {
      id: run.id,
      threadId: run.threadId,
      status: run.status,
      steps: [...run.steps],
      finalText: run.finalText,
      currentStep: run.currentStep,
      started: run.started,
      ...(run.finished && { finished: run.finished }),
      ...(run.error && { error: run.error }),
      ...(run.url && { url: run.url }),
    }
  }
  update(run, event) {
    if (event?.url || event?.task_url || event?.web_url) {
      try {
        const url = new URL(event.url || event.task_url || event.web_url)
        if (url.protocol === 'https:' && ['chatgpt.com', 'chat.openai.com'].includes(url.hostname))
          run.url = url.href
      } catch {}
    }
    this.notify(this.public(run))
  }
  event(run, event) {
    if (event.type === 'thread.started' && threadIdPattern.test(event.thread_id || ''))
      run.threadId = event.thread_id
    if (event.type === 'turn.started') run.status = 'running'
    if (['item.started', 'item.updated', 'item.completed'].includes(event.type)) {
      const item = event.item || {}
      const text = clean(item.text || item.command || item.title || item.name, 400)
      if (text) {
        run.currentStep = text
        if (event.type === 'item.completed') {
          run.steps = [...run.steps.slice(-7), text]
          if (item.type === 'agent_message' && item.phase !== 'commentary')
            run.finalText = clean(item.text, 16000)
        }
      }
    }
    if (event.type === 'turn.completed') {
      run.status = 'completed'
      run.currentStep = 'Finished'
    }
    if (event.type === 'turn.failed' || event.type === 'error') {
      run.status = 'failed'
      run.error = clean(event.error?.message || event.message, 500)
    }
    this.update(run, event)
  }
  async launch({ cwd, prompt, env, threadId, signal }) {
    this.validate({ cwd, prompt, env })
    signal?.throwIfAborted()
    let program = this.runtimes.find('codex')
    if (!program) {
      await this.runtimes.install('codex', { signal, progress: (progress) => this.notify({ progress }) })
      program = this.runtimes.find('codex')
    }
    signal?.throwIfAborted()
    if (!program) throw Error('The managed Codex 0.180 runtime could not be installed.')
    const codexHome =
      this.chatgpt.local || this.chatgpt.sessionOnly
        ? this.chatgpt.codexHome
        : undefined
    if (this.chatgpt.sessionOnly && !codexHome) {
      throw Error('Codex Cloud needs a saved ChatGPT sign-in or a signed-in ~/.codex account.')
    }
    const { options } = launchOptions(
      this.dir,
      cwd,
      false,
      program,
      this.chatgpt.sessionOnly,
      codexHome
    )
    const id = randomUUID()
    const run = {
      id,
      cwd,
      env,
      threadId: threadId || null,
      status: 'running',
      currentStep: 'Starting Codex Cloud',
      steps: [],
      finalText: '',
      started: Date.now(),
    }
    this.runs.set(id, run)
    this.update(run)
    const args = threadId
      ? ['exec', 'resume', threadId, '--cloud', ...(env ? ['--env', env] : []), '--json', '-C', cwd, '--', prompt]
      : ['exec', '--cloud', ...(env ? ['--env', env] : []), '--json', '-C', cwd, '--', prompt]
    const child = this.spawnProcess(program, args, {
      ...options,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    run.child = child
    const output = { bytes: 0, pending: '', stderr: '', decoder: new StringDecoder('utf8') }
    const consume = (text) => {
      output.bytes += Buffer.byteLength(text)
      if (output.bytes > maxOutput) {
        run.outputExceeded = true
        run.status = 'failed'
        run.error = 'Codex Cloud output exceeded the 1 MB limit.'
        this.stop(id)
        return
      }
      output.pending += text
      const lines = output.pending.split(/\r?\n/)
      output.pending = lines.pop() || ''
      for (const line of lines) {
        if (!line) continue
        try {
          this.event(run, JSON.parse(line))
        } catch {
          run.steps = [...run.steps.slice(-7), clean(line, 400)]
          this.update(run)
        }
      }
    }
    child.stdout.on('data', (chunk) => consume(output.decoder.write(chunk)))
    child.stderr.on('data', (chunk) => {
      output.bytes += chunk.length
      if (output.bytes > maxOutput) {
        run.outputExceeded = true
        run.status = 'failed'
        run.error = 'Codex Cloud output exceeded the 1 MB limit.'
        this.stop(id)
        return
      }
      output.stderr += chunk.toString('utf8').slice(0, 2000 - output.stderr.length)
    })
    const abort = () => this.stop(id)
    signal?.addEventListener('abort', abort, { once: true })
    const done = await new Promise((resolve, reject) => {
      run.resolve = resolve
      run.reject = reject
      child.once('error', (error) => {
        run.status = 'failed'
        run.error = clean(error.message, 500)
        run.finished = Date.now()
        this.update(run)
        reject(error)
      })
      child.once('close', (code, killedBy) => {
        consume(output.decoder.end())
        if (output.pending) consume('\n')
        run.status = run.outputExceeded
          ? 'failed'
          : signal?.aborted || run.stopRequested
            ? 'stopped'
            : run.status === 'failed'
              ? 'failed'
              : code === 0
                ? 'completed'
                : 'failed'
        run.finished = Date.now()
        if (run.status === 'failed' && !run.error)
          run.error = cloudSetupError(output.stderr)
            ? setupMessage
            : clean(output.stderr) || 'Codex Cloud failed.'
        run.currentStep = run.status === 'completed' ? 'Finished' : run.currentStep
        run.signal = killedBy || undefined
        this.update(run)
        resolve(this.public(run))
      })
    }).finally(() => signal?.removeEventListener('abort', abort))
    return done
  }
  start(options) {
    return this.launch(options)
  }
  followUp({ threadId, prompt, signal }) {
    if (typeof threadId !== 'string' || !threadIdPattern.test(threadId))
      throw Error('Invalid Codex Cloud thread ID.')
    const previous = [...this.runs.values()].reverse().find((run) => run.threadId === threadId)
    if (!previous) throw Error('Codex Cloud thread not found in this Studio session.')
    return this.launch({ cwd: previous.cwd, env: previous.env, threadId, prompt, signal })
  }
  status(id) {
    const run = this.runs.get(id) || [...this.runs.values()].find((item) => item.threadId === id)
    return run ? this.public(run) : null
  }
  list() {
    return [...this.runs.values()].map((run) => this.public(run))
  }
  stop(id) {
    const run = this.runs.get(id) || [...this.runs.values()].find((item) => item.threadId === id)
    if (!run?.child || run.child.killed || run.stopRequested) return false
    run.stopRequested = true
    run.status = 'stopping'
    this.update(run)
    if (process.platform === 'win32') run.child.kill('SIGTERM')
    else {
      try {
        process.kill(-run.child.pid, 'SIGTERM')
      } catch {}
    }
    setTimeout(() => {
      if (run.finished || run.child?.signalCode || run.child?.exitCode !== null) return
      if (process.platform === 'win32') run.child?.kill('SIGKILL')
      else {
        try {
          process.kill(-run.child.pid, 'SIGKILL')
        } catch {}
      }
    }, 1500).unref()
    return true
  }
}

module.exports = { CodexCloud, environmentId, clean, needsApproval }
