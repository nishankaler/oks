const { test } = require('node:test')
const assert = require('node:assert/strict')
const { AccountWorkspace, available } = require('../main/account-workspace.cjs')
test('Studio announces presence, keeps sessions outside IPC and rejects stale workspace calls', async (t) => {
  const ops = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(opts.redirect, 'error')
    if (url.endsWith('/hello')) return Response.json({ capabilities: ['accountSync'] })
    assert.equal(url, 'https://openkey.site/api/openkey/workspace')
    assert.equal(opts.headers.Authorization, 'Bearer test-grant')
    const body = JSON.parse(opts.body)
    ops.push(body.op)
    return Response.json({ records: [] })
  })
  assert.ok(await available(AbortSignal.timeout(5000)))
  const workspace = new AccountWorkspace()
  workspace.connect('owner', 'test-grant')
  const vault = {
    keys: [
      { purchase: 'purchase-one', model: 'example', secret: 'private' },
      { purchase: 'purchase-two', model: 'hidden', hidden: true },
      { model: 'local' },
    ],
  }
  const result = await workspace.action('owner', { op: 'list' }, vault)
  assert.equal(result.models.length, 1)
  assert.match(result.models[0].source, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(result), /purchase-one|private|test-grant/)
  await assert.rejects(workspace.action('other', { op: 'list' }))
  await assert.rejects(workspace.action('owner', { op: 'computer' }))
  const pending = workspace.action('owner', { op: 'read' })
  workspace.logout()
  await assert.rejects(pending, /changed/)
  await assert.rejects(workspace.action('owner', { op: 'list' }))
  assert.deepEqual(ops, ['presence', 'list', 'read', 'logout'])
})

test('Mac presence survives a restart, wakes immediately and never reuses an installation across profiles', async (t) => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-installation-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setInterval'] })
  const requests = []
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://openkey.site/api/openkey/workspace')
    requests.push([options.headers.Authorization, JSON.parse(options.body)])
    return Response.json({})
  })
  const app = new AccountWorkspace(home)
  app.connect('owner', 'initial')
  const presence = requests[0][1]
  assert.equal(presence.platform, { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform])
  assert.match(
    presence.installation,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  )
  assert.ok(presence.name && Buffer.byteLength(presence.name) <= 80)
  app.connect('owner', 'initial')
  t.mock.timers.tick(45000)
  app.announce()
  assert.deepEqual(
    requests.map(([, body]) => body),
    [presence, presence, presence]
  )
  app.disconnect()
  t.mock.timers.tick(45000)
  assert.equal(requests.length, 3)
  const reopened = new AccountWorkspace(home)
  reopened.connect('owner', 'initial')
  assert.deepEqual(requests.at(-1)[1], presence)
  reopened.connect('owner', 'replacement')
  assert.deepEqual(requests.slice(-2), [
    ['Bearer initial', { op: 'logout' }],
    ['Bearer replacement', presence],
  ])
  reopened.logout()
  t.mock.timers.tick(45000)
  assert.deepEqual(requests.at(-1), ['Bearer replacement', { op: 'logout' }])
  const other = new AccountWorkspace(fs.mkdtempSync(path.join(home, 'other-')))
  other.connect('owner', 'second')
  assert.notEqual(requests.at(-1)[1].installation, presence.installation)
  other.disconnect()
})

test('the authorized workspace lists, updates and resets versioned agent styles', async (t) => {
  const workspace = new AccountWorkspace()
  const agent = 'b7996cb6-05f1-489c-8d79-5fd9371eb618'
  const styles = [{ target: 'default', value: 'jellyfish/violet', version: 1 }]
  const requests = []
  t.mock.method(global, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body)
    if (body.op === 'list') return Response.json({ records: [], computers: [], styles })
    if (body.op !== 'style') return Response.json({})
    requests.push(body)
    return Response.json({ target: body.target, value: body.value, version: body.version + 1 })
  })
  workspace.connect('owner', 'test-grant')
  t.after(() => workspace.disconnect())
  const list = await workspace.action('owner', { op: 'list' }, { keys: [] })
  assert.deepEqual(list.styles, styles)
  const update = { op: 'style', target: agent, value: 'jellyfish/violet', version: 0 }
  const reset = { op: 'style', target: 'default', value: '', version: 1 }
  await assert.rejects(workspace.action('other', update), /Sign in/)
  assert.deepEqual(await workspace.action('owner', update), {
    target: agent,
    value: update.value,
    version: 1,
  })
  assert.deepEqual(await workspace.action('owner', reset), { target: 'default', value: '', version: 2 })
  assert.deepEqual(requests, [update, reset])
})

test('a late read cannot cross an account change and non-JSON authorization errors trigger revalidation', async (t) => {
  let checks = 0
  const workspace = new AccountWorkspace(undefined, () => checks++)
  const reply = Promise.withResolvers()
  t.mock.method(global, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body)
    if (body.op === 'read') return reply.promise
    if (body.op === 'list') return new Response(null, { status: 403 })
    return Response.json({})
  })
  workspace.connect('first', 'grant')
  t.after(() => workspace.disconnect())
  const pending = workspace.action('first', { op: 'read' })
  workspace.connect('second', 'grant')
  reply.resolve(Response.json({ id: 'first-chat' }))
  await assert.rejects(pending, /changed/)
  await assert.rejects(workspace.action('second', { op: 'list' }), /Could not sync/)
  assert.equal(checks, 1)
})

test('conditional lists refresh model visibility, reject mismatched snapshots and forget the revision at logout', async (t) => {
  const workspace = new AccountWorkspace()
  const revisions = []
  t.mock.method(global, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body)
    if (body.op !== 'list') return Response.json({})
    revisions.push(body.revision)
    if (revisions.length === 1) return Response.json({ revision: 'opaque', records: [{ id: 'one' }] })
    return Response.json({ revision: revisions.length === 3 ? 'stale' : 'opaque', unchanged: true })
  })
  workspace.connect('owner', 'first')
  t.after(() => workspace.disconnect())
  const list = (keys = []) => workspace.action('owner', { op: 'list' }, { keys })
  assert.deepEqual((await list()).records, [{ id: 'one' }])
  const second = await list([{ model: 'model', purchase: 'active' }])
  assert.deepEqual(second.records, [{ id: 'one' }])
  assert.equal(second.models.length, 1)
  await assert.rejects(list(), /verify/)
  workspace.logout()
  workspace.connect('owner', 'new')
  await assert.rejects(list(), /verify/)
  assert.deepEqual(revisions, ['', 'opaque', 'opaque', ''])
})

test('renewal and sign-out abort pending requests without cancelling grant revocation', async (t) => {
  const app = new AccountWorkspace()
  const requests = []
  t.mock.method(global, 'fetch', async (_url, { body, signal }) => {
    requests.push({ op: JSON.parse(body).op, signal })
    return Response.json({})
  })
  app.connect('owner', 'first')
  t.after(() => app.disconnect())
  const pending = app.action('owner', { op: 'send' })
  app.connect('owner', 'first')
  assert.equal(requests[1].signal.aborted, false)
  app.connect('owner', 'renewal')
  await assert.rejects(pending, /changed/)
  const read = app.action('owner', { op: 'read' })
  app.logout()
  await assert.rejects(read, /changed/)
  assert.deepEqual(
    requests.map(({ op, signal }) => [op, signal.aborted]),
    [
      ['presence', true],
      ['send', true],
      ['logout', false],
      ['presence', true],
      ['read', true],
      ['logout', false],
    ]
  )
})

test('a failed detail or unverifiable conditional response requires a fresh full list', async (t) => {
  const app = new AccountWorkspace()
  const revisions = []
  t.mock.method(global, 'fetch', async (_url, opts) => {
    const { op, revision } = JSON.parse(opts.body)
    if (op === 'read') return new Response(null, { status: 404 })
    if (op !== 'list') return Response.json({})
    revisions.push(revision)
    if (revision) return Response.json({ unchanged: true, revision: 'different' })
    return Response.json({ revision: 'known', records: [{ id: 'one', version: 1 }] })
  })
  app.connect('owner', 'grant')
  t.after(() => app.disconnect())
  const list = () => app.action('owner', { op: 'list' }, { keys: [] })
  await list()
  await assert.rejects(list(), /verify/)
  await list()
  await assert.rejects(app.action('owner', { op: 'read', id: 'one' }), /sync/)
  await list()
  assert.deepEqual(revisions, ['', 'known', '', ''])
})

for (const conditional of [true, false]) {
  test(
    'a delayed ' + (conditional ? 'conditional' : 'full') + ' list cannot resurrect a deleted chat',
    async (t) => {
      const app = new AccountWorkspace()
      const slow = Promise.withResolvers()
      let calls = 0
      t.mock.method(global, 'fetch', async (_url, opts) => {
        const { op } = JSON.parse(opts.body)
        if (op !== 'list') return Response.json({})
        if (++calls === 1) return Response.json({ revision: 'old', records: [{ id: 'gone' }] })
        if (calls === 2) return slow.promise
        return Response.json({ revision: 'latest', records: [] })
      })
      app.connect('owner', 'synthetic')
      t.after(() => app.disconnect())
      const list = () => app.action('owner', { op: 'list' }, { keys: [] })
      await list()
      const earlier = list()
      const current = await list()
      slow.resolve(
        Response.json(
          conditional
            ? { revision: 'old', unchanged: true }
            : { revision: 'intermediate', records: [{ id: 'gone', version: 2 }] }
        )
      )
      assert.deepEqual(await earlier, current)
      assert.equal(calls, 3)
    }
  )
}
