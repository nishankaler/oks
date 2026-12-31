const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const { X509Certificate } = require('node:crypto')
const { Phone } = require('../main/phone.cjs')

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

test('Phone pairs a device, authenticates it, and returns 404 for unknown paths', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-phone-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = {
    data: { projects: [{ id: 'empty', name: 'No folder', noFolder: true }], chats: [] },
    openChat() { return this.data.projects[0] },
    project(id) { return this.data.projects.find((row) => row.id === id) },
    chat(id) { return this.data.chats.find((row) => row.id === id) },
  }
  let modelName = 'Test'
  const sentOptions = []
  const agent = {
    active: new Map(),
    grants: new Map(),
    history: () => [],
    stop() {},
    respond(id, allow) { this.lastApproval = [id, allow] },
  }
  const phone = new Phone({
    dir,
    library,
    agent,
    queue: { send: async (input) => {
      sentOptions.push(input)
      const chat = { id: 'chat-1', project: input.project, title: 'Phone chat', updated: Date.now(), model: input.model, effort: input.effort, mode: input.mode }
      library.data.chats.push(chat)
      return chat
    } },
    models: () => [{ id: 'model-1', model: 'model-1', label: modelName, efforts: [], specs: { context: 8192 } }],
    crew: { list: () => [], of: () => null, conversation: () => null },
    plugins: () => [],
    version: '1.0.0',
    grantFullAccess: async (scope) => {
      const grant = { ...scope, token: 'test-full-access-token' }
      agent.grants.set(scope.id || scope.project, grant)
      return grant
    },
    leaveFullAccess: (id) => agent.grants.delete(id),
  })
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
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', 'a'.repeat(43))).status, 401)
  const catalog = await request(`https://${host}/v1/catalog`, 'GET', deviceToken)
  assert.equal(catalog.status, 200)
  assert.ok(catalog.headers.etag)
  assert.deepEqual(Object.keys(JSON.parse(catalog.body)).sort(), ['agents', 'etag', 'models', 'permissions', 'plugins', 'projects'])
  assert.deepEqual(JSON.parse(catalog.body).models[0], { id: 'model-1', name: 'Test', provider: 'model', efforts: [], defaultEffort: 'default' })
  modelName = 'Updated'
  phone.event({ method: 'models/updated', params: {} })
  assert.equal(phone.events.at(-1).method, 'catalog/changed')
  const created = await request(`https://${host}/v1/chats`, 'POST', deviceToken, { text: 'Hello' })
  assert.equal(JSON.parse(created.body).id, 'chat-1')
  const chatPage = await request(`https://${host}/v1/chats`, 'GET', deviceToken)
  assert.equal(JSON.parse(chatPage.body).chats[0].id, 'chat-1')
  const chatDetail = await request(`https://${host}/v1/chats/chat-1`, 'GET', deviceToken)
  assert.equal(JSON.parse(chatDetail.body).chat.context.limit, 8192)
  assert.deepEqual(JSON.parse(chatDetail.body).items, [])
  const fullAccess = await request(`https://${host}/v1/chats/chat-1/messages`, 'POST', deviceToken, { text: 'Do it', permission: 'full-access' })
  assert.equal(fullAccess.status, 202)
  assert.equal(sentOptions.at(-1).accessToken, 'test-full-access-token')
  const approvedRequest = await request(`https://${host}/v1/approvals/request-1`, 'POST', deviceToken, { decision: 'allow' })
  assert.equal(approvedRequest.status, 200)
  assert.deepEqual(phone.agent.lastApproval, ['request-1', true])
  assert.equal((await request(`https://${host}/v1/chats`, 'POST', deviceToken, { text: 'x'.repeat(70000) })).status, 413)
  const expired = phone.pairLink()
  const expiredSecret = new URL(expired.url).searchParams.get('s')
  phone.pending.get(expiredSecret).expires = Date.now() - 1
  assert.equal((await request(`https://${host}/v1/pair/status`, 'POST', expiredSecret, {})).status, 401)
  assert.equal((await request(`https://${host}/v1/unknown`, 'GET', deviceToken)).status, 404)
  assert.equal((await request(`https://${host}/v1/hello`, 'POST', deviceToken, {})).status, 404)
  phone.rate.delete('phone-1')
  const limited = await Promise.all(Array.from({ length: 21 }, () => request(`https://${host}/v1/hello`, 'GET', deviceToken)))
  assert.ok(limited.some((response) => response.status === 429))
  phone.rate.delete('phone-1')
  phone.event({ method: 'crew/changed', params: { agents: [] } })
  phone.event({ method: 'crew/changed', params: { agents: [] } })
  const stream = await new Promise((resolve, reject) => {
    const req = https.get(`https://${host}/v1/events`, {
      rejectUnauthorized: false,
      headers: { Authorization: 'Bearer ' + deviceToken, 'Last-Event-ID': '1' },
    }, resolve)
    req.on('error', reject)
  })
  const resumed = await new Promise((resolve) => stream.once('data', resolve))
  assert.match(resumed.toString(), /id: 2/)
  const delta = new Promise((resolve) => stream.once('data', resolve))
  phone.event({ method: 'item/agentMessage/delta', params: { threadId: 'chat-1', turnId: 'turn-1', itemId: 'item-1', delta: 'Hello' } })
  assert.match((await delta).toString(), /item\/agentMessage\/delta/)
  phone.event({ method: 'item/commandExecution/outputDelta', params: { threadId: 'chat-1', itemId: 'tool-1', delta: 'x'.repeat(10000) } })
  assert.ok(Buffer.byteLength(phone.events.at(-1).params.delta) <= 2048)
  const closed = new Promise((resolve) => stream.once('end', resolve))
  phone.remove('phone-1')
  await closed
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).status, 401)
})
