const http = require('node:http')
const { randomBytes, randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { redact } = require('./stream.cjs')
const token = () => randomBytes(32).toString('base64url')
function visible(items) {
  const messages = []
  let remaining = 180000
  for (let i = items.length - 1; i >= 0 && remaining > 0 && messages.length < 160; i--) {
    const item = items[i]
    const user = item.type === 'userMessage'
    if (!user && item.type !== 'agentMessage') continue
    const raw = user
      ? item.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n')
      : item.text
    if (!raw) continue
    const text = redact(raw).slice(-remaining)
    remaining -= text.length
    messages.unshift({ user, text })
  }
  return messages
}

// A room can only show recent conversation text and accept suggestions for manual review.
// It never imports the workspace RPC surface or executes requests against a provider.
class Guests {
  constructor(notify) {
    this.notify = notify
    this.rooms = new Map()
  }
  list() {
    return Array.from(this.rooms, ([id, r]) => ({
      id,
      expires: r.expires,
      joined: !!r.session,
      pending: r.pending.length,
    }))
  }
  changed() {
    this.notify({ method: 'guest/changed', params: { rooms: this.list() } })
  }
  get(id) {
    const room = this.rooms.get(id)
    if (!room) return null
    return {
      expires: room.expires,
      pending: room.pending,
      joined: !!room.session,
      link: room.invite ? room.origin + '/#' + room.invite : null,
    }
  }
  dismiss(id, key) {
    const room = this.rooms.get(id)
    const i = room?.pending.findIndex((p) => p.id === key)
    if (i === undefined || i < 0) throw Error('Suggestion is no longer available.')
    const [row] = room.pending.splice(i, 1)
    this.changed()
    return row.text
  }
  event({ method, params }) {
    const room = this.rooms.get(params?.threadId)
    if (!room) return
    if (method === 'turn/started') room.live = [...(params.turn?.items || [])]
    if (method === 'turn/completed') room.live = []
    if (method === 'item/discarded') room.live = room.live.filter((item) => item.id !== params.itemId)
    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item
      if (!['userMessage', 'agentMessage'].includes(item.type)) return
      room.live = room.live.filter((old) => old.id !== item.id).concat({ ...item })
    }
    if (method === 'item/agentMessage/delta') {
      const item = room.live.find((m) => m.id === params.itemId)
      if (item) item.text = ((item.text || '') + params.delta).slice(-180000)
    }
  }
  stop(id) {
    const room = this.rooms.get(id)
    if (!room) return
    this.rooms.delete(id)
    clearTimeout(room.timer)
    room.server.close()
    room.server.closeAllConnections()
    this.changed()
  }
  close() {
    for (const id of this.rooms.keys()) this.stop(id)
  }
  async start(id, read) {
    if (this.rooms.has(id)) return this.get(id)
    if (this.rooms.size >= 4) throw Error('Stop one of the open guest links first.')
    const page = readFileSync(path.join(__dirname, 'guest.html'), 'utf8')
    const room = { live: [], pending: [], invite: token(), expires: Date.now() + 3600000 }
    const server = (room.server = http.createServer(
      { maxHeaderSize: 4096, requestTimeout: 10000 },
      async (req, res) => {
        const send = (code, data = {}) => {
          if (!res.destroyed) {
            res.writeHead(code, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(data))
          }
        }
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        res.setHeader('X-Frame-Options', 'DENY')
        try {
          if (this.rooms.get(id) !== room || Date.now() >= room.expires) return send(410)
          if ('http://' + req.headers.host !== room.origin) return send(403)
          if (req.method === 'GET' && req.url === '/') {
            const nonce = token()
            res.setHeader(
              'Content-Security-Policy',
              "default-src 'none'; style-src 'nonce-" +
                nonce +
                "'; script-src 'nonce-" +
                nonce +
                "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
            )
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            return res.end(page.replaceAll('GUEST_NONCE', nonce))
          }
          if (
            req.method !== 'POST' ||
            req.headers.origin !== room.origin ||
            req.headers['content-type'] !== 'application/json'
          )
            return send(403)
          const key = req.headers.authorization
          if (req.url === '/join' && room.invite && key === 'Bearer ' + room.invite) {
            room.invite = null
            room.session = token()
            this.changed()
            return send(200, { session: room.session })
          }
          if (!room.session || key !== 'Bearer ' + room.session) return send(403)
          if (req.url === '/chat') {
            const current = read()
            if (!current) return send(410)
            return send(200, {
              title: current.title,
              messages: visible([...current.items, ...room.live]),
              busy: current.busy,
              expires: room.expires,
              pending: room.pending.length,
            })
          }
          if (req.url !== '/suggest') return send(404)
          const chunks = []
          let size = 0
          for await (const chunk of req) {
            size += chunk.length
            if (size > 18000) return send(413)
            chunks.push(chunk)
          }
          if (this.rooms.get(id) !== room || Date.now() >= room.expires || !read()) return send(410)
          if (room.pending.length >= 5) return send(429)
          const { text } = JSON.parse(Buffer.concat(chunks).toString())
          if (typeof text !== 'string' || !text.trim() || text.length > 4000) return send(400)
          room.pending.push({ id: randomUUID(), text: redact(text.trim()) })
          this.changed()
          send(201)
        } catch {
          send(400)
        }
      }
    ))
    server.maxConnections = 10
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    if (this.rooms.has(id) || this.rooms.size >= 4) {
      server.close()
      throw Error('Guest links changed. Try again.')
    }
    room.origin = 'http://127.0.0.1:' + server.address().port
    room.timer = setTimeout(() => this.stop(id), 3600000)
    room.timer.unref()
    this.rooms.set(id, room)
    this.changed()
    return this.get(id)
  }
}
module.exports = { Guests, visible }
