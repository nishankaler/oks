const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { createInterface } = require('node:readline')
const { promisify } = require('node:util')
const { request, clean, tasks } = require('./predict-prompts.cjs')
const { worker, train, hasAdapter } = require('./predict-worker.cjs')
const { unsafe } = require('./shared/text-safety.cjs')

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
const read = promisify(execFile)

class Predict {
  constructor(root, data, changed = () => {}) {
    this.root = root
    this.changed = changed
    this.file = path.join(data, 'local-predict.json')
    this.supported = process.platform === 'darwin' && process.arch === 'arm64'
    this.installed =
      this.supported &&
      fs.existsSync(path.join(root, 'runtime/bin/python3')) &&
      fs.statSync(path.join(root, 'model/model.safetensors'), { throwIfNoEntry: false })?.size === 625229487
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
    } else if (action !== 'install' || this.installed || !this.supported) {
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
      const { install } = require('./predict-install.cjs')
      await install(this.root, signal, (phase) => progress({ phase }))
      this.installed = true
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
    if (!prefs.enabled || !prefs.predict) this.controller?.abort()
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
      this.prefs.pressure
        ? read('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 })
            .then((r) => Number(r.stdout))
            .catch(() => 0)
        : 0,
    ])
    const idle = Date.now() - this.used
    this.pause = power ? 'Low Power Mode is on.' : level >= 4 ? 'Memory pressure is critical.' : ''
    if (
      this.pause ||
      (!this.active && ((this.prefs.idle && idle >= 300000) || (level >= 2 && idle >= 30000)))
    )
      this.stop(this.pause)
    this.checked = Date.now()
  }
  stop(reason = '') {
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
  run(owner, channel, task, input) {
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
    this.cancel(owner, channel)
    return new Promise((resolve, reject) => {
      this.queue.push({ owner, channel, task, input, payload, resolve, reject, time: performance.now() })
      this.next()
    })
  }
  async next() {
    if (this.active || !this.queue.length) return
    const job = (this.active = this.queue.shift())
    this.used = Date.now()
    if (!this.checked || this.pause || this.used - this.checked > 10000) await this.check()
    if (this.active !== job) return
    if (job.cancelled) {
      this.active = null
      return this.next()
    }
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
        else if (!current.cancelled) {
          const { text, ...stats } = data
          const result = {
            ...stats,
            task: current.task,
            cold: current.cold,
            ms: Math.round(performance.now() - current.time),
          }
          this.last = result
          if (current.task === 'predict') this.prediction = result
          const output = clean(current.task, data, current.input)
          current.resolve({ ...result, text: unsafe(output) ? '' : output })
        }
        this.next()
      })
      this.monitor = setInterval(() => this.check(), 10000).unref()
    }
    this.timeout = setTimeout(
      () => this.stop('The local model timed out.'),
      job.payload.side ? 180000 : 60000
    ).unref()
    const personal = job.task === 'predict' && this.prefs.personal
    this.child.stdin.write(JSON.stringify({ ...job.payload, personal }) + '\n')
  }
}
module.exports = { Predict }
