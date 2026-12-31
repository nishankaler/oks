const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { route, headers, payload, answer } = require('./protocols.cjs')
const { base, request, requestError, apiFetch } = require('./openkey.cjs')
const { keyPattern } = require('./configured-key.cjs')
const { declaredSpecs } = require('./shared/model-specs.cjs')
const { modelLabel } = require('./model-label.cjs')
const { redact, streamText, summaryText } = require('./stream.cjs')

function endpoint(value) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    redact(url.href) !== url.href
  )
    throw Error('Use an HTTPS or local loopback API base URL without credentials or query parameters.')
  return url.href.replace(/\/+$/, '')
}

function providerValue(row, text) {
  const value = JSON.parse(text)
  if (
    value.base !== endpoint(row.base) ||
    value.model !== row.model ||
    (value.protocol || 'chat') !== (row.protocol || 'chat') ||
    /(?:openkey_p1|ok_live_p1)\./.test(value.key)
  )
    throw Error('Provider settings changed. Reconnect the model.')
  return row.specs ? { ...value, specs: declaredSpecs(row.specs) } : value
}

// Account credentials and user-added model endpoints have separate storage and transport.
class Models {
  constructor(dir, storage, vault, chatgpt, cli, gemini) {
    this.cli = cli
    this.chatgpt = chatgpt
    this.gemini = gemini
    this.file = path.join(dir, 'studio-models.json')
    this.storage = storage
    this.credentials = new (require('./credentials.cjs').Credentials)()
    this.vault = vault
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
  }
  list() {
    return [
      ...this.vault.list(),
      ...(this.cli?.list() || []),
      ...(this.chatgpt?.list() || []),
      ...(this.gemini?.list() || []),
      ...this.rows.map(({ id, model, label, base, protocol = 'chat', specs }) => ({
        id,
        model,
        label,
        base,
        protocol,
        ...(specs ? { specs: declaredSpecs(specs) } : {}),
      })),
    ]
  }
  save(rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.credentials.clear()
    this.rows = rows
    return this.list()
  }
  async discover({ base, key, protocol = 'chat' }, confirm, includeSpecs = false) {
    this.discovery = null
    base = endpoint(base.trim())
    key = key.trim()
    if (/(?:openkey_p1|ok_live_p1)\.|[\r\n\0]/.test(key + base) || key.length > 8192)
      throw Error('Use provider credentials only.')
    route(protocol, 'test')
    if (
      !(await confirm(
        'Find models?',
        base + '/models\nSend the provider key to this address to list its models.',
        'Find models'
      ))
    )
      return
    const res = await fetch(base + '/models', {
      headers: headers(protocol, key),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) throw Error('Model list returned HTTP ' + res.status + '. Enter a model ID manually.')
    const data = await res.json()
    const metadata = new Map()
    const rows = data?.data || data?.models
    for (const m of Array.isArray(rows) ? rows : []) {
      const id =
        typeof m === 'string'
          ? m
          : m?.id || (typeof m?.name === 'string' && m.name.replace(/^models\//, ''))
      if (
        !id ||
        typeof id !== 'string' ||
        id.length > 200 ||
        /[\r\n\0]/.test(id) ||
        (key && id.includes(key)) ||
        redact(id) !== id
      )
        continue
      metadata.set(id, declaredSpecs(m))
    }
    const ids = [...metadata.keys()].sort().slice(0, 2000)
    if (!ids.length) throw Error('No models listed. Enter a model ID manually.')
    const models = new Map(ids.map((id) => [id, metadata.get(id)]))
    this.discovery = { base, protocol, models }
    return includeSpecs ? ids.map((id) => ({ id, specs: models.get(id) })) : ids
  }
  async add({ base, model, label, key, protocol = 'chat' }, confirm) {
    base = endpoint(base.trim())
    model = model.trim()
    label = label.trim() || new URL(base).host
    key = key.trim()
    if (
      !model ||
      model.length > 200 ||
      label.length > 60 ||
      key.length > 8192 ||
      /[\r\n\0]/.test(key + model + label) ||
      /(?:openkey_p1|ok_live_p1)\./.test([key, model, label, base].join(' '))
    )
      throw Error('Check the model, provider and key. Use OpenKey sign-in for prepaid credentials.')
    if (
      !this.storage.isEncryptionAvailable() ||
      this.storage.getSelectedStorageBackend?.() === 'basic_text'
    )
      throw Error('Secure credential storage is unavailable.')
    if (
      !(await confirm(
        'Connect ' + modelLabel(model) + '?',
        base +
          route(protocol, model) +
          '\nWhen you select this model, this endpoint receives your messages, history, attachments and tool results. The provider may charge for requests.',
        'Connect'
      ))
    )
      return
    // Bind the destination to the key in the encrypted payload.
    const secret = this.storage
      .encryptString(JSON.stringify({ base, model, key, protocol }))
      .toString('base64')
    const id = 'provider-' + randomUUID()
    const found = this.discovery
    const specs = found?.base === base && found.protocol === protocol ? found.models.get(model) : undefined
    const row = { id, base, model, label, secret, protocol }
    if (specs && Object.keys(specs).length) row.specs = specs
    return { id, keys: this.save([...this.rows, row]) }
  }
  remove(id) {
    return this.save(this.rows.filter((row) => row.id !== id))
  }
  read(id) {
    if (this.cli && id?.startsWith('cli-')) return this.cli.read(id)
    if (this.chatgpt && id?.startsWith('chatgpt-')) return this.chatgpt.read(id)
    if (this.gemini && id?.startsWith('gemini-cli-')) return this.gemini.read(id)
    if (!id?.startsWith('provider-')) return this.vault.read(id)
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Choose a connected model.')
    return providerValue(row, this.credentials.read(row, this.storage))
  }
  async unlock(id) {
    if (this.cli && id?.startsWith('cli-')) return this.cli.check(id)
    if (this.gemini && id?.startsWith('gemini-cli-')) return this.gemini.read(id)
    if (this.chatgpt && id?.startsWith('chatgpt-')) {
      this.chatgpt.read(id)
      return
    }
    if (!id?.startsWith('provider-')) return this.vault.unlock(id)
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Choose a connected model.')
    await this.credentials.unlock(row, this.storage)
    this.read(id)
  }
  forRequest(id, signal, pair = this.read(id)) {
    signal?.throwIfAborted()
    // The linked account checks its session in runChatGPT. Direct providers
    // and CLI entries were already resolved by the local read.
    if (/^(cli|chatgpt|gemini-cli|provider)-/.test(id)) return pair
    return this.vault.forRequest(id, signal, pair)
  }
  async verify(id, signal) {
    if (this.cli && id?.startsWith('cli-')) {
      signal?.throwIfAborted()
      return this.cli.read(id)
    }
    if (this.gemini && id?.startsWith('gemini-cli-')) {
      signal?.throwIfAborted()
      return this.gemini.read(id)
    }
    if (this.chatgpt && id?.startsWith('chatgpt-')) return this.chatgpt.verify(id, signal)
    return id?.startsWith('provider-') ? this.read(id) : this.vault.verify(id, signal)
  }
}

async function generate(pair, chat, signal, delta, usage, summary) {
  const { streamReply } = require('./provider.cjs')
  const direct = !!pair.base
  const protocol = direct ? pair.protocol || 'chat' : 'chat'
  if (pair.model !== chat.model || (direct && /(?:openkey_p1|ok_live_p1)\./.test(pair.key)))
    throw Error('Provider and model do not match.')
  if (!direct && !keyPattern.test(pair.key)) throw Error('OpenKey did not return a complete prepaid key.')
  const url = direct ? endpoint(pair.base) : base
  const target = url + route(protocol, chat.model, true)
  if (!['chat', 'responses'].includes(protocol) && (chat.reasoning_effort || chat.service_tier))
    throw Error('Choose default effort and speed for this API format.')
  return streamReply({
    baseURL: url,
    target,
    protocol,
    key: pair.key,
    chat,
    signal,
    delta,
    usage,
    summary,
    transport: direct ? fetch : apiFetch,
    httpError: direct
      ? (status) =>
          Error(
            'Model provider returned HTTP ' +
              status +
              '. Check the endpoint, key, model and effort setting.'
          )
      : requestError,
  })
}

async function complete(pair, chat, signal, delta, usage, summary) {
  if (pair.protocol === 'chatgpt') return pair.runChatGPT(chat, signal, delta, usage)
  if (pair.protocol === 'gemini-acp') return pair.runGemini({ chat, signal, delta })
  if (!pair.base) return request(pair.key, chat, signal, delta, usage, summary)
  if (pair.model !== chat.model || /(?:openkey_p1|ok_live_p1)\./.test(pair.key))
    throw Error('Provider and model do not match.')
  const response = await fetch(endpoint(pair.base) + route(pair.protocol, pair.model), {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...headers(pair.protocol, pair.key),
    },
    body: JSON.stringify(payload(pair.protocol, chat)),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
  })
  if (!response.ok)
    throw Error(
      'Model provider returned HTTP ' +
        response.status +
        '. Check the endpoint, key, model and effort setting.'
    )
  if (pair.protocol && pair.protocol !== 'chat')
    return answer(pair.protocol, await response.json(), usage, summary)
  if (response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    const text = await streamText(response, delta, usage, summary)
    if (!text.trim()) throw Error('The model returned no text.')
    return text
  }
  const data = await response.json()
  const message = data.choices?.[0]?.message
  if (typeof message?.content !== 'string' || !message.content.trim())
    throw Error('The model returned no text.')
  if (data.usage) usage?.(data.usage)
  const note = summaryText(message.reasoning_summary)
  if (note) summary?.(redact(note).slice(0, 4000))
  return redact(message.content)
}
module.exports = { Models, generate, complete, endpoint, providerValue }
