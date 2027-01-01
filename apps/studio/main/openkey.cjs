const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const { gzip } = require('node:zlib')

const { streamText, redact, summaryText } = require('./stream.cjs')
const { declaredSpecs } = require('./shared/model-specs.cjs')
const base = 'https://openkey.site/v1'
// Use a dedicated in-memory Chromium session for the OpenKey API. Its pool
// can reuse a connection prepared while composing, including across chats.
// Other providers, the embedded browser and wallet flows stay separate.
let transport
let lastConnect = -Infinity
let lastHint = -Infinity
function useTransport(network) {
  transport = network
  lastConnect = lastHint = -Infinity
  // Chromium's credential-free pool doesn't reuse session.preconnect sockets.
  // Use an isolated, memory-only session with cookies disabled in both directions.
  network.webRequest.onBeforeSendHeaders(({ requestHeaders }, done) => {
    for (const name of Object.keys(requestHeaders))
      if (name.toLowerCase() === 'cookie') delete requestHeaders[name]
    done({ requestHeaders })
  })
  network.webRequest.onHeadersReceived(({ responseHeaders }, done) => {
    for (const name of Object.keys(responseHeaders))
      if (name.toLowerCase() === 'set-cookie') delete responseHeaders[name]
    done({ responseHeaders })
  })
}
function preconnect(composing = false) {
  if (!transport) return
  const now = performance.now()
  // Focus only opens the socket. While typing, let the gateway establish
  // its supplier connection without sending the model, credential or draft.
  if (composing && now - lastHint >= 30000) {
    lastConnect = lastHint = now
    apiFetch(base + '/chat/completions', { method: 'HEAD', signal: AbortSignal.timeout(5000) }).catch(
      () => {}
    )
    return
  }
  if (now - lastConnect < 30000) return
  transport.preconnect({ url: base, numSockets: 1 })
  lastConnect = now
}
function apiFetch(url, options = {}) {
  if (!url.startsWith(base + '/')) throw Error('Invalid OpenKey destination.')
  if (!transport) return fetch(url, options)
  if (options.method === 'POST' && url === base + '/chat/completions')
    lastConnect = lastHint = performance.now()
  const init = {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    bypassCustomProtocolHandlers: true,
  }
  if (url === base + '/chat/completions' && typeof init.body === 'string' && init.body.length >= 8192)
    return sendChat(transport, url, init)
  return transport.fetch(url, init)
}
// Keep compression off the UI thread. Only OpenKey accepts these encoded
// requests. Never re-send an inference if the endpoint rejects the upload.
const compress = promisify(gzip)
async function sendChat(network, url, init) {
  init.signal?.throwIfAborted()
  const size = Buffer.byteLength(init.body)
  const limit = 4 * 1024 * 1024
  if (size > 2 * limit) throw requestError(413)
  const body = await compress(init.body, { level: 1 })
  init.signal?.throwIfAborted()
  if (size <= limit && body.length >= size) return network.fetch(url, init)
  if (body.length > limit) throw requestError(413)
  return network.fetch(url, {
    ...init,
    headers: { ...init.headers, 'Content-Encoding': 'gzip' },
    body,
  })
}
const { keyPattern, ConfiguredKey } = require('./configured-key.cjs')
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/
const errors = {
  401: 'Key rejected. Sign in to OpenKey again to refresh your models.',
  402: 'This key is out of credit. Choose another purchased key.',
  403: 'This key cannot access that model.',
  404: 'This model is no longer available. Sync your OpenKey models or choose another model.',
  409: 'No provider fits this key’s price limit right now. Choose another model or try again later.',
  413: 'This request is too large for OpenKey. Compact the chat or reduce the attached images.',
  429: 'Rate limit reached. Wait before sending another message.',
  502: "OpenKey's model service is temporarily unavailable. Try again shortly or choose another model.",
  503: 'OpenKey is temporarily unavailable. Try again shortly.',
  504: 'OpenKey timed out. Check usage before sending another message.',
}
function requestError(status) {
  return Object.assign(
    Error(errors[status] || 'OpenKey rejected the request. Check model access and quota.'),
    { status }
  )
}
async function request(key, chat, signal, delta, usage, summary, metadata) {
  if (!keyPattern.test(key)) throw Error('OpenKey did not return a complete prepaid key.')
  const timeout = AbortSignal.timeout(chat ? 120000 : 20000)
  let response, body
  try {
    response = await apiFetch(base + (chat ? '/chat/completions' : '/models'), {
      method: chat ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, ...(chat ? { 'Content-Type': 'application/json' } : {}) },
      body: chat ? JSON.stringify(chat) : undefined,
      redirect: 'error',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (
      response.ok &&
      chat &&
      response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')
    ) {
      const content = await streamText(response, delta, usage, summary)
      body = { choices: [{ message: { content } }] }
    } else if (response.ok) body = await response.json()
  } catch (error) {
    signal?.throwIfAborted()
    if (error.status === 413) throw error
    throw Object.assign(
      Error(
        'Could not reach OpenKey.' +
          (chat ? ' Submitted messages can still consume quota.' : ' Check your network.')
      ),
      { status: 0 }
    )
  }
  if (!response.ok) await response.body?.cancel()
  if (!response.ok || !body || body.error) throw requestError(response.status)
  if (chat) {
    const answer = body.choices?.[0]?.message?.content
    if (typeof answer !== 'string' || !answer.trim()) throw Error('Model returned no text.')
    const note = summaryText(body.choices?.[0]?.message?.reasoning_summary)
    if (note.trim()) summary?.(redact(note).slice(0, 4000))
    if (body.usage) usage?.(body.usage)
    return redact(answer)
  }
  const data = Array.isArray(body) ? body : body.data
  const models = Array.isArray(data)
    ? data
        .map((m) => (typeof m === 'string' ? m : m?.id))
        .filter((m) => typeof m === 'string' && modelPattern.test(m) && !keyPattern.test(m))
    : []
  if (!models.length) throw Error('This key has no available models.')
  if (metadata) {
    const ids = new Set(models)
    for (const m of data) {
      if (!ids.has(m?.id)) continue
      const specs = declaredSpecs(m)
      if (Object.keys(specs).length) metadata.set(m.id, specs)
    }
  }
  return [...new Set(models)]
}

class Vault {
  constructor(dir, storage, configuredKey) {
    this.configured = new ConfiguredKey(dir, configuredKey)
    this.metadata = new Map()
    this.catalog = new Map()
    this.file = path.join(dir, 'openkey-keys.json')
    this.storage = storage
    this.credentials = new (require('./credentials.cjs').Credentials)()
    this.keys = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
  }
  save(rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.credentials.clear(rows)
    if (!rows.length) this.configured.forget()
    else if (
      this.keys.some((row) => this.configured.matches(row, this.keys)) &&
      !rows.some((row) => this.configured.matches(row, rows))
    )
      this.configured.forget()
    this.keys = rows
    return this.list()
  }
  list() {
    const allocations = new Map()
    for (const row of this.keys) {
      if (!row.hidden && row.payAsYouGo && !allocations.has(row.purchase))
        allocations.set(row.purchase, row.id)
    }
    return this.keys
      .filter((k) => !k.hidden)
      .map((row) => ({
        id: row.id,
        model: row.model,
        label: row.label,
        ...(row.payAsYouGo ? { payAsYouGo: true, allocation: allocations.get(row.purchase) } : {}),
        ...(this.pending(row) ? { needsSync: true } : {}),
        ...this.specsFor(row),
        ...(this.configured.matches(row, this.keys) ? { configured: true } : {}),
      }))
  }
  pending(row) {
    return (row.sessionOnly || !row.secret) && !this.credentials.ready(row)
  }
  needsSync(id) {
    const selected = this.keys.find((row) => row.id === id && !row.hidden)
    return !!selected && this.pending(selected)
  }
  rememberCatalog(models) {
    if (!Array.isArray(models)) return false
    const catalog = new Map()
    for (const m of models) {
      if (typeof m?.id !== 'string' || !modelPattern.test(m.id)) continue
      const specs = declaredSpecs(m)
      if (Object.keys(specs).length) catalog.set(m.id, specs)
    }
    const changed = this.keys.some(
      (k) => !k.hidden && JSON.stringify(catalog.get(k.model)) !== JSON.stringify(this.catalog.get(k.model))
    )
    this.catalog = catalog
    return changed
  }
  specsFor(row) {
    const specs = declaredSpecs({
      ...row.specs,
      ...this.catalog.get(row.model),
      ...this.metadata.get(row.id),
    })
    return Object.keys(specs).length ? { specs } : {}
  }
  // One PAYG allocation has many model rows carrying the identical sealed
  // credential. Use one original row for silent reads and explicit unlocks.
  credential(row) {
    if (!row.payAsYouGo || !row.purchase || !row.secret || row.hidden || row.sessionOnly) return row
    return this.keys.find(
      (key) =>
        key.payAsYouGo &&
        !key.hidden &&
        !key.sessionOnly &&
        key.purchase === row.purchase &&
        key.studioSession === row.studioSession &&
        key.secret === row.secret
    )
  }
  read(id) {
    const row = this.keys.find((k) => k.id === id && !k.hidden)
    if (!row) throw Error('Choose a saved model in the composer.')
    return {
      key:
        this.configured.read(row, this.keys) ?? this.credentials.read(this.credential(row), this.storage),
      model: row.model,
      ...this.specsFor(row),
    }
  }
  async unlock(id) {
    const row = this.keys.find((k) => k.id === id && !k.hidden)
    if (!row) throw Error('Choose a saved model in the composer.')
    if (this.configured.matches(row, this.keys)) return
    await this.credentials.unlock(this.credential(row), this.storage)
    if (!keyPattern.test(this.read(id).key)) throw Error('Reconnect this model in Settings.')
  }
  // Imports and account sync already bind a key to its model. The only
  // unverified source is a newly discovered login-environment credential.
  forRequest(id, signal, pair = this.read(id)) {
    signal?.throwIfAborted()
    if (!this.configured.needsVerification(id, this.keys)) return pair
    return this.verify(id, signal)
  }
  async verify(id, signal) {
    const row = this.keys.find((k) => k.id === id && !k.hidden)
    const pair = this.read(id)
    signal?.throwIfAborted()
    const metadata = new Map()
    const models = await request(pair.key, null, signal, null, null, null, metadata)
    signal?.throwIfAborted()
    if (!this.keys.includes(row) || row.hidden || row.model !== pair.model)
      throw Error('Saved model changed. Select it again.')
    if (!models.includes(pair.model))
      throw Error('This key no longer lists the selected model. Reconnect it in Settings.')
    if (metadata.has(pair.model)) this.metadata.set(row.id, metadata.get(pair.model))
    this.configured.remember(row, this.keys)
    return { ...pair, ...this.specsFor(row) }
  }
  purchase(purchase, key, model, shared) {
    if (!keyPattern.test(key) || !modelPattern.test(model)) throw Error('Invalid OpenKey purchase.')
    const row = {
      id: 'key-' + randomUUID(),
      purchase,
      model,
      label: 'OpenKey •••• ' + key.slice(-4),
    }
    if (shared && shared.purchase === purchase)
      return shared.sessionOnly
        ? { ...row, sessionOnly: true, secret: null }
        : { ...row, secret: shared.secret }
    // A validated purchase can be fetched again using the Keychain session.
    // If this build cannot use Electron's encryption entry, persist only its
    // model metadata. Manual imports still require secure storage.
    try {
      if (
        this.storage.isEncryptionAvailable() &&
        this.storage.getSelectedStorageBackend?.() !== 'basic_text'
      ) {
        const encrypted = this.storage.encryptString(key)
        if (encrypted.length) return { ...row, secret: encrypted.toString('base64') }
      }
    } catch {}
    return { ...row, sessionOnly: true, secret: null }
  }
  async balance(id) {
    const row = this.keys.find((k) => k.id === id && !k.hidden && k.payAsYouGo)
    if (!row) throw Error('Choose an OpenKey™ shared-balance key.')
    const { key } = this.read(id)
    if (!keyPattern.test(key)) throw Error('Sync your OpenKey models first.')
    const response = await apiFetch(base + '/balance', {
      headers: { Authorization: 'Bearer ' + key },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw requestError(response.status)
    }
    const data = await response.json()
    const total = data?.total_micros
    const remaining = data?.remaining_micros
    if (
      !this.keys.includes(row) ||
      row.hidden ||
      data?.currency !== 'USD' ||
      !Number.isSafeInteger(total) ||
      !Number.isSafeInteger(remaining) ||
      remaining < 0 ||
      remaining > total
    )
      throw Error('Refresh this key’s balance.')
    return { total, remaining }
  }
  async add(raw, label, model) {
    const key = raw.trim()
    const metadata = new Map()
    const models = await request(key, null, undefined, null, null, null, metadata)
    if (!model && models.length > 1)
      return { choices: models, ...(metadata.size ? { specs: Object.fromEntries(metadata) } : {}) }
    if (model && !models.includes(model)) throw Error('Choose a model returned for this key.')
    if (
      !this.storage.isEncryptionAvailable() ||
      this.storage.getSelectedStorageBackend?.() === 'basic_text'
    )
      throw Error('Secure credential storage is unavailable.')
    if (
      this.keys.some((k) => {
        if (k.hidden || (k.sessionOnly && !this.credentials.ready(k))) return false
        return this.read(k.id).key === key
      })
    )
      throw Error('This key is already connected.')
    const secret = this.storage.encryptString(key).toString('base64')
    const name = label.trim().slice(0, 40)
    if (/(?:openkey_p1|ok_live_p1)\./.test(name)) throw Error('Keep the key out of its label.')
    return {
      keys: this.save([
        ...this.keys,
        {
          id: 'key-' + randomUUID(),
          model: model || models[0],
          ...(metadata.has(model || models[0]) ? { specs: metadata.get(model || models[0]) } : {}),
          label: name || 'Key •••• ' + key.slice(-4),
          secret,
        },
      ]),
    }
  }
  remove(id) {
    return this.save(this.keys.filter((k) => k.id !== id))
  }
}
module.exports = { base, requestError, request, Vault, useTransport, preconnect, apiFetch }
