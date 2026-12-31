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
  const vault = { keys: [
    { purchase: 'purchase-one', model: 'example', secret: 'private' },
    { purchase: 'purchase-two', model: 'hidden', hidden: true },
    { model: 'local' },
  ] }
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
