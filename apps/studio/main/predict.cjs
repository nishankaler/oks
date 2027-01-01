const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { createInterface } = require('node:readline')
const { promisify } = require('node:util')
const { request, clean, tasks, followUp, retainRequests } = require('./predict-prompts.cjs')
const { hasReranker, install } = require('./predict-install.cjs')
const { worker, train, hasAdapter } = require('./predict-worker.cjs')
const { unsafe } = require('./shared/text-safety.cjs')
const { codeContext, requestedGroups } = require('./code-context.cjs')

const defaults = Object.fromEntries(
  [
    'title',
    'category',
    'idle',
    'pressure',
    'lowPower',
    'context',
    'short',
    ...Object.keys(tasks).filter((t) => t !== 'organize'),
  ].map((k) => [k, true])
)
defaults.enabled = false
defaults.personal = false
defaults.files = false
defaults.locate = false
defaults.compact = false
const read = promisify(execFile)

// Share a short-lived macOS pressure sample across local workers and typing events.
let pressure
function memoryPressure() {
  if (process.platform !== 'darwin') return Promise.resolve(0)
  if (pressure && performance.now() < pressure.until) return pressure.level
  const level = read('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 })
    .then((r) => Number(r.stdout))
    .catch(() => 0)
  pressure = { until: performance.now() + 5000, level }
  return level
}

class Predict {
  scans = new Map()
  readers = new Map()
  constructor(root, data, changed = () => {}) {
    this.root = root
    this.changed = changed
    this.file = path.join(data, 'local-predict.json')
    this.supported = process.platform === 'darwin' && process.arch === 'arm64'
    this.installed =
      this.supported &&
      fs.existsSync(path.join(root, 'runtime/bin/python3')) &&
      fs.statSync(path.join(root, 'model/model.safetensors'), { throwIfNoEntry: false })?.size === 625229487
    this.reranker = this.installed && hasReranker(root)
    this.adapter = path.join(root, 'personal-01', 'adapter')
    this.prefs = { ...defaults }
    this.queue = []
    if (this.installed && fs.existsSync(this.file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        if (
          /^trained-[a-zA-Z0-9]{6}$/.test(saved.adapterId) &&
          hasAdapter(path.join(root, saved.adapterId))
        ) {
          this.adapter = path.join(root, saved.adapterId)
          this.prefs.adapterId = saved.adapterId
          this.prefs.source = saved.source
          this.prefs.examples = saved.examples
        }
        for (const key of Object.keys(defaults))
          if (typeof saved[key] === 'boolean') this.prefs[key] = saved[key]
      } catch {
        /* Invalid settings leave the model off. */
      }
    }
    this.personalAvailable = hasAdapter(this.adapter)
    if (!this.personalAvailable) this.prefs.personal = false
  }
  status() {
    return {
      supported: this.supported,
      installed: this.installed,
      reranker: this.reranker,
      setup: this.setup,
      personalAvailable: this.personalAvailable,
      prefs: this.prefs,
      loaded: !!this.child,
      busy: !!this.active || !!this.controller,
      last: this.last,
      prediction: this.prediction,
      pause: this.pause,
    }
  }
  persist(prefs) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(prefs), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.prefs = prefs
    this.changed(prefs)
  }
  start(action, source) {
    if (this.controller) throw Error('Local setup is already in progress.')
    const training = action === 'train'
    if (training) {
      if (
        !this.installed ||
        !this.prefs.enabled ||
        !this.prefs.predict ||
        !['codex', 'claude'].includes(source)
      )
        throw Error('Enable next prompts and choose Codex or Claude Code first.')
    } else if (action !== 'install' || this.reranker || !this.supported) {
      throw Error('Local installation unavailable.')
    }
    this.stop()
    const controller = (this.controller = new AbortController())
    const progress = (state) => {
      this.setup = { action, source: training ? source : undefined, ...state }
    }
    progress({ phase: training ? 'reading' : 'runtime' })
    this.job = this.prepare(training, source, controller.signal, progress)
      .then(() => progress({ phase: 'done' }))
      .catch((error) => {
        if (controller.signal.aborted) progress({ phase: 'cancelled' })
        else progress({ phase: 'error', error: error.message })
      })
      .finally(() => {
        this.controller = null
      })
    return this.status()
  }
  async prepare(training, source, signal, progress) {
    if (!training) {
      await install(this.root, signal, (phase) => progress({ phase }))
      this.installed = true
      this.reranker = hasReranker(this.root)
      return
    }
    await this.check()
    signal.throwIfAborted()
    if (this.pause) throw Error(this.pause)
    const info = await train(this.root, source, signal, progress)
    const next = path.join(this.root, info.adapterId)
    const old = this.prefs.adapterId && this.adapter
    try {
      signal.throwIfAborted()
      this.persist({ ...this.prefs, ...info, personal: true })
    } catch (error) {
      fs.rmSync(next, { recursive: true, force: true })
      throw error
    }
    this.adapter = next
    this.personalAvailable = true
    this.prediction = undefined
    if (old) fs.rm(old, { recursive: true, force: true }, () => {})
  }
  save(key, value) {
    if (!Object.hasOwn(defaults, key) || typeof value !== 'boolean' || !this.installed)
      throw Error('Local option unavailable.')
    if (key === 'personal' && value && !this.personalAvailable) throw Error('Personal adapter unavailable.')
    const prefs = { ...this.prefs, [key]: value }
    this.persist(prefs)
    if (!prefs.enabled || (!prefs.predict && this.setup?.action === 'train')) this.controller?.abort()
    if (!prefs.enabled) this.stop()
    else if (this.child) this.check()
    return this.status()
  }
  async check() {
    const [power, level] = await Promise.all([
      this.prefs.lowPower
        ? read('/usr/bin/pmset', ['-g'], { timeout: 2000 })
            .then((r) => /lowpowermode\s+1\b/i.test(r.stdout))
            .catch(() => false)
        : false,
      this.prefs.pressure ? memoryPressure() : 0,
    ])
    this.constrained = level >= 2
    const idle = Date.now() - this.used
    this.pause = power ? 'Low Power Mode is on.' : level >= 4 ? 'Memory pressure is critical.' : ''
    if (
      this.pause ||
      (!this.active && ((this.prefs.idle && idle >= 60000) || (this.constrained && idle >= 10000)))
    )
      this.stop(this.pause)
    this.checked = Date.now()
  }
  stop(reason = '') {
    for (const scan of this.scans.values()) scan.abort()
    this.scans.clear()
    for (const reader of this.readers.values()) reader.abort()
    this.readers.clear()
    clearInterval(this.monitor)
    clearTimeout(this.timeout)
    this.child?.kill()
    this.child = null
    const jobs = [...this.queue, this.active].filter(Boolean)
    this.active = null
    this.queue = []
    for (const job of jobs) reason ? job.reject(Error(reason)) : job.resolve({ text: '', cancelled: true })
  }
  cancel(owner, channel) {
    if (!channel || channel === 'files') this.scans.get(owner)?.abort()
    if (!channel || channel === 'tools') {
      this.readers.get(owner)?.abort()
      this.readers.delete(owner)
    }
    const match = (job) => job.owner === owner && (!channel || job.channel === channel)
    this.queue = this.queue.filter((job) => {
      if (!match(job)) return true
      job.resolve({ text: '', cancelled: true })
      return false
    })
    if (this.active && match(this.active)) {
      this.active.cancelled = true
      this.active.resolve({ text: '', cancelled: true })
      if (this.active.started) this.child.kill('SIGUSR1')
    }
  }
  async files(owner, project, text) {
    this.cancel(owner, 'files')
    if (
      !this.prefs.enabled ||
      !this.prefs.files ||
      this.locked ||
      this.controller ||
      project.noFolder ||
      typeof text !== 'string' ||
      text.length > 400 ||
      unsafe(text)
    )
      return []
    const scan = new AbortController()
    this.scans.set(owner, scan)
    try {
      if (!this.checked || this.pause || Date.now() - this.checked > 10000) await this.check()
      if (scan.signal.aborted || this.pause) return []
      const result = await codeContext({ root: project.root, project }, text, scan.signal)
      if (scan.signal.aborted || !this.prefs.files) return []
      return result.rows
        .filter((row, i, rows) => rows.findIndex((r) => r.path === row.path) === i)
        .slice(0, 3)
        .map(({ path, line }) => ({ path, line }))
    } catch {
      return []
    } finally {
      if (this.scans.get(owner) === scan) this.scans.delete(owner)
    }
  }
  async ask(owner, project, task, input) {
    if (
      this.locked ||
      this.controller ||
      !this.prefs.enabled ||
      !this.prefs[task] ||
      !['offline', 'explain', 'debug', 'code'].includes(task)
    )
      throw Error('Local code help is unavailable.')
    const refs = input.refs || []
    if (
      !Array.isArray(refs) ||
      refs.length > 31 ||
      !refs.every((file) => typeof file === 'string') ||
      typeof input.text !== 'string' ||
      unsafe(input.text)
    )
      throw Error('Check the question and file selection.')
    this.cancel(owner, 'tools')
    const reader = new AbortController()
    this.readers.set(owner, reader)
    const question = input.text.replace(/\s+/g, ' ').slice(0, 400)
    const result = await codeContext({ root: project.root, project, refs }, question, reader.signal).catch(
      () => null
    )
    if (reader.signal.aborted) return { cancelled: true, text: '' }
    this.readers.delete(owner)
    if (
      result?.missing &&
      !input.context &&
      !input.history?.length &&
      !input.text.includes('\n') &&
      ['offline', 'explain'].includes(task) &&
      /^(?:what|where|why|how|explain|describe|summarize|review)\b/i.test(question)
    )
      return {
        text: 'The local search found no readable excerpt for that file. Check its project path or paste the relevant code here.',
        sources: [],
      }
    const rows = result?.rows.slice(0, 3) || []
    const source = rows
      .map((row) => row.path + ':' + row.start + '\n```\n' + row.lines.join('\n').slice(0, 3000) + '\n```')
      .join('\n\n')
    const answer = await this.run(owner, 'tools', task, { ...input, source })
    return { ...answer, sources: rows.map(({ path, start }) => ({ path, start })) }
  }
  get canLocate() {
    return this.prefs.enabled && this.prefs.locate && !this.locked && !this.controller
  }
  async locate(project, text, signal) {
    // Model output is a search term only. It never becomes a command, tool name or filesystem path.
    const cancel = () => this.cancel(signal)
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const draft = text.slice(0, 240).replace(/\s+/g, ' ')
      const query = await this.run(signal, 'tools', 'locate', { text })
      // Keep explicit paths and identifiers even if the model guesses a different name.
      if (!query.text && !/\w+\.\w+|[a-z][A-Z]|\w+_\w+/.test(draft)) return []
      if (signal.aborted || query.cancelled || !this.canLocate) return []
      const result = await codeContext(
        { root: project.root, project },
        (query.text + ' ' + draft).slice(0, 400),
        signal
      )
      return result.rows.slice(0, 8).map(({ path, line }) => ({ path, line }))
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  async compact(text, signal, requests = []) {
    const cancel = () => this.cancel(signal)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      let brief = ''
      // Carry the prior handoff forward rather than clipping off the start of a long chat.
      for (let start = 0; start < text.length;) {
        signal.throwIfAborted()
        const end = Math.min(start + 12000, text.length)
        const boundary = end < text.length ? text.lastIndexOf('\n', end) : end
        const next = boundary > start + 6000 ? boundary : end
        const context = [brief, text.slice(start, next)].filter(Boolean).join('\n\n')
        const result = await this.run(signal, 'tools', 'compact', { context })
        signal.throwIfAborted()
        if (!result.text) throw Error('Local compaction did not finish. Your history is unchanged.')
        brief = result.text
        start = next
      }
      return retainRequests(brief, requests)
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  run(owner, channel, task, input) {
    if (this.locked) throw Error('Unlock this Mac to run local AI.')
    if (this.controller) throw Error('Local AI is paused during setup and training.')
    if (
      !this.prefs.enabled ||
      !(task === 'organize' ? this.prefs.title || this.prefs.category : this.prefs[task])
    )
      throw Error('Enable this feature in Experimental first.')
    if (!['chat', 'tools', 'commit', 'organize', 'benchmark'].includes(channel))
      throw Error('Unknown channel.')
    const payload = request(task, input, this.prefs)
    if (payload.messages.some((m) => unsafe(m.content)))
      throw Error('Remove sensitive text before using local AI.')
    if (task === 'predict' && input.context?.includes('Assistant: ')) {
      const hint = followUp(input.context)
      if (hint !== undefined) {
        this.cancel(owner, channel)
        return Promise.resolve({ text: hint, task, local: true })
      }
    }
    if (task === 'complete') {
      const draft = input.text.trimEnd()
      const checks = /^(?:please )?run (?:the )?(?:tests?|lint|build|type ?checks?) and$/i.test(draft)
      if (checks || /[.!?]$|\b(?:don['’]?t|never|except|without|not|only)$/i.test(draft)) {
        this.cancel(owner, channel)
        const text = checks ? (draft === input.text ? ' ' : '') + 'show me the results' : ''
        return Promise.resolve({ text, task, local: true })
      }
    }
    return this.enqueue(owner, channel, task, input, payload)
  }
  get canBatch() {
    return this.installed && this.prefs.enabled && !this.controller
  }
  async warm() {
    // Never displace a resident reranker, occupy a second slot or replace a
    // suggestion. The worker receives no chat, draft, attachment or tool.
    if (!this.canBatch || !this.prefs.complete || this.locked || this.child || this.active) return false
    const result = await this.enqueue(this, 'warm', 'warm', {}, { warm: true }).catch(() => null)
    return result?.warmed === true
  }
  async rank(owner, query, rows) {
    if (!this.reranker || !this.canBatch || this.active || unsafe(query)) return
    const documents = rows.map((row) =>
      (row.path + '\n' + row.lines[row.line - row.start].trim().slice(0, 180)).replaceAll('<|', '< |')
    )
    if (documents.some((doc) => unsafe(doc))) return
    const result = await this.enqueue(owner, 'tools', 'rank', {}, { query, documents })
    if (result.scores?.length !== rows.length || !result.scores.every(Number.isFinite)) return
    return rows
      .map((row, i) => ({ row, score: result.scores[i] }))
      .sort((a, b) => b.score - a.score)
      .map((item) => item.row)
  }
  async batch(owner, text, rows, split) {
    if (!split || rows.length < 2) return rows
    const requested = requestedGroups(text, rows)
    if (requested) return requested
    if (!this.canBatch || this.active) return rows
    const files = rows.map((row, i) => i + 1 + '. ' + row.path).join('\n')
    const messages = [
      {
        role: 'system',
        content:
          'Plan a single patch for all files unless the user explicitly requests multiple patches. Return only comma-separated file IDs, e.g. 1,2,3. Separate patches with |. Include every ID exactly once.',
      },
      {
        role: 'user',
        content: (text + '\nFiles:\n' + files + '\nReturn file IDs only.').replaceAll('<|', '< |'),
      },
    ]
    const result = await this.enqueue(owner, 'tools', 'batch', {}, { messages, limit: 20, single: true })
    const ids = result.text.trim()
    if (result.truncated || !/^[1-6](?: *[,|] *[1-6])*$/.test(ids)) return rows
    const groups = ids.split('|').map((group) => group.split(',').map(Number))
    // Only accept a complete partition of the approved candidates. Model
    // output never supplies a filename, source text, or a tool invocation.
    if (groups.length === 1) return rows
    if (
      groups.flat().length !== rows.length ||
      !rows.every((_, i) => groups.some((g) => g.includes(i + 1)))
    )
      return rows
    return rows.map((row, i) => ({ ...row, batch: groups.findIndex((g) => g.includes(i + 1)) + 1 }))
  }
  enqueue(owner, channel, task, input, payload) {
    this.cancel(owner, channel)
    return new Promise((resolve, reject) => {
      this.queue.push({ owner, channel, task, input, payload, resolve, reject, time: performance.now() })
      this.next()
    })
  }
  async next() {
    if (this.active || !this.queue.length) return
    const job = (this.active = this.queue.shift())
    if (!this.checked || this.pause || Date.now() - this.checked > 10000) await this.check()
    if (this.active !== job) return
    // An optional suggestion must not swap out the ranker or start a second
    // model while the system is reclaiming memory. Explicit requests still run.
    const warming = job.task === 'warm'
    const hint = warming || job.task === 'predict' || job.task === 'complete'
    if (
      job.cancelled ||
      (warming && (!this.prefs.complete || this.queue.length)) ||
      (hint && ((this.constrained && !this.child) || (this.last?.task === 'rank' && this.child)))
    ) {
      if (!job.cancelled) job.resolve({ text: '', cancelled: true })
      this.active = null
      return this.next()
    }
    this.used = Date.now()
    job.cold = !this.child
    if (!this.child) {
      this.last = undefined
      const child = (this.child = worker(this.root, 'predict.py', this.adapter))
      const fail = () => {
        if (this.child === child) this.stop('Could not run the local model. Check the MLX installation.')
      }
      child.on('error', fail)
      child.stdin.on('error', fail)
      child.on('close', fail)
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (this.child !== child || !this.active) return
        let data
        try {
          data = JSON.parse(line)
        } catch {
          return fail()
        }
        const current = this.active
        if (data.started) {
          current.started = true
          if (current.cancelled) child.kill('SIGUSR1')
          return
        }
        clearTimeout(this.timeout)
        this.used = Date.now()
        this.active = null
        if (data.error) current.reject(Error('Local generation failed. Try a shorter input.'))
        else if (current.task === 'warm') current.resolve(data)
        else if (!current.cancelled) {
          const { text, scores, ...stats } = data
          const result = {
            ...stats,
            task: current.task,
            cold: current.cold,
            ms: Math.round(performance.now() - current.time),
          }
          this.last = result
          if (current.task === 'predict') this.prediction = result
          if (scores || current.task === 'batch') current.resolve({ ...result, scores, text })
          else {
            const output = clean(current.task, data, current.input)
            current.resolve({ ...result, text: unsafe(output) ? '' : output })
          }
        }
        this.next()
      })
      this.monitor = setInterval(() => this.check(), 10000).unref()
    }
    this.timeout = setTimeout(
      () => this.stop('The local model timed out.'),
      job.payload.side || job.payload.compact ? 180000 : 60000
    ).unref()
    const personal = job.task === 'predict' && this.prefs.personal
    this.child.stdin.write(JSON.stringify({ ...job.payload, personal }) + '\n')
  }
}
module.exports = { Predict, memoryPressure }
