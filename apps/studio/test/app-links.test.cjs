const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { requestedApp, appName, linkedApp, providers } = require('../main/shared/apps.cjs')
const { Connections } = require('../main/connections.cjs')
const vercel = require('../main/vercel.cjs')
const { Toolkit } = require('../main/toolkit.cjs')

test('recognizes direct catalog requests and leaves regular prompts alone', () => {
  assert.equal(requestedApp('Connect My Warehouse', ['My Warehouse']), 'My Warehouse')
  assert.equal(requestedApp('Connect my warehouse', ['Warehouse']), 'Warehouse')
  assert.equal(requestedApp('Connect warehouse', ['Warehouse', 'WAREHOUSE']), undefined)
  assert.equal(requestedApp('Connect notion', ['notion']), 'Notion')
  for (const name of Object.keys(providers)) assert.equal(requestedApp('connect ' + name), name)
  for (const text of [
    'Link my Vercel account to OKS',
    'please sign in to vercel',
    'Can you log me into Vercel?',
    'CONNECT @VERCEL',
    'reconnect Vercel please',
  ])
    assert.equal(requestedApp(text), 'Vercel')
  for (const text of [
    'connect vercel.com',
    'Do not link Vercel',
    'How do I connect Vercel?',
    'connect Vercel and check builds',
    'link X\nconnect Vercel',
    'connect __proto__',
  ])
    assert.equal(requestedApp(text), undefined)
  assert.equal(appName('https://vercel.com'), undefined)
  assert.equal(linkedApp({ name: 'Vercel', url: providers.Vercel }, 'Vercel', providers.Vercel), false)
  assert.equal(linkedApp({ name: 'Host', app: 'Vercel' }, 'Vercel', providers.Vercel), true)
})
test('only opens a complete Vercel device link from CLI output', () => {
  const url = 'https://vercel.com/oauth/device?user_code=ABCD-1234'
  assert.equal(vercel.deviceLink('Visit ' + url + '\n'), url)
  for (const bad of [
    url.replace('.com', '.com.example'),
    url.replace('https', 'http'),
    url.replace('device', 'other'),
    url + '&next=evil',
    url.slice(0, -1),
  ])
    assert.equal(vercel.deviceLink(bad), null)
})
function fixture(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-link-'))
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  }
  const open = t.mock.fn(async () => {})
  const make = () => new Connections(dir, storage, open, {})
  const original = vercel.connectVercel
  t.mock.method(vercel, 'connectVercel', (options) => original({ ...options, run }))
  const connections = make()
  t.after(() => {
    connections.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { dir, connections, make, open }
}
test('Vercel links through a private CLI profile, verifies, persists and uses approved tools after restart', async (t) => {
  const profiles = new Set()
  const run = async (folder, args, signal, open) => {
    profiles.add(folder)
    assert.equal(fs.statSync(folder).mode & 0o077, 0)
    const file = path.join(folder, 'auth.json')
    if (args[0] === 'login') {
      await open('https://vercel.com/oauth/device?user_code=DUMMY-1111')
      fs.writeFileSync(file, JSON.stringify({ token: 'private-fixture' }))
      return
    }
    assert.equal(JSON.parse(fs.readFileSync(file)).token, 'private-fixture')
    if (args[1] === '/v2/user') return { user: { id: 'test-user', username: 'test' } }
    assert.deepEqual(args, [
      'api',
      '/v6/deployments',
      '--raw',
      '--non-interactive',
      '--query',
      'teamId=team_test',
    ])
    return { deployments: [{ name: 'site', state: 'READY', env: { secret: 'omitted' } }] }
  }
  const { dir, connections, make, open } = fixture(t, run)
  await assert.rejects(connections.link('https://example.com'), /supported app/)
  const row = await connections.link('Vercel')
  assert.equal(row.connected, true)
  assert.equal(row.account, 'test')
  assert.equal(row.app, 'Vercel')
  assert.ok(!JSON.stringify(row).includes('private-fixture'))
  assert.ok(!fs.readFileSync(connections.file, 'utf8').includes('private-fixture'))
  connections.rename(row.id, 'Hosting')
  assert.equal((await connections.link('vercel')).id, row.id)
  assert.equal(connections.list().length, 1)
  connections.close()
  const reloaded = make()
  const kit = new Toolkit(dir, reloaded)
  const signal = new AbortController().signal
  const tags = [{ kind: 'connection', id: row.id }]
  assert.match(await kit.context(tags, '', 'edit'), /then app with server/)
  const op = { studio: 'app', server: row.id, tool: 'list_deployments', arguments: { teamId: 'team_test' } }
  const approve = t.mock.fn(async () => {})
  await assert.rejects(kit.direct('test', op, [], 'edit', signal, approve), /Select/)
  await assert.rejects(kit.direct('test', op, tags, 'read', signal, approve), /Read only/)
  const result = await kit.direct('test', op, tags, 'edit', signal, approve)
  assert.deepEqual(JSON.parse(result), [{ name: 'site', state: 'READY' }])
  assert.equal(approve.mock.callCount(), 1)
  assert.equal(open.mock.callCount(), 1)
  await assert.rejects(reloaded.call(row.id, op.tool, { teamId: '--token bad' }, signal), /valid Vercel/)
  await assert.rejects(reloaded.call(row.id, op.tool, { endpoint: '/v2/user' }, signal), /valid Vercel/)
  await reloaded.toggle(row.id)
  await assert.rejects(reloaded.link('Vercel'), /Enable/)
  await reloaded.remove(row.id)
  assert.deepEqual(make().list(), [])
  for (const folder of profiles) assert.equal(fs.existsSync(folder), false)
})
test('Vercel cancellation and account verification failures save nothing', async (t) => {
  let folder
  const started = Promise.withResolvers()
  let waiting = true
  const { connections } = fixture(t, async (dir, args, signal) => {
    folder = dir
    if (waiting) {
      started.resolve()
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
    }
    return { user: null }
  })
  const cancel = new AbortController()
  const link = connections.link('Vercel', cancel.signal)
  await started.promise
  await assert.rejects(connections.link('Vercel'), /in progress/)
  cancel.abort()
  await assert.rejects(link, /aborted/)
  assert.equal(fs.existsSync(folder), false)
  waiting = false
  await assert.rejects(connections.link('Vercel'), /did not confirm/)
  assert.deepEqual(connections.list(), [])
  assert.equal(connections.active.size, 0)
  assert.equal(fs.existsSync(folder), false)
  assert.equal(fs.existsSync(connections.file), false)
})

test('catalog sign-in and manual MCP remain independent, including after rename', async (t) => {
  const { connections } = fixture(t)
  const { browserApps } = require('../main/shared/apps.cjs')
  const browser = require('../main/browser-app.cjs')
  const launches = []
  t.mock.method(browser, 'connectBrowser', async ({ row }) => {
    launches.push(row.app)
    return { tools: [{ name: 'read_page' }], client: { close: async () => {} } }
  })
  connections.rows.push({ name: 'Gmail', url: providers.Gmail, id: 'manual', tools: [] })
  for (const [app, url] of Object.entries(browserApps)) {
    const row = await connections.link(app)
    assert.equal(row.url, url)
    assert.equal(row.app, app)
    assert.equal(row.connected, true)
    assert.deepEqual(row.tools, ['read_page'])
    connections.rename(row.id, 'My ' + app)
    assert.equal((await connections.link(app)).id, row.id)
    await connections.remove(row.id)
  }
  assert.deepEqual(launches, Object.keys(browserApps))
  assert.equal(connections.list()[0].id, 'manual')
})

test('browser access only reads the signed-in workspace, never login fields or arbitrary sites', async (t) => {
  const { connectBrowser } = require('../main/browser-app.cjs')
  const { dir } = fixture(t)
  const { randomUUID } = require('node:crypto')
  const { EventEmitter } = require('node:events')
  const browser = new EventEmitter()
  const page = {
    isClosed: () => false,
    url: () => global.location.href,
    goto: async (url) => {
      global.location = new URL(url)
    },
    mainFrame: () => ({
      isolatedRealm: () => ({ evaluate: async (fn, ...args) => fn(...args) }),
    }),
  }
  let password = false
  global.document = {
    querySelector: (selector) => (selector.startsWith('input') ? password : { innerText: 'alpha\nbeta' }),
  }
  t.after(() => {
    delete global.document
    delete global.location
  })
  browser.pages = async () => [page]
  browser.connected = true
  browser.close = async () => {
    browser.connected = false
  }
  const signal = new AbortController().signal
  const options = {
    root: dir,
    row: { id: 'studio-' + randomUUID(), app: 'GitHub' },
    signal,
    start: async () => browser,
  }
  const { client } = await connectBrowser(options)
  const read = () => client.invoke('read_page', {}, signal)
  assert.equal(await client.verify(), true)
  assert.equal(JSON.parse(await read()).text, 'alpha\nbeta')
  assert.equal(JSON.parse(await client.invoke('find_on_page', { query: 'ALP' }, signal)).text, 'alpha')
  await assert.rejects(client.invoke('read_page', { url: 'https://other.test' }, signal))
  password = true
  assert.equal(await client.verify(), false)
  await assert.rejects(read(), /Sign in/)
  password = false
  for (const url of [
    'https://github.com/settings/profile',
    'https://github.com/login',
    'https://github.com.example.com/dashboard',
  ]) {
    global.location = new URL(url)
    assert.equal(await client.verify(), false)
    await assert.rejects(read(), /Sign in/)
  }
  global.location = new URL('https://github.com/login')
  const cancel = new AbortController()
  page.bringToFront = async () => cancel.abort()
  await assert.rejects(client.signIn(cancel.signal), /aborted/)
  assert.equal(browser.connected, true)
  assert.equal(await client.verify(), false)
  page.bringToFront = async () => {
    global.location = new URL('https://github.com/dashboard')
  }
  await client.signIn(signal)
  assert.equal(await client.verify(), true)
  assert.equal(JSON.parse(await read()).text, 'alpha\nbeta')
  await client.close()
  assert.equal(await client.verify(), false)
  assert.equal(browser.connected, false)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(connectBrowser({ ...options, signal: abort.signal }), /aborted/)
})
