const { test } = require('node:test')
const assert = require('node:assert/strict')
const { AccountWorkspace } = require('../main/account-workspace.cjs')
const { accountRows } = require('../src/account-records.mjs')

const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const fresh = '33333333-3333-4333-8333-333333333333'
const removed = '44444444-4444-4444-8444-444444444444'
const chat = '55555555-5555-4555-8555-555555555555'
const records = [
  { kind: 'agent', id: fresh, project: 'a' },
  { kind: 'chat', id: chat },
  { kind: 'agent', id: second, project: 'b' },
  { kind: 'agent', id: first, project: 'a' },
  { kind: 'chat', id: 'older' },
]

function fixture(t, reply) {
  const workspace = new AccountWorkspace()
  const requests = []
  t.mock.method(global, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.op === 'presence') return Response.json({})
    requests.push(body)
    return reply(body)
  })
  workspace.connect('owner', 'fixture')
  t.after(() => workspace.disconnect())
  return {
    requests,
    list: () => workspace.action('owner', { op: 'list' }, { keys: [] }),
    save: (order, owner = 'owner') => workspace.action(owner, { op: 'agentOrder', ...order }),
  }
}

test('a conditional account list projects hosted bot order before filtering without changing recents', async (t) => {
  const stored = { version: 4, ids: [first, removed, second], main: second }
  const { list, requests, save } = fixture(t, (body) => {
    if (body.op === 'agentOrder') return Response.json({ ...body, version: 5 })
    if (body.revision) return Response.json({ revision: 'r4', unchanged: true })
    return Response.json({ revision: 'r4', records, agentOrder: stored })
  })
  const data = await list()
  assert.deepEqual(data.agentOrder, { version: 4, ids: [first, second, fresh], main: second })
  assert.deepEqual(
    accountRows(data, 'agent').map((row) => row.id),
    [first, second, fresh]
  )
  assert.deepEqual(
    accountRows(data, 'agent', 'a').map((row) => row.id),
    [first, fresh]
  )
  assert.deepEqual(
    accountRows(data, 'chat').map((row) => row.id),
    [chat, 'older']
  )
  assert.deepEqual(data.records, records)
  assert.deepEqual(await list(), data)
  const change = { ...data.agentOrder, main: fresh }
  await assert.rejects(save(change, 'another'), /Sign in/)
  await assert.rejects(save({ ...change, ids: [first, fresh] }))
  await assert.rejects(save({ ...change, main: chat }))
  await assert.rejects(save({ ...change, main: 'studio/bot' }))
  await assert.rejects(save({ ...change, version: 3 }))
  assert.deepEqual(await save({ ...change, title: 'private' }), { ...change, version: 5 })
  assert.deepEqual(requests, [
    { op: 'list', includeAgentOrder: true, revision: '' },
    { op: 'list', includeAgentOrder: true, revision: 'r4' },
    { op: 'agentOrder', ...change },
  ])
})

test('unsupported or malformed preferences leave the original account list usable and read only', async (t) => {
  const next = { version: 1, ids: [fresh, second, first], main: first }
  const queue = [
    undefined,
    null,
    { ...next, version: 0 },
    { ...next, ids: [first, first] },
    { ...next, version: -1 },
    { ...next, main: removed },
    { ...next, ids: [first, 'studio/bot'] },
  ]
  const { list, save, requests } = fixture(t, () =>
    Response.json({ records, revision: 'valid', agentOrder: queue.shift() })
  )
  while (queue.length) {
    const data = await list()
    assert.equal(data.agentOrder, undefined)
    assert.deepEqual(
      accountRows(data, 'agent').map((row) => row.id),
      [fresh, second, first]
    )
    await assert.rejects(save(next))
  }
  assert.ok(requests.every((body) => body.op === 'list'))
  assert.equal(requests.filter((body) => body.includeAgentOrder).length, 1)
})

test('a late poll cannot restore the previous main bot after a verified save', async (t) => {
  const delayed = Promise.withResolvers()
  const before = { version: 1, ids: [first, second, fresh], main: second }
  const after = { ...before, version: 2, main: first }
  let order = before
  const { list, save, requests } = fixture(t, (body) => {
    if (body.op === 'agentOrder') {
      order = after
      return Response.json(order)
    }
    if (body.revision) return delayed.promise
    return Response.json({ revision: 'v' + order.version, records, agentOrder: order })
  })
  await list()
  const poll = list()
  const choice = { ...before, main: first }
  assert.deepEqual(await save(choice), after)
  delayed.resolve(Response.json({ unchanged: true, revision: 'v1' }))
  assert.deepEqual((await poll).agentOrder, after)
  await assert.rejects(save(choice), /another device/)
  assert.deepEqual((await list()).agentOrder, after)
  assert.equal(requests.at(-1).revision, '')
  assert.equal(requests.filter((body) => body.op === 'agentOrder').length, 1)
})

test('a conflict or disabled service never retries a choice or overrides another device', async (t) => {
  const initial = { version: 0, ids: [], main: null }
  const remote = { version: 1, ids: [first, fresh, second], main: fresh }
  let status = 409
  const { list, save, requests } = fixture(t, (body) => {
    if (body.op === 'agentOrder') return new Response(null, { status })
    const order = body.revision ? remote : initial
    return Response.json({ records, revision: 'v' + order.version, agentOrder: order })
  })
  const original = (await list()).agentOrder
  assert.deepEqual(original, { ...initial, ids: [fresh, second, first] })
  const change = { ...original, main: second }
  await assert.rejects(save(change), /another device/)
  assert.deepEqual((await list()).agentOrder, remote)
  await assert.rejects(save(change), /another device/)
  status = 503
  await assert.rejects(save({ ...remote, main: second }), /unavailable/)
  assert.deepEqual(
    requests.map((row) => row.op),
    ['list', 'agentOrder', 'list', 'agentOrder']
  )
})
