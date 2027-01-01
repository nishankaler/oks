const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const { browserLogin, syncPurchases } = require('../main/account.cjs')
const { Vault } = require('../main/openkey.cjs')
const config = { auth: true, supabaseUrl: 'https://auth.openkey.site', supabaseKey: 'public-example' }
const token = 'sample-account-session-token'
const key = 'ok_live_p1.' + 'a'.repeat(80)
const other = 'openkey_p1.' + 'b'.repeat(80)
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
}
const payment = (id) => ({
  checkout_id: id,
  livemode: true,
  model_id: 'model-' + id,
  amount_micros: 12000000,
  refunded_micros: 0,
})
const row = (id, k = key) => ({
  checkout_id: id,
  key_prefix: k.slice(0, k.indexOf('.') + 9),
  state: 'active',
  delivery_state: 'ready',
})
const signal = () => AbortSignal.timeout(5000)

const { EventEmitter } = require('node:events')
const { refreshSession } = require('../main/account.cjs')
test('hosted sign-in binds the returned grant to this Mac, ignores unrelated links and removes the listener', async (t) => {
  const app = new EventEmitter()
  const grant = 'opaque.'.repeat(30)
  let launch
  const session = await browserLogin(
    async (address) => {
      launch = new URL(address)
      assert.equal(launch.origin + launch.pathname, 'https://openkey.site/studio-login')
      const params = new URLSearchParams(launch.hash.slice(1))
      assert.equal(params.get('workspace'), '1')
      assert.equal(params.has('wallet'), false)
      const receive = (value) => app.emit('open-url', { preventDefault() {} }, value)
      const callback = 'openkey-studio://signin#state=' + params.get('state') + '&grant='
      receive(callback.replace('signin', 'compose') + 'unrelated'.repeat(20))
      receive(callback.replace(params.get('state'), 'wrong') + 'mismatch'.repeat(20))
      receive(callback + 'wrong')
      receive(callback + grant)
    },
    signal(),
    {},
    app
  )
  assert.equal(app.listenerCount('open-url'), 0)
  const verifier = session.access_token.split('.')[1]
  assert.equal(
    createHash('sha256').update(verifier).digest('base64url'),
    new URLSearchParams(launch.hash.slice(1)).get('challenge')
  )
  assert.ok(!launch.href.includes(verifier))
  assert.equal(session.access_token, 'oks1.' + verifier + '.' + grant)
  assert.deepEqual(await refreshSession(session.refresh_token, signal()), session)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-web-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const urls = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    urls.push(url)
    assert.equal(opts.headers.Authorization, 'Bearer ' + session.access_token)
    assert.equal(opts.redirect, 'error')
    return Response.json(
      url.endsWith('models') ? { payments: [payment('1')], proxyKeys: [row('1')] } : { state: 'ready', key }
    )
  })
  const sync = await syncPurchases(new Vault(dir, storage), session.access_token, signal())
  assert.equal(sync.synced, 1)
  assert.ok(!JSON.stringify(sync).includes(grant))
  assert.deepEqual(urls, [
    'https://openkey.site/api/openkey/studio/models',
    'https://openkey.site/api/openkey/studio/delivery',
  ])
})
test('switch requests ask for login and cancellation unregisters the callback', async () => {
  const app = new EventEmitter(),
    controller = new AbortController()
  await assert.rejects(
    browserLogin(
      async (url) => {
        const params = new URLSearchParams(new URL(url).hash.slice(1))
        assert.equal(params.get('switch'), '1')
        assert.equal(params.get('wallet'), '1')
        controller.abort()
      },
      controller.signal,
      { switchAccount: true, wallet: true },
      app
    ),
    /Sign-in closed/
  )
  assert.equal(app.listenerCount('open-url'), 0)
})
test('sync imports multiple purchases, preserves ids across launches, never acknowledges delivery or returns secrets', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sync-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const account = {
    payments: [
      payment(1),
      payment(2),
      payment(3),
      payment(4),
      payment(5),
      { ...payment(6), refunded_micros: 1 },
    ],
    proxyKeys: [
      row(1),
      row(2, other),
      { ...row(3), state: 'revoked' },
      { ...row(4), delivery_state: 'saved' },
      row(5),
      row(6),
    ],
  }
  for (const row of [...account.payments, ...account.proxyKeys]) row.checkout_id = String(row.checkout_id)
  const deliveries = []
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    if (url.endsWith('/account')) return Response.json(account)
    assert.equal(url, 'https://openkey.site/api/openkey/prepaid-delivery')
    assert.equal(options.method, 'POST')
    const { checkoutId } = JSON.parse(options.body)
    deliveries.push(checkoutId)
    return Response.json({ state: 'ready', key: checkoutId === '1' ? key : other })
  })
  const res = await syncPurchases(new Vault(dir, storage), token, signal())
  assert.deepEqual(deliveries, ['1', '2', '5'])
  assert.deepEqual(
    res.keys.map((k) => k.model),
    ['model-1', 'model-2']
  )
  assert.equal(res.unavailable, 3)
  assert.ok(!JSON.stringify(res).includes(key))
  assert.ok(!JSON.stringify(res).includes(token))
  const v = new Vault(dir, storage)
  for (const row of account.proxyKeys) row.delivery_state = 'saved'
  assert.deepEqual(await syncPurchases(v, token, signal()), res)
  assert.equal(v.read(res.keys[1].id).key, other)
  assert.equal(deliveries.length, 3)
  account.proxyKeys[0].state = 'revoked'
  await syncPurchases(v, token, signal())
  assert.throws(() => v.read(res.keys[0].id), /saved model/)
  assert.equal(v.list().length, 1)
})
test('a general account key imports all models authorized by the gateway', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-general-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, storage)
  let deliveries = 0
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.endsWith('/account'))
      return Response.json({ payments: [{ ...payment('g'), model_id: null }], proxyKeys: [row('g')] })
    if (url.endsWith('/prepaid-delivery')) {
      deliveries++
      return Response.json({ state: 'ready', key })
    }
    assert.equal(url, 'https://openkey.site/v1/models')
    assert.equal(opts.headers.Authorization, 'Bearer ' + key)
    return Response.json({ data: [{ id: 'first' }, { id: 'second' }] })
  })
  const synced = await syncPurchases(vault, token, signal())
  assert.deepEqual(
    synced.keys.map((k) => k.model),
    ['first', 'second']
  )
  assert.deepEqual(await syncPurchases(vault, token, signal()), synced)
  assert.equal(deliveries, 1)
})
test('a locked encryption item keeps fresh shared access in memory and rehydrates it on launch', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reconnect-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const locked = {
    isEncryptionAvailable: () => true,
    encryptString() {
      throw Error('old build')
    },
    decryptString() {
      throw Error('locked')
    },
  }
  const id = 'shared:123'
  const shared = {
    ...row(id, other),
    delivery_state: null,
    access: 'openkey_p1._studio1_' + 'q'.repeat(180),
  }
  const account = { payments: [payment('1'), payment(id)], proxyKeys: [row('1'), shared] }
  let deliveries = 0
  t.mock.method(global, 'fetch', async (url) => {
    if (url.endsWith('/studio/models')) return Response.json(account)
    assert.ok(url.endsWith('/studio/delivery'))
    deliveries++
    return Response.json({ state: 'ready', key })
  })
  const sync = (vault) => syncPurchases(vault, 'oks1.fresh', signal())
  const initial = new Vault(dir, storage)
  account.proxyKeys.pop()
  const owner = await sync(initial)
  account.proxyKeys.push(shared)
  const current = new Vault(dir, locked)
  const result = await sync(current)
  assert.equal(result.synced, 2)
  assert.deepEqual(result.keys[0], owner.keys[0])
  const modelId = result.keys[1].id
  assert.equal(current.read(modelId).key, shared.access)
  assert.ok(!JSON.stringify(result).includes(shared.access))
  assert.ok(!fs.readFileSync(current.file, 'utf8').includes(shared.access))
  const next = new Vault(dir, locked)
  assert.throws(() => next.read(modelId), /Sync models/)
  shared.access += 'x'
  assert.deepEqual(await sync(next), result)
  assert.equal(next.read(modelId).key, shared.access)
  assert.equal(deliveries, 1)
  assert.ok(!fs.readFileSync(next.file, 'utf8').includes(shared.access))
  account.proxyKeys.pop()
  await sync(next)
  assert.throws(() => next.read(modelId), /saved model/)
  next.save([])
  assert.deepEqual(next.list(), [])
})
test('saved allocations sync without delivery, renew in place and stop on refund or account change', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oks-saved-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const v = new Vault(dir, storage)
  const pass = 'openkey_p1._studio1_' + 'a'.repeat(180)
  const k = { ...row('1'), delivery_state: null, access: pass }
  const p = payment('1')
  const account = { payments: [p], proxyKeys: [k] }
  const calls = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    calls.push(url)
    if (url.endsWith('studio/models')) return Response.json(account)
    if (url.endsWith('/v1/models')) {
      assert.equal(opts.headers.Authorization, 'Bearer ' + k.access)
      return Response.json({ data: [{ id: p.model_id || 'model-1' }, { id: 'another' }] })
    }
    throw Error('Unexpected request')
  })
  const sync = (token = 'oks1.one') => syncPurchases(v, token, signal())
  const first = await sync()
  assert.equal(first.synced, 1)
  assert.ok(!JSON.stringify(first).includes(pass))
  const id = first.keys[0].id
  assert.equal(v.read(id).key, pass)
  k.access = pass + '2'
  assert.deepEqual(await sync(), first)
  assert.equal(v.read(id).key, pass)
  p.model_id = null
  const renewed = await sync('oks1.two')
  assert.equal(renewed.synced, 2)
  assert.equal(v.read(id).key, k.access)
  assert.ok(calls.every((url) => url.endsWith('/models')))
  p.refunded_micros = 1
  assert.equal((await sync('oks1.two')).synced, 0)
  assert.throws(() => v.read(id))
  p.refunded_micros = 0
  k.access = 'untrusted'
  assert.equal((await sync()).synced, 0)
})
