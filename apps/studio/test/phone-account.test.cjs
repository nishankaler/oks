const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const { createHash, randomBytes, randomUUID } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { Phone } = require('../main/phone.cjs')
const { AccountWorkspace } = require('../main/account-workspace.cjs')

const digest = (value) => createHash('sha256').update(value).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const tick = () => new Promise((done) => setImmediate(done))

async function fixture(t, automaticAccount = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-account-phone-'))
  const workspace = new AccountWorkspace(dir, undefined, 'darwin')
  const calls = [],
    ads = [],
    dialogs = []
  const state = { now: Date.now(), owner: randomUUID(), grant: 'oks1.' + secret() }
  const proofs = new Set()
  t.mock.method(global, 'fetch', async (url, { body }) => {
    const data = JSON.parse(body)
    calls.push(data)
    if (state[data.op]) return state[data.op]()
    if (data.op === 'offerStudio') return Response.json({ available: true })
    if (data.op === 'claimStudio')
      return proofs.delete(data.challenge)
        ? Response.json({ accepted: true })
        : Response.json({}, { status: 409 })
    return Response.json({})
  })
  const options = {
    dir,
    workspace,
    platform: 'darwin',
    automaticAccount: automaticAccount === null ? undefined : automaticAccount,
    now: () => state.now,
    library: { data: { projects: [{ id: 'base', noFolder: true }], chats: [] } },
    agent: {},
    models: () => [],
    plugins: () => [],
    crew: { list: () => [], of: () => null },
    spawn(command, args) {
      const child = new EventEmitter()
      child.kill = () => child.emit('exit')
      ads.push([command, ...args])
      return child
    },
    approveAccount(code, signal, visual) {
      const dialog = { code, signal, visual, ...Promise.withResolvers() }
      dialogs.push(dialog)
      return dialog.promise
    },
  }
  const restart = async () => {
    await state.phone?.dispose()
    workspace.disconnect()
    const phone = new Phone(options)
    state.phone = phone
    phone.addresses = () => ['127.0.0.1']
    await phone.start(0)
    workspace.connect(state.owner, state.grant)
    await tick()
    return phone
  }
  t.after(async () => {
    await state.phone?.dispose()
    workspace.disconnect()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const phone = await restart()
  const toggle = async (enabled) => {
    await state.phone.configure('account-access', {
      enabled,
      session: state.phone.status().account?.session,
    })
    await tick()
  }
  const call = (route, bearer, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const active = state.phone
      const pin = calls.findLast((item) => item.op === 'offerStudio')?.fingerprint || active.fingerprint
      const req = https.request(
        {
          host: '127.0.0.1',
          port: active.settings.port,
          path: '/v1/' + route,
          agent: false,
          ca: fs.readFileSync(path.join(active.dir, 'server.crt')),
          checkServerIdentity: (_, cert) =>
            digest(cert.raw) === pin ? undefined : Error('Wrong Studio certificate'),
          method: body ? 'POST' : 'GET',
          headers: { ...headers, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () =>
            resolve({ status: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString() || '{}') })
          )
        }
      )
      req.on('error', reject)
      req.end(Buffer.isBuffer(body) ? body : body && JSON.stringify(body))
    })
  const request = async (id = randomUUID(), scan = false) => {
    const verifier = secret()
    proofs.add(digest(verifier))
    const body = { name: 'iPhone', deviceId: id }
    const response = await call('pair/account', verifier, body, scan ? { 'X-OpenKey-Visual': scan === true ? '4' : scan } : {})
    return { response, body, verifier, poll: () => call('pair/status', verifier, {}) }
  }
  return { phone, calls, ads, dialogs, workspace, state, toggle, call, request, restart }
}

test('Account Phone discovery requires opt-in and published macOS presence. It never exposes pairing secrets.', async (t) => {
  const { phone, workspace, state, calls, ads, toggle, call, request, dialogs } = await fixture(t)
  assert.deepEqual(
    calls.map((item) => item.op),
    ['presence']
  )
  assert.equal(phone.status().account?.enabled, false)
  assert.equal((await request()).response.status, 404)
  for (const op of ['claimStudio', 'offerStudio', 'hideStudio', 'requestStudio', 'studioDirectory'])
    await assert.rejects(workspace.action(state.owner, { op }), /Unknown/)
  await toggle(true)
  assert.deepEqual(
    calls.map((item) => item.op),
    ['presence', 'presence', 'offerStudio']
  )
  assert.equal(calls[1].platform, 'macOS')
  const offer = calls[2]
  assert.match(offer.service, /^[a-f0-9-]{36}$/)
  assert.deepEqual(offer, { op: 'offerStudio', service: offer.service, fingerprint: phone.fingerprint })
  assert.deepEqual(ads.at(-1), [
    'dns-sd',
    '-R',
    'OpenKey-' + offer.service,
    '_openkey._tcp.',
    'local.',
    String(phone.settings.port),
  ])
  await workspace.announce()
  assert.deepEqual(calls.at(-1), offer)
  const { response, verifier, body, poll } = await request()
  assert.equal(response.status, 202)
  assert.match(response.code, /^\d{6}$/)
  assert.equal(dialogs[0].code, response.code)
  assert.deepEqual(calls.at(-1), { op: 'claimStudio', service: offer.service, challenge: digest(verifier) })
  assert.deepEqual(phone.status().pending, [])
  await assert.rejects(phone.configure('approve', body), /expired/)
  assert.deepEqual(await poll(), response)
  dialogs[0].resolve(true)
  const pair = await Promise.all([poll(), poll()])
  assert.deepEqual(pair.map((p) => p.status).sort(), [200, 401])
  const device = pair.find((p) => p.status === 200)
  assert.equal(device.deviceId, body.deviceId)
  assert.equal((await call('hello', device.token)).status, 200)
  assert.equal((await call('pair/account', verifier, body)).status, 401)
  assert.equal(dialogs.length, 1)
  const exposed = JSON.stringify([phone.status(), calls, ads, phone.settings, phone.devices])
  for (const value of [verifier, device.token, state.grant]) assert.equal(exposed.includes(value), false)
  assert.equal(JSON.stringify(phone.status()).includes(offer.service), false)
})

async function approved(f) {
  const { response, poll } = await f.request()
  assert.equal(response.status, 202)
  f.dialogs.at(-1).resolve(true)
  const device = await poll()
  assert.equal(device.status, 200)
  return device
}

test('Only the requesting iPhone can withdraw its pending approval and late approval cannot revive it', async (t) => {
  const f = await fixture(t)
  const { phone, toggle, call, request, dialogs, calls } = f
  const cancel = (proof, body = {}) => call('pair/account/cancel', proof, body)
  assert.equal((await cancel(secret())).status, 404)
  await toggle(true)
  const trusted = await approved(f)
  const qr = phone.pairLink()
  const manual = await call('pair', qr.secret, { name: 'Manual', deviceId: randomUUID() })
  const first = await request()
  const dialog = dialogs.at(-1)
  const count = calls.length
  for (const proof of [secret(), qr.secret, trusted.token]) assert.equal((await cancel(proof)).status, 401)
  assert.equal((await cancel(first.verifier, { extra: true })).status, 400)
  assert.equal((await cancel(first.verifier, [])).status, 400)
  assert.equal((await cancel(first.verifier, Buffer.alloc(0))).status, 400)
  assert.equal(dialog.signal.aborted, false)
  assert.deepEqual(await first.poll(), first.response)
  assert.deepEqual(await cancel(first.verifier), { status: 200 })
  assert.ok(dialog.signal.aborted)
  assert.equal((await first.poll()).status, 401)
  assert.deepEqual(await call('pair/status', qr.secret, {}), manual)
  assert.equal((await call('hello', trusted.token)).status, 200)
  assert.equal(calls.length, count)
  const next = await request()
  dialog.resolve(true)
  assert.equal((await cancel(first.verifier)).status, 401)
  assert.equal((await first.poll()).status, 401)
  assert.equal(dialogs.at(-1).signal.aborted, false)
  assert.deepEqual(await next.poll(), next.response)
  dialogs.at(-1).resolve(true)
  assert.equal((await next.poll()).status, 200)
  assert.equal((await cancel(next.verifier)).status, 401)
})

test('cancel during the account lookup releases the phone and prevents a late approval sheet', async t => {
  const { toggle, call, dialogs, state, request } = await fixture(t)
  await toggle(true)
  const started = Promise.withResolvers()
  const claim = Promise.withResolvers()
  state.claimStudio = () => {
    started.resolve()
    return claim.promise
  }
  const verifier = secret()
  const deviceId = randomUUID()
  const pending = call('pair/account', verifier, { name: 'iPhone', deviceId })
  await started.promise
  const wrong = await call('pair/account/cancel', secret(), {})
  const malformed = await call('pair/account/cancel', verifier, { extra: true })
  const canceled = await call('pair/account/cancel', verifier, {})
  claim.resolve(Response.json({ accepted: true }))
  const result = await pending
  assert.equal(wrong.status, 401)
  assert.equal(malformed.status, 400)
  assert.equal(canceled.status, 200)
  assert.equal(result.status, 401)
  assert.equal(dialogs.length, 0)
  delete state.claimStudio
  assert.equal((await request(deviceId)).response.status, 202)
  dialogs[0].resolve(false)
})

test('Malformed or rejected proofs, unavailable account, concurrent verification and native denial never grant access', async (t) => {
  const { toggle, request, call, dialogs, state, calls, workspace, phone } = await fixture(t)
  state.presence = () => Response.json({}, { status: 503 })
  await toggle(true)
  assert.equal(
    calls.some((item) => item.op === 'offerStudio'),
    false
  )
  assert.equal((await request()).response.status, 404)
  delete state.presence
  state.offerStudio = () => Response.json({ available: 'yes' })
  await workspace.announce()
  assert.equal(phone.status().account.ready, false)
  delete state.offerStudio
  await workspace.announce()
  assert.equal((await request('wrong')).response.status, 400)
  assert.equal((await call('pair/account', 'short', {})).status, 401)
  assert.equal(
    calls.some((item) => item.op === 'claimStudio'),
    false
  )
  state.claimStudio = () => Response.json({ accepted: true, error: true })
  assert.equal((await request()).response.status, 401)
  state.claimStudio = () => Response.json({}, { status: 503 })
  assert.equal((await request()).response.status, 401)
  assert.equal(dialogs.length, 0)
  const check = Promise.withResolvers()
  const started = Promise.withResolvers()
  state.claimStudio = () => {
    started.resolve()
    return check.promise
  }
  const id = randomUUID()
  const first = request(id)
  await started.promise
  assert.equal((await request(id)).response.status, 429)
  check.resolve(Response.json({ accepted: true }))
  const pairing = await first
  assert.equal(pairing.response.status, 202)
  assert.equal((await request(id)).response.status, 429)
  dialogs[0].resolve(false)
  assert.equal((await pairing.poll()).status, 401)
  assert.equal(phone.devices.length, 0)
  state.claimStudio = () => Response.json({}, { status: 403 })
  assert.equal((await request()).response.status, 401)
  assert.equal(phone.status().account, undefined)
  assert.equal(dialogs.length, 1)
})

test('Owner switches discard a pending claim, device access, open streams and stale setting changes, preserving QR pairings', async (t) => {
  const f = await fixture(t)
  const { workspace, phone, toggle, request, call, state, calls, ads } = f
  const manual = phone.pairLink()
  const body = { name: 'Manual', deviceId: randomUUID() }
  assert.equal((await call('pair', manual.secret, body)).status, 202)
  await phone.configure('approve', body)
  const qr = await call('pair/status', manual.secret, {})
  await toggle(true)
  const before = phone.status().account
  assert.equal((await request(body.deviceId)).response.status, 401)
  const device = await approved(f)
  let ended = 0
  phone.streams.set(device.deviceId, new Set([{ end: () => ended++ }]))
  const check = Promise.withResolvers()
  const started = Promise.withResolvers()
  state.claimStudio = () => {
    started.resolve()
    return check.promise
  }
  const late = request()
  await started.promise
  workspace.connect(randomUUID(), 'oks1.' + secret())
  check.resolve(Response.json({ accepted: true }))
  assert.equal((await late).response.status, 401)
  assert.equal(ended, 1)
  assert.equal((await call('hello', device.token)).status, 401)
  assert.equal((await call('hello', qr.token)).status, 200)
  assert.equal(phone.status().account.enabled, false)
  assert.deepEqual(
    phone.devices.map((item) => item.id),
    [body.deviceId]
  )
  assert.equal(ads.at(-1)[2], 'OpenKey Studio')
  assert.equal(
    calls.some((item) => item.op === 'hideStudio'),
    true
  )
  await assert.rejects(phone.configure('account-access', { session: before.session, enabled: true }))
  delete state.claimStudio
  await toggle(true)
  const pending = await request()
  const dialog = f.dialogs.at(-1)
  workspace.logout()
  assert.ok(dialog.signal.aborted)
  dialog.resolve(true)
  assert.equal((await pending.poll()).status, 401)
  assert.equal((await call('hello', qr.token)).status, 200)
  assert.equal(phone.status().account, undefined)
})

test('Saved approval resumes only on the exact grant after fresh presence and expires on logout or rotation', async (t) => {
  const f = await fixture(t)
  const { calls, toggle, call, restart, workspace, state } = f
  await toggle(true)
  const device = await approved(f)
  const old = calls.findLast((item) => item.op === 'offerStudio')
  state.presence = () => Response.json({}, { status: 503 })
  const restored = await restart()
  assert.equal(restored.status().account.ready, false)
  assert.equal((await call('hello', device.token)).status, 503)
  delete state.presence
  await workspace.announce()
  assert.notEqual(calls.at(-1).service, old.service)
  assert.equal((await call('hello', device.token)).status, 200)
  assert.equal(f.dialogs.length, 1)
  state.now += 90001
  assert.equal((await call('hello', device.token)).status, 503)
  await workspace.announce()
  assert.equal((await call('hello', device.token)).status, 200)
  state.grant = 'oks1.' + secret()
  const rotated = await restart()
  assert.equal(rotated.status().account.enabled, false)
  await toggle(true)
  assert.equal((await call('hello', device.token)).status, 401)
  const newDevice = await approved(f)
  state.presence = () => Response.json({}, { status: 401 })
  await workspace.announce()
  assert.equal((await call('hello', newDevice.token)).status, 401)
  assert.equal(rotated.devices.length, 0)
})

test('Account approval cannot elevate access and disabling it invalidates delayed turns and late dialogs', async (t) => {
  const f = await fixture(t)
  const { phone, toggle, call, request, dialogs, calls } = f
  await toggle(true)
  const device = await approved(f)
  const offer = calls.findLast((item) => item.op === 'offerStudio')
  let elevated = 0,
    queued = 0
  phone.grantFullAccess = () => {
    elevated++
    return { token: 'test' }
  }
  phone.queue = {
    send() {
      queued++
    },
  }
  const turn = { text: 'test', model: 'fixture' }
  const result = await call('chats', device.token, { ...turn, permission: 'full-access' })
  assert.equal(result.status, 403)
  assert.equal(elevated, 0)
  const prepared = Promise.withResolvers()
  const started = Promise.withResolvers()
  phone.agent.tools = {
    skills() {
      started.resolve()
      return prepared.promise
    },
  }
  const pending = await request()
  const dialog = dialogs.at(-1)
  // A plain turn no longer scans Mac skills. Select a real delayed lookup
  // so this continues to exercise revocation while a send is in flight.
  const sending = call('chats', device.token, { ...turn, skillIds: ['delayed'] })
  await Promise.race([started.promise, sending.then(() => assert.fail('skipped skill lookup'))])
  await toggle(false)
  prepared.resolve([{ id: 'delayed' }])
  assert.equal((await sending).status, 401)
  assert.equal(queued, 0)
  assert.equal(calls.at(-1).op, 'hideStudio')
  assert.ok(dialog.signal.aborted)
  dialog.resolve(true)
  assert.equal((await pending.poll()).status, 401)
  await toggle(true)
  assert.notEqual(calls.at(-1).service, offer.service)
  assert.equal((await call('hello', device.token)).status, 401)
  await approved(f)
  await phone.configure('stop')
  await tick()
  assert.equal(phone.devices.length, 0)
  assert.equal(phone.settings.accountScope, undefined)
  assert.equal(calls.at(-1).op, 'hideStudio')
})


test('same-account discovery starts with confirmed Mac presence and respects both opt-outs', async (t) => {
  const f = await fixture(t, null)
  const {phone, state, workspace, dialogs, toggle, request} = f
  assert.equal(phone.status().account.ready, true)
  assert.equal(phone.devices.length, 0)
  const first = await request()
  assert.equal(first.response.status, 202)
  assert.equal(phone.devices.length, 0)
  dialogs.at(-1).resolve(false)
  await tick()
  assert.equal((await first.poll()).status, 401)
  await toggle(false)
  await workspace.announce()
  assert.equal(phone.status().account.enabled, false)
  await toggle(true)
  assert.equal(phone.status().account.ready, true)
  await phone.configure('stop')
  await workspace.announce()
  assert.equal(phone.status().enabled, false)
  workspace.disconnect()
  workspace.connect(state.owner, state.grant)
  await tick()
  assert.equal(phone.status().enabled, false)
})

test('macOS account listener starts without a manual QR session and closes on sign-out', async (t) => {
  const {phone, workspace} = await fixture(t, null)
  await phone.stop()
  phone.settings.port = 0
  await workspace.announce()
  assert.equal(phone.status().account.ready, true)
  assert.equal(phone.settings.enabled, false)
  workspace.disconnect()
  assert.equal(phone.status().enabled, false)
})

test('a Mac signed in without Wi-Fi offers the account as soon as an interface returns', async (t) => {
  const { phone, workspace, calls, dialogs } = await fixture(t, null)
  await phone.stop()
  phone.settings.port = 0
  phone.addresses = () => []
  await workspace.announce()
  assert.equal(phone.status().account.ready, false)
  calls.length = 0
  phone.addresses = () => ['127.0.0.1']
  await phone.refreshListeners()
  await tick()
  assert.equal(phone.status().account.ready, true)
  assert.deepEqual(calls.map((row) => row.op), ['presence', 'offerStudio'])
  assert.equal(dialogs.length, 0)
  assert.equal(phone.devices.length, 0)
})

test('temporary Keychain lock pauses a paired phone until the same grant has fresh presence', async (t) => {
  const f = await fixture(t, null)
  const { phone, workspace, state, call, dialogs } = f
  phone.settings.enabled = true
  const device = await approved(f)
  workspace.disconnect({ preserveDevices: true })
  assert.equal(phone.status().account, undefined)
  assert.equal((await call('hello', device.token)).status, 503)
  state.presence = () => Response.json({}, { status: 503 })
  workspace.connect(state.owner, state.grant)
  await tick()
  assert.equal((await call('hello', device.token)).status, 503)
  delete state.presence
  await workspace.announce()
  assert.equal((await call('hello', device.token)).status, 200)
  assert.equal(dialogs.length, 1)
  workspace.disconnect({ preserveDevices: true })
  workspace.logout()
  assert.equal((await call('hello', device.token)).status, 401)
})

test('temporary Keychain lock closes the automatic listener without forgetting the phone', async (t) => {
  const f = await fixture(t, null)
  const { phone, workspace, state, call } = f
  await phone.stop()
  phone.settings.port = 0
  await workspace.announce()
  const device = await approved(f)
  workspace.disconnect({ preserveDevices: true })
  assert.equal(phone.network, null)
  assert.equal(phone.devices.length, 1)
  const announce = t.mock.method(workspace, 'announce')
  workspace.connect(state.owner, state.grant)
  await announce.mock.calls.at(-1).result
  assert.equal((await call('hello', device.token)).status, 200)
  workspace.disconnect({ preserveDevices: true })
  workspace.connect(state.owner, 'oks1.' + secret())
  await announce.mock.calls.at(-1).result
  assert.equal((await call('hello', device.token)).status, 401)
})

test('two iPhones share a Mac with separate approvals, credentials and revocation', async (t) => {
  const { toggle, request, call, dialogs, phone } = await fixture(t)
  await toggle(true)
  const requests = await Promise.all([request(), request()])
  for (const r of requests) assert.equal(r.response.status, 202)
  assert.notEqual(requests[0].response.code, requests[1].response.code)
  assert.equal(dialogs.length, 1)
  const first = requests.find((r) => r.response.code === dialogs[0].code)
  const second = requests.find((r) => r !== first)
  dialogs[0].resolve(true)
  const one = await first.poll()
  assert.equal(one.status, 200)
  assert.deepEqual(await second.poll(), second.response)
  assert.equal(dialogs[1].code, second.response.code)
  dialogs[1].resolve(true)
  const two = await second.poll()
  assert.equal(two.status, 200)
  assert.notEqual(one.token, two.token)
  for (const d of [one, two]) assert.equal((await call('hello', d.token)).status, 200)
  await phone.configure('remove', { id: one.deviceId })
  assert.equal((await call('hello', one.token)).status, 401)
  assert.equal((await call('hello', two.token)).status, 200)
})

test('withdrawing a queued iPhone skips its sheet and sign-out invalidates the whole queue', async (t) => {
  const { toggle, request, call, dialogs, workspace } = await fixture(t)
  await toggle(true)
  const a = await request(), b = await request(), c = await request()
  assert.equal((await call('pair/account/cancel', b.verifier, {})).status, 200)
  dialogs[0].resolve(false)
  assert.equal((await a.poll()).status, 401)
  assert.equal(dialogs[1].code, c.response.code)
  const d = await request()
  workspace.disconnect()
  assert.equal(dialogs[1].signal.aborted, true)
  dialogs[1].resolve(true)
  for (const r of [b, c, d]) assert.equal((await r.poll()).status, 401)
  assert.equal(dialogs.length, 2)
})

test('built-in remote access starts after account approval, disconnects on opt-out and revocation', async (t) => {
  const f = await fixture(t)
  const { state, phone, toggle, calls, workspace } = f
  let cancels = 0
  state.studioListen = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('{"ready":true}\n')) },
    cancel() { cancels++ },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  await toggle(true)
  assert.equal(phone.status().account.remoteEnabled, true)
  assert.equal(phone.status().account.remoteReady, false)
  assert.equal(calls.filter(r => r.op === 'studioListen').length, 0)
  const device = await approved(f)
  const { session } = phone.status().account
  await tick()
  assert.equal(phone.status().account.remoteReady, true)
  const listen = calls.find(r => r.op === 'studioListen')
  assert.deepEqual(listen, { op: 'studioListen', role: 'mac', service: phone.account.service.id })
  const old = phone.account.remote.signal
  await assert.rejects(phone.configure('remote-access', { session: randomUUID(), enabled: false }))
  await phone.configure('remote-access', { session, enabled: false })
  assert.equal(old.aborted, true)
  assert.equal(phone.status().account.remoteReady, false)
  assert.equal((await f.call('hello', device.token)).status, 200)
  await workspace.announce()
  assert.equal(calls.filter(r => r.op === 'studioListen').length, 1)
  await phone.configure('remote-access', { session, enabled: true })
  await tick()
  assert.equal(phone.status().account.remoteReady, true)
  const resumed = phone.account.remote.signal
  phone.remove(device.deviceId)
  assert.equal(resumed.aborted, true)
  assert.equal(phone.status().account.remoteReady, false)
  assert.equal((await f.call('hello', device.token)).status, 401)
  await approved(f)
  const active = phone.account.remote.signal
  workspace.disconnect()
  assert.equal(active.aborted, true)
  await tick()
  assert.equal(cancels, 3)
})

test('a returning interface wakes a disconnected relay without replacing a healthy one', async t => {
  const f = await fixture(t)
  const { phone, toggle, state } = f
  let attempts = 0
  state.studioListen = () => {
    if (++attempts === 1) return Response.json({}, { status: 503 })
    return new Response(new ReadableStream({
      start(stream) { stream.enqueue(Buffer.from('{"ready":true}\n')) },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  }
  await toggle(true)
  const device = await approved(f)
  await tick()
  assert.equal(phone.status().account.remoteReady, false)
  for (let i = 0; i < 2; i++) {
    phone.addresses = () => []
    await phone.refreshListeners()
    phone.addresses = () => ['127.0.0.1']
    await phone.refreshListeners()
    await tick()
    assert.equal(phone.status().account.remoteReady, true)
    assert.equal(attempts, 2)
    assert.equal((await f.call('hello', device.token)).status, 200)
  }
})

test('remote relay accepts pinned HTTPS only from already approved account devices', { timeout: 8000 }, async (t) => {
  const tls = require('node:tls')
  const { Duplex } = require('node:stream')
  const { once } = require('node:events')
  const f = await fixture(t)
  const { state, phone, toggle, call } = f
  const peer = randomUUID()
  const connections = new Map()
  const frames = []
  let controller
  state.studioListen = () => new Response(new ReadableStream({
    start(stream) {
      controller = stream
      stream.enqueue(Buffer.from('{"rea'))
      stream.enqueue(Buffer.from('dy":true}\n{"ping":true}\n'))
    },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  state.studioFrame = () => {
    const row = f.calls.at(-1)
    assert.equal(row.peer, peer)
    const [kind, id, seq, bytes] = row.frame.split(':')
    const client = connections.get(id)
    if (kind === 'ready') client.resolve()
    if (kind === 'data') {
      assert.equal(seq, String(client.next++))
      const chunk = Buffer.from(bytes, 'base64')
      frames.push(chunk)
      client.stream.push(chunk)
    }
    if (kind === 'end') client.stream.push(null)
    return Response.json({ sent: true })
  }
  await toggle(true)
  const device = await approved(f)
  const qr = phone.pairLink()
  const other = { name: 'Manual', deviceId: randomUUID() }
  assert.equal((await call('pair', qr.secret, other)).status, 202)
  await phone.configure('approve', other)
  const manual = await call('pair/status', qr.secret, {})
  assert.equal((await call('hello', manual.token)).status, 200)
  async function request(token, path = '/v1/hello') {
    const id = randomUUID()
    const inbound = frame => controller.enqueue(Buffer.from(JSON.stringify({ peer, frame }) + '\n'))
    let next = 0
    const stream = new Duplex({
      read() {},
      write(bytes, encoding, done) {
        frames.push(bytes)
        inbound('data:' + id + ':' + next++ + ':' + bytes.toString('base64'))
        done()
      },
    })
    const ready = Promise.withResolvers()
    connections.set(id, { ...ready, next: 0, stream })
    inbound('open:' + id)
    await ready.promise
    const socket = tls.connect({
      socket: stream, ca: phone.network.tls.cert, servername: 'studio.test',
      checkServerIdentity: (_, cert) => digest(cert.raw) === phone.fingerprint ? undefined : Error('Wrong pin'),
    })
    try {
      await once(socket, 'secureConnect')
      const req = https.request({
        path, hostname: 'studio.test', createConnection: () => socket,
        headers: { authorization: 'Bearer ' + token, connection: 'close' },
      })
      const response = once(req, 'response')
      req.end()
      const [res] = await response
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      return [res.statusCode, Buffer.concat(chunks).toString()]
    } finally {
      inbound('end:' + id)
      socket.destroy()
    }
  }
  const [status, body] = await request(device.token)
  assert.equal(status, 200)
  assert.equal(JSON.parse(body).protocol, 1)
  assert.equal((await request(manual.token))[0], 401)
  assert.equal((await request(secret()))[0], 401)
  assert.equal((await request(device.token, '/v1/pair/status'))[0], 401)
  for (const value of [device.token, manual.token, '/v1/hello', 'Bearer ', 'privateRoutes'])
    assert.equal(Buffer.concat(frames).includes(value), false)
})

test('a legacy optical reader gets number matching, never an incompatible scan', async t => {
  const { request, dialogs, toggle } = await fixture(t)
  await toggle(true)
  const old = await request(randomUUID(), '1')
  assert.equal(old.response.status, 202)
  assert.match(old.response.code, /^[0-9]{6}$/)
  assert.equal(old.response.visual, undefined)
  assert.equal((await old.poll()).token, undefined)
  dialogs[0].resolve(false)
  await tick()
  assert.equal((await old.poll()).status, 401)
})

test('scan is request-specific, requires Mac approval, and is consumed once', async t => {
  const { toggle, request, call, dialogs, calls } = await fixture(t)
  await toggle(true)
  const a = await request(randomUUID(), true)
  const b = await request(randomUUID(), true)
  const { visual } = dialogs[0]
  assert.match(a.response.visual, /^[0-9A-F]{12}$/)
  assert.match(visual.image, new RegExp('^OK1:' + a.response.visual + ':[0-9A-F]{32}$'))
  assert.notEqual(a.response.visual, b.response.visual)
  assert.equal(JSON.stringify([calls, a.response]).includes(visual.image), false)
  const proof = { visual: visual.image }
  assert.equal((await call('pair/status', b.verifier, proof)).status, 400)
  assert.equal((await call('pair/status', a.verifier, { ...proof, fallback: true })).status, 400)
  assert.equal((await a.poll()).verified, undefined)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await call('pair/status', a.verifier, proof), { status: 202, code: a.response.code, verified: true })
  }
  let reveal
  visual.epoch = Date.now() - 3645
  let prepared = false
  visual.prepareGrant = () => { prepared = true }
  visual.onGrant = time => { reveal = time }
  assert.equal(await visual.result, 'scan')
  assert.equal((await call('pair/status', a.verifier, { fallback: true })).status, 400)
  assert.equal((await a.poll()).token, undefined)
  dialogs[0].resolve(true)
  await tick()
  const grant = await a.poll()
  assert.equal(grant.status, 200)
  assert.equal(grant.revealAt, grant.serverTime + 850)
  assert.equal(grant.revealAt, reveal)
  assert.equal(grant.scanMS, grant.revealAt - visual.epoch)
  assert.equal(prepared, true)
  assert.equal((await a.poll()).status, 401)
  assert.equal((await call('pair/status', b.verifier, proof)).status, 400)
  dialogs[1].resolve(true)
  await tick()
  assert.equal((await b.poll()).status, 401)
})

test('a second phone waits for the first reveal and the grant uses elapsed scan time', async t => {
  const { toggle, request, call, dialogs } = await fixture(t)
  await toggle(true)
  const first = await request(randomUUID(), true)
  const second = await request(randomUUID(), true)
  const { visual } = dialogs[0]
  const closed = Promise.withResolvers()
  visual.closed = closed.promise
  visual.startedAt = performance.now() - 3645
  visual.epoch = Date.now() - 120000
  let scanMS
  visual.onGrant = (_, elapsed) => { scanMS = elapsed }
  assert.equal((await call('pair/status', first.verifier, { visual: visual.image })).verified, true)
  dialogs[0].resolve(true)
  await tick()
  assert.equal(dialogs.length, 1)
  const grant = await first.poll()
  assert.equal(grant.status, 200)
  assert.ok(Number.isSafeInteger(grant.serverProcessingMS) && grant.serverProcessingMS >= 0)
  assert.ok(grant.scanMS >= 4494 && grant.scanMS < 65000)
  assert.equal(grant.scanMS, scanMS)
  assert.equal(dialogs.length, 1)
  closed.resolve()
  await tick()
  assert.equal(dialogs[1].code, second.response.code)
  dialogs[1].resolve(false)
})

test('explicit visual fallback still requires code approval and respects cancellation', async t => {
  const { toggle, request, call, dialogs } = await fixture(t)
  await toggle(true)
  const a = await request(randomUUID(), true)
  const proof = { visual: dialogs[0].visual.image }
  const fallback = await call('pair/status', a.verifier, { fallback: true })
  assert.deepEqual(fallback, { status: 202, code: a.response.code, fallback: true })
  assert.equal(await dialogs[0].visual.result, 'code')
  assert.equal((await call('pair/status', a.verifier, proof)).status, 400)
  assert.equal((await call('pair/account/cancel', a.verifier, {})).status, 200)
  dialogs[0].resolve(true)
  await tick()
  assert.equal((await a.poll()).status, 401)
  const b = await request(randomUUID(), true)
  await call('pair/status', b.verifier, { fallback: true })
  dialogs[1].resolve(true)
  await tick()
  assert.equal((await b.poll()).status, 200)
})

test('three invalid images retire only their pending device request', async t => {
  const { toggle, request, call, dialogs } = await fixture(t)
  await toggle(true)
  const a = await request(randomUUID(), true)
  const b = await request(randomUUID(), true)
  const original = dialogs[0].visual.image
  for (const expected of [400,400,401]) {
    const result = await call('pair/status', a.verifier, { visual: 'wrong' })
    assert.equal(result.status, expected)
  }
  assert.equal(dialogs[0].signal.aborted, true)
  assert.equal((await call('pair/status', a.verifier, { visual: original })).status, 401)
  dialogs[0].resolve(true)
  await tick()
  assert.equal((await b.poll()).status, 202)
  assert.equal((await call('pair/status', b.verifier, { visual: original })).status, 400)
  dialogs[1].resolve(false)
})
