const { test } = require('node:test')
const assert = require('node:assert/strict')
const { AccountWorkspace } = require('../main/account-workspace.cjs')
const { accountDrafts, branchRequest } = require('../src/account-records.mjs')

const user = { id: 'user', type: 'user', text: 'Start' }
const photo = { id: 'photo', type: 'tool', title: 'Photos attached', status: 'completed' }
const partial = { id: 'reply', type: 'assistant', text: 'Unfinished', status: 'partial' }
const stopped = { id: 'chat', version: 4, busy: false, running: null, items: [user, partial] }

// Simulate a provider that stays silent after a checkpoint. Nothing can end
// the response except cancelling the specific fetch, or closing its session.
function fixture(t) {
  const app = new AccountWorkspace()
  const calls = []
  const streams = []
  let result
  t.mock.method(global, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    calls.push(body.op)
    if (body.op === 'presence') return Response.json({})
    if (body.op !== 'send') return Response.json(await result)
    const { items, delta } = streams.at(-1)
    const record = { id: body.id, version: body.version + 1, busy: true, running: items[0].id, items }
    const events = [{ event: 'accepted', record }]
    if (delta) events.push({ event: 'delta', id: partial.id, text: partial.text })
    const signal = options.signal
    streams.at(-1).signal = signal
    const feed = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(events.map((item) => JSON.stringify(item) + '\n').join('')))
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
      },
    })
    return new Response(feed, { headers: { 'content-type': 'application/x-ndjson' } })
  })
  app.connect('owner', 'first')
  t.after(() => app.disconnect())
  return {
    app,
    calls,
    async begin(items = [user], delta = true, version = 1) {
      const stream = { items, delta }
      streams.push(stream)
      const ready = Promise.withResolvers()
      const send = { op: 'send', id: stopped.id, version, text: items[0].text }
      stream.done = app.action('owner', send, {}, (preview) => {
        if (!delta || preview.answer) ready.resolve()
      })
      stream.done.catch(ready.reject)
      await ready.promise
      return stream
    },
    observe(row, op = 'read', running = user.id, owner = 'owner') {
      result = row
      return app.action(owner, { op, id: stopped.id, ...(op === 'stop' && { running }) })
    },
  }
}

test('a newer idle checkpoint cancels only its matching accepted stream without a second Stop', async (t) => {
  const fx = fixture(t)
  const local = await fx.begin()
  const newer = await fx.begin([{ ...user, id: 'later' }], false, 4)
  await assert.rejects(fx.observe(stopped, 'read', user.id, 'other'), /Sign in/)
  for (const row of [
    { ...stopped, version: 2 },
    { ...stopped, version: 1 },
    { ...stopped, busy: true },
    { ...stopped, running: user.id },
    { ...stopped, running: undefined },
    { ...stopped, items: [user, { ...partial, usage: { calls: 1 } }] },
    { ...stopped, items: [user, { ...partial, status: undefined }] },
    { ...stopped, items: [user, { ...partial, id: 'different' }] },
    { ...stopped, items: [user, partial, { ...user, id: 'later' }] },
    { ...stopped, items: [user, { type: 'tool', status: 'failed' }] },
  ])
    await fx.observe(row)
  await assert.rejects(fx.observe({ ...stopped, id: 'other' }), /verify/)
  assert.equal(local.signal.aborted, false)
  await fx.observe(stopped)
  assert.equal(local.signal.aborted, true)
  assert.equal(newer.signal.aborted, false)
  assert.deepEqual(await local.done, stopped)
  await fx.observe(stopped)
  assert.equal(newer.signal.aborted, false)
  assert.equal(fx.calls.includes('stop'), false)
  assert.equal(fx.calls.filter((op) => op === 'send').length, 2)
  fx.app.disconnect()
  await assert.rejects(newer.done, /changed/)
})

test('an earlier session’s read and a different Stop cannot release a replacement stream', async (t) => {
  const fx = fixture(t)
  const hold = Promise.withResolvers()
  const stale = fx.observe(hold.promise)
  fx.app.connect('owner', 'renewed')
  const stream = await fx.begin()
  hold.resolve(stopped)
  await assert.rejects(stale, /changed/)
  assert.equal(stream.signal.aborted, false)
  await fx.observe(stopped, 'stop', 'another')
  assert.equal(stream.signal.aborted, false)
  await fx.observe(stopped, 'stop')
  assert.deepEqual(await stream.done, stopped)
  assert.equal(stream.signal.aborted, true)
})

test('local Stop releases a prompt or photo-only turn after the matching committed response', async (t) => {
  const fx = fixture(t)
  for (const items of [[user], [user, photo]]) {
    const stream = await fx.begin(items, false)
    const row = { ...stopped, items }
    await fx.observe({ ...row, items: [user, { ...photo, id: 'other' }] })
    assert.equal(stream.signal.aborted, false)
    await fx.observe(row, 'stop')
    assert.equal(stream.signal.aborted, true)
    assert.deepEqual(await stream.done, row)
  }
  assert.equal(fx.calls.filter((op) => op === 'stop').length, 2)
})

test('a partial reply cannot be branched and a delayed preview cannot replace a later draft on the same chat', async () => {
  assert.equal(branchRequest({ ...stopped, kind: 'chat' }, partial.id), undefined)
  const drafts = accountDrafts()
  const id = stopped.id
  let late
  drafts.edit(id, { text: 'First' })
  await drafts.send(
    id,
    (preview) => {
      late = preview
      return stopped
    },
    id
  )
  drafts.edit(id, { text: 'Next' })
  const next = Promise.withResolvers()
  const sending = drafts.send(id, () => next.promise, id)
  late({ id, running: user.id })
  assert.equal(drafts.read(id).text, 'Next')
  assert.equal(drafts.read(id).turn, undefined)
  next.resolve('complete')
  await sending
})
