const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Connections } = require('../main/connections.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const sdk = require('../main/mcp-sdk.cjs')
async function fixture(t, authenticate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-connect-test-'))
  const state = { calls: [], auth: 0, authenticate }
  let origin
  const service = http.createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    function json(data, status = 200, headers = {}) {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data))
    }
    if (req.url.startsWith('/.well-known/oauth-protected-resource'))
      return json({ resource: origin + '/mcp', authorization_servers: [origin] })
    if (req.url.startsWith('/.well-known/oauth-authorization-server'))
      return json({
        issuer: origin,
        authorization_endpoint: 'https://identity.example.invalid/authorize',
        token_endpoint: origin + '/token',
        registration_endpoint: origin + '/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    if (req.url === '/register') return json({ ...JSON.parse(body), client_id: 'local-fixture' }, 201)
    if (req.url === '/token') {
      const fields = new URLSearchParams(body)
      if (!fields.get('code_verifier') || fields.get('code') !== 'fixture-code')
        return json({ error: 'invalid_grant' }, 400)
      return json({ access_token: 'fixture-only', token_type: 'Bearer', expires_in: 3600 })
    }
    if (req.url !== '/mcp') return json({}, 404)
    if (req.method !== 'POST') return json({}, 405)
    const { id, method, params } = JSON.parse(body)
    if (method === 'tools/call') state.calls.push(params.arguments)
    if (
      (state.authenticate === true || state.authenticate === method) &&
      req.headers.authorization !== 'Bearer fixture-only'
    )
      return json({}, 401, {
        'WWW-Authenticate':
          'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"',
      })
    if (id === undefined) return res.writeHead(202).end()
    const result = {
      initialize: {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'Studio test', version: '1' },
      },
      'tools/list': {
        tools: [
          {
            name: 'echo',
            description: 'Repeat text',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          },
        ],
      },
      'tools/call': { content: [{ type: 'text', text: params?.arguments?.text }] },
    }[method]
    json({ jsonrpc: '2.0', id, result })
  })
  await new Promise((done) => service.listen(0, '127.0.0.1', done))
  origin = 'http://127.0.0.1:' + service.address().port
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  }
  const signIn = async (link) => {
    state.auth++
    const url = new URL(link)
    assert.equal(url.hostname, 'identity.example.invalid')
    assert.ok(url.searchParams.has('code_challenge'))
    const callback = new URL(url.searchParams.get('redirect_uri'))
    callback.searchParams.set('code', 'fixture-code')
    assert.equal((await fetch(callback)).status, 400)
    callback.searchParams.set('state', url.searchParams.get('state'))
    assert.equal((await fetch(callback)).status, 200)
  }
  const connections = new Connections(dir, storage, signIn, sdk)
  t.after(() => {
    connections.close()
    service.closeAllConnections()
    service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { connections, dir, state, url: origin + '/mcp', storage, signIn }
}
test(
  'an approved expired connection signs back in without repeating a dispatched tool',
  { timeout: 12000 },
  async (t) => {
    const { connections, state, url } = await fixture(t, false)
    const row = await connections.add({ name: 'Echo', type: 'http', url })
    state.authenticate = 'tools/call'
    const invoke = () => connections.call(row.id, 'echo', { text: 'hello' }, t.signal, undefined, true)
    await assert.rejects(invoke, /reconnected.*not repeated/i)
    assert.equal(state.auth, 1)
    assert.equal(state.calls.length, 1)
    assert.equal(connections.list()[0].connected, true)
    assert.match(await invoke(), /hello/)
    assert.equal(state.calls.length, 2)
    assert.equal(state.auth, 1)
  }
)

test('MCP sign-in during tools/list finishes discovery automatically', { timeout: 12000 }, async (t) => {
  const { connections, state, url } = await fixture(t, 'tools/list')
  const row = await connections.add({ name: 'Echo', type: 'http', url })
  assert.equal(state.auth, 1)
  assert.equal(row.connected, true)
  assert.deepEqual(row.tools, ['echo'])
  assert.deepEqual(state.calls, [])
})

test(
  'approved discovery signs a saved MCP server back in without invoking any tool',
  { timeout: 12000 },
  async (t) => {
    const { connections, dir, state, url, storage, signIn } = await fixture(t, false)
    const row = await connections.add({ name: 'Echo', type: 'http', url })
    connections.close()
    state.authenticate = true
    const reopened = new Connections(dir, storage, signIn, sdk)
    t.after(() => reopened.close())
    const kit = new Toolkit(dir, reopened)
    const tags = [{ kind: 'connection', id: row.id }]
    const list = (approve) => kit.list('echo', tags, 'edit', t.signal, approve)
    await assert.rejects(
      list(() => {
        throw Error('Declined')
      }),
      /Declined/
    )
    assert.equal(state.auth, 0)
    const approvals = []
    const approve = (details) => approvals.push(details)
    assert.equal(JSON.parse(await list(approve))[0].tool, 'echo')
    assert.equal(approvals.length, 1)
    assert.equal(state.auth, 1)
    assert.equal(reopened.list()[0].connected, true)
    assert.deepEqual(state.calls, [])
    const op = { studio: 'mcp', server: row.id, tool: 'echo', arguments: { text: 'once' } }
    assert.match(await kit.direct('a', op, tags, 'edit', t.signal, approve), /once/)
    assert.equal(approvals.length, 2)
    assert.deepEqual(state.calls, [op.arguments])
    assert.equal(state.auth, 1)
  }
)

for (const authenticate of [false, true])
  test(
    'Standalone MCP handshake, approval and reconnect ' +
      (authenticate ? 'with provider sign-in' : 'without authentication'),
    { timeout: 12000 },
    async (t) => {
      const { connections, dir, state, url, storage, signIn } = await fixture(t, authenticate)
      const row = await connections.add({ name: 'Echo', type: 'http', url })
      assert.deepEqual(row.tools, ['echo'])
      assert.equal(state.auth, Number(authenticate))
      assert.ok(!JSON.stringify(row).includes('fixture-only'))
      const tags = [{ kind: 'connection', id: row.id }]
      const tool = new Toolkit(dir, connections)
      const op = { studio: 'mcp', server: row.id, tool: 'echo', arguments: { text: 'studio worked' } }
      const signal = new AbortController().signal
      const approvals = []
      const approve = async (details) => approvals.push(details)
      await assert.rejects(tool.direct('a', op, [], 'edit', signal, approve), /Select/)
      await assert.rejects(tool.direct('a', op, tags, 'read', signal, approve), /Read only/)
      await assert.rejects(
        tool.direct('a', op, tags, 'edit', signal, async () => {
          throw Error('Declined')
        }),
        /Declined/
      )
      assert.equal(state.calls.length, 0)
      assert.match(await tool.direct('a', op, tags, 'edit', signal, approve), /studio worked/)
      assert.deepEqual(state.calls, [op.arguments])
      assert.equal(approvals.length, 1)
      connections.close()
      const reopened = new Connections(dir, storage, signIn, sdk)
      t.after(() => reopened.close())
      assert.equal((await reopened.get(row.id)).tools[0].name, 'echo')
      assert.equal(state.auth, Number(authenticate))
      await reopened.remove(row.id)
      assert.equal(reopened.list().length, 0)
    }
  )

test('a phone selection runs a reviewed tool on the Mac exactly once with its live schema', async (t) => {
  const { Phone } = require('../main/phone.cjs')
  const { connections, dir, state, url } = await fixture(t, false)
  const row = await connections.add({ name: 'Notes', type: 'http', url })
  const tools = new Toolkit(dir, connections)
  const phone = new Phone({
    dir, platform: 'test', library: { data: { projects: [], chats: [] } },
    agent: { active: new Map(), tools }, models: () => [], crew: { list: () => [] },
    queue: { rows: new Map() }, plugins: () => [], phoneConnections: () => connections.list(),
  })
  t.after(() => phone.dispose())
  const [plugin] = phone.catalog().plugins
  assert.ok(plugin.selectable)
  assert.ok(!JSON.stringify(plugin).includes(url))
  const select = () => phone.turnOptions(
    { text: 'Repeat text', pluginIds: [plugin.id] }, { noFolder: true }, 'default'
  )
  const { tags, mode } = await select()
  const [tool] = JSON.parse(await tools.list('Notes echo', tags, mode, t.signal, assert.fail))
  assert.equal(tool.tool, 'echo')
  assert.equal(tool.arguments.properties.text.type, 'string')
  const op = { studio: 'mcp', server: tool.server, tool: tool.tool, arguments: { text: 'once' } }
  const dispatch = (args, approve) => tools.direct('chat', { ...op, arguments: args }, tags, mode, t.signal, approve)
  await assert.rejects(dispatch(op.arguments, () => { throw Error('Declined') }), /Declined/)
  await assert.rejects(dispatch({ text: 7 }, () => {}), /arguments/)
  assert.deepEqual(state.calls, [])
  const approvals = []
  assert.match(await dispatch(op.arguments, (details) => approvals.push(JSON.parse(details))), /once/)
  assert.equal(approvals.length, 1)
  assert.deepEqual(approvals[0].arguments, op.arguments)
  await connections.toggle(row.id)
  await assert.rejects(select(), { status: 422 })
  await assert.rejects(dispatch(op.arguments, assert.fail), /Enable/)
  assert.deepEqual(state.calls, [op.arguments])
})

test('discovery isolates unreachable servers, reuses local labels and never substitutes a call', async (t) => {
  const { connections, dir, state, url } = await fixture(t, false)
  const row = await connections.add({ name: 'Notes', type: 'http', url })
  const kit = new Toolkit(dir, connections)
  const entry = connections.active.get(row.id)
  entry.tools.push({ name: 'find_recent_documents', inputSchema: { type: 'object' } })
  const saved = { id: 'offline', name: 'Inactive', url: 'https://example.invalid/', tools: [] }
  connections.rows.unshift(saved)
  const tags = connections.list().map(({ id }) => ({ kind: 'connection', id }))
  const get = connections.get.bind(connections)
  let attempts = 0
  connections.get = (id, ...args) => {
    if (id !== saved.id) return get(id, ...args)
    attempts++
    throw Error('offline provider details')
  }
  kit.prepare(tags, 'edit', 'recent documents')
  assert.equal(attempts, 0)
  const list = (approve, signal = t.signal, options) => kit.list('recent documents', tags, 'edit', signal, approve, options)
  await assert.rejects(list(() => { throw Error('Declined') }), /Declined/)
  assert.equal(attempts, 0)
  const controller = new AbortController()
  await assert.rejects(list(() => controller.abort(), controller.signal), /aborted/)
  assert.equal(attempts, 0)
  const results = JSON.parse(await list(() => {}))
  assert.equal(results[0].tool, 'find_recent_documents')
  assert.equal(results[1].server, saved.id)
  assert.equal(results[1].unavailable, true)
  assert.ok(!JSON.stringify(results).includes('provider details'))
  assert.equal(attempts, 1)
  await assert.rejects(list(() => {}, t.signal, { server: saved.id }), /offline/)
  assert.equal(attempts, 2)
  assert.deepEqual(state.calls, [])
})

test('revocation after tool lookup stops dispatch even when a client is still open', async (t) => {
  const { connections, state, url } = await fixture(t, false)
  const row = await connections.add({ name: 'Notes', type: 'http', url })
  const lookup = connections.get.bind(connections)
  connections.get = async (...args) => {
    const entry = await lookup(...args)
    connections.active.delete(row.id)
    t.after(() => entry.client.close())
    return entry
  }
  await assert.rejects(connections.call(row.id, 'echo', { text: 'once' }, t.signal), /connection changed/)
  assert.deepEqual(state.calls, [])
})

test('multi-word lookup preserves paginated schemas and excludes other connections', async (t) => {
  const { connections, dir, state, url } = await fixture(t, false)
  const row = await connections.add({ name: 'Notes', type: 'http', url })
  const kit = new Toolkit(dir, connections)
  const tools = connections.active.get(row.id).tools
  for (let i = 0; i < 14; i++) {
    tools.push({ name: 'list_notes_' + i, inputSchema: { type: 'object' } })
  }
  connections.rows.push({ id: 'hidden', name: 'Private', tools: ['list_notes'] })
  const tags = [{ kind: 'connection', id: row.id }]
  const list = async (offset) => JSON.parse(
    await kit.list('list notes', tags, 'edit', t.signal, assert.fail, { offset })
  )
  const first = await list(0)
  const continuation = first.pop()
  assert.equal(continuation.nextOffset, 12)
  const results = first.concat(await list(continuation.nextOffset))
  assert.deepEqual(results.map((item) => item.tool), tools.slice(1).map((item) => item.name))
  assert.ok(results.every((item) => item.server === row.id && item.arguments.type === 'object'))
  assert.deepEqual(state.calls, [])
})

test('a changed MCP contract or duplicate wire name cannot receive a reviewed call', async (t) => {
  const { connections, dir, state, url } = await fixture(t, false)
  const row = await connections.add({ name: 'Notes', type: 'http', url })
  const tools = new Toolkit(dir, connections)
  const tags = [{ kind: 'connection', id: row.id }]
  const op = { studio: 'mcp', server: row.id, tool: 'echo', arguments: { text: 'once' } }
  const direct = (review) => tools.direct('chat', op, tags, 'edit', t.signal, review)
  const entry = connections.active.get(row.id)
  await assert.rejects(direct(() => { entry.tools[0].inputSchema.required = ['text'] }), /changed/)
  assert.deepEqual(state.calls, [])
  entry.tools.push({ ...entry.tools[0] })
  await assert.rejects(direct(() => {}), /ambiguous/i)
  assert.deepEqual(state.calls, [])
  entry.tools.pop()
  await direct(() => {})
  assert.deepEqual(state.calls, [op.arguments])
})
