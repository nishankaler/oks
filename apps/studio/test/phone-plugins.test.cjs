const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { Phone } = require('../main/phone.cjs')
const { Queue } = require('../main/queue.cjs')
const { Integrations } = require('../main/integrations.cjs')
const { Toolkit } = require('../main/toolkit.cjs')

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mobile-tools-'))
  const integrations = new Integrations(dir)
  const connections = { rows: [], active: new Map(), list() { return this.rows } }
  const tools = new Toolkit(dir, connections, integrations)
  const phone = new Phone({
    dir, platform: 'test', library: { data: { projects: [], chats: [] } },
    agent: { active: new Map(), tools }, models: () => [], crew: { list: () => [] },
    queue: { rows: new Map() }, plugins: () => integrations.plugins(),
    phoneConnections: () => connections.list(), bundledGuides: () => integrations.plugins(true),
    installGuide: async () => false,
  })
  const device = { id: 'test' }
  phone.devices = [device]
  phone.deviceFor = () => ({ row: device })
  phone.addresses = () => []
  t.after(async () => {
    await phone.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const send = (ids, permission = 'default', opts = {}) =>
    phone.turnOptions({ text: 'Test', pluginIds: ids, ...opts }, { noFolder: true }, permission)
  async function install(body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/v1/plugins/install', headers: { 'content-type': 'application/json' },
    })
    let status
    await phone.handle(req, { setHeader() {}, writeHead(code) { status = code }, end() {} })
    return status
  }
  return { phone, integrations, connections, tools, send, install }
}

test('a Mac advertises Apple Calendar as a built-in, without a server or installation', async (t) => {
  const { phone, send, tools } = fixture(t)
  const calendar = () => phone.catalog().plugins.filter(row => row.name === 'Apple Calendar')
  assert.deepEqual(calendar(), [])
  phone.platform = 'darwin'
  const [entry] = calendar()
  assert.equal(calendar().length, 1)
  assert.ok(entry.enabled && entry.selectable && !entry.installable)
  assert.equal(entry.kind, 'builtin')
  const { tags } = await send([entry.id], 'read-only', { text: 'Show my calendar today' })
  assert.deepEqual(tags, [{ id: 'calendar', kind: 'builtin', name: entry.name }])
  assert.match(await tools.context(tags, null, 'read'), /calendar_events/)
  await assert.rejects(send([entry.id], 'default', { mode: 'text-only' }), { status: 422 })
  phone.platform = 'test'
  await assert.rejects(send([entry.id]), { status: 422 })
})

test('each Studio guide can be selected independently after installation', async (t) => {
  const { phone, integrations, send, tools } = fixture(t)
  const entries = phone.catalog().plugins
  assert.ok(entries.length >= 30)
  assert.equal(entries.length, integrations.plugins(true).length)
  assert.ok(entries.every((row) => row.installable && !row.selectable))
  for (const row of entries) {
    await assert.rejects(send([row.id]), { status: 422 })
    integrations.change(row.id, true)
    const { tags } = await send([row.id])
    assert.deepEqual(tags, [{ id: row.id, kind: 'plugin', name: row.name }])
    const prompt = await tools.context(tags, null, 'edit')
    assert.ok(prompt.includes(row.name), row.name)
  }
  assert.ok(phone.catalog().plugins.every((row) => row.enabled && row.selectable && !row.installable))
  t.diagnostic(entries.length + ' bundled guides reached the real Studio toolkit')
})

test('link metadata stays on the computer and changing a tool invalidates the old selector', async (t) => {
  const { connections, phone, send, tools } = fixture(t)
  const linked = { id: 'private-id', name: 'Calendar', app: 'Calendar', tools: ['list_events'],
    account: 'private-account', command: 'private-command', url: 'https://example.invalid/private' }
  const app = { id: 'private-studio', name: 'Bookings', chatgpt: true, tools: ['get_bookings'] }
  connections.rows.push(linked, app)
  const exposed = phone.catalog().plugins.filter((row) => row.kind === 'connection')
  assert.equal(exposed.length, 2)
  assert.equal(exposed[0].toolCount, 1)
  assert.doesNotMatch(JSON.stringify(exposed), /private|list_events|get_bookings/)
  const ids = exposed.map((row) => row.id)
  const { tags } = await send(ids)
  assert.deepEqual(tags.map((tag) => tag.id), [linked.id, app.id])
  assert.ok(tags.every((tag) => tag.kind === 'connection'))
  assert.match(await tools.context(tags, null, 'edit'), /list_events/)
  await assert.rejects(send(ids, 'read-only'), { status: 422 })
  await assert.rejects(send(ids, 'default', { mode: 'plan' }), { status: 422 })
  await assert.rejects(send(ids, 'default', { mode: 'text-only' }), { status: 422 })
  await assert.rejects(send([linked.id]), { status: 422 })
  await assert.rejects(send([ids[0], ids[0]]), { status: 422 })
  app.disabled = true
  await assert.rejects(send(ids), { status: 422 })
  linked.tools.push('other')
  await assert.rejects(send([ids[0]]), { status: 422 })
  assert.equal(connections.active.size, 0)
})

function queuedFixture(t) {
  const { phone, connections } = fixture(t)
  const chat = { id: 'chat', project: 'project', model: 'test', mode: 'edit', plan: false }
  const connection = { id: 'notes', name: 'Notes', tools: ['find'] }
  connections.rows.push(connection)
  const selector = phone.catalog().plugins.find((plugin) => plugin.kind === 'connection').id
  const sent = [], events = []
  phone.opening = {}
  phone.library.chat = () => chat
  phone.library.project = () => ({ noFolder: true })
  phone.crew.of = () => undefined
  phone.agent.library = phone.library
  phone.agent.history = () => []
  phone.agent.steering = new Set()
  phone.agent.active.set(chat.id, {})
  phone.agent.send = async (options) => { sent.push(structuredClone(options)); return chat }
  const queue = phone.queue = new Queue(phone.agent, (event) => events.push(event))
  async function submit(overrides) {
    const body = { text: 'Search', delivery: 'queue', pluginIds: [selector], permission: 'default', ...overrides }
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/v1/chats/chat/messages', headers: { 'content-type': 'application/json' },
    })
    let status, result
    await phone.handle(req, { setHeader() {}, writeHead(code) { status = code }, end(body) { result = body } })
    assert.equal(status, 202, result)
    assert.ok(queue.rows.has(chat.id))
  }
  async function run() {
    phone.agent.active.clear()
    await queue.next(chat.id)
  }
  return { phone, queue, connection, sent, events, submit, run }
}

test('queued phone selections run once and never copy phone validation into turn options', async (t) => {
  const { submit, run, sent, queue, events } = queuedFixture(t)
  await submit()
  await run()
  await run()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].tags, [{ kind: 'connection', name: 'Notes', id: 'notes' }])
  assert.equal(queue.rows.size, 0)
  assert.doesNotMatch(JSON.stringify([sent, events]), /app-[0-9a-f]{64}/)
})

test('queued phone messages pause on tool changes, even for agents or implicit queueing', async (t) => {
  for (const route of ['explicit', 'agent', 'implicit']) {
    const { phone, connection, submit, run, sent, queue, events } = queuedFixture(t)
    if (route === 'agent') phone.crew.of = () => ({ id: 'bot' })
    await submit(route === 'implicit' ? { delivery: undefined } : {})
    connection.tools = ['write']
    await run()
    await queue.change('chat', null, 'resume')
    assert.equal(queue.rows.get('chat').paused, true)
    assert.match(events.find((e) => e.method === 'error').params.error.message, /plugins changed/)
    assert.equal(sent.length, 0)
  }
})

test('queued phone turns require the same device, active account approval and listener lifetime', async (t) => {
  for (const change of ['replace', 'expire', 'restart']) {
    const { phone, submit, run, sent, queue } = queuedFixture(t)
    const [device] = phone.devices
    if (change === 'expire') {
      device.accountScope = phone.settings.accountScope = 'scope'
      phone.account.session = { scope: 'scope', hide: async () => {} }
      phone.account.service = { until: Date.now() + 90000, session: phone.account.session }
    }
    await submit({ pluginIds: [] })
    if (change === 'replace') phone.devices = [{ ...device }]
    if (change === 'expire') phone.account.service.until = 0
    if (change === 'restart') phone.opening = {}
    const key = queue.rows.get('chat').items[0].key
    phone.agent.steering.add('chat')
    await assert.rejects(queue.change('chat', key, 'steer'), /Phone access changed/)
    await run()
    assert.equal(queue.rows.get('chat').paused, true)
    assert.equal(sent.length, 0)
  }
})

test('only bundled guides with a current approval can be installed, once', async (t) => {
  const { phone, integrations, install } = fixture(t)
  const id = phone.catalog().plugins[0].id
  assert.equal(await install({ id: 'not-a-guide' }), 422)
  assert.equal(await install({ id, instructions: 'substitute' }), 422)
  assert.equal(await install({ id }), 409)
  let finish
  phone.installGuide = (id, valid) => new Promise((resolve) => {
    finish = () => {
      if (!valid()) return resolve(false)
      integrations.change(id, true)
      resolve(true)
    }
  })
  const revoked = install({ id })
  await new Promise(setImmediate)
  assert.equal(await install({ id }), 409)
  const trusted = phone.devices
  phone.devices = []
  finish()
  assert.equal(await revoked, 409)
  assert.equal(integrations.installed.length, 0)
  phone.devices = trusted
  const allowed = install({ id })
  await new Promise(setImmediate)
  finish()
  assert.equal(await allowed, 200)
  assert.equal(await install({ id }), 422)
  assert.equal(integrations.installed.length, 1)
})

test('joining catalog reads and streaming output avoid rescanning installed tools', async (t) => {
  const { phone, tools } = fixture(t)
  let reads = 0
  tools.skills = async () => { ++reads; return [] }
  await Promise.all(Array.from({ length: 20 }, () => phone.refreshCatalog()))
  assert.equal(reads, 1)
  let checks = 0
  phone.phoneConnections = () => { ++checks; return [] }
  for (let i = 0; i < 100; i++) phone.event({
    method: 'item/agentMessage/delta', params: { threadId: 'id', itemId: 'part', delta: 'hello' },
  })
  assert.equal(checks, 0)
  phone.catalogEtag = 'previous'
  phone.event({ method: 'connection/updated', params: {} })
  assert.equal(phone.events.at(-1).method, 'catalog/changed')
})

test('identical private catalogs on different Macs or accounts cannot share selectors', async (t) => {
  const { phone, connections, send } = fixture(t)
  const row = { id: 'local', name: 'Work', account: 'private-owner', tools: ['read', 'list'] }
  connections.rows.push(row)
  phone.fingerprint = 'mac-one'
  const item = () => phone.catalog().plugins.find(p => p.kind === 'connection')
  const original = item()
  assert.doesNotMatch(JSON.stringify(original), /mac-one|private-owner|local/)
  row.tools.reverse()
  assert.equal(item().id, original.id)
  assert.deepEqual(row.tools, ['list', 'read'])
  await send([original.id])
  row.tools.push('read')
  await assert.rejects(send([original.id]), { status: 422 })
  row.tools.pop()
  phone.fingerprint = 'mac-two'
  assert.notEqual(item().id, original.id)
  await assert.rejects(send([original.id]), { status: 422 })
  phone.fingerprint = 'mac-one'
  row.account = 'another-owner'
  await assert.rejects(send([original.id]), { status: 422 })
})

test('phone approval stays pinned through dispatch, reconnect, expiry and revoke then enable', async (t) => {
  const { Connections } = require('../main/connections.cjs')
  const { phone, tools, send } = fixture(t)
  const links = tools.connections = new Connections(phone.dir, null, assert.fail, {})
  phone.phoneConnections = () => links.phoneRows()
  phone.opening = {}
  const row = { id: 'local', name: 'Work', command: 'fixture', args: [], tools: ['read'] }
  links.rows.push(row)
  const op = { studio: 'mcp', server: row.id, tool: 'read', arguments: {} }
  let calls = 0, clock = 10
  phone.now = () => clock
  const entry = {
    client: { invoke: () => ++calls, close: async () => {} },
    tools: [{ name: 'read', inputSchema: { type: 'object', properties: {} } }],
  }
  const signal = AbortSignal.timeout(5000)
  for (const change of ['none', 'device', 'expiry', 'reconnect', 'toggle']) {
    links.active.set(row.id, entry)
    const selector = phone.catalog().plugins.find(p => p.kind === 'connection').id
    const { tags } = await send([selector])
    phone.queuedCheck(phone.devices[0], phone.opening, [selector], tags)
    const run = () => tools.direct('chat', op, [...tags], 'full', signal, async (_, shell, edit, required) => {
      assert.equal(required, true)
      if (change === 'device') phone.devices = [{ ...phone.devices[0] }]
      if (change === 'expiry') clock += 15 * 60000
      if (change === 'reconnect') links.get = async () => { phone.opening = {}; return entry }
      if (change === 'toggle') {
        await links.toggle(row.id)
        await links.toggle(row.id)
      }
    })
    if (change === 'none') assert.equal(await run(), 1)
    else await assert.rejects(run(), /Phone (access changed|plugin selection expired|plugins changed)/)
    assert.equal(calls, 1)
  }
})

test('a phone plugin waiting more than fifteen minutes needs a new selection', async (t) => {
  const { phone, submit, run, queue, sent } = queuedFixture(t)
  let now = 10
  phone.now = () => now
  await submit()
  now += 15 * 60000
  await run()
  assert.equal(sent.length, 0)
  assert.equal(queue.rows.get('chat').paused, true)
})

test('untagged phone requests pin the automatic connection before queue delivery', async t => {
  const { phone, submit, run, queue, sent, connection } = queuedFixture(t)
  Object.assign(connection, { name: 'GitHub', connected: true, tools: ['github.fetch_file'] })
  await submit({ text: 'Search GitHub for my pull requests', pluginIds: [] })
  const options = queue.rows.get('chat').items[0].options
  assert.deepEqual(options.tags, [{ kind: 'connection', name: 'GitHub', id: connection.id }])
  assert.equal(typeof require('../main/phone-plugins.cjs').phoneCheck(options.tags), 'function')
  phone.fingerprint = 'replacement-host'
  await run()
  assert.equal(sent.length, 0)
  assert.equal(queue.rows.get('chat').paused, true)
})

test('untagged phone authority only exists on the original in-memory turn', async t => {
  const { phone, submit, queue } = queuedFixture(t)
  const { phoneCheck } = require('../main/phone-plugins.cjs')
  await submit({ pluginIds: [] })
  const { tags } = queue.rows.get('chat').items[0].options
  assert.deepEqual(tags, [])
  assert.equal(phoneCheck([...tags]), undefined)
  phoneCheck(tags)()
  phone.devices = []
  assert.throws(() => phoneCheck(tags)(), /Phone access changed/)
})
