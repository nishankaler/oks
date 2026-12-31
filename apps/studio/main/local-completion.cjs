const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { setTimeout: delay } = require('node:timers/promises')

// Qwen2.5-Coder 0.5B Base Q4_K_M. Only the GGUF data layer is needed.
const digest = '313e7db3844715991d614cf970c15e3635d05331fdac307466b890fdbb3f4fe6'
const size = 531068128
const root = path.resolve(__dirname, '..')
const binary =
  path.basename(root) === 'app.asar'
    ? path.join(path.dirname(root), 'local-completion', 'llama-server')
    : path.join(root, 'out', 'llama-b10000-' + process.arch, 'llama-server')

async function download(file, signal) {
  const tmp = file + '.part'
  const hash = createHash('sha256')
  try {
    const response = await fetch(
      'https://registry.ollama.ai/v2/library/qwen2.5-coder/blobs/sha256:' + digest,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(900000)]),
      }
    )
    if (!response.ok) throw Error('Cannot download the completion model. Check your connection.')
    let bytes = 0
    await pipeline(
      response.body,
      async function* (source) {
        for await (const chunk of source) {
          bytes += chunk.length
          if (bytes > size) throw Error('Unexpected model size.')
          hash.update(chunk)
          yield chunk
        }
      },
      fs.createWriteStream(tmp, { mode: 0o600 }),
      { signal }
    )
    if (bytes !== size || hash.digest('hex') !== digest) throw Error('Incomplete model download. Retry.')
    await fs.promises.rename(tmp, file)
  } finally {
    await fs.promises.rm(tmp, { force: true })
  }
}

function request(socketPath, prompt, signal, choices) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        signal,
        method: 'POST',
        path: '/completion',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode === 503) return resolve(null)
          if (res.statusCode !== 200) return reject(Error('Local completion failed.'))
          resolve(body)
        })
      }
    )
    req.on('error', reject)
    req.end(
      JSON.stringify({
        prompt,
        temperature: 0,
        n_predict: choices ? 6 : 24,
        ...(choices && { grammar: 'root ::= ' + choices.map((name) => JSON.stringify(name)).join(' | ') }),
        stop: ['\n', '<|'],
        cache_prompt: true,
      })
    )
  })
}

class LocalCompletion {
  constructor(dir) {
    this.file = path.join(dir, 'qwen-coder-' + digest.slice(0, 12) + '.gguf')
    this.requests = new Map()
  }
  status() {
    if (!fs.existsSync(binary)) return 'unavailable'
    if (this.install) return 'downloading'
    return fs.statSync(this.file, { throwIfNoEntry: false })?.size === size ? 'ready' : 'missing'
  }
  async download() {
    if (this.status() !== 'missing') return this.status()
    this.install = new AbortController()
    try {
      await download(this.file, this.install.signal)
    } catch (error) {
      if (!this.install.signal.aborted) throw error
    } finally {
      this.install = null
    }
    return this.status()
  }
  cancel(owner) {
    this.requests.get(owner)?.abort()
    this.requests.delete(owner)
    if (owner === this.ranking) this.ranking = undefined
  }
  stop() {
    clearTimeout(this.timer)
    for (const owner of this.requests.keys()) this.cancel(owner)
    this.worker?.child.kill()
    this.worker = null
  }
  start(background = false) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.stop(), background ? 60000 : 120000).unref()
    if (this.worker) return this.worker
    // Keep the socket short enough for macOS and private to this user.
    const dir = fs.mkdtempSync('/tmp/studio-code-')
    const socket = path.join(dir, 'model.sock')
    const child = spawn(
      binary,
      [
        '-m',
        this.file,
        '--host',
        socket,
        '--offline',
        '--no-ui',
        '--no-warmup',
        '-c',
        '2048',
        '-np',
        '1',
        '-t',
        '3',
        ...(process.arch === 'x64' ? ['-ngl', '0'] : []),
      ],
      { env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' }, stdio: 'ignore' }
    )
    const worker = (this.worker = { child, socket })
    child.on('error', () => {
      worker.failed = true
    })
    child.once('close', () => {
      worker.failed = true
      if (this.worker === worker) this.worker = null
      fs.rmSync(dir, { recursive: true, force: true })
    })
    return worker
  }
  async complete(owner, before, after, choices) {
    this.cancel(owner)
    if (
      this.status() !== 'ready' ||
      typeof before !== 'string' ||
      typeof after !== 'string' ||
      before.length > 1000 ||
      after.length > 400 ||
      !before.trim()
    )
      return ''
    // Editor completions take priority over background ranking on the single local slot.
    if (choices && this.requests.size) return ''
    if (this.ranking) this.cancel(this.ranking)
    if (choices) this.ranking = owner
    const worker = this.start(!!choices)
    const controller = new AbortController()
    this.requests.set(owner, controller)
    // Loading weights can take seconds. The initial file selection is already
    // available to Send. Limit ranking to 300 ms once the server can respond.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    const prompt = choices
      ? before
      : '<|fim_prefix|>' + before + '<|fim_suffix|>' + after + '<|fim_middle|>'
    try {
      for (;;) {
        if (worker.failed) throw Error('The local completion engine could not start.')
        if (fs.existsSync(worker.socket)) {
          const active = choices ? AbortSignal.any([signal, AbortSignal.timeout(300)]) : signal
          const result = await request(worker.socket, prompt, active, choices)
          if (result) {
            const text = JSON.parse(result).content
            return typeof text === 'string' && text.trim() ? text.split(/[\r\n]/)[0].trimEnd() : ''
          }
        }
        await delay(80, undefined, { signal })
      }
    } catch (error) {
      if (controller.signal.aborted) return ''
      throw error
    } finally {
      if (this.requests.get(owner) === controller) {
        this.requests.delete(owner)
        if (this.ranking === owner) this.ranking = undefined
      }
    }
  }
}
module.exports = { LocalCompletion }
