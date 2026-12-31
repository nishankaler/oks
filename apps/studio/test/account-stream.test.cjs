const { test } = require('node:test')
const assert = require('node:assert/strict')
const { consumeTurn } = require('../main/account-stream.cjs')
const { AccountWorkspace } = require('../main/account-workspace.cjs')
const { accountDrafts, branchRequest, sendTurn, visibleTurn } = require('../src/account-records.mjs')

const owner = 'fixture-owner'
const body = { op: 'send', id: 'room', version: 4, text: 'hi' }
const user = { id: 'turn', type: 'user', text: 'hi' }
const start = {
  event: 'accepted',
  record: {
    id: 'room',
    kind: 'agent',
    version: 5,
    busy: true,
    running: user.id,
    instructions: 'ignored',
    items: [user],
  },
}
const part = { event: 'delta', id: 'assistant', text: 'Bubbles 🪼' }
const next = { ...part, text: '\nnext\u2028line' }
const items = [user, { id: part.id, type: 'assistant', text: part.text + next.text }]
const finished = { id: 'room', kind: 'agent', version: 6, busy: false, running: null, items }
const done = { event: 'done', record: finished }
const type = { 'content-type': 'application/x-ndjson; charset=utf-8' }
const sequence = (...events) => events.map((event) => JSON.stringify(event)).join('\n') + '\n'

test('partial characters, delayed chunks and a final record round trip without private metadata', async () => {
  const wire = Buffer.from(sequence(start, part, next, done))
  const frames = []
  async function* chunks() {
    for (const byte of wire) yield Buffer.of(byte)
  }
  let clock = 0
  const row = await consumeTurn(
    chunks(),
    body,
    (update) => frames.push(update),
    () => (clock += 50)
  )
  assert.deepEqual(row, finished)
  assert.deepEqual(
    frames.map((frame) => frame.text),
    ['', part.text, items.at(-1).text]
  )
  assert.ok(frames.every((frame) => frame.running === user.id && !frame.instructions && !frame.items))
  const burst = []
  const same = await consumeTurn(
    [wire],
    body,
    (update) => burst.push(update),
    () => 0
  )
  assert.deepEqual(
    burst.map((frame) => frame.text),
    ['', part.text]
  )
  assert.deepEqual(same, finished)
})

test('missing, mixed, oversized and partial answers never count as a completed turn', async () => {
  for (const events of [
    [],
    [part],
    [done],
    [start],
    [start, part, next],
    [start, start],
    [start, part, done],
    [start, part, { ...next, id: 'crossed' }],
    [start, { ...part, text: 'x'.repeat(128001) }],
    [{ ...start, record: { ...start.record, id: 'other' } }],
    [{ ...start, record: { ...start.record, version: 7 } }],
    [start, part, next, { ...done, record: { ...finished, version: 5 } }],
    [start, part, next, { ...done, record: { ...finished, items: [items[1]] } }],
    [start, part, next, { ...done, record: { ...finished, busy: true } }],
    [
      start,
      part,
      next,
      { ...done, record: { ...finished, items: [user, { ...items[1], status: 'partial' }] } },
    ],
    [start, part, next, { ...done, record: { ...finished, id: 'other' } }],
    [null],
    [{ event: 'future' }],
  ]) {
    await assert.rejects(
      consumeTurn([Buffer.from(sequence(...events))], body, () => {}),
      /interrupted/
    )
  }
  await assert.rejects(
    consumeTurn([Buffer.from('{"bad":\n')], body, () => {}),
    /interrupted/
  )
  await assert.rejects(consumeTurn([Buffer.of(0xff)], body, () => {}))
})

test('legacy JSON, explicit interruption and account changes never replay a paid request', async (t) => {
  let mode = 'legacy'
  let sends = 0
  let expired = 0
  const workspace = new AccountWorkspace(undefined, () => expired++)
  t.after(() => workspace.disconnect())
  t.mock.method(global, 'fetch', async (_, options) => {
    const command = JSON.parse(options.body)
    if (command.op === 'presence') return Response.json({})
    assert.equal(options.headers.Accept, 'application/x-ndjson')
    assert.deepEqual(command, body)
    sends++
    if (mode === 'legacy') return Response.json(finished)
    if (mode === 'expired') {
      return new Response(
        sequence(start, { event: 'error', status: 401, error: { message: 'Sign in again.' } }),
        { headers: type }
      )
    }
    return new Response(sequence(start, part, next, done), { headers: type })
  })
  workspace.connect(owner, 'fixture-grant')
  const frames = []
  assert.deepEqual(await workspace.action(owner, body, {}, (p) => frames.push(p)), finished)
  assert.deepEqual(frames, [])
  mode = 'expired'
  await assert.rejects(
    workspace.action(owner, body, {}, (p) => frames.push(p)),
    /Sign in again/
  )
  assert.equal(expired, 1)
  mode = 'switch'
  await assert.rejects(
    workspace.action(owner, body, {}, (p) => {
      frames.push(p)
      workspace.disconnect()
      workspace.connect(owner, 'other-fixture')
    }),
    /changed/
  )
  assert.equal(sends, 3)
  assert.deepEqual(
    frames.map((frame) => frame.text),
    ['', '']
  )
})

test('reopening pending drafts, stop and late progress keep listeners and transcripts isolated', async () => {
  let receive,
    called,
    closed = 0
  const pending = Promise.withResolvers()
  const studio = {
    accountProgress(fn) {
      receive = fn
      return () => {
        closed++
      }
    },
    call(key, account, command, request) {
      assert.equal(key, 'accountChat')
      assert.equal(account, owner)
      assert.equal(command, body)
      called = {
        owner,
        request,
        preview: { id: body.id, version: 5, running: user.id, answer: part.id, text: part.text },
      }
      return pending.promise
    },
  }
  const drafts = accountDrafts()
  drafts.edit(body.id, { text: body.text })
  const waiting = drafts.send(body.id, (preview) => sendTurn(studio, owner, body, preview), body.id)
  receive({ ...called, owner: 'another' })
  receive({ ...called, request: 'another' })
  receive({ ...called, preview: { ...called.preview, id: 'another' } })
  assert.equal(drafts.read(body.id).turn, undefined)
  receive(called)
  const draft = drafts.read(body.id)
  const visible = visibleTurn(null, draft)
  assert.deepEqual(visible.items, [user, { type: 'assistant', id: part.id, text: part.text }])
  assert.deepEqual(visibleTurn(start.record, draft).items, visible.items)
  assert.equal(visibleTurn(finished, draft), finished)
  const other = { ...start.record, id: 'other' }
  assert.equal(visibleTurn(other, draft), other)
  pending.reject(Error('Stopped'))
  await assert.rejects(waiting, /Stopped/)
  assert.equal(closed, 1)
  receive(called)
  assert.equal(drafts.read(body.id).turn, undefined)
  assert.equal(drafts.read(body.id).text, body.text)
})

test('branch instructions use only identifiers and selected revision and cannot include an incomplete reply', async (t) => {
  const source = { ...finished, instructions: 'private' }
  const fork = branchRequest(source, part.id)
  assert.deepEqual(fork, { op: 'branch', id: fork.id, from: finished.id, version: 6, through: part.id })
  assert.notEqual(fork.id, source.id)
  assert.notEqual(fork.id, branchRequest(source, part.id).id)
  assert.equal(branchRequest(source, user.id), undefined)
  assert.equal(branchRequest(source, 'missing'), undefined)
  assert.equal(branchRequest({ ...source, busy: true }, part.id), undefined)
  assert.equal(
    branchRequest({ ...source, items: [...source.items, { status: 'failed' }] }, part.id),
    undefined
  )
  const space = new AccountWorkspace()
  t.after(() => space.disconnect())
  const calls = []
  t.mock.method(global, 'fetch', async (_, options) => {
    const command = JSON.parse(options.body)
    calls.push(command.op)
    if (command.op === 'presence') return Response.json({})
    assert.deepEqual(command, fork)
    return Response.json({ id: fork.id, kind: 'chat' })
  })
  space.connect(owner, 'fixture')
  await assert.rejects(space.action('different', fork, {}))
  const result = await space.action(owner, fork, {})
  assert.equal(result.id, fork.id)
  assert.deepEqual(calls, ['presence', 'branch'])
})

test('when a reopened stream has a newer checkpoint, only the matching preview can extend it', () => {
  const draft = {
    pending: true,
    running: body.id,
    text: body.text,
    turn: { id: body.id, version: 5, running: user.id, answer: part.id, text: part.text + next.text },
  }
  const checkpoint = {
    ...start.record,
    version: 6,
    items: [user, { type: 'assistant', id: part.id, text: part.text, status: 'partial' }],
  }
  const updated = visibleTurn(checkpoint, draft)
  assert.equal(updated.items.at(-1).text, part.text + next.text)
  assert.equal(updated.items.length, 2)
  assert.equal(checkpoint.items.at(-1).text, part.text)
  for (const row of [
    { ...checkpoint, running: 'later' },
    { ...checkpoint, items: [user, { ...checkpoint.items[1], id: 'other' }] },
    { ...checkpoint, items: [user, { ...checkpoint.items[1], text: 'Different' }] },
    { ...checkpoint, items: [user, { ...checkpoint.items[1], text: draft.turn.text + ' ahead' }] },
    finished,
  ])
    assert.equal(visibleTurn(row, draft), row)
})
