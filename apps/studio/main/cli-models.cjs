// A terminal model is a separate, explicitly selectable source. Match its
// published OpenKey CLI profile and Keychain slot, never just a model name.
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { keyPattern } = require('./configured-key.cjs')
const { keychain } = require('./mac-login.cjs')

// Match the exact slot used by OpenKey CLI. Every Studio pass has the
// same leading characters, so current clients derive the slot from the
// full pass. Older manual imports used the literal marker instead.
function matchesSlot(key, prefix) {
  if (!keyPattern.test(key)) return false
  if (!key.startsWith('openkey_p1._studio1_')) return key.startsWith(prefix)
  if (prefix === 'openkey_p1._studio1') return true
  return prefix === 'openkey_p1.' + createHash('sha256').update(key).digest('base64url').slice(0, 8)
}

class CliModels {
  constructor(file, readItem = keychain) {
    this.file = file
    this.readItem = readItem
  }
  entries() {
    try {
      const stat = fs.lstatSync(this.file)
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.size > 262144 || stat.mode & 0o022)
        return []
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(rows)) return []
      const entries = new Map()
      for (const row of rows) {
        if (
          row?.saved !== true ||
          row.sharedBy !== undefined ||
          row.sharedId !== undefined ||
          typeof row.model !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/.test(row.model) ||
          keyPattern.test(row.model) ||
          typeof row.prefix !== 'string' ||
          !/^(?:openkey_p1|ok_live_p1)\.[\w-]{8}$/.test(row.prefix)
        )
          continue
        const id =
          'cli-' +
          createHash('sha256')
            .update(row.prefix + ':' + row.model)
            .digest('hex')
        entries.set(id, { id, model: row.model, prefix: row.prefix })
      }
      return [...entries.values()]
    } catch {
      return []
    }
  }
  list() {
    const rows = this.entries()
    const counts = new Map()
    for (const row of rows) counts.set(row.model, (counts.get(row.model) || 0) + 1)
    return rows.map(({ id, model }, index) => ({
      id,
      model,
      cli: true,
      label: 'OpenKey CLI' + (counts.get(model) > 1 ? ' ' + (index + 1) : ''),
    }))
  }
  // Only the explicit connection test lists models. Chat goes straight to
  // the normal OpenKey completion endpoint with the selected CLI identity.
  async check(id) {
    const { key, model } = this.read(id)
    const models = await require('./openkey.cjs').request(key, null)
    if (!models.includes(model)) throw Error('This terminal model is no longer available.')
    return true
  }
  clear() {
    this.last?.bytes.fill(0)
    this.last = undefined
    clearTimeout(this.timer)
  }
  read(id) {
    const entry = this.entries().find((r) => r.id === id)
    if (entry && this.last?.id === id && this.last.until > Date.now())
      return { key: this.last.bytes.toString(), model: entry.model }
    this.clear()
    if (!entry) throw Error('This terminal model is no longer connected. Choose another model.')
    const service = 'site.openkey.cli.' + Buffer.from(entry.prefix).toString('hex')
    let bytes
    try {
      bytes = this.readItem(['find-generic-password', '-a', 'OpenKey', '-s', service, '-w'])
      const key = bytes?.toString()
      // Preflight and generation read the same selection. Reuse only for
      // this burst, and always recheck that the CLI profile is still present.
      if (matchesSlot(key, entry.prefix)) {
        this.last = { id, bytes: Buffer.from(bytes), until: Date.now() + 2000 }
        this.timer = setTimeout(() => this.clear(), 2000)
        this.timer.unref()
        return { key, model: entry.model }
      }
    } catch {
      // Keep system command output and credentials out of renderer errors.
    } finally {
      bytes?.fill(0)
    }
    throw Error('OpenKey CLI needs to reconnect this model. Run openkey login or choose another model.')
  }
}
module.exports = { CliModels }
