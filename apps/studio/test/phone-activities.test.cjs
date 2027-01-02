const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http2 = require('node:http2')
const { createHash, generateKeyPairSync, randomUUID } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')
const { Phone } = require('../main/phone.cjs')
const { APNs } = require('../main/apns.cjs')

const now = 1_800_000_000_123
const threadId = 'private-thread'
const registration = {
  environment: 'production',
  apnsToken: 'ab'.repeat(32),
  events: ['approval', 'agent/completed'],
}
const route = '/push/activity'

async function fixture(t, configured = true) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-activity-'))
  const chat = { id: threadId, project: 'project' }
  const bot = { id: 'private-agent', name: 'Private Name' }
  const deliveries = []
  const phone = new Phone({
    dir, platform: 'test',
    library: { data: { projects: [], chats: [chat] }, chat: (id) => id === chat.id && chat },
    agent: { active: new Map(), history: () => [] },
    crew: { of: () => bot, conversation: () => chat, list: () => [bot] },
    plugins: () => [], models: () => [], queue: { rows: new Map() },
    apns: {
      close() {},
      async send(device, payload) {
        deliveries.push({ token: device.token, environment: device.environment, payload })
        return { status: 200 }
      },
    },
  })
  t.after(async () => {
    await phone.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  phone.addresses = () => []
  phone.opening = {} // Simulate the lifetime of the listener serving the authenticated request.
  phone.pushKey = configured ? 'fixture' : ''
  phone.settings.pushKeyId = 'fixture'
  const bearer = 'x'.repeat(43)
  const device = { id: 'phone', tokenSha256: createHash('sha256').update(bearer).digest('hex') }
  phone.devices = [device]
  const call = async (url, body, token = bearer) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    req.url = '/v1' + url
    req.method = body ? 'POST' : 'GET'
    req.headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
    const res = new EventEmitter()
    res.setHeader = res.write = () => {}
    res.writeHead = (status) => { res.status = status }
    res.end = (data) => { res.data = data && JSON.parse(data); res.emit('close') }
    await phone.handle(req, res)
    return res
  }
  const emit = (method, params, id) => phone.event({ method, id, params: { threadId, turnId: 'current', ...params } })
  const start = () => {
    phone.agent.active.set(threadId, new AbortController())
    emit('turn/started')
  }
  const body = {
    registrationId: randomUUID().toUpperCase(),
    activityToken: 'de'.repeat(40),
    environment: 'production',
    threadId,
    startedAt: now / 1000 - 978307200,
  }
  if (configured) assert.equal((await call('/push', registration)).status, 200)
  const live = () => deliveries.filter((row) => row.payload.aps.event)
  const tick = (ms) => t.mock.timers.tick(ms)
  return { phone, call, start, emit, body, tick, live, deliveries, device }
}

test('Live Activities require configured push, paired authorization, opt-in and a current turn', async (t) => {
  const { phone, body, call, start, device } = await fixture(t, false)
  assert.ok(!(await call('/hello')).data.capabilities.includes('liveActivityPush'))
  assert.equal((await call(route, body)).status, 404)
  phone.pushKey = 'fixture'
  assert.ok((await call('/hello')).data.capabilities.includes('liveActivityPush'))
  assert.equal((await call(route, body, 'wrong')).status, 401)
  assert.equal((await call(route, body)).status, 403)
  await call('/push', { ...registration, events: ['approval'] })
  assert.equal((await call(route, body)).status, 403)
  await call('/push', registration)
  assert.equal((await call(route, body)).status, 409)
  phone.agent.active.set(threadId, new AbortController())
  assert.equal((await call(route, body)).status, 409)
  start()
  assert.equal((await call(route, { ...body, environment: 'sandbox' })).status, 403)
  assert.equal((await call(route, body)).status, 200)
  assert.ok(!fs.readFileSync(phone.devicesFile, 'utf8').includes(body.activityToken))
  assert.ok(!JSON.stringify(phone.status()).includes(body.activityToken))
  device.accountScope = 'different-account'
  assert.equal((await call(route, body)).status, 401)
})

test('Activity registration validates the private wire format without disclosing a token', async (t) => {
  const { call, body, start } = await fixture(t)
  start()
  for (const invalid of [
    { activityToken: '' }, { activityToken: 'a' }, { activityToken: 'gg' },
    { activityToken: 'ab'.repeat(513) }, { activityToken: registration.apnsToken },
    { registrationId: 'wrong' }, { startedAt: null }, { startedAt: now },
    { startedAt: body.startedAt - 8 * 3600 }, { threadId: '' }, { threadId: 'é'.repeat(129) },
    { text: 'private' }, { activityToken: null },
  ]) {
    const result = await call(route, { ...body, ...invalid })
    assert.equal(result.status, 400)
    assert.ok(!JSON.stringify(result.data).includes(body.activityToken))
  }
})

test('Activity progress waits for the last SSE disconnect, coalesces changes and sends only generic stages', async (t) => {
  const { body, call, emit, live, tick, start } = await fixture(t)
  start()
  const a = await call('/events')
  const b = await call('/events')
  const tool = (id, operation) => ({ item: { id, type: 'commandExecution', operation, command: 'private' } })
  emit('item/started', tool('one', 'websearch'))
  assert.equal((await call(route, body)).status, 200)
  a.end()
  tick(8000)
  assert.equal(live().length, 0)
  b.end()
  tick(1000)
  const first = live()[0]
  assert.equal(first.token, body.activityToken)
  assert.equal(first.environment, body.environment)
  const stamp = first.payload.aps.timestamp
  assert.deepEqual(first.payload, { aps: {
    timestamp: stamp, event: 'update', 'stale-date': stamp + 300,
    'content-state': { startedAt: body.startedAt, count: 1, phase: 'working', step: 'researching' },
  } })
  emit('item/started', tool('two', 'test'))
  emit('item/started', tool('three', 'edit'))
  emit('item/completed', tool('two', 'test'))
  emit('item/agentMessage/delta', { turnId: 'previous', delta: 'private' })
  tick(1000)
  assert.equal(live().length, 1)
  tick(6000)
  assert.equal(live().at(-1).payload.aps['content-state'].step, 'coding')
  emit('approval', { threadId, requestId: 'request', title: 'private' }, 'request')
  tick(6000)
  assert.deepEqual(live().at(-1).payload.aps['content-state'], { phase: 'attention', count: 1, startedAt: body.startedAt })
  emit('approval/resolved', { requestId: 'request' })
  for (let i = 0; i < 100; i++) emit('item/agentMessage/delta', { delta: 'private' })
  tick(6000)
  assert.equal(live().length, 4)
  assert.equal(live().at(-1).payload.aps['content-state'].step, 'writing')
  assert.ok(!JSON.stringify(live()).toLowerCase().includes('private'))
  const foreground = await call('/events')
  emit('item/started', tool('four', 'unknown-private-operation'))
  tick(120000)
  assert.equal(live().length, 4)
  foreground.end()
  tick(1000)
  assert.equal(live().at(-1).payload.aps['content-state'].step, 'running')
})

test('A late push failure cannot retry or withdraw a newer update on the same registration', async (t) => {
  const { phone, call, body, start, emit, live, tick } = await fixture(t)
  const pending = Promise.withResolvers()
  const sender = phone.apns.send
  let retry
  phone.apns.send = (_device, _payload, _kind, valid) => {
    retry = valid
    return pending.promise
  }
  start()
  await call(route, body)
  tick(1000)
  assert.equal(retry(), true)
  phone.apns.send = sender
  emit('item/agentMessage/delta', { delta: 'private' })
  tick(6000)
  assert.equal(live().at(-1).payload.aps['content-state'].step, 'writing')
  assert.equal(retry(), false)
  pending.resolve({ status: 410 })
  await pending.promise
  emit('turn/completed', { turn: { status: 'completed' } })
  assert.equal(live().at(-1).payload.aps.event, 'end')
})

test('Activity replacement and rotation reject stale withdrawals and APNs responses', async (t) => {
  const { phone, call, body, start, emit, live, tick, device } = await fixture(t)
  const pending = Promise.withResolvers()
  const sender = phone.apns.send
  phone.apns.send = () => pending.promise
  start()
  await call(route, body)
  tick(1000)
  phone.apns.send = sender
  const next = { ...body, registrationId: randomUUID(), activityToken: 'cd'.repeat(36), startedAt: body.startedAt + 1 }
  assert.equal((await call(route, next)).status, 200)
  assert.equal((await call(route, body)).status, 409)
  assert.equal((await call(route, { registrationId: body.registrationId, activityToken: null })).status, 200)
  pending.resolve({ status: 410 })
  await pending.promise
  tick(1000)
  assert.equal(live().at(-1).token, next.activityToken)
  const rotated = { ...next, activityToken: '14'.repeat(32) }
  assert.equal((await call(route, rotated)).status, 200)
  tick(1000)
  assert.equal(live().at(-1).token, rotated.activityToken)
  assert.equal((await call(route, { registrationId: next.registrationId, activityToken: null })).status, 200)
  emit('turn/completed', { turn: { status: 'completed' } })
  assert.equal(live().length, 2)
  assert.equal(device.push.token, registration.apnsToken)
})

test('A busy sequence of tools cannot indefinitely postpone progress, and unchanged work stays fresh', async (t) => {
  const { body, call, start, emit, tick, live } = await fixture(t)
  start()
  await call(route, body)
  for (let i = 0; i < 20; i++) {
    emit('item/started', { item: { type: 'toolCall', id: String(i), operation: i % 2 ? 'read' : 'test' } })
    tick(100)
  }
  assert.equal(live().length, 1)
  tick(6000)
  assert.equal(live().at(-1).payload.aps['content-state'].step, 'reading')
  tick(75000)
  assert.equal(live().length, 3)
  assert.ok(live()[2].payload.aps.timestamp < live()[1].payload.aps['stale-date'])
  emit('turn/completed', { turn: { status: 'completed' } })
  assert.ok(live().at(-1).payload.aps.timestamp > live()[2].payload.aps.timestamp)
})

test('A rejected activity token retires only the activity channel, and account loss blocks pending updates', async (t) => {
  const { phone, device, body, call, start, emit, tick, live } = await fixture(t)
  start()
  await call(route, body)
  const sender = phone.apns.send
  let authorize
  phone.apns.send = async (target, payload, type, retry) => {
    assert.equal(type, 'liveactivity')
    authorize = retry
    await sender(target, payload)
    return { status: 410 }
  }
  tick(1000)
  assert.equal(authorize(), true)
  await new Promise((done) => setImmediate(done))
  assert.equal(authorize(), false)
  assert.equal(device.push.token, registration.apnsToken)
  tick(90000)
  assert.equal(live().length, 1)
  phone.apns.send = sender
  await call(route, body)
  device.accountScope = 'expired'
  tick(1000)
  emit('turn/completed', { turn: { status: 'completed' } })
  assert.equal(live().length, 1)
})

test('An SSE-connected device gets no remote end or later update after a foreground completion', async (t) => {
  const { body, call, start, emit, tick, deliveries } = await fixture(t)
  start()
  const stream = await call('/events')
  await call(route, body)
  emit('turn/completed', { turn: { status: 'completed' } })
  stream.end()
  tick(125000)
  assert.equal(deliveries.length, 0)
})

test('Activity tokens expire and are cleared on revocation, opt-out, re-registration and replaced runs', async (t) => {
  const { phone, call, body, start, emit, tick, live, device } = await fixture(t)
  const finish = () => emit('turn/completed', { turn: { status: 'completed' } })
  start()
  await call(route, { ...body, startedAt: body.startedAt - 8 * 3600 + 1 })
  tick(2000)
  const count = live().length
  finish()
  assert.equal(live().length, count)
  for (const clear of [
    () => call('/push', registration),
    () => call('/push', { ...registration, apnsToken: null, events: [] }),
    () => phone.closeDevice(device.id),
    () => start(),
    () => phone.remove(device.id),
  ]) {
    start()
    await call('/push', registration)
    assert.equal((await call(route, body)).status, 200)
    await clear()
    tick(1000)
    finish()
    assert.equal(live().length, count)
  }
})

test('Activity endings match only the recorded execution and never include result or error text', async (t) => {
  const { call, start, emit, body, live, tick, deliveries } = await fixture(t)
  for (const [status, phase] of [['completed', 'completed'], ['interrupted', 'stopped'], ['failed', 'failed']]) {
    start()
    await call(route, body)
    const count = live().length
    emit('turn/completed', { turnId: 'previous', turn: { status: 'completed' } })
    assert.equal(live().length, count)
    emit('turn/completed', { turn: { status, text: 'private', ...(status === 'failed' && { error: 'private' }) } })
    const stamp = Math.floor(Date.now() / 1000)
    assert.deepEqual(live().at(-1).payload, { aps: {
      timestamp: stamp, event: 'end', 'dismissal-date': stamp + 8,
      'content-state': { phase, count: 0, startedAt: body.startedAt },
    } })
    assert.ok(deliveries.some((row) => row.payload.event === 'agent/completed'))
    assert.equal((await call(route, body)).status, 409)
    tick(125000)
    assert.equal(live().length, count + 1)
  }
})

test('APNs uses the ActivityKit topic and priority through a provider refresh, without changing alert delivery', async (t) => {
  const server = http2.createServer()
  const requests = []
  server.on('stream', (stream, headers) => {
    requests.push(headers)
    stream.resume()
    stream.on('end', () => {
      const refresh = requests.length === 1
      stream.respond({ ':status': refresh ? 403 : 200 })
      stream.end(refresh ? '{"reason":"ExpiredProviderToken"}' : '{}')
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const sender = new APNs({
    endpoint: 'http://127.0.0.1:' + server.address().port,
    privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
    keyId: 'fixture', now: () => now,
  })
  t.after(async () => {
    sender.close()
    await new Promise((done) => server.close(done))
  })
  const target = { environment: 'sandbox', token: 'ae'.repeat(32) }
  await sender.send(target, { aps: { event: 'update' } }, 'liveactivity')
  await sender.send(target, { aps: { event: 'end' } }, 'liveactivity')
  await sender.send(target, { aps: { alert: 'test' } })
  assert.equal(requests.length, 4)
  for (const row of requests.slice(0, 3)) {
    assert.equal(row['apns-topic'], 'com.nrth.openkey.push-type.liveactivity')
    assert.equal(row['apns-push-type'], 'liveactivity')
    assert.equal(row[':path'], '/3/device/' + target.token)
  }
  assert.equal(requests[0]['apns-priority'], '5')
  assert.equal(requests[1]['apns-expiration'], '0')
  assert.equal(requests[2]['apns-priority'], '10')
  assert.equal(requests[3]['apns-topic'], 'com.nrth.openkey')
  assert.equal(requests[3]['apns-push-type'], 'alert')
})

async function replyFixture(t, previews = false) {
  const phoneState = await fixture(t)
  const { phone, call, start, emit, body, deliveries, live } = phoneState
  const replyScope = randomUUID()
  const sent = []
  const history = []
  phone.agent.history = () => history
  phone.crew.phoneSend = (to, value) => { sent.push({ to, ...value }); return threadId }
  const settings = { ...registration, replyScope, replyPreviews: previews }
  assert.equal((await call('/push', settings)).status, 200)
  assert.ok((await call('/hello')).data.capabilities.includes('agentReplies'))
  const complete = async (activity = false, extras = {}) => {
    start()
    if (activity) assert.equal((await call(route, body)).status, 200)
    const turn = {
      id: 'current', status: 'completed', items: [
        { type: 'userMessage', text: 'private question' },
        { type: 'commandExecution', output: 'private tool data' },
        { type: 'agentMessage', text: 'Your\nanswer\u202e arrived 🥳' },
      ], ...extras,
    }
    history.push(turn)
    emit('turn/completed', { turn })
    phone.agent.active.delete(threadId)
    const alert = deliveries.filter((row) => row.payload.event === 'agent/completed').at(-1).payload
    return { alert, action: { replyScope, replyId: alert.replyId, threadId, text: '  Please explain  ' },
      activity: live().at(-1)?.payload.aps }
  }
  return { ...phoneState, complete, settings, sent, history }
}

test('One private reply can be sent from either agent surface, never both', async (t) => {
  const { call, complete, sent, body, tick, live, phone } = await replyFixture(t)
  const { alert, activity, action } = await complete(true)
  assert.equal(alert.aps.category, 'openkey.studio.answer')
  assert.equal(alert.replyId, body.registrationId.toLowerCase())
  assert.equal(activity.event, 'update')
  assert.equal(activity['content-state'].replyID, alert.replyId)
  assert.equal(activity['content-state'].phase, 'completed')
  assert.equal(activity['content-state'].portraits, undefined)
  assert.equal(activity['stale-date'], activity.timestamp + 150)
  assert.doesNotMatch(JSON.stringify([activity, alert]), /private question|private tool data|arrived|202e/i)
  assert.doesNotMatch(JSON.stringify(activity), /private-thread|private-agent|private name|replyScope/i)
  assert.equal((await call('/push/reply', action)).status, 202)
  assert.equal((await call('/push/reply', action)).status, 409)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].text, 'Please explain')
  assert.equal(sent[0].permission, 'read-only')
  assert.equal(sent[0].mode, 'read')
  assert.equal(sent[0].to, 'private-agent')
  tick(75001)
  assert.equal(live().at(-1).payload.aps.event, 'update')
  tick(75000)
  assert.equal(live().at(-1).payload.aps.event, 'end')
  assert.equal(live().at(-1).payload.aps['content-state'].replyID, undefined)
  assert.equal(phone.activities.rows.size, 0)
})

test('Opted-in Studio activities keep the exact chat portrait and a compact card excerpt', async (t) => {
  const { phone, complete } = await replyFixture(t, true)
  const bot = phone.crew.list()[0]
  bot.name = 'Dot\u202e'
  bot.appearance = 'ring/lagoon'
  const card = { type: 'weather', title: 'Oslo', rows: [['12:00', '9°C', 'Rain']], action: 'private' }
  const text = '```openkey-card\n' + JSON.stringify(card) + '\n```'
  const { activity, alert } = await complete(true, { items: [{ type: 'agentMessage', text }] })
  const state = activity['content-state']
  assert.deepEqual(state.portraits, [{ name: 'Dot', look: 'ring/lagoon' }])
  assert.equal(state.excerpt, 'Oslo · 12:00 · 9°C · Rain')
  assert.equal(alert.aps.alert.body, state.excerpt)
  bot.appearance = 'malformed'
  assert.equal(phone.activityPortrait(threadId).look, 'ring/graphite')
  phone.crew.conversation = () => ({ id: 'other' })
  assert.equal(phone.activityPortrait(threadId), undefined)
})

test('Preview consent applies only to a sanitized final answer', async (t) => {
  const { complete, call, settings, sent } = await replyFixture(t, true)
  const { alert, activity, action } = await complete(true)
  assert.equal(alert.aps.alert.body, 'Your answer arrived 🥳')
  assert.equal(activity['content-state'].excerpt, 'Your answer arrived 🥳')
  assert.doesNotMatch(JSON.stringify([activity, alert]), /private question|private tool data/i)
  assert.equal((await call('/push', { ...settings, replyPreviews: false })).status, 200)
  assert.equal((await call('/push/reply', action)).status, 202)
  assert.equal(sent.length, 1)
  const next = await complete()
  assert.doesNotMatch(JSON.stringify(next.alert), /arrived/i)
})

test('Stale, unbound, expired and busy Studio replies never dispatch', async (t) => {
  const { complete, call, sent, phone, history, tick, settings, device } = await replyFixture(t)
  const { action } = await complete()
  for (const patch of [{ permission: 'full-access' }, { text: '  ' }, { text: 'a\0b' },
    { text: '🥬'.repeat(4100) }, { threadId: 'different' }, { replyId: randomUUID() }, { replyScope: randomUUID() }]) {
    assert.ok([400, 409].includes((await call('/push/reply', { ...action, ...patch })).status))
  }
  history.push({ id: 'other', status: 'completed' })
  assert.equal((await call('/push/reply', action)).status, 409)
  history.pop()
  phone.agent.active.set(threadId, {})
  assert.equal((await call('/push/reply', action)).status, 409)
  phone.agent.active.delete(threadId)
  phone.approvals.set('approval', threadId)
  assert.equal((await call('/push/reply', action)).status, 409)
  phone.approvals.clear()
  tick(3600001)
  assert.equal((await call('/push/reply', action)).status, 409)
  const next = await complete()
  assert.equal((await call('/push', { ...settings, replyScope: randomUUID() })).status, 200)
  assert.equal((await call('/push/reply', next.action)).status, 409)
  phone.removePushRegistration(device.id)
  assert.equal((await call('/push/reply', next.action)).status, 403)
  assert.equal(sent.length, 0)
})

test('Interrupted, failed and non-answer events never offer an unintended agent reply or preview', async (t) => {
  const { complete, call, settings } = await replyFixture(t, true)
  for (const status of ['failed', 'interrupted']) {
    const { alert, activity } = await complete(true, { status })
    assert.equal(alert.aps.category, undefined)
    assert.equal(alert.replyId, undefined)
    assert.equal(activity.event, 'end')
    assert.doesNotMatch(JSON.stringify([alert, activity]), /arrived/)
  }
  const { alert, activity } = await complete(true, { items: [{ type: 'commandExecution', text: 'never preview me' }] })
  assert.doesNotMatch(JSON.stringify([alert, activity]), /never preview me/)
  assert.equal((await call('/push', { ...settings, replyScope: 'not a UUID' })).status, 400)
  assert.equal((await call('/push', { ...settings, replyPreviews: 'yes' })).status, 400)
})

test('foreground agent offers stay on the live device stream and never enter replay', async (t) => {
  const { phone, call, start, emit, deliveries, history, settings, sent } = await replyFixture(t, true)
  const live = await call('/events')
  const frames = []
  live.write = (text) => frames.push(text)
  start()
  const turn = { id: 'current', status: 'completed', items: [{ type: 'agentMessage', text: 'Done locally' }] }
  history.push(turn)
  emit('turn/completed', { turn })
  phone.agent.active.delete(threadId)
  assert.equal(deliveries.length, 0)
  const frame = frames.find((text) => text.includes('event: turn/completed'))
  const offer = JSON.parse(frame.split('data: ')[1]).params.answer
  assert.equal(offer.replyScope, settings.replyScope)
  assert.equal(offer.excerpt, 'Done locally')
  assert.doesNotMatch(JSON.stringify(phone.events), /replyScope|replyId|Done locally/)
  assert.equal((await call('/push/reply', {
    threadId, replyId: offer.replyId, replyScope: offer.replyScope, text: 'What next?',
  })).status, 202)
  assert.equal(sent.length, 1)
  live.emit('close')
})

async function regularChat(t) {
  const state = await replyFixture(t, true)
  const { phone, start, settings, emit, history } = state
  const chat = phone.library.chat(threadId)
  phone.crew.of = () => null
  phone.crew.list = () => []
  phone.library.data.projects = [{ id: chat.project, noFolder: true, name: 'Test' }]
  phone.library.project = () => phone.library.data.projects[0]
  phone.models = () => [{ id: 'plan-model', label: 'Test plan', protocol: 'chatgpt', model: 'plan-model' }]
  phone.queue.send = async (options) => {
    chat.model = options.model
    start()
    return chat
  }
  const replies = []
  phone.agent.send = async (options) => { replies.push(options); start(); return chat }
  const optIn = { ...settings, events: [...settings.events, 'chat/completed'] }
  const finish = () => {
    const turn = { id: 'current', status: 'completed', items: [{ type: 'agentMessage', text: 'Normal response' }] }
    history.push(turn)
    emit('turn/completed', { turn })
    phone.agent.active.delete(threadId)
  }
  return { ...state, finish, optIn, replies, chat }
}

test('chat alerts require this phone to start this precise turn and opt in', async (t) => {
  const { phone, call, deliveries, finish, optIn, start, device } = await regularChat(t)
  const submit = () => call('/chats', { text: 'A phone question' })
  assert.equal((await submit()).status, 201)
  finish()
  assert.equal(deliveries.length, 0)
  assert.ok((await call('/hello')).data.capabilities.includes('chatReplies'))
  assert.equal((await call('/push', optIn)).status, 200)
  start() // A desktop turn is not this phone's chat.
  finish()
  assert.equal(deliveries.length, 0)
  assert.equal((await submit()).status, 201)
  start() // A replacement execution in the same thread cannot inherit eligibility.
  finish()
  assert.equal(deliveries.length, 0)
  phone.devices.push({ id: 'another', push: { ...device.push, replyScope: randomUUID(), token: 'bc'.repeat(32) } })
  assert.equal((await call('/chats/' + threadId + '/messages', { text: 'Check again' })).status, 202)
  finish()
  assert.deepEqual(deliveries.map((d) => d.token), [registration.apnsToken])
  assert.equal(deliveries[0].payload.event, 'chat/completed')
  assert.equal(deliveries[0].payload.aps.alert.body, 'Normal response')
})

test('ordinary Studio chat offers support one read-only follow-up on the same plan', async (t) => {
  const { call, deliveries, live, body, finish, optIn, replies, chat } = await regularChat(t)
  assert.equal((await call('/push', optIn)).status, 200)
  assert.equal((await call('/chats', { text: 'Question' })).status, 201)
  assert.equal((await call(route, body)).status, 200)
  finish()
  const { replyId, replyScope } = deliveries.find((d) => d.payload.event === 'chat/completed').payload
  assert.equal(live().at(-1).payload.aps['content-state'].replyID, replyId)
  const action = { replyId, replyScope, threadId, text: 'Follow up' }
  chat.model = 'changed'
  assert.equal((await call('/push/reply', action)).status, 409)
  chat.model = 'plan-model'
  assert.equal((await call('/push/reply', { ...action, accessToken: 'grant' })).status, 400)
  assert.equal((await call('/push/reply', action)).status, 202)
  assert.equal((await call('/push/reply', action)).status, 409)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].model, 'plan-model')
  assert.equal(replies[0].mode, 'read')
  assert.equal(replies[0].id, threadId)
  assert.equal(replies[0].accessToken, undefined)
  finish()
  assert.equal(deliveries.filter((d) => d.payload.event === 'chat/completed').length, 2)
})

test('turning off ordinary chat alerts invalidates their replies', async (t) => {
  const { call, deliveries, finish, optIn, settings, replies } = await regularChat(t)
  assert.equal((await call('/push', optIn)).status, 200)
  assert.equal((await call('/chats', { text: 'Question' })).status, 201)
  finish()
  const { replyId, replyScope } = deliveries[0].payload
  await call('/push', settings)
  assert.ok([403, 409].includes((await call('/push/reply', { replyId, replyScope, threadId, text: 'Follow up' })).status))
  assert.equal(replies.length, 0)
})

test('a quick reply can keep the same Island for exactly its next chat turn', async (t) => {
  const { phone, call, deliveries, live, body, finish, optIn, tick, start } = await regularChat(t)
  assert.ok((await call('/hello')).data.capabilities.includes('liveReplyUpdates'))
  await call('/push', optIn)
  await call('/chats', { text: 'Question' })
  assert.equal((await call(route, body)).status, 200)
  finish()
  const first = deliveries.find((d) => d.payload.event === 'chat/completed').payload
  const next = { ...body, registrationId: randomUUID(), afterReplyId: first.replyId.toUpperCase() }
  assert.equal((await call(route, next)).status, 409)
  const action = { replyId: first.replyId, replyScope: first.replyScope, threadId, text: 'Summarize' }
  assert.equal((await call('/push/reply', action)).status, 202)
  assert.equal((await call(route, { ...next, afterReplyId: randomUUID() })).status, 409)
  assert.equal((await call(route, { ...next, registrationId: first.replyId })).status, 409)
  assert.equal((await call(route, next)).status, 200)
  const withdrawal = { registrationId: first.replyId, activityToken: null }
  assert.equal((await call(route, withdrawal)).status, 200)
  tick(500)
  assert.equal(live().at(-1).payload.aps['content-state'].phase, 'working')
  finish()
  const state = live().at(-1).payload.aps['content-state']
  assert.equal(state.replyID, next.registrationId)
  assert.equal(state.excerpt, 'Normal response')
  assert.equal((await call('/push/reply', action)).status, 409)
  start()
  assert.equal((await call(route, { ...next, registrationId: randomUUID() })).status, 409)
  assert.equal(phone.activities.rows.get('phone')?.id, next.registrationId)
})

test('agent live follow-ups use the new execution and lose eligibility after switching scopes', async (t) => {
  const { phone, call, complete, start, settings, body } = await replyFixture(t)
  const { action } = await complete(true)
  phone.crew.phoneSend = (id, input, exact) => { start(); return exact }
  assert.equal((await call('/push/reply', action)).status, 202)
  const next = { ...body, registrationId: randomUUID(), afterReplyId: action.replyId }
  assert.equal((await call(route, next)).status, 200)
  await call('/push', { ...settings, replyScope: randomUUID() })
  assert.equal((await call(route, next)).status, 409)
})

async function questionFixture(t, settings = {}, chat = false) {
  const state = chat ? await regularChat(t) : await fixture(t)
  const { phone, call, start, emit, body, deliveries } = state
  const replyScope = randomUUID()
  const registrationBody = { ...registration, replyScope, replyPreviews: true, questionReplies: true, ...settings }
  assert.equal((await call('/push', registrationBody)).status, 200)
  assert.ok((await call('/hello')).data.capabilities.includes('questionReplies'))
  phone.agent.requests = new Map()
  phone.agent.requestDetails = new Map()
  const answers = []
  phone.agent.respond = (request, answer) => {
    assert.ok(phone.agent.requests.delete(request))
    phone.agent.requestDetails.delete(request)
    answers.push(answer)
    emit('approval/resolved', { requestId: request })
  }
  if (chat) assert.equal((await call('/chats', { text: 'A phone question' })).status, 201)
  else start()
  assert.equal((await call(route, body)).status, 200)
  function ask(spec, overrides = {}) {
    const { reason, form } = require('../main/profiles.cjs').questions(spec)
    const request = 'ask-' + randomUUID()
    phone.agent.requests.set(request, true)
    const detail = { threadId, form, kind: 'studio/question', action: 'question', title: reason, ...overrides }
    phone.agent.requestDetails.set(request, detail)
    emit('approval', {}, request)
    const alert = deliveries.filter(({ payload }) => payload.event === 'approval').at(-1)?.payload
    const reply = { replyScope, questionId: alert?.questionId, threadId }
    return { alert, request, detail, submit: (values) => call('/push/question', { ...reply, ...values }) }
  }
  return { ...state, answers, ask, registrationBody }
}

test('A single Studio question has one shared answer across the Island, notification and pending list', async (t) => {
  const { ask, answers, tick, live, body, phone, call } = await questionFixture(t)
  const spec = { question: 'Where should I start?', options: ['Calendar', 'Inbox'] }
  const { alert, submit } = ask(spec)
  const id = alert.questionId
  assert.ok(id)
  assert.equal(alert.aps.category, 'openkey.studio.question.2.write')
  assert.equal(alert.aps.alert.body, 'Where should I start?\n1. Calendar\n2. Inbox')
  assert.equal((await call('/approvals')).data.requests[0].question.id, id)
  tick(301)
  const state = live().at(-1).payload.aps['content-state']
  assert.equal(state.phase, 'attention')
  assert.deepEqual(state.question, {
    prompt: spec.question, options: spec.options, acceptsText: true, id, reference: body.registrationId.toLowerCase(),
  })
  assert.doesNotMatch(JSON.stringify(state), /replyScope|private-thread|private-agent|ask-/)
  assert.ok(!JSON.stringify(phone.events).includes(id))
  for (const values of [{ option: -1 }, { option: 2 }, { option: 0.5 }, { option: '0' }, { text: '\0' }, { text: '   ' }])
    assert.equal((await submit(values)).status, 422)
  assert.equal((await submit({ option: 0, text: 'different' })).status, 400)
  assert.equal((await submit({ option: 0, threadId: 'other' })).status, 409)
  assert.equal((await submit({ option: 0, replyScope: randomUUID() })).status, 409)
  assert.equal((await submit({ option: 0, questionId: randomUUID() })).status, 409)
  assert.equal((await submit({ option: 1 })).status, 200)
  assert.deepEqual(answers, [{ answer: 'Inbox' }])
  assert.equal((await submit({ option: 0 })).status, 409)
  tick(5001)
  assert.equal(live().at(-1).payload.aps['content-state'].question, undefined)
})

test('Notification text answers an open question or supplies the custom field, without a new turn', async (t) => {
  const { ask, answers } = await questionFixture(t)
  const first = ask({ question: 'Which city?' })
  assert.equal(first.alert.aps.category, 'openkey.studio.question.0.write')
  assert.equal((await first.submit({ option: 0 })).status, 422)
  assert.equal((await first.submit({ text: '🎡'.repeat(1001) })).status, 422)
  assert.equal((await first.submit({ text: ' Montréal ' })).status, 200)
  const second = ask({ question: 'Which city?', options: ['London', 'Tokyo'] })
  assert.equal((await first.submit({ text: 'Paris' })).status, 409)
  assert.equal((await second.submit({ text: 'Paris' })).status, 200)
  assert.deepEqual(answers, [{ answer: ' Montréal ' }, { answer_custom: 'Paris' }])
})

test('Tool approvals, multi-step forms and truncated choices never get one-click answers', async (t) => {
  const { ask, answers, phone } = await questionFixture(t)
  const spec = { question: 'Choose one', options: ['First', 'Second'] }
  for (const [input, overrides] of [
    [spec, { kind: 'tool', action: 'command' }],
    [{ ...spec, multiple: true }],
    [{ questions: [spec, spec] }],
    [{ ...spec, options: ['A', 'B', 'C', 'D'] }],
    [{ ...spec, options: ['x'.repeat(80), 'B'] }],
    [{ ...spec, question: 'x'.repeat(200) }],
  ]) {
    const { request, alert, submit } = ask(input, overrides)
    assert.equal(alert.questionId, undefined)
    assert.equal(alert.aps.alert.body, 'Approval requested')
    assert.equal((await submit({ option: 0, questionId: randomUUID() })).status, 409)
    assert.deepEqual(answers, [])
    phone.agent.respond(request, false)
    answers.pop()
  }
})

test('Live question buttons expire when the offer changes, the turn ends or previews are disabled', async (t) => {
  const { ask, phone, tick, answers, start, call, registrationBody } = await questionFixture(t)
  const spec = { question: 'What next?', options: ['Plan', 'Review'] }
  const first = ask(spec)
  first.detail.form.properties.answer.oneOf.reverse()
  assert.equal((await first.submit({ option: 0 })).status, 409)
  phone.agent.respond(first.request, false)
  const second = ask(spec)
  tick(16 * 60_000)
  assert.equal((await second.submit({ option: 0 })).status, 409)
  phone.agent.respond(second.request, false)
  const third = ask(spec)
  start()
  assert.equal((await third.submit({ option: 0 })).status, 409)
  phone.agent.respond(third.request, false)
  const fourth = ask(spec)
  assert.equal((await call('/push', { ...registrationBody, replyPreviews: false })).status, 400)
  assert.equal((await call('/push', { ...registrationBody, questionReplies: false })).status, 200)
  assert.equal((await fourth.submit({ option: 0 })).status, 403)
  phone.agent.respond(fourth.request, false)
  const last = ask(spec)
  assert.equal(last.alert.questionId, undefined)
  assert.equal(last.alert.aps.alert.body, 'Approval requested')
  assert.deepEqual(answers, [false, false, false, false])
})

test('A cold registration refresh preserves pending buttons only on the same scope, device and turn', async (t) => {
  const { ask, call, registrationBody, answers, phone, device } = await questionFixture(t)
  const { alert, submit } = ask({ question: 'Where?', options: ['Inbox', 'Drafts'] })
  assert.ok(alert.questionId)
  assert.equal((await call('/push', { ...registrationBody, events: registrationBody.events.slice().reverse() })).status, 200)
  assert.equal(phone.activities.rows.has(device.id), true)
  assert.equal((await call('/approvals')).data.requests[0].question.id, alert.questionId)
  assert.equal((await submit({ option: 0 })).status, 200)
  const second = ask({ question: 'Which one?', options: ['One', 'Two'] })
  assert.equal((await call('/push', { ...registrationBody, replyScope: randomUUID() })).status, 200)
  assert.equal((await second.submit({ option: 1 })).status, 409)
  assert.deepEqual(answers, [{ answer: 'Inbox' }])
})

test('Only the originating phone can answer a regular chat from its activity or private stream', async (t) => {
  const { ask, phone, device, answers, call } = await questionFixture(t,
    { events: [...registration.events, 'chat/completed'] }, true)
  const second = { id: 'another', push: { ...device.push, replyScope: randomUUID(), token: 'bc'.repeat(32) } }
  phone.devices.push(second)
  const frames = new Map()
  for (const row of [device, second]) {
    frames.set(row.id, [])
    phone.streams.set(row.id, new Set([{ write: (data) => frames.get(row.id).push(data), end() {} }]))
  }
  const { submit } = ask({ question: 'Which one?', options: ['Pine', 'Oak'] })
  const id = (await call('/approvals')).data.requests[0].question.id
  assert.ok(id)
  assert.ok(frames.get(device.id).join('').includes(id))
  assert.ok(!frames.get(second.id).join('').includes(id))
  assert.ok(!JSON.stringify(phone.events).includes(id))
  assert.equal(phone.questions.current(second, threadId), undefined)
  assert.equal((await submit({ option: 1, questionId: id })).status, 200)
  assert.deepEqual(answers, [{ answer: 'Oak' }])
})

test('agent messages expose only a connecting stage and ongoing work tolerates late refreshes', async (t) => {
  const { body, call, emit, live, tick, start } = await fixture(t)
  start()
  await call(route, body)
  emit('item/started', { item: { type: 'commandExecution', id: 'handoff', operation: 'message', command: 'private name' } })
  tick(1000)
  const initial = live().at(-1).payload.aps
  assert.equal(initial['content-state'].step, 'connecting')
  assert.doesNotMatch(JSON.stringify(initial), /private name/)
  for (let i = 0; i < 3; i++) tick(76000)
  assert.ok(live().length >= 4)
  assert.ok(live().at(-1).payload.aps.timestamp < initial['stale-date'])
  emit('turn/completed', { turn: { id: 'current', status: 'completed' } })
  assert.equal(live().at(-1).payload.aps.event, 'end')
})
