// Scoped browser client. No filesystem, terminal, credential, approval or generic Studio RPC routes.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, randomInt, randomUUID } = require('node:crypto')
const { visible } = require('./guest.cjs')
const { redact } = require('./stream.cjs')
const token = () => randomBytes(32).toString('base64url')
const minute = 60000
function hostURL(value) {
  if (!value) return ''
  let url
  try {
    url = new URL(value)
  } catch {}
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    url.origin.length > 250
  )
    throw Error('Enter the dedicated HTTPS origin of your private proxy, without a path.')
  return url.origin
}
class Companion {
  clients = new Map()
  live = new Map()
  attention = new Map()
  cache = new Map()
  constructor(context) {
    Object.defineProperties(this, Object.getOwnPropertyDescriptors(context))
  }
  status() {
    return this.server
      ? {
          running: true,
          project: this.project,
          origin: this.origin,
          port: this.port,
          expires: this.expires,
          link: this.link?.expires > Date.now() ? this.origin + '/#' + this.link.secret : '',
          clients: [...this.clients.values()].map(
            ({ id, code, approved, name, remaining, seen, expires, modelName }) => ({
              id,
              code,
              approved,
              name,
              remaining,
              seen,
              expires,
              modelName,
            })
          ),
        }
      : { running: false }
  }
  changed() {
    this.notify(this.status())
  }
  invite() {
    if (!this.server) throw Error('Start Companion first.')
    if (this.clients.size >= 6) throw Error('Remove a browser before pairing another.')
    this.link = { secret: token(), expires: Date.now() + 5 * minute }
    this.changed()
    return this.status()
  }
  async start(project, proxy = '', port = 0) {
    if (this.server || this.starting) throw Error('A companion is already open.')
    const origin = hostURL(proxy)
    if (origin && (!Number.isInteger(port) || port < 1024 || port > 65535))
      throw Error('Use a port from 1024 to 65535.')
    this.starting = true
    try {
      const page = fs.readFileSync(path.join(__dirname, 'companion.html'), 'utf8')
      const server = http.createServer(
        { maxHeaderSize: 4096, requestTimeout: 10000, headersTimeout: 10000 },
        (req, res) => this.handle(server, page, req, res)
      )
      server.maxConnections = 24
      await new Promise((resolve, reject) => {
        server.once('error', () => reject(Error('Could not start Companion. Check the selected port.')))
        server.listen(origin ? port : 0, '127.0.0.1', resolve)
      })
      this.server = server
      this.port = server.address().port
      this.local = 'http://127.0.0.1:' + this.port
      this.origin = origin || this.local
      this.project = { id: project.id, name: project.name }
      this.folder = project.root
      this.expires = Date.now() + 8 * 60 * minute
      this.timer = setInterval(() => this.expire(), 10000)
      this.timer.unref()
      return this.invite()
    } finally {
      this.starting = false
    }
  }
  valid() {
    return (
      this.server &&
      this.expires > Date.now() &&
      this.library.data.projects.some((p) => p.id === this.project.id && p.root === this.folder)
    )
  }
  expire() {
    if (!this.valid()) return this.stop()
    let change = false
    if (this.link?.expires <= Date.now()) {
      this.link = null
      change = true
    }
    for (const [id, c] of this.clients)
      if (c.expires <= Date.now()) {
        this.clients.delete(id)
        change = true
      }
    if (change) this.changed()
  }
  stop() {
    if (!this.server) return
    clearInterval(this.timer)
    this.server.close()
    this.server.closeAllConnections()
    this.server = null
    this.link = null
    this.clients.clear()
    this.cache.clear()
    this.attention.clear()
    this.live.clear()
    this.changed()
  }
  client(id) {
    return [...this.clients.values()].find((c) => c.id === id)
  }
  approve(id, model) {
    const c = this.client(id)
    if (!c || c.approved || !this.valid() || Date.now() >= c.expires)
      throw Error('Pairing request expired.')
    c.approved = true
    c.model = model && { id: model.id, model: model.model, base: model.base, protocol: model.protocol }
    c.modelName = model?.name
    c.remaining = model ? 10 : 0
    c.expires = this.expires
    this.changed()
    return this.status()
  }
  revoke(id) {
    for (const [key, c] of this.clients) if (c.id === id) this.clients.delete(key)
    this.changed()
    return this.status()
  }
  event({ method, id: requestId, params: p }) {
    if (!this.server || !p?.threadId) return
    const id = p.threadId
    if (
      !this.live.has(id) &&
      !this.library.data.chats.some((c) => c.id === id && c.project === this.project.id && !c.archived)
    )
      return
    if (method === 'approval') this.attention.set(requestId, id)
    if (method === 'approval/resolved') this.attention.delete(p.requestId)
    if (method === 'turn/started') this.live.set(id, new Map())
    if (['turn/completed', 'chat/deleted', 'error'].includes(method)) {
      this.live.delete(id)
      this.cache.delete(id)
      for (const [key, value] of this.attention) if (value === id) this.attention.delete(key)
    }
    const items = this.live.get(id)
    if (!items) return
    if (method === 'item/discarded') items.delete(p.itemId)
    if (
      ['item/started', 'item/completed'].includes(method) &&
      ['userMessage', 'agentMessage'].includes(p.item?.type)
    )
      items.set(p.item.id, p.item)
    if (method === 'item/agentMessage/delta' && items.has(p.itemId)) {
      const item = items.get(p.itemId)
      items.set(item.id, { ...item, text: ((item.text || '') + p.delta).slice(-180000) })
    }
  }
  state(c, id) {
    const rows = this.library.data.chats
      .filter((t) => t.project === this.project.id && !t.archived)
      .slice(0, 150)
    const attention = new Set(this.attention.values())
    const chats = rows.map((t) => ({
      id: t.id,
      title: redact(t.title || 'New chat').slice(0, 150),
      updated: t.updated,
      busy: this.agent.active.has(t.id),
      attention: attention.has(t.id),
    }))
    const selected = rows.find((t) => t.id === id)
    let messages = []
    if (selected) {
      const file = this.agent.file(id)
      const stamp = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs
      let saved = this.cache.get(id)
      if (!saved || saved.stamp !== stamp) {
        const items = this.agent
          .history(id)
          .slice(-80)
          .flatMap((t) => t.items)
          .filter((m) => ['userMessage', 'agentMessage'].includes(m.type))
          .slice(-160)
        const text = items.map((m) =>
          m.type === 'userMessage'
            ? { id: m.id, type: m.type, content: m.content.filter((k) => k.type === 'text') }
            : { id: m.id, type: m.type, text: m.text }
        )
        saved = { stamp, items: text }
        if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value)
        this.cache.set(id, saved)
      }
      const items = new Map(saved.items.map((i) => [i.id, i]))
      for (const [key, item] of this.live.get(id) || []) items.set(key, item)
      messages = visible([...items.values()])
    }
    return {
      project: this.project.name,
      expires: this.expires,
      chats,
      messages,
      selected: selected?.id,
      remaining: c.remaining,
      model: c.modelName,
    }
  }
  async handle(server, page, req, res) {
    const send = (status, data = {}) => {
      if (res.destroyed) return
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      if (server !== this.server || !this.valid()) return send(410)
      if (![new URL(this.origin).host, new URL(this.local).host].includes(req.headers.host))
        return send(403)
      if (req.method === 'GET' && req.url === '/') {
        const nonce = token()
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'nonce-" +
            nonce +
            "'; script-src 'nonce-" +
            nonce +
            "'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        })
        return res.end(page.replaceAll('COMPANION_NONCE', nonce))
      }
      if (
        req.method !== 'POST' ||
        req.headers.origin !== this.origin ||
        req.headers['content-type'] !== 'application/json'
      )
        return send(403)
      const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
      if (!key || (!this.clients.has(key) && key !== this.link?.secret)) return send(403)
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 25000) return send(413)
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      if (server !== this.server || !this.valid()) return send(410)
      if (req.url === '/pair' && key === this.link?.secret && this.link.expires > Date.now()) {
        this.link = null
        const session = token(),
          code = String(randomInt(100000, 1000000))
        this.clients.set(session, {
          id: randomUUID(),
          code,
          name:
            String(body.name || 'Browser')
              .replace(/[^\p{L}\p{N} ._-]/gu, '')
              .slice(0, 40) || 'Browser',
          approved: false,
          seen: Date.now(),
          expires: Date.now() + 5 * minute,
        })
        this.changed()
        return send(201, { session, code })
      }
      const c = this.clients.get(key)
      if (!c || c.expires <= Date.now()) return send(403)
      if (req.url === '/disconnect') {
        this.revoke(c.id)
        return send(200)
      }
      if (!c.approved) return send(202, { code: c.code })
      if (req.url === '/state') {
        if (Date.now() - (c.lastPoll || 0) < 350) return send(429)
        c.seen = c.lastPoll = Date.now()
        return send(200, this.state(c, body.id))
      }
      if (req.url !== '/ask') return send(404)
      if (!c.model || c.remaining <= 0 || c.busy || this.agent.active.has(c.chat)) return send(409)
      const { text } = body
      if (
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > 6000 ||
        text.includes('\0') ||
        redact(text) !== text
      )
        return send(400)
      const model = this.models().find((m) => m.id === c.model.id)
      if (!model || !Object.keys(c.model).every((k) => model[k] === c.model[k])) return send(409)
      c.busy = true
      try {
        // Never reuse a desktop chat, model grant, user-provided arguments or access token.
        const chat = await this.submit({
          project: this.project.id,
          text,
          model: model.id,
          mode: 'read',
          profile: 'explore',
        })
        c.chat = chat.id
        c.remaining--
        this.changed()
        return send(201, { id: chat.id })
      } finally {
        c.busy = false
      }
    } catch {
      return send(400)
    }
  }
}
module.exports = { Companion, hostURL }
