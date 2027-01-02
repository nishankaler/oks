const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Duplex } = require('node:stream')
const { once } = require('node:events')
const { setImmediate: tick } = require('node:timers/promises')
const { randomUUID, randomBytes, createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const tls = require('node:tls')
const { Phone } = require('../main/phone.cjs')
const { PhoneRelay } = require('../main/phone-relay.cjs')

const size = 48 * 1024

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-relay-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { key, cert, fingerprint } = await Phone.prototype.certificate.call({ dir })
  const secret = randomBytes(32).toString('hex')
  const body = randomBytes(2 * 1024 * 1024 + 10)
  const server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + secret) {
      res.writeHead(401)
      res.end()
      return
    }
    res.end(body)
  })
  const peer = randomUUID()
  const clients = new Map()
  const relay = new PhoneRelay({
    accept: (socket) => server.emit('connection', socket),
    async send(to, frame) {
      assert.equal(to, peer)
      const [kind, id, seq, encoded] = frame.split(':')
      const client = clients.get(id)
      if (kind === 'ready') return client.resolve()
      if (kind === 'end') return client.stream.push(null)
      assert.equal(kind, 'data')
      assert.equal(seq, String(client.sequence++))
      const bytes = Buffer.from(encoded, 'base64')
      assert.ok(bytes.length <= size)
      assert.equal(bytes.includes(secret), false)
      await tick()
      client.stream.push(bytes)
    },
  })
  t.after(() => {
    relay.close()
    for (const { stream } of clients.values()) stream.destroy()
  })
  async function request(token, pin = fingerprint) {
    const id = randomUUID()
    let sequence = 0
    const stream = new Duplex({
      read() {},
      write(chunk, encoding, done) {
        for (let offset = 0; offset < chunk.length; offset += size) {
          const bytes = chunk.subarray(offset, offset + size)
          assert.equal(bytes.includes(secret), false)
          assert.ok(relay.receive(peer, 'data:' + id + ':' + sequence++ + ':' + bytes.toString('base64')))
        }
        done()
      },
    })
    const ready = Promise.withResolvers()
    clients.set(id, { stream, sequence: 0, resolve: ready.resolve })
    assert.ok(relay.receive(peer, 'open:' + id))
    await ready.promise
    const socket = tls.connect({
      socket: stream,
      ca: cert,
      servername: 'studio.test',
      checkServerIdentity(host, certificate) {
        const actual = createHash('sha256').update(certificate.raw).digest('hex')
        if (actual !== pin) return Error('Wrong Studio certificate.')
      },
    })
    try {
      await once(socket, 'secureConnect')
      assert.ok(socket.authorized)
      const req = https.request({
        hostname: 'studio.test',
        createConnection: () => socket,
        headers: { authorization: 'Bearer ' + token, connection: 'close' },
      })
      const response = once(req, 'response')
      req.end()
      const [res] = await response
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      return { status: res.statusCode, data: Buffer.concat(chunks) }
    } finally {
      relay.receive(peer, 'end:' + id)
      socket.destroy()
    }
  }
  return { request, secret, body, server }
}

test('Phone relay passes pinned HTTPS and multi-megabyte replies in memory without a listener', { timeout: 10000 }, async (t) => {
  const { request, secret, body, server } = await fixture(t)
  const result = await request(secret)
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, body)
  assert.equal((await request('wrong')).status, 401)
  await assert.rejects(request(secret, 'incorrect'), /Wrong Studio certificate/)
  assert.equal(server.listening, false)
})

function harness(t, send = async () => {}) {
  const sockets = []
  const frames = []
  const relay = new PhoneRelay({
    async send(peer, frame) {
      frames.push({ peer, frame })
      await send(peer, frame)
    },
    accept(socket) { sockets.push(socket) },
  })
  t.after(() => relay.close())
  return { sockets, frames, relay }
}

test('Phone relay serializes ready, coalesced writes and end while other connections make progress', async (t) => {
  const peer = randomUUID()
  const id = randomUUID()
  const other = randomUUID()
  const gate = Promise.withResolvers()
  const { relay, sockets, frames } = harness(t, (_, frame) => {
    if (frame.startsWith('data:' + id + ':0:')) return gate.promise
  })
  assert.ok(relay.receive(peer, 'open:' + id))
  assert.ok(relay.receive(peer, 'open:' + other))
  const bytes = randomBytes(size * 2 + 123)
  for (let i = 0; i < bytes.length; i += 1000) sockets[0].write(bytes.subarray(i, i + 1000))
  sockets[0].end()
  sockets[1].write('xyz')
  await tick()
  const sent = () => frames.filter((f) => f.frame.includes(id)).map((f) => f.frame)
  assert.equal(sent().length, 2)
  assert.equal(sent()[0], 'ready:' + id)
  assert.ok(frames.some((f) => f.frame === 'data:' + other + ':0:eHl6'))
  assert.ok(sockets[0].writableNeedDrain || sockets[0].writableLength > 0)
  gate.resolve()
  await tick()
  assert.deepEqual(sent(), [
    'ready:' + id,
    ...[0, 1, 2].map((seq) => 'data:' + id + ':' + seq + ':' +
      bytes.subarray(seq * size, (seq + 1) * size).toString('base64')),
    'end:' + id,
  ])
})

test('Phone relay isolates peers, rejects corrupt frames and closes only their connection', async (t) => {
  const { sockets, relay } = harness(t)
  const owner = randomUUID()
  const stranger = randomUUID()
  const id = randomUUID()
  assert.equal(relay.receive('invalid', 'open:' + id), false)
  assert.equal(relay.receive(owner, 'open:invalid'), false)
  assert.equal(relay.receive(owner, 'open:' + id + ':extra'), false)
  assert.equal(relay.receive(owner, Buffer.from('open:' + id)), false)
  assert.equal(sockets.length, 0)
  assert.ok(relay.receive(owner, 'open:' + id))
  assert.equal(relay.receive(owner, 'end:' + id + 'f'), false)
  assert.equal(relay.receive(stranger, 'end:' + id), false)
  assert.ok(relay.receive(stranger, 'open:' + id))
  assert.ok(relay.receive(stranger, 'data:' + id + ':0:YQ=='))
  assert.equal(sockets[1].read().toString(), 'a')
  assert.equal(relay.receive(stranger, 'data:' + id + ':0:YQ=='), false)
  assert.equal(sockets[1].destroyed, true)
  assert.ok(relay.receive(owner, 'data:' + id + ':0:Yg=='))
  assert.equal(sockets[0].read().toString(), 'b')
  for (const tail of ['1:YQ==', '00:YQ==', '0:', '0:YQ', '0:YQ== ', '0:YR==', '0:!@', '0:' + 'A'.repeat(65540)]) {
    const fresh = randomUUID()
    assert.ok(relay.receive(owner, 'open:' + fresh))
    assert.equal(relay.receive(owner, 'data:' + fresh + ':' + tail), false)
    assert.equal(sockets.at(-1).destroyed, true)
    await tick()
  }
  assert.equal(sockets[0].destroyed, false)
  assert.ok(relay.receive(owner, 'end:' + id))
  assert.equal(sockets[0].destroyed, true)
  relay.close()
  assert.equal(relay.receive(owner, 'open:' + randomUUID()), false)
})

test('Phone relay bounds peers, concurrent connections and unconsumed buffers', async (t) => {
  const { sockets, relay } = harness(t)
  const peer = randomUUID()
  const id = randomUUID()
  for (let i = 0; i < 4; i++) assert.ok(relay.receive(i ? randomUUID() : peer, 'open:' + id))
  assert.equal(relay.receive(randomUUID(), 'open:' + id), false)
  for (let i = 1; i < 8; i++) assert.ok(relay.receive(peer, 'open:' + randomUUID()))
  assert.equal(relay.receive(peer, 'open:' + randomUUID()), false)
  const data = Buffer.alloc(size).toString('base64')
  for (let i = 0; i < 10; i++) assert.ok(relay.receive(peer, 'data:' + id + ':' + i + ':' + data))
  assert.equal(relay.receive(peer, 'data:' + id + ':10:' + data), false)
  assert.equal(sockets[0].destroyed, true)
  await tick()
  assert.ok(relay.receive(peer, 'open:' + randomUUID()))
  const blocked = sockets.at(-1)
  const chunk = Buffer.alloc(1024 * 1024)
  for (let i = 0; i < 13; i++) blocked.write(chunk)
  assert.ok(blocked.destroyed)
  relay.close()
  assert.ok(sockets.every((socket) => socket.destroyed))
})

test('Phone relay fails closed after transport rejection or an idle connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = randomUUID()
  const blocked = randomUUID()
  const { sockets, relay } = harness(t, async (_, value) => {
    if (value === 'ready:' + blocked) throw Error('Transport closed')
  })
  relay.receive(peer, 'open:' + blocked)
  relay.receive(peer, 'open:' + randomUUID())
  await tick()
  assert.equal(sockets[0].destroyed, true)
  assert.equal(sockets[1].destroyed, false)
  t.mock.timers.tick(90001)
  assert.equal(sockets[1].destroyed, true)
})

test('A stalled send expires, and pending output cannot escape into a reused connection ID', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = randomUUID()
  const id = randomUUID()
  const blocked = randomUUID()
  const gate = Promise.withResolvers()
  const { sockets, frames, relay } = harness(t, (_, value) => {
    if (value.startsWith('data:')) return gate.promise
  })
  relay.receive(peer, 'open:' + id)
  relay.receive(peer, 'open:' + blocked)
  sockets[0].write(Buffer.alloc(size * 2))
  sockets[1].write('bytes')
  await tick()
  assert.ok(relay.receive(peer, 'end:' + id))
  assert.equal(relay.receive(peer, 'open:' + id), false)
  assert.ok(sockets[0].destroyed)
  assert.equal(sockets[1].destroyed, false)
  t.mock.timers.tick(15001)
  await tick()
  assert.ok(sockets[1].destroyed)
  assert.ok(relay.receive(peer, 'open:' + id))
  gate.resolve()
  await tick()
  assert.equal(frames.filter(({ frame }) => frame.startsWith('data:' + id)).length, 1)
  assert.equal(sockets[2].destroyed, false)
})
