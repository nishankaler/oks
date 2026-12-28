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
  const state = { calls: [], auth: 0 }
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
    if (authenticate && req.headers.authorization !== 'Bearer fixture-only')
      return json({}, 401, {
        'WWW-Authenticate':
          'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"',
      })
    if (req.method !== 'POST') return json({}, 405)
    const { id, method, params } = JSON.parse(body)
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
    if (method === 'tools/call') state.calls.push(params.arguments)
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
