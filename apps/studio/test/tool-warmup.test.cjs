const test = require('node:test')
const assert = require('node:assert/strict')
const timers = require('node:timers/promises')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { Ajv } = require('../main/ai-sdk.mjs')
const { agentTools, validateCall, warmValidators } = require('../main/agent-tools.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { Connections } = require('../main/connections.cjs')

test('idle compilation yields between static validators and shares work with live validation', async (t) => {
  const spy = t.mock.method(Ajv.prototype, 'compile')
  const selected = [{ kind: 'connection', id: 'one' }, { kind: 'builtin', id: 'computer' }, { kind: 'web' }]
  const available = agentTools('edit', false, selected)
  const schemas = new Set(available.map((tool) => tool.inputSchema))
  const ready = warmValidators()
  assert.equal(warmValidators(), ready)
  assert.equal(spy.mock.callCount(), 0)
  await timers.setImmediate()
  assert.equal(spy.mock.callCount(), 1)
  const request = { name: 'browser', input: { action: 'open', url: 'https://example.org' } }
  validateCall(available, request)
  for (let i = 0; i < available.length; i++) {
    const count = spy.mock.callCount()
    await timers.setImmediate()
    assert.ok(spy.mock.callCount() <= count + 1)
    if (spy.mock.callCount() === count) break
  }
  await ready
  const compiled = spy.mock.calls.map((call) => call.arguments[0])
  assert.equal(compiled.length, new Set(compiled).size)
  assert.ok(compiled.every((schema) => schemas.has(schema)))
  for (const name of ['tools', 'browser', 'computer', 'websearch', 'webfetch', 'mcp', 'app']) {
    assert.ok(compiled.includes(available.find((tool) => tool.name === name).inputSchema), name)
  }
  validateCall(agentTools('edit', false, selected), request)
  assert.throws(() => validateCall(agentTools('read', false, selected), request), /unavailable/)
  assert.throws(() => validateCall(agentTools('edit', false, []), request), /unavailable/)
  assert.throws(() => validateCall(available, { name: 'tools', input: { offset: -1 } }), /arguments/)
  assert.throws(() => validateCall(available, { name: 'tools', input: { studio: 'app' } }), /arguments/)
  assert.equal(spy.mock.callCount(), compiled.length)
})

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'studio-warm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const connections = new Connections(dir, null, assert.fail, {})
  const tools = new Toolkit(dir, connections, { instructions: assert.fail })
  const row = { id: 'one', name: 'First', tools: ['search'], url: 'https://example.org' }
  connections.rows.push(row)
  const tool = { name: 'search', description: 'Original', inputSchema: { type: 'object' } }
  const calls = []
  const entry = { tools: [tool], client: { invoke: (name) => calls.push(name) } }
  connections.active.set(row.id, entry)
  const tags = [{ kind: 'connection', id: row.id }]
  return { connections, tools, row, tool, entry, tags, calls }
}

test('No Folder warms only selected, active metadata without starting or querying a provider', (t) => {
  const { connections, tools, entry, tool, tags } = fixture(t)
  const lookup = t.mock.method(connections, 'get')
  const compile = t.mock.method(Ajv.prototype, 'compile')
  for (const id of ['disabled', 'stale', 'updating', 'unselected', 'offline']) {
    connections.rows.push({ id, name: id, disabled: id === 'disabled', tools: ['unused'] })
    if (id !== 'offline') connections.active.set(id, { [id]: true, tools: [{ name: 'unused' }] })
    if (id !== 'unselected') tags.push({ kind: 'connection', id })
  }
  tags.push({ kind: 'plugin', id: 'plugin' }, { kind: 'skill', id: 'skill' }, ...tags.slice(0, 1))
  entry.tools.push(...Array.from({ length: 20 }, (_, i) => ({ name: 'extra' + i })))
  tools.prepare(tags, 'unknown')
  assert.equal(tools.notes.has(entry.tools), false)
  tools.prepare(tags, 'edit')
  const note = tools.notes.get(entry.tools)
  assert.ok(note)
  const search = tools.search.get(tool)
  assert.equal(search.label, 'search original')
  assert.equal(tools.search.has(entry.tools[15]), true)
  assert.equal(tools.search.has(entry.tools[16]), false)
  for (const row of connections.active.values()) {
    if (row !== entry) assert.equal(tools.notes.has(row.tools), false)
  }
  tools.prepare(tags, 'edit')
  assert.equal(tools.notes.get(entry.tools), note)
  assert.equal(tools.search.get(tool), search)
  assert.equal(lookup.mock.callCount(), 0)
  assert.equal(compile.mock.callCount(), 0)
})

test('live discovery ignores old labels, changes and revoked selections after preparation', async (t) => {
  const { connections, tools, row, tool, entry, tags } = fixture(t)
  tools.prepare(tags, 'edit')
  row.name = 'Renamed'
  row.tools[0] = tool.name = 'lookup'
  tool.description = 'Updated'
  tool.inputSchema = { type: 'object', required: ['query'] }
  const list = (query) => tools.list(query, tags, 'edit', t.signal, assert.fail).then(JSON.parse)
  assert.match(await tools.context(tags, null, 'edit'), /Renamed.*lookup/)
  assert.deepEqual(await list('original'), [])
  assert.deepEqual((await list('updated'))[0].arguments, tool.inputSchema)
  tools.prepare(tags, 'read')
  assert.equal(tools.notes.get(entry.tools).name, 'Renamed')
  assert.equal(tools.search.get(tool).label, 'lookup updated')
  connections.active.delete(row.id)
  assert.deepEqual(await tools.list('', tags, 'read', t.signal, assert.fail).then(JSON.parse), [])
  row.disabled = true
  await assert.rejects(tools.context(tags, null, 'edit'), /unavailable/)
})

test('prepared metadata grants no permission and cannot outlive revocation during review', async (t) => {
  const { tools, row, tags, calls } = fixture(t)
  tools.prepare(tags, 'full')
  const op = { studio: 'mcp', server: row.id, tool: 'search', arguments: {} }
  const run = (selected, mode, approve) => tools.direct('chat', op, selected, mode, t.signal, approve)
  await assert.rejects(run(tags, 'read', assert.fail), /Read only/)
  await assert.rejects(run([], 'edit', assert.fail), /Select this connection/)
  await assert.rejects(
    run(tags, 'edit', () => {
      throw Error('Declined')
    }),
    /Declined/
  )
  await assert.rejects(
    run(tags, 'edit', () => {
      row.disabled = true
    }),
    /Enable this server/
  )
  row.disabled = false
  await assert.rejects(
    run(tags, 'edit', () => tags.pop()),
    /Select this connection/
  )
  assert.deepEqual(calls, [])
})

test('selection is checked at delivery even when the client lookup yields after approval', async (t) => {
  const { connections, tools, row, tags, calls } = fixture(t)
  tools.prepare(tags, 'edit')
  const lookup = connections.get.bind(connections)
  connections.get = async (...args) => {
    const entry = await lookup(...args)
    tags.pop()
    return entry
  }
  const op = { studio: 'mcp', server: row.id, tool: 'search', arguments: {} }
  await assert.rejects(
    tools.direct('chat', op, tags, 'edit', t.signal, () => {}),
    /Select this connection/
  )
  assert.deepEqual(calls, [])
})
