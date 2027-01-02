const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const { execFileSync } = require('node:child_process')
const http2 = require('node:http2')
const {
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
  verify,
  X509Certificate,
} = require('node:crypto')
const { Phone, phoneUsage } = require('../main/phone.cjs')
const { APNs } = require('../main/apns.cjs')

function statusPhone(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-phone-status-'))
  const chat = { id: 'one', project: 'project' }
  const bot = { id: 'a', name: 'Scout' }
  const history = []
  const pushes = []
  const phone = new Phone({
    dir,
    platform: 'test',
    library: { data: { projects: [], chats: [chat] }, chat: (id) => id === chat.id && chat },
    agent: { active: new Map(), history: () => history },
    crew: { of: () => bot, conversation: () => chat, list: () => [bot] },
    queue: { rows: new Map() },
    models: () => [],
    plugins: () => [],
    apns: { async send(device, payload) { pushes.push(payload); return { status: 200 } } },
  })
  phone.addresses = () => []
  phone.pushConfigured = () => true
  phone.devices = [{ id: 'device', push: { events: ['agent/completed'] } }]
  t.after(async () => {
    await phone.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { phone, chat, history, pushes }
}

test('Phone separates account labels from models and publishes only supported effort levels', (t) => {
  const { phone } = statusPhone(t)
  const account = { protocol: 'chatgpt', label: 'ChatGPT · Plus' }
  phone.models = () => [
    { ...account, id: 'one', model: 'alpha', efforts: ['low', 'high', 'high', 'unknown'], defaultEffort: 'high' },
    { ...account, id: 'two', model: 'beta', efforts: ['xhigh'], defaultEffort: 'low' },
    { ...account, id: 'three', model: 'gpt-5', efforts: [] },
    { id: 'key-a', model: 'gpt-5.4-mini', label: 'Prepaid' },
    { id: 'key-b', model: 'gpt-4o', label: 'Prepaid' },
    { id: 'local', model: 'gpt-5', protocol: 'chat', base: 'http://localhost:8080' },
    { id: 'provider', model: 'custom', protocol: 'responses', specs: { options: ['reasoning_effort'] } },
    { id: 'gemini', model: 'native', protocol: 'gemini', efforts: ['low'] },
    { id: 'messages', model: 'native', protocol: 'messages', efforts: ['high'] },
    { id: 'fixed', model: 'o3', protocol: 'chat', specs: { options: ['temperature'] } },
    { id: 'limited', model: 'gpt-5', protocol: 'chat', efforts: ['medium', 'xhigh'] },
  ]
  const { models } = phone.catalog()
  const concrete = models.filter((row) => !row.auto)
  assert.equal(models[0].id, 'studio:auto')
  assert.deepEqual(concrete.filter((row) => row.chatGPT).map((row) => row.id), ['one', 'two', 'three'])
  assert.deepEqual(concrete.slice(0, 3).map((row) => row.name), ['alpha', 'beta', 'gpt-5'])
  assert.equal(concrete[0].provider, account.label)
  assert.equal(concrete[0].defaultEffort, 'high')
  assert.equal(concrete[1].defaultEffort, 'default')
  assert.equal(concrete[3].name, 'gpt-5.4-mini')
  const normal = ['default', 'low', 'medium', 'high']
  assert.deepEqual(concrete.map((row) => row.efforts), [
    ['default', 'low', 'high'], ['default', 'xhigh'], [], normal, [], [], normal,
    [], [], [], ['default', 'medium'],
  ])
  const previous = { model: 'one', effort: 'high' }
  assert.equal(phone.turnEffort('one', undefined, previous), 'high')
  assert.equal(phone.turnEffort('two', undefined, previous), 'default')
  assert.equal(phone.turnEffort('two', 'xhigh', previous), 'xhigh')
  for (const invalid of [null, 1, ['low'], 'medium', 'xhigh', 'unknown'])
    assert.throws(() => phone.turnEffort('one', invalid, previous), { status: 422 })
  assert.throws(() => phone.turnEffort('local', 'high'), { status: 422 })
})

test('Phone catalog lists Auto first only when a non-abliterated model is available', (t) => {
  const { phone } = statusPhone(t)
  phone.models = () => [
    { id: 'abliterated', model: 'abliterated-qwen', label: 'Uncensored', specs: { inputs: ['text'] } },
    { id: 'model', model: 'gpt-4o', label: 'GPT-4o', specs: { inputs: ['text'] } },
  ]
  const catalog = phone.catalog()
  assert.deepEqual(catalog.models[0], {
    id: 'studio:auto',
    name: 'Auto',
    provider: 'OpenKey Studio',
    auto: true,
    efforts: ['default'],
    defaultEffort: 'default',
    images: false,
    supportsImages: false,
    abliterated: false,
  })
  assert.deepEqual(catalog.models.slice(1).map((row) => row.id), ['abliterated', 'model'])
  phone.models = () => [
    { id: 'abliterated', model: 'abliterated-qwen', label: 'Uncensored', specs: { inputs: ['text'] } },
  ]
  assert.equal(phone.catalog().models.some((row) => row.id === 'studio:auto'), false)
})

test('Phone chat updates publish only the header and read history only for missing context', (t) => {
  const { phone, chat, history } = statusPhone(t)
  Object.assign(chat, {
    title: 'Notes', updated: 12, model: 'one', effort: 'high', pinned: true,
    context: { used: 123, limit: 8192 }, handoff: { from: 'two', to: 'one', used: 90 },
  })
  const update = () => {
    phone.event({ method: 'chat/updated', params: { chat } })
    return phone.events.findLast((event) => event.method === 'chat/updated').params.chat
  }
  const expected = { ...phone.chatSummary(chat), ...phone.chatDetail(chat).chat }
  let reads = 0
  phone.agent.history = () => { reads++; return history }
  history.push({ items: [], context: { used: 19, size: 512 } }, {
    context: { used: 31, size: 2048 },
    get items() { assert.fail('mapped transcript') },
  }, { get items() { assert.fail('mapped transcript') } })
  phone.queue.rows.set(chat.id, { get items() { assert.fail('mapped queue') } })
  assert.deepEqual(update(), expected)
  assert.equal(reads, 0)
  chat.context.used = 0
  assert.deepEqual(update().context, { used: 0, limit: 8192 })
  assert.equal(reads, 0)
  delete chat.context.used
  assert.deepEqual(update().context, { used: 31, limit: 8192 })
  chat.context = { used: 72 }
  assert.deepEqual(update().context, { used: 72, limit: 2048 })
  assert.equal(reads, 2)
  history.length = 0
  phone.models = () => [{ id: 'one', specs: { maxInput: 4096 } }]
  assert.deepEqual(update().context, { used: 72, limit: 4096 })
})

test('Phone status reports the latest known turn without private error details', (t) => {
  const { phone, chat, history, pushes } = statusPhone(t)
  for (const [status, outcome, verb] of [
    ['completed', 'completed', 'finished'],
    ['failed', 'failed', 'failed'],
    ['interrupted', 'interrupted', 'stopped'],
    ['stopped', 'interrupted', 'stopped'],
  ]) {
    const turn = { id: 'turn-' + status, status, items: [], text: 'PRIVATE' }
    if (status === 'failed') turn.error = { message: 'PRIVATE' }
    history.push(turn)
    phone.event({ method: 'turn/completed', params: { threadId: chat.id, turnId: turn.id, turn } })
    assert.deepEqual(phone.chatDetail(chat).turn, { id: turn.id, status: outcome })
    const event = phone.events.findLast((row) => row.method === 'turn/completed')
    assert.deepEqual(event.params.turn, { id: turn.id, status: outcome, error: !!turn.error })
    assert.deepEqual(pushes.pop(), {
      aps: { alert: { title: 'OpenKey', body: 'Scout ' + verb } },
      event: 'agent/completed',
      threadId: chat.id,
      status: outcome,
    })
  }
  assert.equal(JSON.stringify(phone.chatDetail(chat)).includes('PRIVATE'), false)
  assert.equal(JSON.stringify(phone.events).includes('PRIVATE'), false)
  phone.streams.set('device', new Set([{ write() {}, end() {} }]))
  phone.event({ method: 'turn/completed', params: { threadId: chat.id, turn: history.at(-1) } })
  assert.equal(pushes.length, 0)
})

test('Phone status keeps busy and historical turns separate across a replay gap', (t) => {
  const { phone, chat, history, pushes } = statusPhone(t)
  const old = { id: 'old', status: 'failed', items: [] }
  history.push(old)
  phone.agent.active.set(chat.id, new AbortController())
  assert.equal(phone.chatDetail(chat).turn, undefined)
  phone.event({ method: 'turn/started', params: { threadId: chat.id, turnId: 'current' } })
  phone.events.length = 0
  phone.event({ method: 'turn/completed', params: { threadId: chat.id, turn: old } })
  assert.equal(pushes.length, 0)
  assert.equal(phone.events.length, 0)
  assert.deepEqual(phone.chatDetail(chat).turn, { id: 'current', status: 'inProgress' })
  phone.agent.active.set(chat.id, new AbortController())
  assert.equal(phone.chatDetail(chat).turn, undefined)
  phone.agent.active.delete(chat.id)
  history.push({ id: 'partial', items: [] })
  assert.equal(phone.chatDetail(chat).turn, undefined)
})

test('Phone status closes edit tools without projecting file contents into events or history', (t) => {
  const { phone, chat, history } = statusPhone(t)
  for (const operation of ['edit', 'write', 'patch', 'format']) {
    const start = {
      type: 'commandExecution', operation, id: operation + '-id', status: 'inProgress',
      command: operation + ' · PRIVATE',
    }
    const params = { threadId: chat.id, turnId: 'current' }
    phone.event({ method: 'item/started', params: { ...params, item: start } })
    const end = {
      ...start, type: 'fileChange', status: 'completed', changes: [{ path: 'PRIVATE', diff: 'PRIVATE' }],
      checkpoint: { file: 'PRIVATE' }, aggregatedOutput: 'PRIVATE',
    }
    phone.event({ method: 'item/completed', params: { ...params, item: end } })
    history.push({ id: operation, items: [end], status: 'completed' })
    const expected = { id: start.id, type: 'tool', title: operation, status: 'completed' }
    assert.equal(phone.events.findLast((row) => row.method === 'item/started').params.item.title, operation)
    assert.deepEqual(phone.events.at(-1).params, { ...params, item: expected })
    assert.deepEqual(phone.chatDetail(chat).items.at(-1), expected)
  }
  assert.equal(JSON.stringify(phone.events).includes('PRIVATE'), false)
  assert.equal(JSON.stringify(phone.chatDetail(chat)).includes('PRIVATE'), false)
})

test('Phone usage omits provider data that is unavailable', () => {
  assert.deepEqual(phoneUsage({
    plan: 'Pro',
    models: [{ id: 'chatgpt-user-gpt-5', model: 'gpt-5' }],
    limits: [
      { id: 'gpt-5', windows: [{ remaining: 75, resetsAt: 1800000000000 }] },
      { id: 'codex', windows: [{ remaining: 50, resetsAt: 1800000000000 }] },
    ],
  }, { membership: { id: 'pro' }, walletCents: 1250 }), {
    plan: 'Pro',
    balanceUSD: 12.5,
    models: [{ id: 'chatgpt-user-gpt-5', remainingPercent: 75, resetsAt: 1800000000000 }],
  })
  assert.deepEqual(phoneUsage({}, {}), {})
})

test('Phone discovery is focused, advertises only while enabled, and reports live devices', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-phone-presence-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let focused = false
  let ioreg = 0
  let usbProduct = 'iPhone'
  let spawnArgs
  let killed = 0
  const phone = new Phone({
    dir,
    library: { data: { projects: [], chats: [] } },
    agent: {},
    queue: {},
    models: () => [],
    crew: {},
    plugins: () => [],
    compare: () => {},
    sequences: () => [],
    usage: () => ({}),
    version: 'test',
    notify: () => {},
    platform: 'darwin',
    isWindowFocused: () => focused,
    execFile(command, args, options, done) {
      ioreg++
      assert.equal(command, 'ioreg')
      assert.deepEqual(args, ['-p', 'IOUSB', '-w0'])
      assert.equal(options.shell, undefined)
      done(null, `"USB Product Name" = "${usbProduct}"`)
    },
    spawn(command, args) {
      spawnArgs = [command, args]
      return { once() {}, kill() { killed++ } }
    },
  })
  t.after(() => phone.dispose())
  phone.pollIPhone()
  assert.equal(ioreg, 0)
  focused = true
  phone.pollIPhone()
  assert.equal(ioreg, 1)
  assert.equal(phone.status().detectedIPhone, true)
  assert.equal(phone.status().detectedIPad, false)
  usbProduct = 'iPad'
  phone.pollIPhone()
  assert.equal(ioreg, 2)
  assert.equal(phone.status().detectedIPhone, false)
  assert.equal(phone.status().detectedIPad, true)
  focused = false
  phone.setPhoneSettingsOpen(true)
  assert.equal(ioreg, 3)
  let closed = 0
  phone.start = async function (port) {
    this.settings.port = port
    this.servers = [{ close: (done) => { closed++; done() } }]
    this.advertise()
  }
  await phone.configure('start', { port: 7443 })
  assert.deepEqual(spawnArgs, [
    'dns-sd',
    ['-R', 'OpenKey Studio', '_openkey._tcp', 'local', '7443'],
  ])
  phone.devices = [{ id: 'paired', name: 'My iPhone', lastSeen: Date.now() }]
  phone.streams.set('paired', new Set([{ end() {} }]))
  assert.equal(phone.status().devices[0].online, true)
  await phone.configure('stop')
  assert.equal(killed, 1)
  assert.equal(closed, 1)
})

function request(url, method = 'GET', token, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method,
      rejectUnauthorized: false,
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body && { 'Content-Type': 'application/json' }),
        ...headers,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), headers: res.headers }))
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

test('Phone listens after a network returns, keeps approvals and never gives out a stale QR address', async (t) => {
  const { phone } = statusPhone(t)
  // A saved device with an incomplete registration must never be granted
  // access or prevent another device from using its own approval.
  assert.equal(phone.devices[0].tokenSha256, undefined)
  let addresses = []
  phone.addresses = () => addresses
  await phone.start(0)
  assert.equal(phone.status().enabled, true)
  assert.deepEqual(phone.status().hosts, [])
  await assert.rejects(phone.configure('pair'), /network/)
  addresses = ['127.0.0.1']
  const link = await phone.configure('pair')
  const [host] = phone.status().hosts
  assert.equal(new URL(link.url).searchParams.get('h'), host)
  const base = 'https://' + host + '/v1'
  const probe = await request(base + '/hello')
  assert.equal(probe.status, 401)
  assert.equal((await request(base + '/hello', 'GET', 'x'.repeat(43))).status, 401)
  const device = { deviceId: 'listener-test', name: 'Test iPhone' }
  assert.equal((await request(base + '/pair', 'POST', link.secret, device)).status, 202)
  await phone.configure('approve', device)
  const grant = await request(base + '/pair/status', 'POST', link.secret, {})
  assert.equal(grant.status, 200)
  const token = JSON.parse(grant.body).token
  const original = phone.servers[0]
  await phone.refreshListeners()
  assert.equal(phone.servers[0], original)
  addresses = []
  assert.deepEqual(phone.status().hosts, [])
  assert.throws(() => phone.pairLink(), /network/)
  await phone.refreshListeners()
  assert.equal(original.listening, false)
  assert.equal(phone.status().enabled, true)
  addresses = ['127.0.0.1']
  await Promise.all([phone.refreshListeners(), phone.refreshListeners()])
  assert.deepEqual(phone.status().hosts, [host])
  assert.notEqual(phone.servers[0], original)
  assert.equal((await request(base + '/hello', 'GET', token)).status, 200)
  await phone.stop()
  await phone.refreshListeners()
  assert.equal(phone.status().enabled, false)
  assert.deepEqual(phone.status().hosts, [])
  assert.throws(() => phone.pairLink(), /Turn on Phone/)
})

async function pairedCrew(t, options, models = []) {
  const { Library } = require('../main/library.cjs')
  const { Crew } = require('../main/crew.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-portraits-'))
  const library = new Library(dir)
  const agent = { library, active: new Map(), stop() {}, emit() {}, history: () => [], defaultMemoryOff: true }
  const crew = new Crew(dir, agent)
  const bot = crew.create({ name: 'Scout', instructions: 'PRIVATE', ...options })
  const phone = new Phone({
    dir,
    platform: 'test',
    library,
    agent,
    crew,
    queue: { rows: new Map() },
    models: () => models,
    plugins: () => [],
  })
  t.after(async () => {
    await phone.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  agent.emit = (event) => phone.event(event)
  phone.addresses = () => ['127.0.0.1']
  await phone.start(0)
  const base = 'https://' + phone.status().hosts[0] + '/v1'
  const pair = new URL(phone.pairLink().url).searchParams.get('s')
  const device = { deviceId: 'phone', name: 'Test iPhone' }
  assert.equal((await request(base + '/pair', 'POST', pair, device)).status, 202)
  await phone.configure('approve', device)
  const { token } = JSON.parse((await request(base + '/pair/status', 'POST', pair, {})).body)
  const get = async (route) => JSON.parse((await request(base + route, 'GET', token)).body)
  return { Library, Crew, dir, library, agent, crew, bot, phone, base, token, get, device }
}

test('paired agent model changes are model-only, durable and scoped to idle default agents', async (t) => {
  const models = [
    { id: 'key-choice', model: 'abliterated-qwen', label: 'Variant', specs: { inputs: ['text'] } },
    { id: 'key-normal', model: 'gpt-4o', label: 'Normal', specs: { inputs: ['text'] } },
  ]
  const { Crew, dir, library, agent, crew, bot, phone, base, token, get } =
    await pairedCrew(t, { model: 'studio:auto' }, models)
  const endpoint = base + '/agents/' + bot.id + '/model'
  const patch = (body) => request(endpoint, 'PATCH', token, body)
  const change = { previous: 'studio:auto', value: 'key-choice' }
  const undo = { previous: change.value, value: change.previous }
  const before = { ...bot }
  assert.ok((await get('/hello')).capabilities.includes('agentModel'))
  assert.equal((await request(endpoint, 'PATCH', undefined, change)).status, 401)
  assert.equal((await patch({ ...change, full: true })).status, 400)
  assert.equal((await patch({ ...change, value: 'key-normal' })).status, 422)
  assert.equal((await patch({ ...change, value: 'missing-abliterated' })).status, 422)
  assert.equal((await patch({ ...change, previous: 'other' })).status, 409)
  const response = await patch(change)
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body), { model: change.value })
  assert.equal((await patch(change)).status, 200)
  assert.deepEqual(new Crew(dir, agent).get(bot.id), { ...before, model: change.value })
  assert.equal(library.data.chats.length, 0)
  const saved = (await get('/catalog')).agents.find(row => row.id === bot.id)
  assert.equal(saved.model, change.value)
  assert.equal(saved.fullAccess, false)
  assert.equal(saved.limitless, false)
  const chat = crew.openConversation(bot.id)
  chat.effort = 'high'
  agent.active.set(chat.id, {})
  assert.equal((await patch(undo)).status, 409)
  agent.active.clear()
  phone.queue.rows.set(chat.id, [{}])
  assert.equal((await patch(undo)).status, 409)
  phone.queue.rows.clear()
  crew.update(bot.id, { daily: 1 })
  assert.equal((await patch(undo)).status, 403)
  crew.update(bot.id, { daily: 0, permission: 'full-access' })
  assert.equal((await patch(undo)).status, 403)
  crew.update(bot.id, { permission: 'default' })
  assert.equal((await patch(undo)).status, 200)
  assert.equal(chat.effort, 'high')
  assert.deepEqual(crew.get(bot.id), before)
  assert.equal(crew.mail.length, 0)
})

test('trusted portrait edits round-trip through Crew without changing other settings', async (t) => {
  const { Library, Crew, dir, library, agent, crew, bot, phone, base, token, get, device } =
    await pairedCrew(t, { appearance: 'star/lagoon' })
  const pathFor = (id) => base + '/agents/' + id + '/appearance'
  const patch = (body, id = bot.id) => request(pathFor(id), 'PATCH', token, body)
  assert.ok((await get('/hello')).capabilities.includes('agentAppearance'))
  const catalog = await get('/catalog')
  const prior = { ...bot }
  const previous = 'star/lagoon'
  const value = 'jellyfish/#0066ff'
  assert.equal(catalog.agents.find((row) => row.id === bot.id).appearance, previous)
  assert.equal((await request(pathFor(bot.id), 'PATCH', undefined, { previous, value })).status, 401)
  assert.equal((await request(pathFor(bot.id), 'POST', token, { previous, value })).status, 404)
  assert.equal((await patch({ previous, value }, 'missing')).status, 404)
  for (const invalid of [
    { previous, value, permission: 'full-access' },
    { previous, value, instructions: 'change' },
    { value },
    { previous, value: 'solid/blue' },
    { previous, value: 'bloom/#ABCDEF' },
    { previous, value: 'star/rose/extra' },
    { previous, value: '' },
  ]) assert.equal((await patch(invalid)).status, 400)
  assert.deepEqual(crew.get(bot.id), prior)
  const response = await patch({ previous, value })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body), { appearance: value })
  assert.deepEqual(crew.get(bot.id), { ...prior, appearance: value })
  const event = phone.events.findLast((row) => row.method === 'crew/changed')
  assert.equal(event.params.agents.find((row) => row.id === bot.id).appearance, value)
  assert.equal(JSON.stringify(event).includes('PRIVATE'), false)
  assert.notEqual((await get('/catalog')).etag, catalog.etag)
  assert.equal((await patch({ previous, value })).status, 200)
  assert.equal(phone.events.filter((row) => row.method === 'crew/changed').length, 1)
  assert.equal((await patch({ previous, value: 'ring/teal' })).status, 409)
  assert.throws(() => crew.update(bot.id, {
    name: 'Stale edit', previousAppearance: previous, appearance: 'bloom/teal',
  }), /changed on another device/)
  assert.deepEqual(new Crew(dir, agent).get(bot.id), { ...prior, appearance: value })
  crew.update(bot.id, { name: 'New name' })
  assert.equal((await get('/catalog')).agents.find((row) => row.id === bot.id).appearance, value)
  crew.update(bot.id, { previousAppearance: value, appearance: 'bloom/teal' })
  assert.equal((await get('/catalog')).agents.find((row) => row.id === bot.id).appearance, 'bloom/teal')
  assert.equal(library.data.chats.length, 0)
  assert.equal(crew.conversation(bot), undefined)
  assert.equal(catalog.agents.find((row) => row.id === bot.id).chatId, '')
  phone.rate.delete(device.deviceId)
  assert.ok((await get('/hello')).capabilities.includes('agentConversation'))
  const open = (body, id = bot.id) => request(base + '/agents/' + id + '/conversation', 'POST', token, body)
  assert.equal((await open({ text: 'no automatic messages' })).status, 400)
  assert.equal((await open({}, 'missing')).status, 404)
  assert.equal(library.data.chats.length, 0)
  const [first, second] = await Promise.all([open({}), open({})])
  assert.equal(first.status, 200)
  assert.equal(first.body, second.body)
  const { chatId } = JSON.parse(first.body)
  assert.equal(chatId, crew.conversation(bot).id)
  assert.equal(library.data.chats.length, 1)
  assert.equal(new Library(dir).chat(chatId).memoryOff, true)
  const detail = await get('/chats/' + chatId)
  assert.equal(detail.chat.agent, bot.id)
  assert.deepEqual(detail.items, [])
  assert.equal((await get('/catalog')).agents.find((row) => row.id === bot.id).chatId, chatId)
  assert.equal(crew.mail.length, 0)
  assert.equal(agent.active.size, 0)
})

test('Phone pairs a device, authenticates it, and returns 404 for unknown paths', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-phone-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = {
    data: { projects: [{ id: 'empty', name: 'No folder', noFolder: true }], chats: [] },
    openChat() { return this.data.projects[0] },
    save() { return this.data },
    open(root) {
      let project = this.data.projects.find((row) => row.root === root)
      if (!project) {
        project = { id: 'project-2', name: 'Project 2', root }
        this.data.projects.push(project)
      }
      return project
    },
    project(id) { return this.data.projects.find((row) => row.id === id) },
    chat(id) { return this.data.chats.find((row) => row.id === id) },
  }
  let modelName = 'Test'
  let modelIdentity = 'model-1'
  const modelEfforts = []
  let imagesEnabled = true
  let agentConversation = false
  let agentPermission = 'default'
  let now = Date.now()
  const sentOptions = []
  const fakeEngine = { turns: [] }
  const crewMessages = []
  const histories = new Map()
  const queueRows = new Map()
  const pluginRows = [{ id: 'plugin-review', name: 'Review', installed: true }]
  const skillRows = [{ id: 'Studio/skills/review.md', name: 'Review' }]
  const crewRows = []
  const workflowRows = []
  const usageCalls = []
  const workflowApi = {
    list: (project) => workflowRows.filter((row) => row.project === project),
    async change(project, id) {
      const workflow = workflowRows.find((row) => row.project === project && row.id === id)
      workflow.status = 'running'
      workflow.runId = 'run-2'
      workflow.steps[workflow.index].chat = 'workflow-chat'
      library.data.chats.push({ id: 'workflow-chat', project, updated: 123 })
      return [workflow]
    },
  }
  const storageKey = randomBytes(32)
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (value) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', storageKey, iv)
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
    },
    decryptString: (value) => {
      const iv = value.subarray(0, 12)
      const decipher = createDecipheriv('aes-256-gcm', storageKey, iv)
      decipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString()
    },
  }
  const agent = {
    active: new Map(),
    grants: new Map(),
    requestDetails: new Map(),
    history: (id) => histories.get(id) || [],
    saveHistory: (id, turns) => histories.set(id, turns),
    steer: async (id, text) => { agent.lastSteer = [id, text] },
    disableFullAccess() {},
    stop() {},
    respond(id, allow) {
      this.lastApproval = [id, allow]
      this.requestDetails.delete(id)
    },
    tools: {
      skills: async () => skillRows,
      context: async () => '',
    },
  }
  const phone = new Phone({
    dir,
    library,
    agent,
    queue: {
      rows: queueRows,
      enqueue: (input) => {
        const key = 'queued-1'
        queueRows.set(input.id, { items: [{ key, options: input }], paused: false })
        return key
      },
      send: async (input) => {
        sentOptions.push(input)
        fakeEngine.turns.push({ images: input.images || [] })
        const chat = {
          id: 'chat-1',
          project: input.project,
          title: 'Phone chat',
          updated: Date.now(),
          model: input.model,
          effort: input.effort,
          mode: input.mode,
        }
        library.data.chats.push(chat)
        return chat
      },
    },
    models: () => [
      {
        id: 'model-1',
        model: modelIdentity,
        label: modelName,
        efforts: modelEfforts,
        inputUSDPerMillion: 1.5,
        outputUSDPerMillion: 5,
        specs: { context: 8192, inputs: imagesEnabled ? ['text', 'image'] : ['text'] },
      },
      {
        id: 'model-2',
        model: 'other-model',
        label: 'Other',
        efforts: [],
        specs: { inputs: ['text'] },
      },
      {
        id: 'model-3',
        model: 'abliterated-qwen',
        label: 'Uncensored',
        efforts: [],
        specs: { inputs: ['text'] },
      },
    ],
    crew: {
      list: () => crewRows,
      of: () => (agentConversation
        ? { id: 'agent-1', name: 'Test Agent', model: 'model-1', full: false, permission: agentPermission }
        : null),
      conversation: () => agentConversation ? library.data.chats.find((chat) => chat.id === 'chat-1') : null,
      phoneSend: (id, input) => {
        crewMessages.push({ id, input })
        return 'chat-1'
      },
    },
    sequences: () => workflowApi,
    usage: async (...args) => {
      usageCalls.push(args)
      return {
        plan: 'Pro',
        balanceUSD: 12.5,
        models: [{ id: 'm1', remainingPercent: 75, resetsAt: 1800000000000, rateKey: 'private-key' }],
      }
    },
    plugins: () => pluginRows,
    compare: async ({ project }) => {
      const results = ['compare-1', 'compare-2'].map((id) => {
        const chat = { id, project, title: id, updated: Date.now(), model: 'model-1' }
        library.data.chats.push(chat)
        return { id }
      })
      return { results }
    },
    version: '1.0.0',
    grantFullAccess: async (scope) => {
      const grant = { ...scope, token: 'test-full-access-token' }
      agent.grants.set(scope.id || scope.project, grant)
      return grant
    },
    leaveFullAccess: (id) => agent.grants.delete(id),
    now: () => now,
    storage,
  })
  agent.codexCloud = { available: () => true }
  phone.addresses = () => ['127.0.0.1']
  await phone.start(0)
  t.after(() => phone.stop())
  const certPath = path.join(dir, 'phone', 'server.crt')
  const cert = new X509Certificate(fs.readFileSync(certPath))
  assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1')
  assert.equal(fs.statSync(certPath).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(dir, 'phone', 'server.key')).mode & 0o777, 0o600)
  const host = phone.status().hosts[0]
  const link = phone.pairLink()
  const pairingURL = new URL(link.url)
  const secret = pairingURL.searchParams.get('s')
  assert.deepEqual(phone.status().pending, [])
  assert.equal(pairingURL.protocol, 'openkey:')
  assert.equal(pairingURL.searchParams.get('fp'), phone.fingerprint)
  assert.match(secret, /^[\w-]{43}$/)
  const pair = await request(`https://${host}/v1/pair`, 'POST', secret, { name: 'iPhone', deviceId: 'phone-1' })
  assert.equal(pair.status, 202)
  assert.match(JSON.parse(pair.body).code, /^\d{6}$/)
  assert.equal(phone.status().pending[0].name, 'iPhone')
  assert.equal(phone.status().pending[0].code, JSON.parse(pair.body).code)
  await phone.configure('approve', { deviceId: 'phone-1' })
  const approved = await request(`https://${host}/v1/pair/status`, 'POST', secret, {})
  assert.equal(approved.status, 200)
  const deviceToken = JSON.parse(approved.body).token
  const savedDevice = JSON.parse(fs.readFileSync(path.join(dir, 'phone', 'devices.json'), 'utf8'))[0]
  assert.equal(savedDevice.tokenSha256.length, 64)
  assert.deepEqual(Object.keys(savedDevice).sort(), ['created', 'id', 'lastSeen', 'name', 'tokenSha256'])
  assert.equal(JSON.stringify(savedDevice).includes(deviceToken), false)
  assert.equal(fs.statSync(path.join(dir, 'phone', 'devices.json')).mode & 0o777, 0o600)
  assert.equal((await request(`https://${host}/v1/pair/status`, 'POST', secret, {})).status, 401)
  assert.equal((await request(`https://${host}/v1/hello`)).status, 401)
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).status, 200)
  const hello = JSON.parse((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).body)
  assert.ok(hello.capabilities.includes('photos'))
  assert.equal(hello.capabilities.filter((value) => value === 'agentPermissions').length, 1)
  assert.ok(hello.capabilities.includes('turnOptions'))
  assert.ok(hello.capabilities.includes('answerDetail'))
  assert.ok(hello.capabilities.includes('answerCards'))
  assert.ok(hello.capabilities.includes('richCards'))
  assert.ok(hello.capabilities.includes('chatOrganization'))
  assert.ok(hello.capabilities.includes('chatBranches'))
  assert.ok(hello.capabilities.includes('followUps'))
  assert.ok(hello.capabilities.includes('codexCloud'))
  assert.ok(hello.capabilities.includes('codexCloudTasks'))
  assert.equal((await request(`https://${host}/v1/cloud/runs`)).status, 401)
  const cloudProject = { id: 'cloud-test', name: 'Cloud test', root: process.cwd() }
  library.data.projects.push(cloudProject)
  const starts = []
  const cloudRun = { id: 'run-new', threadId: 'thread-1', status: 'running', started: 2, steps: [] }
  agent.codexCloud = {
    available: () => true,
    list: () => [cloudRun, { ...cloudRun, id: 'run-old', started: 1 }],
    public: (run) => run,
    status: () => cloudRun,
    stop: () => true,
    startInBackground: (options) => {
      starts.push(options)
      return { ...cloudRun, id: 'run-started' }
    },
    followUpInBackground: (options) => {
      starts.push(options)
      return { ...cloudRun, id: 'run-follow-up' }
    },
  }
  const listedRuns = JSON.parse((await request(`https://${host}/v1/cloud/runs`, 'GET', deviceToken)).body).runs
  assert.deepEqual(listedRuns.map((run) => run.id), ['run-new', 'run-old'])
  const started = await request(`https://${host}/v1/cloud/runs`, 'POST', deviceToken, {
    projectId: cloudProject.id, prompt: 'Start task',
  })
  assert.equal(started.status, 201)
  const repo = require('../main/codex-cloud.cjs').repoFromOrigin(cloudProject.root)
  assert.equal(starts[0].cwd, cloudProject.root)
  assert.equal(starts[0].repo, repo)
  cloudProject.root = dir
  const setupNeeded = await request(`https://${host}/v1/cloud/runs`, 'POST', deviceToken, {
    projectId: cloudProject.id, prompt: 'Needs setup',
  })
  assert.equal(setupNeeded.status, 409)
  assert.equal(JSON.parse(setupNeeded.body).error, require('../main/codex-cloud.cjs').setupMessage)
  cloudProject.root = process.cwd()
  const stopped = await request(`https://${host}/v1/cloud/runs/run-new/stop`, 'POST', deviceToken, {})
  assert.equal(stopped.status, 200)
  const continued = await request(`https://${host}/v1/cloud/runs/run-new/follow-up`, 'POST', deviceToken, {
    prompt: 'Continue',
  })
  assert.equal(continued.status, 200)
  assert.equal(starts[1].threadId, 'thread-1')
  phone.event({ method: 'codexCloud/changed', params: { run: cloudRun } })
  assert.ok(phone.events.some((event) => event.method === 'codexCloud/changed'))
  delete agent.codexCloud
  assert.equal((await request(`https://${host}/v1/cloud/runs`, 'GET', deviceToken)).status, 404)
  const helloWithoutCodexCloud = JSON.parse(
    (await request(`https://${host}/v1/hello`, 'GET', deviceToken)).body
  )
  assert.equal(helloWithoutCodexCloud.capabilities.includes('codexCloud'), false)
  assert.equal(helloWithoutCodexCloud.capabilities.includes('codexCloudTasks'), false)
  agent.codexCloud = { available: () => true }
  for (const capability of ['pendingApprovals', 'questions', 'agentRuns', 'usage', 'modelDetails', 'turnUsage'])
    assert.ok(hello.capabilities.includes(capability))
  assert.equal(hello.capabilities.includes('push'), false)
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', deviceToken, {
        apnsToken: 'a'.repeat(64),
        environment: 'sandbox',
        events: ['approval'],
      })
    ).status,
    404
  )
  crewRows.push(
    { id: 'agent-full-flag', name: 'Full flag', model: 'model-1', full: true, permission: 'default', working: false },
    { id: 'agent-full-permission', name: 'Full permission', model: 'model-2', full: false, permission: 'full-access', working: false },
    { id: 'agent-limitless', name: 'Limitless', model: 'model-3', full: true, permission: 'limitless', working: false },
    { id: 'agent-invalid-limitless', name: 'Invalid Limitless', model: 'model-1', full: true, permission: 'limitless', working: false },
    { id: 'agent-restricted', name: 'Restricted', model: 'model-2', full: false, permission: 'default', working: false },
  )
  const generated = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const privatePem = generated.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const keyFile = path.join(dir, 'generated-test-key.p8')
  fs.writeFileSync(keyFile, privatePem, { mode: 0o600 })
  const invalidKeyFile = path.join(dir, 'generated-wrong-curve.p8')
  fs.writeFileSync(
    invalidKeyFile,
    generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { mode: 0o600 }
  )
  await assert.rejects(phone.importPushKey(invalidKeyFile, 'ABC123DE45'), /P-256/)
  await phone.importPushKey(keyFile, 'ABC123DE45')
  const phonePort = phone.status().port
  await phone.configure('stop')
  await phone.configure('start', { port: phonePort })
  assert.deepEqual(phone.status().push, { configured: true, keyId: 'ABC123DE45' })
  assert.equal(fs.existsSync(keyFile), true)
  assert.equal(fs.readFileSync(phone.pushKeyFile).toString().includes(privatePem), false)
  assert.equal(fs.statSync(phone.pushKeyFile).mode & 0o777, 0o600)
  assert.equal(fs.readFileSync(phone.settingsFile, 'utf8').includes(privatePem), false)
  assert.equal(JSON.stringify(phone.status()).includes(privatePem), false)
  const apnsRequests = []
  const apnsReplies = []
  const apnsWaiters = []
  let apnsNow = 1_700_000_000_000
  const waitForApns = (count) => {
    if (apnsRequests.length >= count) return Promise.resolve(apnsRequests.slice())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timed out waiting for a fake APNs request.')), 5000)
      apnsWaiters.push({
        count,
        resolve: (rows) => {
          clearTimeout(timer)
          resolve(rows)
        },
      })
    })
  }
  const apnsServerKey = path.join(dir, 'apns-server.key')
  const apnsServerCert = path.join(dir, 'apns-server.crt')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-keyout',
    apnsServerKey,
    '-out',
    apnsServerCert,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=localhost',
  ], { stdio: 'ignore' })
  const apnsServer = http2.createSecureServer({
    key: fs.readFileSync(apnsServerKey),
    cert: fs.readFileSync(apnsServerCert),
  })
  apnsServer.on('stream', (stream, headers) => {
    const chunks = []
    stream.on('data', (chunk) => chunks.push(chunk))
    stream.on('end', () => {
      apnsRequests.push({ headers, payload: Buffer.concat(chunks).toString() })
      for (let i = apnsWaiters.length - 1; i >= 0; i--) {
        if (apnsRequests.length >= apnsWaiters[i].count)
          apnsWaiters.splice(i, 1)[0].resolve(apnsRequests.slice())
      }
      const reply = apnsReplies.shift() || { status: 200 }
      if (reply.status === 403) apnsNow += 1000
      stream.respond({ ':status': reply.status, 'content-type': 'application/json' })
      stream.end(reply.reason ? JSON.stringify({ reason: reply.reason }) : '')
    })
  })
  await new Promise((resolve, reject) => {
    apnsServer.once('error', reject)
    apnsServer.listen(0, 'localhost', resolve)
  })
  t.after(async () => {
    phone.apns?.close()
    await new Promise((resolve) => apnsServer.close(resolve))
  })
  const sender = new APNs({
    privateKey: privatePem,
    keyId: 'ABC123DE45',
    endpoint: `https://localhost:${apnsServer.address().port}`,
    ca: fs.readFileSync(apnsServerCert),
    now: () => apnsNow,
    idle: 30000,
  })
  phone.apns = sender
  let sendCalls = 0
  const sendApns = sender.send.bind(sender)
  sender.send = (...args) => {
    sendCalls++
    return sendApns(...args)
  }
  const cachedJWT = sender.jwt()
  assert.equal(sender.jwt() === cachedJWT, true)
  apnsNow += 49 * 60 * 1000
  assert.equal(sender.jwt() === cachedJWT, true)
  apnsNow += 60 * 1000
  assert.equal(sender.jwt() === cachedJWT, false)
  const assertSigned = (row) => {
    const token = row.headers.authorization.slice('bearer '.length)
    const [header, claims, signature] = token.split('.')
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: 'ABC123DE45' })
    const values = JSON.parse(Buffer.from(claims, 'base64url'))
    assert.equal(values.iss, 'Z32Z82XA66')
    assert.equal(
      verify(
        'sha256',
        Buffer.from(header + '.' + claims),
        { key: generated.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url')
      ),
      true
    )
    return values
  }
  phone.rate.delete('phone-1')
  const registered = await request(`https://${host}/v1/push`, 'POST', deviceToken, {
    apnsToken: 'a'.repeat(64),
    environment: 'sandbox',
    events: ['approval', 'agent/completed'],
  })
  assert.equal(registered.status, 200)
  assert.deepEqual(JSON.parse(registered.body), {})
  assert.equal(phone.devices.find((row) => row.id === 'phone-1').push.token, 'a'.repeat(64))
  assert.ok(JSON.parse((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).body).capabilities.includes('push'))
  apnsReplies.push({ status: 403, reason: 'ExpiredProviderToken' }, { status: 200 })
  const firstPush = apnsRequests.length
  phone.event({ method: 'approval', id: 'request-1', params: { threadId: 'chat-1' } })
  const approvalRequests = (await waitForApns(firstPush + 2)).slice(firstPush)
  assert.equal(approvalRequests.length, 2)
  const sandboxSession = sender.sessions.get('sandbox')?.session
  assert.equal(approvalRequests[0].headers[':method'], 'POST')
  assert.equal(approvalRequests[0].headers[':path'], '/3/device/' + 'a'.repeat(64))
  assert.equal(approvalRequests[0].headers['apns-topic'], 'com.nrth.openkey')
  assert.equal(approvalRequests[0].headers['apns-push-type'], 'alert')
  assert.equal(approvalRequests[0].headers['apns-priority'], '10')
  const firstClaims = assertSigned(approvalRequests[0])
  const retryClaims = assertSigned(approvalRequests[1])
  assert.equal(approvalRequests[0].headers['apns-expiration'], String(firstClaims.iat + 3600))
  assert.equal(firstClaims.iat + 1, retryClaims.iat)
  assert.equal(
    JSON.parse(approvalRequests[0].payload).event,
    'approval'
  )
  assert.deepEqual(JSON.parse(approvalRequests[0].payload), {
    aps: { alert: { title: 'OpenKey', body: 'Approval requested' }, sound: 'default' },
    event: 'approval',
    threadId: 'chat-1',
    requestId: 'request-1',
  })
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', 'a'.repeat(43))).status, 401)
  const catalog = await request(`https://${host}/v1/catalog`, 'GET', deviceToken)
  assert.equal(catalog.status, 200)
  assert.ok(catalog.headers.etag)
  assert.deepEqual(Object.keys(JSON.parse(catalog.body)).sort(), ['agents', 'chatModes', 'etag', 'models', 'permissions', 'plugins', 'projects', 'skills'])
  assert.deepEqual(JSON.parse(catalog.body).agents.map(({ id, fullAccess, limitless }) => ({
    id,
    fullAccess,
    limitless,
  })), [
    { id: 'agent-full-flag', fullAccess: true, limitless: false },
    { id: 'agent-full-permission', fullAccess: true, limitless: false },
    { id: 'agent-limitless', fullAccess: true, limitless: true },
    { id: 'agent-invalid-limitless', fullAccess: true, limitless: false },
    { id: 'agent-restricted', fullAccess: false, limitless: false },
  ])
  crewRows.length = 0
  assert.deepEqual(JSON.parse(catalog.body).chatModes.map(({ id }) => id), ['plan', 'explore', 'text-only'])
  assert.equal(JSON.parse(catalog.body).plugins[0].selectable, true)
  assert.deepEqual(JSON.parse(catalog.body).skills, skillRows)
  assert.deepEqual(JSON.parse(catalog.body).models[0], {
    id: 'studio:auto',
    name: 'Auto',
    provider: 'OpenKey Studio',
    auto: true,
    efforts: ['default'],
    defaultEffort: 'default',
    images: false,
    supportsImages: false,
    abliterated: false,
  })
  assert.deepEqual(JSON.parse(catalog.body).models[1], {
    id: 'model-1',
    name: 'Test',
    provider: 'model',
    efforts: [],
    defaultEffort: 'default',
    images: true,
    supportsImages: true,
    abliterated: false,
    contextLimit: 8192,
    inputUSDPerMillion: 1.5,
    outputUSDPerMillion: 5,
  })
  assert.deepEqual(JSON.parse(catalog.body).models[2], {
    id: 'model-2',
    name: 'Other',
    provider: 'model',
    efforts: [],
    defaultEffort: 'default',
    images: false,
    supportsImages: false,
    abliterated: false,
  })
  const usage = await request(`https://${host}/v1/usage`, 'GET', deviceToken)
  assert.equal(usage.status, 200)
  assert.deepEqual(JSON.parse(usage.body), {
    plan: 'Pro',
    balanceUSD: 12.5,
    models: [{ id: 'm1', remainingPercent: 75, resetsAt: 1800000000000 }],
  })
  assert.deepEqual(usageCalls, [[]])
  phone.usage = async () => ({
    balanceUSD: -1,
    models: [
      { id: 'bad-model', remainingPercent: 101 },
      { id: 'available-model', remainingPercent: 25 },
    ],
  })
  assert.deepEqual(JSON.parse((await request(`https://${host}/v1/usage`, 'GET', deviceToken)).body), {
    models: [{ id: 'available-model', remainingPercent: 25 }],
  })
  assert.ok(JSON.parse(catalog.body).permissions.includes('limitless'))
  modelName = 'Updated'
  phone.event({ method: 'models/updated', params: {} })
  assert.equal(phone.events.at(-1).method, 'catalog/changed')
  for (const fields of [{ answerCard: null }, { answerCard: '__proto__' }, { answerCard: ['recipe'] },
    { answerCard: 'bar', mode: 'text-only' }]) {
    await assert.rejects(phone.turnOptions({ text: 'Hi', ...fields }, { noFolder: true }, 'read-only'), { status: 422 })
  }
  for (const fields of [{ answerDetail: null }, { answerDetail: 'use tools' },
    { answerDetail: 'thorough', effort: 'high' }, { answerDetail: ['brief'] }]) {
    const denied = await request('https://' + host + '/v1/chats', 'POST', deviceToken, { text: 'Hi', ...fields })
    assert.equal(denied.status, 422)
  }
  modelEfforts.push('low', 'medium', 'high')
  const deniedEffort = await request(`https://${host}/v1/chats`, 'POST', deviceToken, { text: 'Hello', effort: 'xhigh' })
  assert.equal(deniedEffort.status, 422)
  assert.equal(sentOptions.length, 0)
  const created = await request(`https://${host}/v1/chats`, 'POST', deviceToken, { text: 'Hello', effort: 'medium' })
  assert.equal(JSON.parse(created.body).id, 'chat-1')
  assert.equal(sentOptions.at(-1).effort, 'medium')
  const autoCreated = await request(`https://${host}/v1/chats`, 'POST', deviceToken, {
    text: 'Route this from the phone',
    model: 'studio:auto',
  })
  assert.equal(autoCreated.status, 201)
  assert.equal(sentOptions.at(-1).model, 'studio:auto')
  const chatPage = await request(`https://${host}/v1/chats`, 'GET', deviceToken)
  assert.equal(JSON.parse(chatPage.body).chats[0].id, 'chat-1')
  const chatDetail = await request(`https://${host}/v1/chats/chat-1`, 'GET', deviceToken)
  assert.equal(JSON.parse(chatDetail.body).chat.context.limit, 8192)
  assert.deepEqual(JSON.parse(chatDetail.body).items, [])
  const selectedTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Review this',
    effort: 'high',
    mode: 'plan',
    pluginIds: ['plugin-review'],
    skillIds: ['Studio/skills/review.md'],
  })
  assert.equal(selectedTurn.status, 202)
  assert.equal(sentOptions.at(-1).effort, 'high')
  assert.equal(sentOptions.at(-1).mode, 'read')
  assert.equal(sentOptions.at(-1).plan, true)
  assert.deepEqual(sentOptions.at(-1).tags, [
    { kind: 'plugin', id: 'plugin-review', name: 'Review' },
    { kind: 'skill', id: 'Studio/skills/review.md' },
  ])
  const detail = await request('https://' + host + '/v1/chats/chat-1/messages', 'POST', deviceToken, {
    text: 'Short reply', answerDetail: 'brief', answerCard: 'recipe',
  })
  assert.equal(detail.status, 202)
  assert.equal(sentOptions.at(-1).answerDetail, 'brief')
  assert.equal(sentOptions.at(-1).answerCard, 'recipe')
  assert.equal(sentOptions.at(-1).text, 'Short reply')
  const invalidTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Invalid plugin',
    pluginIds: ['not-installed'],
  })
  assert.equal(invalidTurn.status, 422)
  const textOnlyTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Answer only',
    mode: 'text-only',
  })
  assert.equal(textOnlyTurn.status, 202)
  assert.equal(sentOptions.at(-1).text, 'Text only: Answer only')
  const blockedLimitless = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Should be rejected',
    permission: 'limitless',
  })
  assert.equal(blockedLimitless.status, 422)
  assert.deepEqual(JSON.parse(blockedLimitless.body), { error: 'Limitless needs an abliterated model.' })
  const chat = library.chat('chat-1')
  chat.limitless = true
  chat.handoff = { from: 'model-3', to: 'model-1', used: 150000, time: Date.now() }
  assert.equal(phone.chatPermission(chat), 'limitless')
  assert.deepEqual(phone.chatSummary(chat).handoff, { from: 'model-3', to: 'model-1', used: 150000 })
  assert.deepEqual(phone.chatDetail(chat).chat.handoff, { from: 'model-3', to: 'model-1', used: 150000 })
  const handedOffTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Continue on the handoff target',
    model: 'model-1',
    permission: 'limitless',
  })
  assert.equal(handedOffTurn.status, 202)
  assert.equal(sentOptions.at(-1).limitless, true)
  agentConversation = true
  const handoffAgentRow = {
    id: 'agent-1',
    name: 'Test Agent',
    model: 'model-3',
    permission: 'limitless',
    full: false,
    working: false,
  }
  crewRows.push(handoffAgentRow)
  chat.model = 'model-3'
  delete chat.handoff
  const beforeHandoffEtag = phone.catalog().etag
  phone.catalogEtag = beforeHandoffEtag
  chat.model = 'model-1'
  chat.handoff = { from: 'model-3', to: 'model-1', used: 150000, time: Date.now() }
  const handedOffAgent = phone.catalog().agents.find((row) => row.id === 'agent-1')
  assert.equal(handedOffAgent.model, 'model-1')
  assert.equal(handedOffAgent.limitless, true)
  const afterHandoffEtag = phone.catalog().etag
  assert.notEqual(afterHandoffEtag, beforeHandoffEtag)
  agentPermission = 'limitless'
  phone.rate.delete('phone-1')
  const agentHandoffTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Agent continues after handoff',
    model: 'model-1',
  })
  assert.equal(agentHandoffTurn.status, 202)
  assert.equal(crewMessages.at(-1).input.permission, 'limitless')
  const forwarded = []
  const catalogChangesBeforeEvent = phone.events.filter((event) => event.method === 'catalog/changed').length
  phone.streams.set('phone-1', new Set([{ write: (value) => forwarded.push(value) }]))
  phone.event({
    method: 'studio/handoff',
    params: { threadId: 'chat-1', from: 'model-3', to: 'model-1', used: 150000 },
  })
  const handoffEvent = phone.events.findLast((event) => event.method === 'studio/handoff')
  assert.deepEqual(handoffEvent.params, { threadId: 'chat-1', from: 'model-3', to: 'model-1', used: 150000 })
  assert.ok(forwarded.some((frame) => frame.includes('event: studio/handoff\n')))
  assert.equal(phone.events.filter((event) => event.method === 'catalog/changed').length, catalogChangesBeforeEvent + 1)
  phone.streams.delete('phone-1')
  crewRows.splice(crewRows.indexOf(handoffAgentRow), 1)
  agentConversation = false
  agentPermission = 'default'
  chat.limitless = false
  chat.model = 'model-1'
  delete chat.handoff
  modelIdentity = 'abliterated-test'
  const enabledLimitless = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Run without ordinary caps',
    permission: 'limitless',
  })
  assert.equal(enabledLimitless.status, 202)
  assert.equal(sentOptions.at(-1).limitless, true)
  modelIdentity = 'model-1'
  modelName = 'Test'
  agentConversation = true
  apnsReplies.push({ status: 403, reason: 'InvalidProviderToken' }, { status: 200 })
  const completionStart = apnsRequests.length
  const sentinel = 'PHONE_PUSH_CHAT_SENTINEL'
  phone.event({
    method: 'turn/completed',
    params: { threadId: 'chat-1', turnId: 'turn-1', turn: { status: 'completed', text: sentinel } },
  })
  const completionRequests = (await waitForApns(completionStart + 2)).slice(completionStart)
  assert.equal(completionRequests.length, 2)
  assert.equal(sender.sessions.get('sandbox')?.session === sandboxSession, true)
  assert.equal(assertSigned(completionRequests[0]).iat + 1, assertSigned(completionRequests[1]).iat)
  const completionPayload = JSON.parse(completionRequests[0].payload)
  assert.deepEqual(completionPayload, {
    aps: { alert: { title: 'OpenKey', body: 'Test Agent finished' } },
    event: 'agent/completed',
    threadId: 'chat-1',
    status: 'completed',
  })
  assert.equal(JSON.stringify(completionPayload).includes(sentinel), false)
  agentConversation = false
  const idleSender = new APNs({
    privateKey: privatePem,
    keyId: 'ABC123DE45',
    endpoint: `https://localhost:${apnsServer.address().port}`,
    ca: fs.readFileSync(apnsServerCert),
    now: () => apnsNow,
    idle: 20,
  })
  t.after(() => idleSender.close())
  assert.equal(
    (await idleSender.send({ environment: 'sandbox', token: 'f'.repeat(64) }, { event: 'test' })).status,
    200
  )
  const idleSession = idleSender.sessions.get('sandbox').session
  await new Promise((resolve) => idleSession.once('close', resolve))
  assert.equal(idleSender.sessions.size, 0)
  const fullAccess = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, { text: 'Do it', permission: 'full-access' })
  assert.equal(fullAccess.status, 202)
  assert.equal(sentOptions.at(-1).accessToken, 'test-full-access-token')
  phone.rate.delete('phone-1')
  assert.equal(
    (await request(`https://${host}/v1/photos`, 'POST', deviceToken, { mimeType: 'image/gif', size: 12 }))
      .status,
    415
  )
  assert.equal(
    (
      await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
        mimeType: 'image/png',
        size: 8 * 1024 * 1024 + 1,
      })
    ).status,
    413
  )
  const secondLink = phone.pairLink()
  const secondSecret = new URL(secondLink.url).searchParams.get('s')
  assert.equal(
    (
      await request(`https://${host}/v1/pair`, 'POST', secondSecret, {
        name: 'Second iPhone',
        deviceId: 'phone-2',
      })
    ).status,
    202
  )
  await phone.configure('approve', { deviceId: 'phone-2' })
  const secondToken = JSON.parse(
    (await request(`https://${host}/v1/pair/status`, 'POST', secondSecret, {})).body
  ).token
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(32762, 42)])
  const upload = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: png.length,
  })
  assert.equal(upload.status, 201)
  const photoId = JSON.parse(upload.body).id
  const photoFile = path.join(dir, 'phone', 'uploads', photoId)
  assert.equal(fs.statSync(photoFile).mode & 0o777, 0o600)
  const firstChunk = png.subarray(0, 32768).toString('base64')
  assert.equal(
    (
      await request(`https://${host}/v1/photos/${photoId}/chunks`, 'POST', deviceToken, {
        offset: 1,
        base64: firstChunk,
      })
    ).status,
    409
  )
  assert.equal(
    (
      await request(`https://${host}/v1/photos/${photoId}/chunks`, 'POST', secondToken, {
        offset: 0,
        base64: firstChunk,
      })
    ).status,
    404
  )
  const oversizedChunkUpload = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: 32769,
  })
  const oversizedChunkId = JSON.parse(oversizedChunkUpload.body).id
  assert.equal(
    (
      await request(`https://${host}/v1/photos/${oversizedChunkId}/chunks`, 'POST', deviceToken, {
        offset: 0,
        base64: Buffer.alloc(32769).toString('base64'),
      })
    ).status,
    413
  )
  phone.discardPhoto(oversizedChunkId)
  const first = await request(`https://${host}/v1/photos/${photoId}/chunks`, 'POST', deviceToken, {
    offset: 0,
    base64: firstChunk,
  })
  assert.deepEqual(JSON.parse(first.body), { nextOffset: 32768, complete: false })
  const final = await request(`https://${host}/v1/photos/${photoId}/chunks`, 'POST', deviceToken, {
    offset: 32768,
    base64: png.subarray(32768).toString('base64'),
  })
  assert.deepEqual(JSON.parse(final.body), { nextOffset: png.length, complete: true })
  assert.equal(
    (
      await request(`https://${host}/v1/chats`, 'POST', secondToken, {
        text: 'No access',
        photoIds: [photoId],
      })
    ).status,
    404
  )
  imagesEnabled = false
  assert.equal(
    JSON.parse((await request(`https://${host}/v1/catalog`, 'GET', deviceToken)).body).models[1].images,
    false
  )
  const unsupported = await request(`https://${host}/v1/chats`, 'POST', deviceToken, {
    text: 'Look at this',
    photoIds: [photoId],
  })
  assert.equal(unsupported.status, 422)
  assert.deepEqual(JSON.parse(unsupported.body), { error: 'This model does not accept photos.' })
  imagesEnabled = true
  const withPhoto = await request(`https://${host}/v1/chats`, 'POST', deviceToken, {
    text: 'Look at this',
    photoIds: [photoId],
  })
  assert.equal(withPhoto.status, 201)
  assert.equal(fakeEngine.turns.at(-1).images[0].mimeType, 'image/png')
  assert.equal(Buffer.from(fakeEngine.turns.at(-1).images[0].data, 'base64').equals(png), true)
  assert.equal(fs.existsSync(photoFile), false)
  phone.rate.delete('phone-1')
  const messagePhoto = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: png.length,
  })
  const messagePhotoId = JSON.parse(messagePhoto.body).id
  const messageBytes = png.subarray(0, 32768).toString('base64')
  await request(`https://${host}/v1/photos/${messagePhotoId}/chunks`, 'POST', deviceToken, {
    offset: 0,
    base64: messageBytes,
  })
  await request(`https://${host}/v1/photos/${messagePhotoId}/chunks`, 'POST', deviceToken, {
    offset: 32768,
    base64: png.subarray(32768).toString('base64'),
  })
  const withMessagePhoto = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Another photo',
    photoIds: [messagePhotoId],
  })
  assert.equal(withMessagePhoto.status, 202)
  assert.equal(sentOptions.at(-1).images[0].mimeType, 'image/png')
  phone.rate.delete('phone-1')
  imagesEnabled = false
  const autoPhoto = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: png.length,
  })
  const autoPhotoId = JSON.parse(autoPhoto.body).id
  await request(`https://${host}/v1/photos/${autoPhotoId}/chunks`, 'POST', deviceToken, {
    offset: 0,
    base64: png.subarray(0, 32768).toString('base64'),
  })
  await request(`https://${host}/v1/photos/${autoPhotoId}/chunks`, 'POST', deviceToken, {
    offset: 32768,
    base64: png.subarray(32768).toString('base64'),
  })
  const autoPhotoTurn = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Route this photo with Auto',
    model: 'studio:auto',
    photoIds: [autoPhotoId],
  })
  assert.equal(autoPhotoTurn.status, 202)
  assert.equal(sentOptions.at(-1).model, 'studio:auto')
  assert.equal(sentOptions.at(-1).images[0].mimeType, 'image/png')
  imagesEnabled = true
  phone.rate.delete('phone-1')
  const crewPhoto = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: png.length,
  })
  const crewPhotoId = JSON.parse(crewPhoto.body).id
  await request(`https://${host}/v1/photos/${crewPhotoId}/chunks`, 'POST', deviceToken, {
    offset: 0,
    base64: png.subarray(0, 32768).toString('base64'),
  })
  await request(`https://${host}/v1/photos/${crewPhotoId}/chunks`, 'POST', deviceToken, {
    offset: 32768,
    base64: png.subarray(32768).toString('base64'),
  })
  agentConversation = true
  const crewReply = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Agent, inspect this',
    effort: 'low',
    permission: 'default',
    photoIds: [crewPhotoId],
  })
  assert.equal(crewReply.status, 202)
  assert.equal(crewMessages.at(-1).input.effort, 'low')
  assert.equal(crewMessages.at(-1).input.images[0].mimeType, 'image/png')
  agentConversation = false
  phone.rate.delete('phone-1')
  const badMagic = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/jpeg',
    size: 8,
  })
  const badMagicId = JSON.parse(badMagic.body).id
  const rejectedImage = await request(
    `https://${host}/v1/photos/${badMagicId}/chunks`,
    'POST',
    deviceToken,
    { offset: 0, base64: Buffer.from('notimage').toString('base64') }
  )
  assert.equal(rejectedImage.status, 422)
  assert.equal(phone.photos.has(badMagicId), false)
  const badSize = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: 8,
  })
  const badSizeId = JSON.parse(badSize.body).id
  const rejectedSize = await request(`https://${host}/v1/photos/${badSizeId}/chunks`, 'POST', deviceToken, {
    offset: 0,
    base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString('base64'),
  })
  assert.equal(rejectedSize.status, 422)
  assert.equal(phone.photos.has(badSizeId), false)
  const expiring = await request(`https://${host}/v1/photos`, 'POST', deviceToken, {
    mimeType: 'image/png',
    size: 8,
  })
  const expiringId = JSON.parse(expiring.body).id
  now += 15 * 60 * 1000 + 1
  const expiredUpload = await request(
    `https://${host}/v1/photos/${expiringId}/chunks`,
    'POST',
    deviceToken,
    { offset: 0, base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') }
  )
  assert.equal(expiredUpload.status, 404)
  assert.equal(phone.photos.has(expiringId), false)
  phone.rate.delete('phone-1')
  for (let i = 0; i < 8; i++)
    assert.equal(
      (await request(`https://${host}/v1/photos`, 'POST', deviceToken, { mimeType: 'image/png', size: 8 }))
        .status,
      201
    )
  assert.equal(
    (await request(`https://${host}/v1/photos`, 'POST', deviceToken, { mimeType: 'image/png', size: 8 }))
      .status,
    429
  )
  phone.clearPhotos()
  phone.rate.delete('phone-1')
  phone.rate.delete('phone-2')
  const waitForRegistrationRemoval = (deviceId) =>
    new Promise((resolve) => {
      const removeRegistration = phone.removePushRegistration.bind(phone)
      phone.removePushRegistration = (id) => {
        removeRegistration(id)
        if (id !== deviceId) return
        phone.removePushRegistration = removeRegistration
        resolve()
      }
    })
  apnsReplies.push({ status: 410, reason: 'Unregistered' })
  const removal410 = waitForRegistrationRemoval('phone-1')
  const removalStart = apnsRequests.length
  phone.sendPush('approval', { event: 'approval', threadId: 'chat-1', requestId: 'request-410' })
  await waitForApns(removalStart + 1)
  await removal410
  assert.equal(phone.devices.find((row) => row.id === 'phone-1').push, undefined)
  phone.rate.delete('phone-1')
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', deviceToken, {
        apnsToken: 'b'.repeat(64),
        environment: 'sandbox',
        events: ['approval'],
      })
    ).status,
    200
  )
  apnsReplies.push({ status: 400, reason: 'BadDeviceToken' })
  const badTokenRemoval = waitForRegistrationRemoval('phone-1')
  const badTokenStart = apnsRequests.length
  phone.sendPush('approval', { event: 'approval', threadId: 'chat-1', requestId: 'request-bad-token' })
  await waitForApns(badTokenStart + 1)
  await badTokenRemoval
  assert.equal(phone.devices.find((row) => row.id === 'phone-1').push, undefined)
  phone.rate.delete('phone-2')
  const secondPushToken = 'c'.repeat(64)
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', secondToken, {
        apnsToken: secondPushToken,
        environment: 'production',
        events: ['agent/completed'],
      })
    ).status,
    200
  )
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', secondToken, {
        apnsToken: null,
        environment: 'production',
        events: [],
      })
    ).status,
    200
  )
  assert.equal(phone.devices.find((row) => row.id === 'phone-2').push, undefined)
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', secondToken, {
        apnsToken: secondPushToken,
        environment: 'production',
        events: ['agent/completed'],
      })
    ).status,
    200
  )
  phone.remove('phone-2')
  assert.equal(phone.devices.some((row) => row.id === 'phone-2'), false)
  const approvedRequest = await request(`https://${host}/v1/approvals/request-1`, 'POST', deviceToken, { decision: 'allow' })
  assert.equal(approvedRequest.status, 200)
  assert.deepEqual(phone.agent.lastApproval, ['request-1', true])
  agent.requestDetails.set('tool-request', {
    threadId: 'chat-1',
    kind: 'tool',
    action: 'command',
    title: 'Review command',
    command: 'never expose this command',
    cwd: '/private/path',
  })
  agent.requestDetails.set('question-request', {
    threadId: 'chat-1',
    kind: 'studio/question',
    action: 'question',
    title: 'Which layout?',
    form: {
      properties: {
        answer: {
          type: 'string',
          oneOf: [{ const: 'compact', title: 'Compact' }, { const: 'wide', title: 'Wide' }],
        },
      },
    },
  })
  const pendingApprovals = await request(`https://${host}/v1/approvals`, 'GET', deviceToken)
  const pending = JSON.parse(pendingApprovals.body).requests
  assert.equal(pendingApprovals.status, 200)
  assert.deepEqual(pending.find((row) => row.requestId === 'tool-request'), {
    requestId: 'tool-request',
    threadId: 'chat-1',
    kind: 'tool',
    title: 'Review command',
    summary: 'Run a command in No folder',
  })
  assert.doesNotMatch(pendingApprovals.body, /never expose this command|private\/path/)
  assert.deepEqual(pending.find((row) => row.requestId === 'question-request'), {
    requestId: 'question-request',
    threadId: 'chat-1',
    kind: 'studio/question',
    title: 'Which layout?',
    summary: 'Answer a question from the agent',
    choices: [
      { id: 'compact', label: 'Compact' },
      { id: 'wide', label: 'Wide' },
    ],
  })
  phone.event({
    id: 'question-request',
    method: 'approval',
    params: { threadId: 'chat-1', command: 'never expose this command' },
  })
  const approvalEvent = phone.events.findLast((event) => event.method === 'approval')
  assert.deepEqual(approvalEvent.params, pending.find((row) => row.requestId === 'question-request'))
  assert.doesNotMatch(JSON.stringify(approvalEvent), /never expose this command/)
  const answered = await request(`https://${host}/v1/approvals/question-request`, 'POST', deviceToken, {
    choiceId: 'compact',
  })
  assert.equal(answered.status, 200)
  assert.deepEqual(agent.lastApproval, ['question-request', { answer: 'compact' }])
  assert.equal((await request(`https://${host}/v1/approvals/question-request`, 'POST', deviceToken, {
    choiceId: 'compact',
  })).status, 422)
  crewRows.push({ id: 'agent-1', name: 'Daily agent', project: 'project-2' })
  workflowRows.push({
    id: 'workflow-1',
    name: 'Daily review',
    project: 'project-2',
    status: 'ready',
    index: 0,
    steps: [{ profile: 'review', text: 'private workflow instructions' }],
  })
  const runs = await request(`https://${host}/v1/agents/agent-1/runs`, 'GET', deviceToken)
  assert.deepEqual(JSON.parse(runs.body), {
    runs: [],
    workflows: [{ id: 'workflow-1', name: 'Daily review', nextRun: null }],
  })
  assert.equal((await request(`https://${host}/v1/agents/agent-1/runs`, 'POST', deviceToken, {
    workflowId: 'unknown',
  })).status, 404)
  const startedRun = await request(`https://${host}/v1/agents/agent-1/runs`, 'POST', deviceToken, {
    workflowId: 'workflow-1',
  })
  assert.equal(startedRun.status, 200)
  assert.deepEqual(JSON.parse(startedRun.body), { id: 'run-2', chatId: 'workflow-chat' })
  assert.doesNotMatch(runs.body, /private workflow instructions/)
  const activeRuns = await request(`https://${host}/v1/agents/agent-1/runs`, 'GET', deviceToken)
  assert.deepEqual(JSON.parse(activeRuns.body).runs, [{
    id: 'run-2',
    chatId: 'workflow-chat',
    status: 'running',
    title: 'Daily review',
    updated: 123,
  }])
  assert.equal((await request(`https://${host}/v1/chats`, 'POST', deviceToken, { text: 'x'.repeat(70000) })).status, 413)
  const expired = phone.pairLink()
  const expiredSecret = new URL(expired.url).searchParams.get('s')
  phone.pending.get(expiredSecret).expires = Date.now() - 1
  assert.equal((await request(`https://${host}/v1/pair/status`, 'POST', expiredSecret, {})).status, 401)
  const denied = phone.pairLink()
  const deniedSecret = new URL(denied.url).searchParams.get('s')
  const deniedPair = await request(`https://${host}/v1/pair`, 'POST', deniedSecret, {
    name: 'Denied iPhone',
    deviceId: 'denied-device',
  })
  assert.equal(deniedPair.status, 202)
  await phone.configure('deny', { deviceId: 'denied-device' })
  const deniedStatus = await request(`https://${host}/v1/pair/status`, 'POST', deniedSecret, {})
  assert.equal(deniedStatus.status, 401)
  assert.deepEqual(JSON.parse(deniedStatus.body), {})
  assert.equal(phone.pending.has(deniedSecret), false)
  assert.equal((await request(`https://${host}/v1/unknown`, 'GET', deviceToken)).status, 404)
  assert.equal((await request(`https://${host}/v1/hello`, 'POST', deviceToken, {})).status, 404)
  phone.rate.delete('phone-1')
  const limited = await Promise.all(Array.from({ length: 21 }, () => request(`https://${host}/v1/hello`, 'GET', deviceToken)))
  assert.ok(limited.some((response) => response.status === 429))
  phone.rate.delete('phone-1')
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', deviceToken, {
        apnsToken: 'd'.repeat(64),
        environment: 'sandbox',
        events: ['approval'],
      })
    ).status,
    200
  )
  phone.event({ method: 'crew/changed', params: { agents: [] } })
  phone.event({ method: 'crew/changed', params: { agents: [] } })
  const resumeFrom = phone.events.at(-2).id
  const stream = await new Promise((resolve, reject) => {
    const req = https.get(`https://${host}/v1/events`, {
      rejectUnauthorized: false,
      headers: { Authorization: 'Bearer ' + deviceToken, 'Last-Event-ID': String(resumeFrom) },
    }, resolve)
    req.on('error', reject)
  })
  const resumed = await new Promise((resolve) => stream.once('data', resolve))
  assert.match(resumed.toString(), new RegExp('id: ' + (resumeFrom + 1)))
  const sendsBeforeForeground = sendCalls
  phone.sendPush('approval', { event: 'approval', threadId: 'chat-1', requestId: 'foreground' })
  assert.equal(sendCalls, sendsBeforeForeground)
  const delta = new Promise((resolve) => stream.once('data', resolve))
  phone.event({ method: 'item/agentMessage/delta', params: { threadId: 'chat-1', turnId: 'turn-1', itemId: 'item-1', delta: 'Hello' } })
  assert.match((await delta).toString(), /item\/agentMessage\/delta/)
  phone.event({ method: 'item/commandExecution/outputDelta', params: { threadId: 'chat-1', itemId: 'tool-1', delta: 'x'.repeat(10000) } })
  assert.ok(Buffer.byteLength(phone.events.at(-1).params.delta) <= 2048)
  phone.rate.delete('phone-1')
  const followUp = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Summarize next',
    effort: 'high',
    delivery: 'queue',
  })
  assert.equal(followUp.status, 202)
  assert.equal(queueRows.get('chat-1').items[0].options.effort, 'high')
  assert.deepEqual(JSON.parse(followUp.body), { queuedId: 'queued-1' })
  const queuedDetail = await request(`https://${host}/v1/chats/chat-1`, 'GET', deviceToken)
  assert.deepEqual(JSON.parse(queuedDetail.body).queued, [
    { id: 'queued-1', text: 'Summarize next', delivery: 'queue' },
  ])
  const steered = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, {
    text: 'Focus on tests',
    delivery: 'steer',
  })
  assert.equal(steered.status, 202)
  assert.deepEqual(agent.lastSteer, ['chat-1', 'Focus on tests'])
  histories.set('chat-1', [{
    id: 'turn-usage',
    started: 10,
    finished: 125,
    input: 20,
    output: 5,
    cached: 4,
    performance: { calls: 2 },
    items: [
      { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'Original request' }] },
      { id: 'assistant-1', type: 'agentMessage', text: 'Previous answer' },
    ],
  }])
  const detailWithUsage = JSON.parse((await request(`https://${host}/v1/chats/chat-1`, 'GET', deviceToken)).body)
  assert.deepEqual(detailWithUsage.items.at(-1).usage, {
    inputTokens: 20,
    outputTokens: 5,
    cachedTokens: 4,
    calls: 2,
    elapsedMs: 115,
  })
  phone.event({
    method: 'turn/completed',
    params: {
      threadId: 'chat-1',
      turnId: 'turn-usage',
      turn: { id: 'turn-usage', status: 'completed', started: 10, finished: 125, input: 20, output: 5, cached: 4, performance: { calls: 2 } },
    },
  })
  const completedEvent = phone.events.findLast((event) => event.method === 'turn/completed')
  assert.deepEqual(completedEvent.params.turn.usage, detailWithUsage.items.at(-1).usage)
  const branch = await request(`https://${host}/v1/chats/chat-1/branches`, 'POST', deviceToken, {
    throughItemId: 'assistant-1',
  })
  assert.equal(branch.status, 201)
  const branchId = JSON.parse(branch.body).id
  assert.ok(library.chat(branchId))
  const retried = await request(`https://${host}/v1/chats/chat-1/retry`, 'POST', deviceToken, {
    itemId: 'assistant-1',
    model: 'model-1',
  })
  assert.equal(retried.status, 202)
  assert.equal(sentOptions.at(-1).text, 'Original request')
  assert.equal(sentOptions.at(-1).model, 'model-1')
  const compared = await request(`https://${host}/v1/chats/chat-1/compare`, 'POST', deviceToken, {
    text: 'Compare these',
    modelIds: ['model-1', 'model-2'],
  })
  assert.deepEqual(JSON.parse(compared.body), { chatIds: ['compare-1', 'compare-2'] })
  const renamed = await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    title: 'Release notes',
    pinned: true,
  })
  assert.equal(renamed.status, 200)
  assert.equal(JSON.parse(renamed.body).chat.pinned, true)
  assert.equal(JSON.parse(renamed.body).chat.archived, false)
  assert.ok(phone.events.some((event) => event.method === 'chat/updated' && event.params.threadId === 'chat-1'))
  const filtered = await request(`https://${host}/v1/chats?query=release`, 'GET', deviceToken)
  assert.equal(JSON.parse(filtered.body).chats[0].id, 'chat-1')
  assert.equal(JSON.parse(filtered.body).chats[0].pinned, true)
  agentConversation = true
  assert.equal((await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    title: 'No rename',
  })).status, 422)
  assert.equal((await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    archived: true,
  })).status, 422)
  assert.equal((await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    project: 'project-2',
  })).status, 422)
  agentConversation = false
  queueRows.delete('chat-1')
  library.data.projects.push({ id: 'project-2', name: 'Project 2', root: dir })
  const beforeEdit = { ...library.chat('chat-1') }
  const eventCount = phone.events.length
  for (const edits of [
    { title: 'Rejected', pinned: 1 },
    { title: 'Rejected', pinned: false, archived: 'yes' },
    { title: 'Rejected', pinned: false, archived: true, project: 'missing' },
  ]) {
    assert.equal((await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, edits)).status, 422)
    assert.deepEqual(library.chat('chat-1'), beforeEdit)
    assert.equal(phone.events.length, eventCount)
  }
  const moved = await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    project: 'project-2',
  })
  assert.equal(moved.status, 200)
  assert.equal(JSON.parse(moved.body).chat.project, 'project-2')
  const archived = await request(`https://${host}/v1/chats/chat-1`, 'PATCH', deviceToken, {
    archived: true,
  })
  assert.equal(archived.status, 200)
  assert.equal((await request(`https://${host}/v1/chats/chat-1`, 'GET', deviceToken)).status, 404)
  const archiveList = await request(`https://${host}/v1/chats?archived=true`, 'GET', deviceToken)
  assert.ok(JSON.parse(archiveList.body).chats.some((chat) => chat.id === 'chat-1'))
  assert.ok(phone.events.some((event) => event.method === 'chat/updated' && event.params.threadId === 'chat-1'))
  const closed = new Promise((resolve) => stream.once('end', resolve))
  phone.remove('phone-1')
  await closed
  assert.equal(phone.devices.some((row) => row.id === 'phone-1'), false)
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).status, 401)
  await phone.configure('remove-push-key')
  assert.deepEqual(phone.status().push, { configured: false, keyId: '' })
  assert.equal(fs.existsSync(phone.pushKeyFile), false)
  assert.equal(fs.existsSync(keyFile), true)
  assert.equal(
    (
      await request(`https://${host}/v1/push`, 'POST', secondToken, {
        apnsToken: 'e'.repeat(64),
        environment: 'sandbox',
        events: ['approval'],
      })
    ).status,
    404
  )
})

test('Phone uses a named curve accepted by Electron and keeps the certificate on restart', async (t) => {
  const { phone } = statusPhone(t)
  phone.devices = []
  const first = await phone.certificate()
  const description = execFileSync('openssl', ['x509', '-text', '-noout'], { input: first.cert, encoding: 'utf8' })
  assert.match(description, /ASN1 OID: prime256v1/)
  require('node:tls').createSecureContext(first)
  assert.equal((await phone.certificate()).fingerprint, first.fingerprint)
  const tls = require('node:tls')
  const incompatible = t.mock.method(tls, 'createSecureContext', () => { throw Error('DECODE_ERROR') })
  phone.devices = [{ id: 'trusted' }]
  assert.equal((await phone.certificate()).fingerprint, first.fingerprint)
  phone.devices = []
  const replacement = await phone.certificate()
  incompatible.mock.restore()
  assert.notEqual(replacement.fingerprint, first.fingerprint)
  assert.equal((await phone.certificate()).fingerprint, replacement.fingerprint)
  assert.deepEqual(fs.readFileSync(path.join(phone.dir, 'server.crt')), first.cert)
})
