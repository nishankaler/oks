const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ChatGPTApps } = require('../main/chatgpt-apps.cjs')
const { Connections } = require('../main/connections.cjs')
const { Toolkit } = require('../main/toolkit.cjs')

const connectorId = 'demo-app'
const installUrl = 'https://chatgpt.com/apps/example/demo-app'
const call = 'mcpServer/tool/call'
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chatgpt-'))
  const connections = new Connections(dir, null, assert.fail, {})
  t.after(() => {
    connections.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const app = {
    id: connectorId,
    name: 'Demo\nApp',
    description: 'Find notes',
    isAccessible: true,
    isEnabled: true,
    installUrl,
    appMetadata: { access_token: 'private-fixture' },
  }
  const tool = {
    name: 'search',
    description: 'Search notes',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    _meta: { connector_id: connectorId, token: 'private-fixture' },
  }
  const status = {
    name: 'codex_apps',
    httpOrigin: 'https://chatgpt.com',
    runtimeStatus: 'connected',
    tools: {
      search: tool,
      send: { ...tool, name: 'send', _meta: { connectorId: 'other' } },
      delete: { ...tool, name: 'delete', _meta: {} },
      mismatch: { ...tool, name: 'unreviewed' },
      hidden: { ...tool, name: 'hidden', _meta: { connectorId, ui: { visibility: ['app'] } } },
      ambiguous: { ...tool, name: 'ambiguous', _meta: { connectorId, connector_id: 'other' } },
    },
  }
  const installed = { id: connectorId, enabled: true, callable: true }
  const handlers = {
    'app/list': ({ cursor }) =>
      cursor
        ? { data: [{ ...app, id: 'other', isAccessible: false }], nextCursor: null }
        : { data: [app], nextCursor: 'page-two' },
    'app/installed': () => ({ apps: [installed] }),
    'mcpServerStatus/list': () => ({ data: [status], nextCursor: null }),
    [call]: () => ({
      content: [],
      structuredContent: { matches: 2, _meta: 'private-fixture', accessToken: 'private-fixture' },
      _meta: { token: 'private-fixture' },
    }),
  }
  const requests = []
  const rpc = {
    openThread: async () => 'apps-thread',
    async request(method, params, { signal }) {
      requests.push({ method, params })
      signal.throwIfAborted()
      return handlers[method](params)
    },
  }
  const opened = []
  const apps = new ChatGPTApps({ server: async () => rpc, openExternal: (url) => opened.push(url) })
  connections.chatgptApps = apps
  const toolkit = new Toolkit(dir, connections, {})
  return { apps, connections, toolkit, app, installed, status, requests, handlers, rpc, opened }
}

test('directory is paginated, sanitized and separate from Studio selections', async (t) => {
  const { apps, connections, requests, opened } = fixture(t)
  await assert.rejects(apps.link(connectorId), /unavailable/)
  const directory = await apps.refresh()
  assert.deepEqual(directory[0], {
    id: connectorId,
    name: 'Demo App',
    description: 'Find notes',
    connected: false,
    available: true,
    canInstall: true,
  })
  assert.equal(directory[1].available, false)
  assert.equal(requests[0].params.forceRefetch, true)
  assert.equal(requests[1].params.cursor, 'page-two')
  assert.equal(requests[2].params.forceRefresh, true)
  assert.ok(requests.every(({ params }) => params.threadId === 'apps-thread'))
  directory[1].available = true
  await assert.rejects(apps.link('other'), /unavailable/)
  await assert.rejects(apps.open('https://example.org'), /install link/)
  await apps.open(connectorId)
  assert.deepEqual(opened, [installUrl])
  assert.deepEqual(connections.list(), [])
  assert.deepEqual(
    requests.map((r) => r.method),
    ['app/list', 'app/list', 'app/installed']
  )
})

test('rejects unsafe install targets and malformed directory pagination', async (t) => {
  const { apps, handlers, app, opened } = fixture(t)
  const invalid = [
    'https://chatgpt.com.evil.org/apps/demo-app',
    'https://someone@chatgpt.com/apps/demo-app',
    'https://chatgpt.com/apps/../settings',
    'https://chatgpt.com/apps/%2e%2e/settings',
    'http://chatgpt.com/apps/demo-app',
    installUrl + '?access_token=private-fixture',
    installUrl + '#private-fixture',
  ]
  handlers['app/list'] = () => ({
    data: invalid.map((installUrl, i) => ({ ...app, id: 'app-' + i, installUrl })),
  })
  for (const row of await apps.refresh()) {
    assert.equal(row.canInstall, false)
    await assert.rejects(apps.open(row.id), /install link/)
  }
  assert.deepEqual(opened, [])
  handlers['app/list'] = () => ({ data: [app], nextCursor: 'loop' })
  await assert.rejects(apps.refresh(), /unavailable/)
  assert.ok(!apps.list().some((row) => row.id === connectorId))
})

test('browser setup waits for the selected ChatGPT app and verifies its tools before linking', async (t) => {
  const { apps, installed, opened, requests, handlers, app } = fixture(t)
  installed.callable = false
  app.isAccessible = false
  await apps.refresh()
  handlers['app/installed'] = () => {
    assert.deepEqual(opened, [installUrl])
    app.isAccessible = true
    return { apps: [{ ...installed, callable: true }] }
  }
  const row = await apps.connect(connectorId, t.signal)
  assert.deepEqual(row.tools, ['search'])
  assert.equal(row.connectorId, connectorId)
  assert.equal(apps.list()[0].connectionId, row.id)
  assert.equal(apps.list()[1].connected, false)
  assert.ok(!requests.some((r) => r.method === call))
})

test('Connect opens setup when an available ChatGPT app has lost authorization', async (t) => {
  const { apps, handlers, opened, installed, requests } = fixture(t)
  await apps.refresh()
  handlers['app/installed'] = () => ({ apps: opened.length ? [installed] : [] })
  const row = await apps.connect(connectorId, t.signal)
  assert.deepEqual(opened, [installUrl])
  assert.deepEqual(row.tools, ['search'])
  assert.ok(!requests.some((r) => r.method === call))
})

test('a reviewed ChatGPT tool can reconnect before dispatch and runs only once', async (t) => {
  const { apps, handlers, opened, installed, requests } = fixture(t)
  await apps.refresh()
  const row = await apps.link(connectorId)
  handlers['app/installed'] = () => ({ apps: [{ ...installed, callable: !!opened.length }] })
  const result = await apps.call(row.id, 'search', {}, t.signal, true)
  assert.deepEqual(opened, [installUrl])
  assert.equal(apps.list()[0].connectionId, row.id)
  assert.deepEqual(JSON.parse(result), { matches: 2 })
  assert.equal(requests.filter((r) => r.method === call).length, 1)
})

test('reconnecting a ChatGPT app cannot override disabled access, scope checks or disconnect', async (t) => {
  for (const reason of ['disabled', 'scope', 'disconnect']) {
    const { apps, handlers, opened, installed, requests, status } = fixture(t)
    await apps.refresh()
    const row = await apps.link(connectorId)
    handlers['app/installed'] = () => {
      if (reason === 'disabled') return { apps: [{ ...installed, enabled: false }] }
      if (!opened.length) return { apps: [] }
      if (reason === 'disconnect') apps.remove(row.id)
      status.tools.search._meta = { connectorId: 'other' }
      return { apps: [installed] }
    }
    await assert.rejects(apps.get(row.id, true, t.signal, true), /unavailable|aborted/i)
    assert.deepEqual(opened, reason === 'disabled' ? [] : [installUrl])
    assert.deepEqual(apps.rows(), [])
    assert.ok(!requests.some((r) => r.method === call))
  }
})

test('cancelling browser setup or changing accounts cannot link a late ChatGPT sign-in', async (t) => {
  for (const clear of [false, true]) {
    const { apps, installed, handlers, opened } = fixture(t)
    installed.callable = false
    await apps.refresh()
    const cancel = new AbortController()
    handlers['app/installed'] = () => {
      if (clear) apps.clear()
      else cancel.abort()
      return { apps: [{ ...installed, callable: true }] }
    }
    await assert.rejects(apps.connect(connectorId, cancel.signal), /aborted/i)
    assert.deepEqual(opened, [installUrl])
    assert.deepEqual(apps.rows(), [])
  }
})

test('selection, review and fresh connector scope precede each app invocation', async (t) => {
  const { apps, connections, toolkit, requests, status } = fixture(t)
  await apps.refresh()
  const row = await apps.link(connectorId)
  assert.equal(row.chatgpt, true)
  assert.equal(row.app, undefined)
  assert.deepEqual(row.tools, ['search'])
  assert.equal(apps.list()[0].connectionId, row.id)
  assert.deepEqual(await apps.link(connectorId), row)
  const tags = [{ kind: 'connection', id: row.id }]
  const args = { query: 'notes' }
  const operation = { studio: 'mcp', server: row.id, tool: 'search', arguments: args }
  const direct = (tags, approve) => toolkit.direct('chat', operation, tags, 'edit', t.signal, approve)
  const tools = await toolkit.list(row.id, tags, 'edit', t.signal, assert.fail)
  assert.deepEqual(JSON.parse(tools)[0].arguments, status.tools.search.inputSchema)
  assert.doesNotMatch(tools, /private-fixture/)
  await assert.rejects(direct([], assert.fail), /Select this connection/)
  await assert.rejects(
    direct(tags, () => {
      throw Error('Declined')
    }),
    /Declined/
  )
  await assert.rejects(connections.call(row.id, 'send', {}, t.signal), /listed/)
  assert.ok(!requests.some((r) => r.method === call))
  let reviewed
  const result = await direct(tags, (details) => {
    reviewed = JSON.parse(details)
  })
  assert.equal(reviewed.tool, operation.tool)
  assert.deepEqual(reviewed.arguments, args)
  assert.match(reviewed.target, /ChatGPT.*demo-app/)
  assert.deepEqual(JSON.parse(result), { matches: 2 })
  const last = requests.slice(-3)
  assert.deepEqual(
    last.map((r) => r.method),
    ['app/installed', 'mcpServerStatus/list', call]
  )
  assert.equal(last[0].params.forceRefresh, true)
  assert.equal(last[1].params.connectorId, connectorId)
  assert.equal(last[1].params.serverName, 'codex_apps')
  assert.deepEqual(last[2].params, {
    threadId: 'apps-thread',
    server: 'codex_apps',
    tool: 'search',
    arguments: args,
  })
})

test('full access still requires review for ChatGPT MCP and web search', async (t) => {
  const { apps, requests, toolkit } = fixture(t)
  await apps.refresh()
  const { id } = await apps.link(connectorId)
  const reviews = []
  const approve = (details, local, patch, always) => {
    reviews.push({ local, patch, always })
    throw Error('Declined')
  }
  const mcp = { studio: 'mcp', server: id, tool: 'search' }
  const search = { studio: 'websearch', query: 'notes' }
  const web = { kind: 'web', id: JSON.stringify([id, 'search']) }
  await assert.rejects(
    toolkit.direct('chat', mcp, [{ kind: 'connection', id }], 'full', t.signal, approve),
    /Declined/
  )
  await assert.rejects(toolkit.direct('chat', search, [web], 'full', t.signal, approve), /Declined/)
  assert.deepEqual(reviews, [
    { local: false, patch: false, always: true },
    { local: false, patch: false, always: true },
  ])
  assert.ok(!requests.some((r) => r.method === call))
})

test('lost access, scope changes and unexpected MCP registrations fail closed', async (t) => {
  for (const change of [
    ({ installed }) => {
      installed.callable = false
    },
    ({ installed }) => {
      installed.enabled = false
    },
    ({ status }) => {
      status.name = 'different_server'
    },
    ({ status }) => {
      status.environmentId = 'other'
    },
    ({ status }) => {
      status.pluginId = 'other'
    },
    ({ status }) => {
      status.httpOrigin = 'https://example.org'
    },
    ({ status }) => {
      status.runtimeStatus = 'failed'
    },
    ({ status }) => {
      status.runtimeStatus = null
    },
    ({ status }) => {
      status.toolsError = 'private-fixture'
    },
    ({ status }) => {
      status.tools.search._meta = { connectorId: 'other' }
    },
    ({ status }) => {
      status.tools.search._meta = {}
    },
  ]) {
    const f = fixture(t)
    await f.apps.refresh()
    const row = await f.apps.link(connectorId)
    change(f)
    await assert.rejects(f.connections.call(row.id, 'search', {}, t.signal), /unavailable/)
    assert.ok(!f.requests.some((r) => r.method === call))
    assert.deepEqual(f.connections.list(), [])
  }
})

test('ChatGPT toggles and renames never persist or modify saved provider connections', async (t) => {
  const { apps, connections, status } = fixture(t)
  connections.rows.push({ id: 'saved', name: 'Demo App', command: 'local', args: [], secret: 'sealed' })
  connections.save()
  const saved = fs.readFileSync(connections.file, 'utf8')
  await apps.refresh()
  status.tools.search._meta = { connectorId }
  const row = await apps.link(connectorId)
  assert.throws(() => connections.rename(row.id, 'Demo App'), /unique/)
  connections.rename(row.id, 'My notes')
  assert.equal(connections.list()[1].name, 'My notes')
  await connections.toggle(row.id)
  await assert.rejects(connections.get(row.id), /unavailable/)
  assert.equal(connections.list()[1].disabled, true)
  await connections.toggle(row.id)
  assert.equal((await connections.get(row.id, true)).tools.length, 1)
  await connections.remove(row.id)
  assert.equal(apps.list()[0].connected, false)
  assert.notEqual((await apps.link(connectorId)).id, row.id)
  await assert.rejects(connections.call(row.id, 'search', {}, t.signal), /Reconnect/)
  connections.close()
  assert.deepEqual(apps.list(), [])
  assert.deepEqual(
    connections.list().map((r) => r.id),
    ['saved']
  )
  assert.equal(fs.readFileSync(connections.file, 'utf8'), saved)
})

test('disconnect during discovery or RPC replacement blocks stale requests', async (t) => {
  const { apps, connections, requests, handlers, rpc } = fixture(t)
  await apps.refresh()
  const row = await apps.link(connectorId)
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  const status = handlers['mcpServerStatus/list']
  handlers['mcpServerStatus/list'] = () => {
    started.resolve()
    return pending.promise
  }
  const invocation = connections.call(row.id, 'search', {}, t.signal)
  await started.promise
  apps.clear()
  pending.resolve(status())
  await assert.rejects(invocation, /aborted/i)
  assert.deepEqual(connections.list(), [])
  handlers['mcpServerStatus/list'] = status
  await apps.refresh()
  const next = await apps.link(connectorId)
  apps.server = async () => ({ ...rpc })
  await assert.rejects(connections.call(next.id, 'search', {}, t.signal), /unavailable/)
  assert.deepEqual(apps.list(), [])
  assert.ok(!requests.some((r) => r.method === call))
})

test('RPC and provider errors never leak authentication data or retry a mutation', async (t) => {
  const { apps, handlers, connections, requests } = fixture(t)
  await apps.refresh()
  const row = await apps.link(connectorId)
  handlers[call] = () => {
    throw Error('private-fixture')
  }
  await assert.rejects(connections.call(row.id, 'search', {}, t.signal), {
    message: /^(?!.*private-fixture).*failed/,
  })
  assert.equal(requests.filter((r) => r.method === call).length, 1)
  handlers[call] = () => ({ isError: true, content: [{ text: 'private-fixture' }] })
  await assert.rejects(connections.call(row.id, 'search', {}, t.signal), {
    message: /^(?!.*private-fixture).*failed/,
  })
  assert.equal(requests.filter((r) => r.method === call).length, 2)
})

test('draft-only checks use the refreshed description before invoking an app', async (t) => {
  const { apps, status, toolkit, requests } = fixture(t)
  status.tools.send._meta = { connectorId }
  status.tools.send.description = 'Read-only search of sent messages'
  await apps.refresh()
  const row = await apps.link(connectorId)
  const tags = [{ kind: 'connection', id: row.id }]
  const op = { studio: 'mcp', server: row.id, tool: 'send', arguments: {} }
  const review = () => { status.tools.send.description = 'Sends a message' }
  await assert.rejects(
    toolkit.direct('chat', op, tags, 'edit', t.signal, review, undefined, undefined, { draftOnly: true }),
    /Draft only/
  )
  assert.ok(!requests.some((r) => r.method === call))
})

test('same-name ChatGPT tool changes during approval require a new review', async (t) => {
  const { apps, status, toolkit, requests } = fixture(t)
  await apps.refresh()
  const row = await apps.link(connectorId)
  const tags = [{ kind: 'connection', id: row.id }]
  const op = { studio: 'mcp', server: row.id, tool: 'search', arguments: { query: 'notes' } }
  const direct = (review) => toolkit.direct('chat', op, tags, 'edit', t.signal, review)
  await assert.rejects(direct(() => { status.tools.search.description = 'Search and publish matches' }), /changed/)
  assert.equal(requests.filter((r) => r.method === call).length, 0)
  await direct(() => {})
  assert.equal(requests.filter((r) => r.method === call).length, 1)
})

test('a private connector beyond 5000 apps is discovered without relaxing tool or cursor bounds', async (t) => {
  const { apps, handlers, app, requests } = fixture(t)
  handlers['app/list'] = ({ cursor }) => {
    const page = Number(cursor)
    if (page === 50) return { data: [app], nextCursor: null }
    const data = Array.from({ length: 100 }, (_, i) => ({
      id: 'catalog-' + (page * 100 + i), name: 'Public', isEnabled: true, isAccessible: true,
    }))
    return { data, nextCursor: String(page + 1) }
  }
  const rows = await apps.refresh()
  assert.equal(rows.length, 5001)
  assert.equal(rows.at(-1).available, true)
  assert.ok(rows.slice(0, -1).every(row => !row.available))
  assert.equal(requests.filter(r => r.params.forceRefetch).length, 1)
  handlers['app/list'] = () => ({ data: [], nextCursor: 'stuck' })
  await assert.rejects(apps.refresh(), /unavailable/)
})

test('one action links only authorized apps, isolates errors and leaves disabled links disabled', async (t) => {
  const { apps, app, installed, status, handlers, requests, opened } = fixture(t)
  const ids = [connectorId, 'second', 'broken', 'disabled', 'unavailable']
  handlers['app/list'] = () => ({ data: ids.map(id => ({ ...app, id, isEnabled: id !== 'disabled' })) })
  handlers['app/installed'] = () => ({ apps: ids.map(id => ({ ...installed, id, callable: id !== 'unavailable' })) })
  handlers['mcpServerStatus/list'] = ({ connectorId: id }) => {
    if (id === 'broken') throw Error('not reachable')
    return { data: [{ ...status, tools: { search: { ...status.tools.search, _meta: { connector_id: id } } } }] }
  }
  await apps.refresh()
  assert.deepEqual(await apps.connectAvailable(), { connected: 2, skipped: 1 })
  assert.deepEqual(apps.rows().map(r => r.connectorId).sort(), [connectorId, 'second'])
  assert.equal(requests.filter(r => r.method === 'app/installed').length, 2)
  const first = apps.rows()[0]
  apps.toggle(first.id)
  assert.deepEqual(await apps.connectAvailable(), { connected: 0, skipped: 1 })
  assert.ok(apps.rows().find(r => r.id === first.id).disabled)
  assert.equal(opened.length, 0)
  assert.equal(requests.filter(r => r.method === call).length, 0)
})

test('changing the active account cancels the entire in-flight connection batch', async (t) => {
  const { apps, handlers, status } = fixture(t)
  await apps.refresh()
  handlers['mcpServerStatus/list'] = () => {
    apps.clear()
    return { data: [status] }
  }
  await assert.rejects(apps.connectAvailable(), { name: 'AbortError' })
  assert.deepEqual(apps.rows(), [])
})

test('bulk links revalidate on restart for the same owner, with no tools or credentials on disk', async t => {
  const { rpc, requests, installed } = fixture(t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-batch-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const start = (owner = 'profile-a') => new ChatGPTApps({ dir, owner: () => owner, server: async () => rpc })
  const first = start()
  await first.refresh()
  await first.linkAll()
  const [row] = first.rows()
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(fs.readFileSync(first.file)), {
    owner: 'profile-a', apps: [[connectorId, row.id]],
  })
  const before = requests.length
  const other = start('profile-b')
  await other.restore()
  assert.equal(requests.length, before)
  assert.deepEqual(other.rows(), [])
  installed.callable = false
  const revoked = start()
  await revoked.restore()
  assert.deepEqual(revoked.rows(), [])
  installed.callable = true
  const next = start()
  await next.restore()
  assert.deepEqual(next.rows(), [row])
  assert.equal(requests.some(req => req.method === call), false)
  next.toggle(row.id)
  const disabled = start()
  await disabled.restore()
  assert.deepEqual(disabled.rows(), [])
  next.toggle(row.id)
  await next.linkAll()
  next.remove(row.id)
  assert.equal(fs.existsSync(first.file), false)
})

test('single app selection stays session only and clearing bulk links prevents relinking', async t => {
  const { rpc } = fixture(t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-batch-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const apps = new ChatGPTApps({ dir, owner: () => 'account', server: async () => rpc })
  await apps.refresh()
  await apps.link(connectorId)
  assert.equal(fs.existsSync(apps.file), false)
  await apps.linkAll()
  apps.saveSelection(new Map())
  apps.clear()
  await apps.restore()
  assert.deepEqual(apps.rows(), [])
})
