const { setTimeout: wait } = require('node:timers/promises')
const https = require('node:https')

// The outer connection only forwards bounded TLS records. Device auth and
// the actual Phone protocol terminate here, even when the relay is untrusted.
function remoteServer(phone, service, current) {
  const { key, cert } = phone.network.tls
  const server = https.createServer({
    key, cert, minVersion: 'TLSv1.2', handshakeTimeout: 12000,
    headersTimeout: 15000, requestTimeout: 45000, maxHeaderSize: 16384,
  }, (req, res) => {
    const device = phone.deviceFor(req)?.row
    let path
    try { path = new URL(req.url, 'https://phone.invalid').pathname } catch {}
    if (!current() || !device || !path || !path.startsWith('/v1/') || path.startsWith('/v1/pair') ||
        device.accountScope !== service.session.scope || phone.account.denial(device)) {
      res.writeHead(401, { Connection: 'close' })
      res.end()
      return
    }
    phone.handle(req, res).catch(() => res.destroy())
  })
  // No listen() and no destination selected by the peer.
  return server
}

function transport(endpoint, token, session) {
  return async (body, signal) => {
    const listen = body.op === 'studioListen'
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([session, signal, AbortSignal.timeout(listen ? 115000 : 12000)]),
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Accept: listen ? 'application/x-ndjson' : 'application/json',
      },
      body: JSON.stringify(body),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      throw Error('Remote access unavailable.')
    }
    if (listen) {
      if (response.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-ndjson') {
        await response.body?.cancel()
        throw Error('Expected a remote stream.')
      }
      return response.body
    }
    if ((await response.json())?.sent !== true) throw Error('Remote delivery failed.')
  }
}

async function consume(stream, onReady, onFrame, signal) {
  let ready = false
  let buffer = ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of stream) {
    signal.throwIfAborted()
    if (chunk.length > 1024 * 1024) throw Error('Remote packet too large.')
    buffer += decoder.decode(chunk, { stream: true })
    let pos
    while ((pos = buffer.indexOf('\n')) !== -1) {
      if (pos > 92000) throw Error('Remote frame too large.')
      const row = JSON.parse(buffer.slice(0, pos))
      buffer = buffer.slice(pos + 1)
      if (!ready) {
        if (row?.ready !== true) throw Error('Remote connection not ready.')
        ready = true
        onReady()
      } else if (row?.ping !== true) {
        if (typeof row?.frame !== 'string' || typeof row.peer !== 'string' || row.frame.length > 90000)
          throw Error('Invalid remote frame.')
        onFrame(row.peer, row.frame)
      }
    }
    if (buffer.length > 92000) throw Error('Remote frame too large.')
  }
  if (!ready || buffer.length || decoder.decode()) throw Error('Incomplete remote stream.')
}

async function listen(phone, service, controller) {
  const { PhoneRelay } = require('./phone-relay.cjs')
  const account = phone.account
  const current = () => !controller.signal.aborted && account.live(service) &&
    account.remote === controller && !phone.settings.remoteDisabled
  const server = remoteServer(phone, service, current)
  const base = { role: 'mac', service: service.id }
  let backoff = 1500
  while (current()) {
    const attempt = new AbortController()
    const signal = AbortSignal.any([controller.signal, attempt.signal])
    const relay = new PhoneRelay({
      accept: socket => {
        if (!current() || signal.aborted) return socket.destroy()
        server.emit('connection', socket)
      },
      send: async (peer, frame) => {
        if (!current()) throw Error('Remote access ended.')
        await service.session.transport({ ...base, op: 'studioFrame', peer, frame }, signal)
      },
    })
    let timer
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => attempt.abort(), 32000)
      timer.unref()
    }
    try {
      arm()
      const inbound = await service.session.transport({ ...base, op: 'studioListen' }, signal)
      async function* activeStream() {
        const reader = inbound.getReader()
        const stop = () => reader.cancel().catch(() => {})
        signal.addEventListener('abort', stop, { once: true })
        try {
          while (!signal.aborted) {
            const { done, value } = await reader.read()
            if (done) return
            arm()
            yield value
          }
        } finally {
          signal.removeEventListener('abort', stop)
          await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      }
      const started = Date.now()
      await consume(activeStream(), () => {
        if (!current()) return
        // A new authenticated listen succeeded. Do not carry outage backoff
        // across short-lived streams or the next network interruption.
        backoff = 1500
        controller.ready = true
        phone.changed()
      }, (peer, frame) => {
        if (current()) relay.receive(peer, frame)
      }, signal)
      if (Date.now() - started > 60000) backoff = 100
    } catch {
      // Local sessions survive server/network outages. Never replay a write.
    } finally {
      clearTimeout(timer)
      attempt.abort()
      relay.close()
      if (controller.ready) {
        controller.ready = false
        if (current()) phone.changed()
      }
    }
    if (!current()) break
    await wait(backoff, undefined, { signal: controller.signal, ref: false }).catch(() => {})
    backoff = Math.min(60000, Math.max(1500, backoff * 2))
  }
}

module.exports = { consume, listen, remoteServer, transport }
