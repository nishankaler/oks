const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { existsSync } = require('node:fs')

const binary = path.join(__dirname, '../build/StudioWriting').replace(/\.asar[/]/, '.asar.unpacked/')
const maxLine = 16 * 1024

class WritingWorker {
  constructor(options = {}) {
    this.platform = options.platform ?? process.platform
    this.spawn = options.spawn ?? spawn
    this.existsSync = options.existsSync ?? existsSync
    this.timeout = options.timeout ?? 6000
  }
  available() {
    return this.platform === 'darwin' && this.existsSync(binary)
  }
  async request(kind, text, signal) {
    if (signal?.aborted) return
    if (!['warm', 'proofread', 'summary'].includes(kind)) return
    if (kind !== 'warm' && (typeof text !== 'string' || Buffer.byteLength(text) > 2048)) return
    if (!this.worker) {
      try {
        if (!this.available()) return
        this.start()
      } catch {
        return
      }
    }
    const worker = this.worker
    // The native model handles one job at a time. Only a startup warmup can
    // defer a writing request, and its deadline includes that wait.
    if (worker.child.stdin.writableNeedDrain || worker.waiting) return
    if (worker.active && (worker.active.kind !== 'warm' || kind === 'warm')) return
    const id = randomUUID()
    return new Promise((resolve) => {
      const job = {
        id,
        kind,
        send() {
          worker.active = job
          worker.write(kind === 'warm' ? { id, kind } : { id, kind, text })
        },
        finish(reply) {
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          if (worker.waiting === job) {
            worker.waiting = undefined
            return resolve()
          }
          worker.active = undefined
          if (kind === 'warm') {
            const waiting = worker.waiting
            if (reply?.ok !== true) {
              waiting?.finish()
              return resolve()
            }
            worker.waiting = undefined
            waiting?.send()
            return resolve(true)
          }
          if (reply?.ok !== true || typeof reply.text !== 'string' || reply.text.length > 1200)
            return resolve()
          resolve(reply.text)
        },
      }
      const cancel = () => {
        const active = worker.active === job
        job.finish()
        if (active) worker.write({ id, kind: 'cancel' })
      }
      const timer = setTimeout(() => {
        cancel()
        if (!worker.active && this.worker === worker) this.close()
      }, this.timeout).unref()
      signal?.addEventListener('abort', cancel, { once: true })
      if (worker.active) worker.waiting = job
      else job.send()
    })
  }
  start() {
    const child = this.spawn(binary, [], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
    // The previous child can still emit output or errors during its EOF grace period.
    const worker = { child }
    const stop = () => {
      if (this.worker === worker) this.close()
    }
    const exited = () => {
      worker.exited = true
      clearTimeout(worker.kill)
      stop()
    }
    child.once('exit', exited)
    child.once('close', exited)
    child.on('error', stop)
    child.stdin.on('error', stop)
    child.stdin.once('close', stop)
    child.stdout.on('error', stop)
    child.stdout.once('end', stop)
    child.stdout.once('close', stop)
    worker.write = (message) => {
      try {
        child.stdin.write(JSON.stringify(message) + '\n', (error) => {
          if (error) stop()
        })
      } catch {
        stop()
      }
    }
    // Bound even an unterminated line. Decode UTF-8 only after all its bytes arrive.
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const bytes = Buffer.alloc(maxLine)
    let size = 0
    child.stdout.on('data', (chunk) => {
      if (this.worker !== worker) return
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start)
        const end = newline < 0 ? chunk.length : newline
        if (size + end - start > maxLine) return stop()
        size += chunk.copy(bytes, size, start, end)
        if (newline < 0) return
        let reply
        try {
          reply = JSON.parse(decoder.decode(bytes.subarray(0, size)))
        } catch {
          return stop()
        }
        bytes.fill(0, 0, size)
        size = 0
        start = newline + 1
        if (typeof reply?.id !== 'string') return stop()
        if (worker.active?.id === reply.id) worker.active.finish(reply)
      }
    })
    this.worker = worker
  }
  close() {
    const worker = this.worker
    if (!worker) return
    this.worker = undefined
    worker.active?.finish()
    if (worker.exited) return
    worker.kill = setTimeout(() => worker.child.kill('SIGKILL'), 500).unref()
    worker.child.stdin.end()
  }
}

module.exports = { WritingWorker }
