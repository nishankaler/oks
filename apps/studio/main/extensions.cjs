const path = require('node:path')
const fs = require('node:fs')
const { Worker } = require('node:worker_threads')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
class Scripts {
  constructor(home) {
    this.file = path.join(home, 'extensions.json')
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
    this.jobs = new Map()
    this.pool = new Map()
  }
  list() {
    return this.rows.map(({ id, name, version, description, enabled, error, available, commands }) => ({
      id,
      name,
      version,
      description,
      enabled,
      error,
      available,
      active: this.pool.has(id),
      commands: Object.keys(commands),
    }))
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    return this.list()
  }
  async execute(source, input, signal, owner = '', validate = false, label = 'Script') {
    if (typeof source !== 'string' || !source.trim() || source.length > 64000)
      throw Error('Use a JavaScript function body under 64 KB.')
    const data = JSON.stringify(input ?? null)
    if (data.length > 512000) throw Error('Limit script input to 512 KB.')
    signal?.throwIfAborted()
    const id = randomUUID()
    const entry = this.pool.get(owner) || {
      worker: new Worker(
        path
          .join(
            __dirname,
            fs.existsSync(path.join(__dirname, '../build/worker.cjs'))
              ? '../build/worker.cjs'
              : 'worker.cjs'
          )
          .replace('/app.asar/', '/app.asar.unpacked/')
      ),
    }
    clearTimeout(entry.timer)
    this.pool.delete(owner)
    const { worker } = entry
    return new Promise((resolve, reject) => {
      const cancel = () => end({ error: 'Script stopped.' })
      const error = (e) => end({ error: e.message })
      const timer = setTimeout(cancel, 5000)
      const end = ({ error: failure, value }) => {
        if (!this.jobs.delete(id)) return
        clearTimeout(timer)
        worker.off('error', error).off('message', end).off('exit', cancel)
        signal?.removeEventListener('abort', cancel)
        if (
          !failure &&
          owner &&
          !this.pool.has(owner) &&
          this.rows.some((r) => r.enabled && r.id === owner)
        ) {
          entry.timer = setTimeout(() => this.sleep(owner), 45000)
          entry.timer.unref()
          worker.unref()
          this.pool.set(owner, entry)
        } else worker.terminate()
        if (failure) reject(Error(failure))
        else resolve(value)
      }
      this.jobs.set(id, { id, label, owner, cancel })
      signal?.addEventListener('abort', cancel, { once: true })
      worker.once('error', error)
      worker.once('message', end)
      worker.once('exit', cancel)
      worker.ref()
      worker.postMessage({ input: data, source, validate })
    })
  }
  sleep(id) {
    const entry = this.pool.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pool.delete(id)
    entry.worker.terminate()
  }
  close() {
    for (const job of this.jobs.values()) job.cancel()
    for (const id of this.pool.keys()) this.sleep(id)
  }
  async read(file) {
    if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 256000)
      throw Error('Choose an extension JSON file under 256 KB.')
    const { name, description, version, commands } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
      typeof name !== 'string' ||
      typeof commands !== 'object' ||
      typeof version !== 'string' ||
      !version.trim() ||
      !/^[a-zA-Z][\w -]{0,47}$/.test(name) ||
      typeof version !== 'string' ||
      version.length > 32 ||
      !commands ||
      !Object.keys(commands).length ||
      Object.keys(commands).length > 24
    )
      throw Error('Expected an extension name, version and commands.')
    for (const [key, source] of Object.entries(commands)) {
      if (!/^[a-z][\w-]{0,39}$/.test(key)) throw Error('Invalid extension command.')
      await this.execute(source, null, null, '', true)
    }
    return { name, description: String(description || '').slice(0, 180), version, commands }
  }
  async change(action, id, ask, file) {
    const row = this.rows.find((r) => r.id === id)
    if (action !== 'add' && !row) throw Error('Choose a saved extension.')
    if (action === 'remove' || action === 'toggle') {
      this.sleep(id)
      for (const job of this.jobs.values()) if (job.owner === id) job.cancel()
      if (action === 'remove') this.rows = this.rows.filter((r) => r !== row)
      else row.enabled = !row.enabled
    } else if (['add', 'update', 'check'].includes(action)) {
      try {
        const source = row?.file || file
        const data = await this.read(source)
        if (row && data.name !== row.name) throw Error('The extension name changed.')
        if (!row && this.rows.some((r) => r.name === data.name))
          throw Error('Already installed. Choose Check or Update.')
        if (row) {
          delete row.error
          row.available =
            data.version !== row.version || JSON.stringify(data.commands) !== JSON.stringify(row.commands)
              ? data.version
              : null
        }
        if (
          action !== 'check' &&
          (await ask(
            (row ? 'Update ' : 'Install ') + data.name + '?',
            source +
              '\nVersion ' +
              data.version +
              ' · ' +
              Object.keys(data.commands).join(', ') +
              '\nRuns in an isolated JavaScript worker. Review generated output before using it.',
            row ? 'Update' : 'Install'
          ))
        ) {
          if (row) {
            this.sleep(id)
            Object.assign(row, data, { available: null })
          } else this.rows.push({ ...data, id: randomUUID(), file: source, enabled: true })
        }
      } catch (e) {
        if (row) {
          row.error = e.message
          this.save()
        }
        throw e
      }
    } else throw Error('Unknown extension operation.')
    return this.save()
  }
  async invoke(id, name, input, signal) {
    const row = this.rows.find((r) => r.enabled && r.id === id)
    if (!row || !Object.hasOwn(row.commands, name)) throw Error('Choose an enabled command.')
    try {
      const value = await this.execute(
        row.commands[name],
        input,
        signal,
        id,
        false,
        row.name + ' · ' + name
      )
      delete row.error
      return redact(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
    } catch (e) {
      row.error = e.message
      this.save()
      throw e
    }
  }
}
module.exports = { Scripts }
