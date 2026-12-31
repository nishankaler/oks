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
  let imagesEnabled = true
  let agentConversation = false
  let now = Date.now()
  const sentOptions = []
  const fakeEngine = { turns: [] }
  const crewMessages = []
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
    queue: {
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
        model: 'model-1',
        label: modelName,
        efforts: [],
        specs: { context: 8192, inputs: imagesEnabled ? ['text', 'image'] : ['text'] },
      },
    ],
    crew: {
      list: () => [],
      of: () => (agentConversation ? { id: 'agent-1', model: 'model-1', full: false } : null),
      conversation: () => null,
      phoneSend: (id, input) => {
        crewMessages.push({ id, input })
        return 'chat-1'
      },
    },
    plugins: () => [],
    version: '1.0.0',
    grantFullAccess: async (scope) => {
      const grant = { ...scope, token: 'test-full-access-token' }
      agent.grants.set(scope.id || scope.project, grant)
      return grant
    },
    leaveFullAccess: (id) => agent.grants.delete(id),
    now: () => now,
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
  assert.ok(
    JSON.parse((await request(`https://${host}/v1/hello`, 'GET', deviceToken)).body).capabilities.includes(
      'photos'
    )
  )
  assert.equal((await request(`https://${host}/v1/hello`, 'GET', 'a'.repeat(43))).status, 401)
  const catalog = await request(`https://${host}/v1/catalog`, 'GET', deviceToken)
  assert.equal(catalog.status, 200)
  assert.ok(catalog.headers.etag)
  assert.deepEqual(Object.keys(JSON.parse(catalog.body)).sort(), ['agents', 'etag', 'models', 'permissions', 'plugins', 'projects'])
  assert.deepEqual(JSON.parse(catalog.body).models[0], { id: 'model-1', name: 'Test', provider: 'model', efforts: [], defaultEffort: 'default', images: true })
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
    JSON.parse((await request(`https://${host}/v1/catalog`, 'GET', deviceToken)).body).models[0].images,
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
    permission: 'default',
    photoIds: [crewPhotoId],
  })
  assert.equal(crewReply.status, 202)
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
