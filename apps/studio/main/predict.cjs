const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { createInterface } = require('node:readline')
const { promisify } = require('node:util')
const { request, clean, tasks } = require('./predict-prompts.cjs')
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
  constructor(root, data) {
    this.python = path.join(root, 'runtime/bin/python3')
    this.model = path.join(root, 'model')
    this.adapter = path.join(root, 'personal-01', 'adapter')
    this.personalAvailable = ['adapter_config.json', 'adapters.safetensors'].every((file) =>
      fs.existsSync(path.join(this.adapter, file))
    )
    this.file = path.join(data, 'local-predict.json')
    this.installed =
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      fs.existsSync(this.python) &&
      fs.statSync(path.join(this.model, 'model.safetensors'), { throwIfNoEntry: false })?.size === 625229487
    this.prefs = { ...defaults }
    this.queue = []
    if (this.installed && fs.existsSync(this.file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        for (const key of Object.keys(defaults))
          if (typeof saved[key] === 'boolean') this.prefs[key] = saved[key]
      } catch {
        /* Invalid settings leave the model off. */
      }
    }
    if (!this.personalAvailable) this.prefs.personal = false
  }
  status() {
    return {
      installed: this.installed,
      personalAvailable: this.personalAvailable,
      prefs: this.prefs,
      loaded: !!this.child,
      busy: !!this.active,
      last: this.last,
      prediction: this.prediction,
      pause: this.pause,
    }
  }
  save(key, value) {
    if (!Object.hasOwn(defaults, key) || typeof value !== 'boolean' || !this.installed)
      throw Error('Local option unavailable.')
    if (key === 'personal' && value && !this.personalAvailable) throw Error('Personal adapter unavailable.')
    const prefs = { ...this.prefs, [key]: value }
    fs.writeFileSync(this.file, JSON.stringify(prefs), { mode: 0o600 })
    this.prefs = prefs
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
      const source = fs.readFileSync(path.join(__dirname, 'predict.py'), 'utf8')
      const child = (this.child = spawn(this.python, ['-I', '-u', '-c', source, this.model, this.adapter], {
        env: {
          HOME: process.env.HOME,
          PATH: '/usr/bin:/bin',
          HF_HUB_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          TOKENIZERS_PARALLELISM: 'false',
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      }))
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
    this.timeout = setTimeout(() => this.stop('The local model timed out.'), 60000).unref()
    const personal = job.task === 'predict' && this.prefs.personal
    this.child.stdin.write(JSON.stringify({ ...job.payload, personal }) + '\n')
  }
}
module.exports = { Predict }
