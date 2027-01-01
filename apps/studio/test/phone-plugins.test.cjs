const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { Phone } = require('../main/phone.cjs')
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
