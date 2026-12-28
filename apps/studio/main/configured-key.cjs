const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const keyPattern = /^(openkey_p1|ok_live_p1)\.[A-Za-z0-9_-]{64,789}$/

function macLoginKey() {
  return execFileSync('/bin/launchctl', ['getenv', 'OPENKEY_API_KEY'], {
    encoding: 'utf8',
    env: {},
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 4096,
    timeout: 1500,
  })
}

// Remove the variable from the app's process environment before spawning any
// children. Only use the Mac login environment for the normal installed app.
function takeConfiguredKey(env, loginKey) {
  const inherited = env.OPENKEY_API_KEY?.trim() || ''
  delete env.OPENKEY_API_KEY
  if (keyPattern.test(inherited)) return inherited
  if (!loginKey) return ''
  try {
    const key = loginKey().trim()
    if (!keyPattern.test(key)) return ''
    // Some shell setups concatenate the same value when sourcing their profile.
    // Never split an arbitrary string or mix different credentials.
    if (
      inherited &&
      (inherited.length > 32768 ||
        inherited.length % key.length !== 0 ||
        inherited !== key.repeat(inherited.length / key.length))
    )
      return ''
    return key
  } catch {
    return ''
  }
}

// The configured key is an independent credential for OpenKey only. The model
// label selects a candidate, the gateway authorizes the exact model, and a
// profile-local fingerprint prevents later substitutions with the same suffix.
class ConfiguredKey {
  #value
  #binding
  constructor(dir, key) {
    this.file = path.join(dir, 'configured-model.json')
    this.#value = keyPattern.test(key || '') ? Buffer.from(key) : null
    if (this.#value && fs.existsSync(this.file)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        if (!data?.id || !data?.model || data.fingerprint !== this.fingerprint()) this.clear()
        else this.#binding = data
      } catch {
        this.clear()
      }
    }
  }
  fingerprint() {
    return createHash('sha256').update(this.#value).digest('hex')
  }
  matches(row, rows) {
    if (!this.#value || !row || row.hidden || !rows.includes(row)) return false
    const suffix = this.#value.subarray(-4).toString()
    const candidate = (r) =>
      !r.hidden && (r.label === 'Key •••• ' + suffix || r.label === 'OpenKey •••• ' + suffix)
    if (!candidate(row)) return false
    if (this.#binding) return row.id === this.#binding.id && row.model === this.#binding.model
    return rows.filter(candidate).length === 1
  }
  read(row, rows) {
    return this.matches(row, rows) ? this.#value.toString() : null
  }
  needsVerification(id, rows) {
    if (!this.#value || this.#binding) return false
    return this.matches(rows.find((row) => row.id === id), rows)
  }
  remember(row, rows) {
    if (this.#binding || !this.matches(row, rows)) return
    const binding = { id: row.id, model: row.model, fingerprint: this.fingerprint() }
    const data = JSON.stringify(binding)
    try {
      fs.writeFileSync(this.file, data, { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if (e.code !== 'EEXIST' || fs.readFileSync(this.file, 'utf8') !== data)
        throw Error('Configured key changed. Check the selected OpenKey model.')
    }
    this.#binding = binding
  }
  clear() {
    this.#value?.fill(0)
    this.#value = null
  }
  forget() {
    this.clear()
    fs.rmSync(this.file, { force: true })
  }
}
module.exports = { ConfiguredKey, keyPattern, takeConfiguredKey, macLoginKey }
