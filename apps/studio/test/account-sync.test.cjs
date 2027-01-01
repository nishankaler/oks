const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { SessionStore, AccountSync } = require('../main/account-sync.cjs')
const { Vault } = require('../main/openkey.cjs')
const { amountError, parseCents } = require('../main/wallet.cjs')

const auth = 'https://auth.openkey.site'
const access = 'example-access-token-private'
const first = 'example-original-refresh'
const key = 'ok_live_p1.' + 'x'.repeat(80)
const account = {
  payments: [
    { checkout_id: 'purchase', livemode: true, model_id: 'model', amount_micros: 1, refunded_micros: 0 },
  ],
  proxyKeys: [
    { checkout_id: 'purchase', key_prefix: key.slice(0, 19), state: 'active', delivery_state: 'ready' },
  ],
}
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-session-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const secrets = new Map()
  const fx = {
    home,
    secrets,
    calls: [],
    events: [],
    opens: 0,
    current: first,
    rotations: 0,
    deliveries: 0,
    account,
  }
  const item = (id, data) => {
    if (fx.locked || fx.inaccessible === id) throw Error('locked')
    if (data === null) return secrets.delete(id)
    if (data) return secrets.set(id, Buffer.from(data))
    return secrets.has(id) ? Buffer.from(secrets.get(id)) : null
  }
  fx.reopen = () => {
    const store = new SessionStore(home, item)
    const vault = new Vault(home, {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from('encrypted'),
      decryptString: () => {
        throw Error('saved purchase should not require decryption')
      },
    })
    return new AccountSync({
      store,
      vault,
      notify: (state) => fx.events.push(state),
      canApply: () => !fx.busy,
      login: async (_open, _signal, options) => {
        fx.opens++
        fx.loginOptions = options
        return { access_token: access, refresh_token: fx.current }
      },
    })
  }
  t.mock.method(global, 'fetch', async (url, options) => {
    fx.calls.push(url)
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    if (url === 'https://openkey.site/api/openkey/config')
      return Response.json({ auth: true, supabaseUrl: fx.host || auth, supabaseKey: 'fixture' })
    if (url === auth + '/auth/v1/token?grant_type=refresh_token') {
      assert.equal(options.method, 'POST')
      assert.equal(options.headers.apikey, 'fixture')
      assert.deepEqual(JSON.parse(options.body), { refresh_token: fx.current })
      if (fx.rejected) return Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 })
      if (fx.unavailable) return Response.json({}, { status: 503 })
      fx.current = 'rotated-secret-' + ++fx.rotations
      return Response.json({
        access_token: access,
        refresh_token: fx.current,
        provider_token: 'discard-me',
      })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + access)
    if (url === 'https://openkey.site/api/openkey/account') {
      if (fx.pause) await fx.pause.promise
      if (fx.offline) throw Error('network failure ' + access)
      return Response.json(fx.account)
    }
    assert.equal(url, 'https://openkey.site/api/openkey/prepaid-delivery')
    fx.deliveries++
    return Response.json({ state: 'ready', key })
  })
  return fx
}
test('sign in once, reopen twice and manually sync without a browser, re-delivery or leaking session tokens', async (t) => {
  const fx = fixture(t)
  let app = fx.reopen()
  assert.equal(await app.sync(), null)
  assert.deepEqual(fx.calls, [])
  const initial = await app.sync({ interactive: true })
  assert.deepEqual(fx.loginOptions, { switchAccount: false, wallet: false, workspace: true })
  assert.equal(initial.synced, 1)
  assert.equal(app.status().saved, true)
  assert.equal(app.store.read(), first)
  assert.equal(fs.statSync(app.store.file).mode & 0o777, 0o600)
  for (let i = 0; i < 2; i++) {
    app = fx.reopen()
    const saved = app.vault.keys
    const run = app.sync()
    assert.equal(run, app.sync())
    assert.deepEqual(await run, initial)
    assert.equal(app.vault.keys, saved)
    assert.equal(app.status().state, 'ready')
    assert.equal(app.store.read(), fx.current)
  }
  await app.sync({ interactive: true })
  assert.equal(fx.rotations, 3)
  assert.equal(fx.opens, 1)
  assert.equal(fx.deliveries, 1)
  const publicData = JSON.stringify([
    fx.events,
    fx.calls,
    initial,
    ...fs.readdirSync(fx.home).map((f) => fs.readFileSync(path.join(fx.home, f), 'utf8')),
  ])
  for (const secret of [access, first, 'rotated-secret', 'discard-me', key])
    assert.ok(!publicData.includes(secret))
  app.forget()
  assert.equal(fx.secrets.size, 0)
  assert.equal(await fx.reopen().sync(), null)
})
test('a failing account request preserves rotated credentials and models, recovery syncs new purchases', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  app.store.save(first)
  const rows = app.vault.keys
  fx.offline = true
  await assert.rejects(app.sync(), /saved models are unchanged/)
  assert.equal(app.store.read(), fx.current)
  assert.equal(app.vault.keys, rows)
  assert.equal(app.status().state, 'error')
  assert.ok(!JSON.stringify(fx.events).includes(access))
  fx.offline = false
  const after = fx.reopen()
  assert.equal((await after.sync()).synced, 1)
  fx.unavailable = true
  await assert.rejects(after.sync())
  assert.equal(after.store.read(), fx.current)
  assert.equal(after.vault.list().length, 1)
  fx.unavailable = false
  fx.account = { payments: [], proxyKeys: [] }
  assert.equal((await after.sync()).synced, 0)
  assert.equal(after.vault.list().length, 0)
  assert.equal(after.vault.keys.length, 1)
  assert.equal(fx.opens, 0)
})
test('revoked sessions require explicit reauthentication without clearing models or launching Safari', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  await app.sync({ interactive: true })
  fx.rejected = true
  await assert.rejects(app.sync(), /expired/)
  assert.equal(app.status().saved, false)
  assert.equal(fx.secrets.size, 0)
  assert.equal(app.vault.list().length, 1)
  assert.equal(await fx.reopen().sync(), null)
  assert.equal(fx.opens, 1)
  await app.sync({ interactive: true })
  assert.equal(fx.opens, 2)
})
test('locked Keychain, missing secure storage and invalid hosts never expose secrets or prompt on launch', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  app.store.save(first)
  fx.locked = true
  await assert.rejects(app.sync(), /Reconnect OpenKey/)
  assert.equal(app.status().needsSignIn, true)
  assert.deepEqual(fx.calls, [])
  fx.locked = false
  fx.host = 'https://example.invalid'
  await assert.rejects(app.sync())
  assert.equal(app.status().needsSignIn, false)
  assert.deepEqual(fx.calls, ['https://openkey.site/api/openkey/config'])
  assert.equal(fx.opens, 0)
  assert.equal(app.store.read(), first)
  fx.host = undefined
  app.forget()
  fx.locked = true
  const report = await app.sync({ interactive: true })
  assert.match(report.warning, /Keychain/)
  assert.equal(app.status().saved, false)
  assert.equal(app.vault.list().length, 1)
})
test('after a build change, reconnect replaces only the blocked reference and survives a restart', async (t) => {
  const fx = fixture(t)
  const firstBuild = fx.reopen()
  await firstBuild.sync({ interactive: true })
  fx.inaccessible = firstBuild.store.id()
  const app = fx.reopen()
  await assert.rejects(app.sync(), /Reconnect OpenKey/)
  assert.equal(fx.opens, 1)
  assert.equal(app.status().needsSignIn, true)
  assert.equal(app.store.id(), fx.inaccessible)
  const result = await app.sync({ interactive: true })
  assert.equal(result.synced, 1)
  assert.deepEqual(fx.loginOptions, { switchAccount: true, wallet: false, workspace: true })
  assert.equal(app.status().needsSignIn, false)
  assert.notEqual(app.store.id(), fx.inaccessible)
  assert.deepEqual(app.vault.list(), firstBuild.vault.list())
  const next = fx.reopen()
  assert.equal((await next.sync()).synced, 1)
  assert.equal(fx.opens, 2)
  assert.equal(fx.deliveries, 1)
})
test('manual sync recovers a blocked read immediately and keeps the previous models on cancel or failure', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  await app.sync({ interactive: true })
  const original = app.vault.list()
  fx.inaccessible = app.store.id()
  const login = app.login
  app.login = async (_open, signal, options) => {
    assert.equal(options.switchAccount, true)
    assert.equal(options.wallet, false)
    app.cancel()
    signal.throwIfAborted()
  }
  await assert.rejects(app.sync({ interactive: true }), /cancelled/)
  assert.equal(app.status().needsSignIn, true)
  assert.equal(app.store.id(), fx.inaccessible)
  app.login = login
  fx.offline = true
  await assert.rejects(app.sync({ interactive: true }), /unchanged/)
  assert.equal(app.status().needsSignIn, true)
  assert.equal(app.store.id(), fx.inaccessible)
  assert.deepEqual(app.vault.list(), original)
  assert.equal(fx.opens, 2)
  fx.offline = false
  assert.equal((await app.sync({ interactive: true })).synced, 1)
  assert.equal(app.status().needsSignIn, false)
  fx.offline = true
  await assert.rejects(app.sync({ interactive: true }), /unchanged/)
  assert.equal(fx.opens, 3)
  assert.equal(app.status().needsSignIn, false)
})
test('a new sign-in replaces the previous session and forget prevents a pending sync from saving late', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  app.store.save(first)
  const previous = app.store.id()
  await app.sync({ interactive: true, switchAccount: true })
  assert.notEqual(app.store.id(), previous)
  assert.equal(fx.secrets.size, 1)
  assert.ok(!fx.secrets.has(previous))
  fx.account = { payments: [], proxyKeys: [] }
  fx.busy = true
  await assert.rejects(app.sync())
  assert.equal(app.vault.list().length, 1)
  fx.busy = false
  fx.pause = Promise.withResolvers()
  const pending = app.sync()
  await new Promise((resolve) => setImmediate(resolve))
  app.forget()
  fx.pause.resolve()
  await assert.rejects(pending, /cancelled/)
  assert.equal(app.vault.list().length, 1)
  assert.equal(fx.secrets.size, 0)
  assert.equal(app.status().state, 'idle')
})

test('only verified membership, balance and access reach Studio and clear on account changes', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const renewalAt = Date.now() + 86400000
  fx.account = {
    ...account,
    walletCents: 2378,
    email: 'private@example.test',
    autoReload: {
      membershipId: 'private-order',
      activePlan: {
        id: 'lite',
        status: 'canceling',
        renewalAt: new Date(renewalAt).toISOString(),
        billingInterval: 'year',
        monthlyCreditCents: 1500,
        internal: 'private',
      },
    },
  }
  await app.sync({ interactive: true })
  assert.deepEqual(app.status().profile, {
    walletCents: 2378,
    canPurchase: false,
    policyVersion: null,
    membership: { id: 'lite', status: 'canceling', renewalAt, interval: 'year', creditCents: 1500 },
    atCost: false,
    hasMaxAccess: false,
  })
  assert.doesNotMatch(JSON.stringify(fx.events), /private/)
  assert.equal(fx.reopen().status().profile, undefined)
  fx.account = { ...account, walletCents: 0, autoReload: { activePlan: null } }
  await app.sync({ interactive: true, switchAccount: true })
  assert.equal(app.status().profile.walletCents, 0)
  assert.equal(app.status().profile.membership, null)
  fx.account = { ...account, walletCents: -2, autoReload: { status: 'active', amountCents: 2500 } }
  await app.sync()
  assert.equal(app.status().profile.walletCents, null)
  assert.equal(app.status().profile.membership, undefined)
  app.forget()
  assert.equal(app.status().profile, undefined)
})

test('marketplace honors server access and uses only verified plans for older accounts', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  app.store.save(first)
  const renewalAt = new Date(Date.now() + 86400000).toISOString()
  const paid = (id, status = 'active') => ({ id, status, renewalAt })
  async function profile(autoReload, hasMaxAccess) {
    fx.account = { payments: [], proxyKeys: [], autoReload, hasMaxAccess }
    await app.sync()
    return app.status().profile
  }
  for (const id of ['pro', 'max', 'ultra', 'enterprise']) {
    const result = await profile({ activePlan: paid(id) })
    assert.equal(result.membership.id, id)
    assert.equal(result.hasMaxAccess, true)
  }
  assert.equal((await profile({ activePlan: paid('max', 'canceling') })).hasMaxAccess, true)
  assert.equal((await profile({ grantedPlan: 'ultra' })).membership.status, 'granted')
  assert.equal((await profile({ grantedPlan: 'ultra' })).hasMaxAccess, true)
  assert.equal((await profile({}, true)).hasMaxAccess, true)
  assert.equal((await profile({ activePlan: paid('ultra') }, false)).hasMaxAccess, false)
  for (const autoReload of [
    { activePlan: null, grantedPlan: 'ultra' },
    { activePlan: paid('lite') },
    { activePlan: paid('max', 'past_due') },
    { activePlan: { ...paid('enterprise'), renewalAt: '2020-01-01' } },
    { status: 'active', amountCents: 10000, atCost: true },
  ])
    assert.equal((await profile(autoReload)).hasMaxAccess, false)
})

test('marketplace only reads fixed endpoints and scopes account rates to the current grant', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const grant = 'oks1.' + 'v'.repeat(43) + '.' + 'g'.repeat(110)
  app.store.save(grant)
  const api = 'https://openkey.site/api/openkey/'
  const calls = []
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.method ?? 'GET', 'GET')
    calls.push([url, options.headers.Authorization])
    if (url.endsWith('/studio/models'))
      return Response.json({
        proxyKeys: [],
        payments: [],
        walletCents: 45,
        hasMaxAccess: true,
        autoReload: { atCost: true, activePlan: { id: 'ultra', status: 'granted' } },
      })
    return Response.json({ model: new URL(url).searchParams.get('model') })
  })
  await app.marketplace()
  await app.sync()
  assert.equal(app.status().profile.membership.id, 'ultra')
  assert.ok(!JSON.stringify(app.status()).includes(grant))
  await app.marketplace('provider/model?other=1&x')
  await assert.rejects(app.marketplace({ path: 'account' }), /Invalid/)
  app.forget()
  await app.marketplace()
  assert.deepEqual(calls, [
    [api + 'prices?view=browse', undefined],
    [api + 'studio/models', 'Bearer ' + grant],
    [api + 'model-stats?model=provider%2Fmodel%3Fother%3D1%26x', 'Bearer ' + grant],
    [api + 'prices?view=browse', undefined],
  ])
})

test('wallet amount validation matches server minimums, full remainders and cent precision', () => {
  assert.equal(parseCents('123.4'), 12340)
  assert.equal(parseCents('1.01'), 101)
  for (const bad of ['1.234', '-1', '1e3', '12345', '12,34', '']) assert.equal(parseCents(bad), null)
  for (const cents of [0, -1, 1.2, 499, 1001, null, NaN, '500'])
    assert.ok(amountError(cents, { walletCents: 1000 }))
  assert.equal(amountError(247, { walletCents: 247 }), '')
  assert.equal(amountError(1, { walletCents: 247, atCost: true }), '')
  assert.ok(amountError(700001, { walletCents: 800000 }))
  assert.ok(amountError(500, { walletCents: null }))
})

async function walletSession(t, canPurchase = true) {
  const fx = fixture(t)
  const app = fx.reopen()
  const grant = 'oks1.' + 'v'.repeat(43) + '.' + 'g'.repeat(110)
  app.store.save(grant)
  const api = 'https://openkey.site/api/openkey/studio/'
  const data = {
    payments: [],
    proxyKeys: [],
    walletCents: 800,
    canPurchase,
    policyVersion: '2026-12-27-v23',
  }
  const posts = []
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + grant)
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    if (url === api + 'models') {
      if (fx.offline) throw Error('offline')
      if (fx.delay) {
        fx.delay = false
        return Response.json({ ...data, proxyKeys: [] })
      }
      return Response.json(data)
    }
    assert.equal(options.method, 'POST')
    if (url === api + 'delivery') return Response.json({ state: 'ready', key })
    assert.equal(url, api + 'purchase')
    const order = JSON.parse(options.body)
    posts.push(order)
    return fx.spend(order)
  })
  await app.sync()
  const order = { modelId: 'model', amountCents: 500, lastSync: app.lastSync }
  return { fx, app, posts, order, data, grant }
}

test('wallet spending requires an authorized session, valid amount, active account and separate confirmation', async (t) => {
  const { app, posts, order, data } = await walletSession(t, false)
  const confirm = () => assert.fail('unexpected confirmation')
  await assert.rejects(app.purchase(order, confirm), /Connect/)
  data.canPurchase = true
  await app.sync()
  order.lastSync = app.lastSync
  await assert.rejects(app.purchase({ ...order, lastSync: 0 }, confirm), /changed/)
  await assert.rejects(app.purchase({ ...order, amountCents: 801 }, confirm), /Insufficient/)
  await assert.rejects(app.purchase({ ...order, modelId: 'model\n$0.01' }, confirm), /Choose/)
  assert.deepEqual(await app.purchase(order, () => false), { status: 'cancelled' })
  const approval = Promise.withResolvers()
  const pending = app.purchase(order, () => approval.promise)
  await assert.rejects(app.purchase(order, confirm), /Finish/)
  app.store.save('oks1.' + 'b'.repeat(150), true)
  approval.resolve(true)
  await assert.rejects(pending, /changed/)
  assert.equal(app.busy, false)
  assert.equal(posts.length, 0)
})

test('a lost purchase response retries the identical order, waits for delivery and exposes only a local key ID', async (t) => {
  const { fx, app, posts, order, data, grant } = await walletSession(t)
  fx.spend = ({ requestId }) => {
    const checkoutId = 'reload:' + requestId
    data.walletCents = 300
    data.payments = [{ ...account.payments[0], checkout_id: checkoutId }]
    data.proxyKeys = [{ ...account.proxyKeys[0], checkout_id: checkoutId }]
    fx.delay = true
    if (posts.length === 1) throw Error('response lost')
    return Response.json({ checkoutId })
  }
  const result = await app.purchase(
    { ...order, mode: 'topup', amount: 10000, requestId: 'invalid' },
    () => true
  )
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[0], posts[1])
  const { requestId } = posts[0]
  assert.match(requestId, /^[a-f0-9-]{36}$/)
  assert.deepEqual(posts[0], {
    requestId,
    amountCents: 500,
    modelId: 'model',
    acceptedTermsVersion: data.policyVersion,
  })
  assert.deepEqual(result, { status: 'ready', key: app.vault.keys[0].id })
  assert.equal(app.vault.keys.length, 1)
  assert.equal(app.status().profile.walletCents, 300)
  for (const value of [grant, key]) assert.ok(!JSON.stringify([fx.events, result]).includes(value))
})

test('wallet rejection refreshes the available funds and a confirmed debit survives a failed key sync', async (t) => {
  const { fx, app, posts, order, data } = await walletSession(t)
  fx.spend = () => {
    data.walletCents = 100
    return Response.json({ error: { code: 'insufficient_credit' } }, { status: 402 })
  }
  assert.deepEqual(await app.purchase(order, () => true), { status: 'balance' })
  assert.equal(app.status().profile.walletCents, 100)
  assert.equal(posts.length, 1)
  fx.spend = ({ requestId }) => {
    fx.offline = true
    return Response.json({ checkoutId: 'reload:' + requestId })
  }
  const pending = await app.purchase({ ...order, lastSync: app.lastSync, amountCents: 100 }, () => true)
  assert.deepEqual(pending, { status: 'received' })
  assert.equal(posts.length, 2)
  assert.equal(app.busy, false)
})

test('legacy sync requires a verified owner before opening consent or replacing the session', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  app.store.save(first)
  for (const accountId of [undefined, 'invalid']) {
    fx.account = { ...account, accountId }
    await app.sync()
    const previous = app.store.read()
    const keys = app.vault.keys
    const calls = fx.calls.length
    assert.equal(app.status().profile.accountId, undefined)
    await assert.rejects(app.sync({ interactive: true, upgrade: true }), /verify your current account/)
    assert.equal(fx.calls.length, calls)
    assert.equal(fx.opens, 0)
    assert.equal(app.store.read(), previous)
    assert.equal(app.vault.keys, keys)
    assert.equal(app.workspace.owner, undefined)
  }

  const owner = 'fa543c67-8741-4c15-8c63-3d866f4c2832'
  fx.account = { ...account, accountId: owner }
  await app.sync()
  assert.equal(app.status().profile.accountId, owner)
  assert.equal(app.status().profile.workspace, undefined)
  const previous = app.store.read()
  let approved = 'b7996cb6-05f1-489c-8d79-5fd9371eb618'
  app.login = async () => ({ access_token: 'oks1.next', refresh_token: 'oks1.next' })
  t.mock.method(global, 'fetch', async (url) => {
    if (url.endsWith('/hello')) return Response.json({ capabilities: ['accountSync', 'historySync'] })
    if (url.endsWith('/studio/models'))
      return Response.json({
        accountId: approved,
        workspace: approved,
        historySync: true,
        payments: [],
        proxyKeys: [],
      })
    assert.ok(url.endsWith('/workspace'))
    return Response.json({})
  })
  await assert.rejects(app.sync({ interactive: true, upgrade: true }), /current OpenKey account/)
  assert.equal(app.store.read(), previous)
  assert.equal(app.workspace.owner, undefined)
  approved = owner
  await app.sync({ interactive: true, upgrade: true })
  assert.equal(app.workspace.owner, owner)
  assert.equal(app.status().profile.historySync, true)
  app.forget()
})

test('chat sync upgrades require consent, keep the current account on failure and only announce authorized Macs', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const owner = 'fa543c67-8741-4c15-8c63-3d866f4c2832'
  const other = 'b7996cb6-05f1-489c-8d79-5fd9371eb618'
  const legacy = 'oks1.legacy-grant'
  const upgraded = 'oks1.upgraded-grant'
  const next = 'oks1.replacement-grant'
  let incoming = upgraded
  let authorized = owner
  let offline = false
  const ops = []
  const attempts = []
  app.store.save(legacy)
  app.login = async (_open, signal, args) => {
    attempts.push(args)
    if (!incoming) app.cancel()
    signal.throwIfAborted()
    return { access_token: incoming, refresh_token: incoming }
  }
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/hello')) {
      assert.equal(options.headers, undefined)
      return Response.json({ capabilities: ['accountSync', 'historySync'] })
    }
    const token = options.headers.Authorization.slice(7)
    if (url.endsWith('/studio/models')) {
      if (offline) throw Error('Offline')
      const profile = token === legacy ? { accountId: owner } :
        { accountId: authorized, workspace: authorized, historySync: true }
      return Response.json({ ...profile, proxyKeys: [], payments: [] })
    }
    assert.ok(url.endsWith('/workspace'))
    const body = JSON.parse(options.body)
    ops.push([token, body.op])
    return Response.json({})
  })
  await app.sync()
  assert.equal(app.status().profile.accountId, owner)
  assert.equal(app.status().profile.workspace, undefined)
  assert.equal(attempts.length, 0)
  assert.deepEqual(ops, [])
  authorized = other
  await assert.rejects(app.sync({ interactive: true, upgrade: true }))
  assert.equal(app.store.read(), legacy)
  assert.equal(app.status().profile.accountId, owner)
  assert.ok(!ops.some(([, op]) => op === 'presence'))
  authorized = owner
  await app.sync({ interactive: true, upgrade: true })
  assert.equal(attempts.at(-1).workspace, true)
  assert.equal(app.store.read(), upgraded)
  assert.equal(app.status().profile.workspace, owner)
  assert.equal(app.status().profile.historySync, true)
  assert.deepEqual(ops.at(-1), [upgraded, 'presence'])
  incoming = undefined
  await assert.rejects(app.sync({ interactive: true, switchAccount: true }), /cancelled/)
  assert.equal(app.status().profile.workspace, owner)
  assert.equal(app.workspace.owner, owner)
  incoming = next
  offline = true
  await assert.rejects(app.sync({ interactive: true, switchAccount: true }))
  await assert.rejects(app.sync())
  assert.equal(app.workspace.owner, owner)
  assert.equal(app.store.read(), upgraded)
  offline = false
  fx.locked = true
  await assert.rejects(app.sync({ interactive: true, switchAccount: true }))
  fx.locked = false
  assert.equal(app.store.read(), upgraded)
  assert.equal(app.workspace.owner, owner)
  assert.ok(!ops.some(([token, op]) => token === upgraded && op === 'logout'))
  authorized = other
  await app.sync({ interactive: true, switchAccount: true })
  assert.equal(app.workspace.owner, other)
  assert.deepEqual(ops.slice(-2), [[upgraded, 'logout'], [next, 'presence']])
  app.forget()
  assert.deepEqual(ops.at(-1), [next, 'logout'])
  assert.equal(app.status().profile, undefined)
  assert.doesNotMatch(JSON.stringify(fx.events), /oks1\./)
})

test('enabling chat sync accepts a verified new-chat grant without requiring earlier history', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const owner = 'af4b904e-abcd-4581-b7be-25357ee81dae'
  const original = 'oks1.models-only'
  const approved = 'oks1.new-chats'
  const ops = []
  let incoming = approved
  let capabilities = ['accountSync']
  let grant = { accountId: owner }
  app.store.save(original)
  app.login = async (_open, _signal, options) => {
    assert.equal(options.workspace, true)
    return { access_token: incoming, refresh_token: incoming }
  }
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/hello')) return Response.json({ capabilities })
    if (url.endsWith('/studio/models')) return Response.json({ payments: [], proxyKeys: [], ...grant })
    assert.ok(url.endsWith('/workspace'))
    ops.push(JSON.parse(options.body).op)
    return Response.json({})
  })
  await app.sync()
  const enable = () => app.sync({ interactive: true, upgrade: true })
  // A model-only response or a missing account ID cannot authorize an upgrade.
  await assert.rejects(enable(), /current OpenKey account/)
  grant = { workspace: owner }
  await assert.rejects(enable(), /current OpenKey account/)
  assert.equal(app.store.read(), original)
  assert.deepEqual(ops, [])

  grant = { accountId: owner, workspace: owner, historySync: false }
  await enable()
  assert.equal(app.store.read(), approved)
  assert.equal(app.workspace.owner, owner)
  assert.equal(app.status().profile.historySync, undefined)
  assert.deepEqual(ops, ['presence'])

  // Once a workspace exists, Update sync requires explicit history consent.
  incoming = 'oks1.replacement'
  capabilities = ['accountSync', 'historySync']
  await assert.rejects(enable(), /current OpenKey account/)
  assert.equal(app.store.read(), approved)
  assert.equal(app.workspace.owner, owner)
  assert.deepEqual(ops, ['presence'])
  app.forget()
})

test('earlier workspace grants announce without history, require approval and stop on expiry', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const owner = 'af4b904e-abcd-4581-b7be-25357ee81dae'
  let expired = false
  const ops = []
  app.store.save('oks1.earlier-workspace')
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/hello')) return Response.json({ capabilities: ['accountSync'] })
    if (url.endsWith('/studio/models'))
      return expired ? Response.json({}, { status: 401 }) :
        Response.json({ payments: [], proxyKeys: [], workspace: owner })
    const body = JSON.parse(options.body)
    ops.push(body.op)
    if (expired) return Response.json({ error: { message: 'Session expired' } }, { status: 401 })
    return Response.json({})
  })
  await app.sync()
  assert.equal(app.status().profile.workspace, owner)
  assert.equal(app.status().profile.historySync, undefined)
  await assert.rejects(app.sync({ interactive: true, upgrade: true }), /unavailable/)
  assert.deepEqual(ops, ['presence'])
  assert.equal(fx.opens, 0)
  assert.equal(app.store.read(), 'oks1.earlier-workspace')
  expired = true
  await app.workspace.announce()
  if (app.pending) await assert.rejects(app.pending, /expired/)
  assert.equal(app.status().needsSignIn, true)
  assert.equal(app.status().profile, undefined)
  assert.equal(app.workspace.owner, undefined)
  assert.equal(fx.opens, 0)
})

test('a blocked Keychain read pauses workspace access and leaves the saved grant usable on recovery', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const owner = 'af4b904e-abcd-4581-b7be-25357ee81dae'
  const ops = []
  const pauses = []
  app.workspace.bindStudio({
    connect() {},
    heartbeat() {},
    disconnect(options) { pauses.push(options?.preserveDevices) },
  })
  app.store.save('oks1.saved-workspace')
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/studio/models')) return Response.json({ payments: [], proxyKeys: [], workspace: owner })
    ops.push(JSON.parse(options.body).op)
    return Response.json({})
  })
  await app.sync()
  fx.locked = true
  await assert.rejects(app.sync(), /Reconnect OpenKey/)
  assert.equal(app.status().profile, undefined)
  assert.equal(app.workspace.owner, undefined)
  await assert.rejects(app.workspace.action(owner, { op:'read' }), /Sign in/)
  fx.locked = false
  await app.sync()
  assert.equal(app.workspace.owner, owner)
  assert.deepEqual(ops, ['presence','presence'])
  assert.deepEqual(pauses, [true])
  app.forget()
})

test('a new sign-in requests sync without waiting for capability discovery and restores the same account without a second login', async (t) => {
  const fx = fixture(t)
  const app = fx.reopen()
  const owner = 'af4b904e-abcd-4581-b7be-25357ee81dae'
  const grant = 'oks1.fresh-account-test'
  let probes = 0
  const calls = []
  app.login = async (_open, _signal, options) => {
    assert.deepEqual(options, { switchAccount: false, wallet: false, workspace: true })
    fx.opens++
    return { access_token: grant, refresh_token: grant }
  }
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/hello')) {
      if (!probes++) return new Response('', { status: 503 })
      return Response.json({ capabilities: ['accountSync', 'historySync'] })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + grant)
    if (url.endsWith('/studio/models'))
      return Response.json({ accountId: owner, workspace: owner, historySync: true, payments: [], proxyKeys: [] })
    assert.ok(url.endsWith('/workspace'))
    calls.push(JSON.parse(options.body).op)
    return Response.json({})
  })
  await app.sync({ interactive: true })
  assert.equal(app.workspace.owner, owner)
  assert.equal(app.status().profile.historySync, true)
  app.workspace.disconnect()
  const reopened = fx.reopen()
  await reopened.sync()
  assert.equal(reopened.workspace.owner, owner)
  assert.equal(fx.opens, 1)
  assert.equal(probes, 0)
  assert.deepEqual(calls, ['presence', 'presence'])
  reopened.forget()
})
