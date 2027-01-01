const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('node:stream')
const { EventEmitter } = require('node:events')
const { setImmediate: tick } = require('node:timers/promises')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Phone } = require('../main/phone.cjs')

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chatgpt-phone-'))
  const first = 'a'.repeat(43)
  const second = 'b'.repeat(43)
  const service = {
    prompts: [], starts: 0, clock: Date.now(), status: () => ({
      connected: !!service.connected, plan: 'Plus', email: 'fixture@example.invalid',
      workspace: 'private', codexVersion: 'private', summary: { lifetime: 3214 },
      limits: [{ id: 'codex', windows: [{ remaining: 63, minutes: 300, resetsAt: 1800000000000, hidden: true }] }],
    }),
    refresh: async (interactive, options) => {
      assert.equal(interactive, true)
      service.starts++
      service.signal = options.cancel
      options.onDeviceCode('ABCD-1234')
      await new Promise((resolve) => {
        service.finish = resolve
        options.cancel.addEventListener('abort', resolve, { once: true })
      })
      options.onReturn()
      if (!options.cancel.aborted) service.connected = true
    },
  }
  const phone = new Phone({
    dir, platform: 'test', version: '1',
    library: { data: { name: 'Test', chats: [], projects: [] } },
    models: () => [], plugins: () => [], agent: { active: new Map() },
    crew: { list: () => [] }, queue: { rows: new Map() },
    chatgpt: service, now: () => service.clock,
    approveChatGPT: (code, signal) => new Promise((resolve) => {
      service.prompts.push(code)
      service.confirm = resolve
      signal.addEventListener('abort', () => resolve(false), { once: true })
    }),
  })
  phone.addresses = () => []
  phone.devices = [first, second].map((bearer, index) => ({
    id: 'phone' + index, tokenSha256: createHash('sha256').update(bearer).digest('hex'),
  }))
  t.after(async () => {
    await phone.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const id = randomUUID()
  const call = async (action, device = first, requestId = id) => {
    const body = typeof action === 'object' ? action : { action, requestId }
    const get = ['hello', 'chatgpt'].includes(action)
    const req = Readable.from(get ? [] : [Buffer.from(JSON.stringify(body))])
    req.headers = { authorization: 'Bearer ' + device, 'content-type': 'application/json' }
    req.method = get ? 'GET' : 'POST'
    req.url = '/v1/' + (get ? action : 'chatgpt/login')
    const res = new EventEmitter()
    res.setHeader = () => {}
    res.writeHead = (status, headers) => {
      assert.equal(headers['Cache-Control'], 'no-store')
      res.status = status
    }
    res.end = (data) => { res.data = JSON.parse(data); res.emit('close') }
    await phone.handle(req, res)
    return { status: res.status, data: res.data }
  }
  return { phone, service, call, second, id }
}

test('an approved phone signs in from the system browser, with no code in the general status', async (t) => {
  const { phone, service, call, second } = setup(t)
  assert.ok((await call('hello')).data.capabilities.includes('chatGPTLogin'))
  assert.deepEqual((await call('chatgpt')).data, { state: 'disconnected' })
  const first = await call('start')
  assert.equal(first.status, 202)
  assert.equal(first.data.state, 'approval')
  assert.match(first.data.confirmation, /^\d{6}$/)
  assert.deepEqual(service.prompts, [first.data.confirmation])
  assert.equal(service.starts, 0)
  assert.deepEqual((await call('start')).data, first.data)
  assert.deepEqual((await call('start', second)).data, { state: 'busy' })
  service.confirm(true)
  await tick()
  assert.deepEqual((await call('status')).data, { state: 'verification', userCode: 'ABCD-1234' })
  assert.deepEqual((await call('chatgpt')).data, { state: 'busy' })
  assert.deepEqual((await call('status', second)).data, { state: 'expired' })
  await call('cancel', second)
  assert.ok(!service.signal.aborted)
  assert.doesNotMatch(JSON.stringify([phone.devices, phone.events, phone.status()]), /ABCD-1234|fixture@example/)
  service.finish()
  await tick()
  const connected = { state: 'connected', plan: 'Plus', windows: [
    { remaining: 63, minutes: 300, resetsAt: 1800000000000 },
  ] }
  assert.deepEqual((await call('status')).data, connected)
  assert.deepEqual((await call('start')).data, connected)
  assert.equal(service.starts, 1)
  assert.equal(service.prompts.length, 1)
})

test('declines, invalid payloads and cancelled confirmations never start a login', async (t) => {
  const { service, call, id } = setup(t)
  assert.equal((await call('start', 'none')).status, 401)
  assert.equal((await call({ action: 'start', requestId: id, other: true })).status, 400)
  assert.equal((await call('unknown')).status, 400)
  assert.equal((await call('start', undefined, 'invalid')).status, 400)
  assert.equal(service.prompts.length, 0)
  await call('start')
  service.confirm(false)
  await tick()
  assert.deepEqual((await call('status')).data, { state: 'declined' })
  assert.equal((await call('start')).status, 429)
  service.clock += 12000
  await call('start')
  await call('cancel')
  service.confirm(true)
  await tick()
  assert.equal(service.starts, 0)
  assert.deepEqual((await call('status')).data, { state: 'expired' })
})

for (const reason of ['cancel', 'remove', 'timeout', 'stop']) {
  test('Studio discards the device code on ' + reason, async (t) => {
    const { phone, service, call } = setup(t)
    await call('start')
    service.confirm(true)
    await tick()
    if (reason === 'cancel') await call('cancel')
    if (reason === 'remove') phone.remove('phone0')
    if (reason === 'timeout') service.clock += 300001
    if (reason === 'stop') await phone.stop()
    const status = await call('status')
    assert.ok(!status.data.userCode)
    assert.ok(service.signal.aborted)
    assert.equal(phone.chatGPT.attempt, undefined)
    assert.ok(!service.connected)
  })
}
