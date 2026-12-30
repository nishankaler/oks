const locked = 'Saved model locked. Unlock it in Studio to use it.'

// No fallback to an interactive read. The native helper wraps synchronous
// Electron calls only and is absent from non-macOS development builds.
function withoutPrompt(operation) {
  if (process.platform !== 'darwin' || !process.versions.electron) return operation()
  return require('../build/keychain.node').withoutPrompt(operation)
}

// A keychain that would ask for a password counts as unavailable. Agents then keeps
// its secrets in its own encrypted key file and never interrupts with a system prompt.
function quietStorage(storage, quiet = withoutPrompt) {
  return {
    isEncryptionAvailable: () => {
      try {
        return quiet(() => storage.isEncryptionAvailable())
      } catch {
        return false
      }
    },
    encryptString: (text) => quiet(() => storage.encryptString(text)),
    decryptString: (data) => quiet(() => storage.decryptString(data)),
    getSelectedStorageBackend: () => storage.getSelectedStorageBackend?.(),
  }
}

// Main process only. Each entry is tied to the original row and ciphertext.
// Neither the cache nor failure state is part of the serialized model record.
class Credentials {
  #entries = new Map()
  #revision = 0
  constructor(quiet = withoutPrompt) {
    this.quiet = quiet
  }
  clear(retained = []) {
    this.#revision++
    for (const [row, entry] of this.#entries) {
      if (row.sessionOnly && !row.hidden && retained.includes(row)) continue
      entry.data?.fill(0)
      this.#entries.delete(row)
    }
  }
  rememberPurchase(row, value) {
    if (row.sessionOnly && !row.hidden && row.secret === null) this.#save(row, value)
  }
  #save(row, value) {
    this.#entries.get(row)?.data?.fill(0)
    this.#entries.set(row, { secret: row.secret, data: value ? Buffer.from(value, 'utf8') : null })
  }
  ready(row) {
    const entry = this.#entries.get(row)
    return !!entry?.data && entry.secret === row.secret
  }
  read(row, storage) {
    const entry = this.#entries.get(row)
    if (entry && entry.secret === row.secret) {
      if (!entry.data) throw Error(locked)
      return entry.data.toString('utf8')
    }
    if (row.sessionOnly || !row.secret) throw Error('Sync models to refresh access to this model.')
    let value
    try {
      const ciphertext = Buffer.from(row.secret, 'base64')
      value = this.quiet(() => storage.decryptString(ciphertext))
    } catch {
      // Cancellation, locked Keychain and unavailable native support all
      // leave the request unsent. Only the explicit Unlock action can retry.
    }
    this.#save(row, value)
    if (!value) throw Error(locked)
    return value
  }
  async unlock(row, storage) {
    const found = this.#entries.get(row)
    if (found?.data && found.secret === row.secret) return
    if (row.sessionOnly || !row.secret) throw Error('Sync models to refresh access to this model.')
    const revision = this.#revision
    const secret = row.secret
    const ciphertext = Buffer.from(secret, 'base64')
    let value
    try {
      value = storage.decryptStringAsync
        ? (await storage.decryptStringAsync(ciphertext)).result
        : storage.decryptString(ciphertext)
    } catch {
      throw Error('Model still locked. Your saved key and draft are unchanged.')
    }
    if (!value || revision !== this.#revision || secret !== row.secret)
      throw Error('Model changed. Select it again.')
    this.#save(row, value)
  }
}
module.exports = { Credentials, withoutPrompt, quietStorage, locked }
