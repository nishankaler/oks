const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  accountDrafts,
  appearance,
  customInk,
  draftKey,
  inks,
  outlines,
  outlineTint,
} = require('../src/account-records.mjs')

test('each account retains independent drafts for threads and new project items in memory', () => {
  const first = accountDrafts()
  const second = accountDrafts()
  const thread = draftKey('id', 'chat', 'project')
  first.edit(thread, { text: 'Private' })
  assert.equal(first.read(draftKey('id', 'chat', '')).text, 'Private')
  assert.equal(first.read('other').text, '')
  assert.equal(second.read(thread).text, '')
  const agent = draftKey('', 'agent', 'project')
  first.edit(agent, { title: 'Explorer' })
  first.edit(agent, { text: 'Write notes' })
  assert.equal(first.read(agent).title, 'Explorer')
  assert.equal(first.read(draftKey('', 'chat', 'project')).text, '')
  assert.equal(first.read(draftKey('', 'agent', '')).text, '')
})

test('an outstanding reply stays pending across reopening, failure keeps text, success clears it', async () => {
  const drafts = accountDrafts()
  drafts.edit('one', { text: 'Unsent' })
  const result = Promise.withResolvers()
  const sending = drafts.send('one', () => result.promise)
  assert.equal(drafts.read('one').pending, true)
  await assert.rejects(
    drafts.send('one', () => assert.fail('repeat send')),
    /pending/
  )
  result.reject(Error('offline'))
  await assert.rejects(sending, /offline/)
  assert.equal(drafts.read('one').pending, false)
  assert.equal(drafts.read('one').text, 'Unsent')
  assert.equal(await drafts.send('one', () => 'reply'), 'reply')
  assert.equal(drafts.read('one').text, '')
})

test('an agent inherits the account appearance unless a valid override exists', () => {
  const styles = [
    { target: 'default', value: 'jellyfish/violet' },
    { target: 'one', value: 'heart/teal' },
    { target: 'two', value: '' },
  ]
  assert.equal(appearance(styles, 'one'), 'heart/teal')
  assert.equal(appearance(styles, 'two'), 'jellyfish/violet')
  assert.equal(appearance(styles, 'three'), 'jellyfish/violet')
  assert.equal(appearance([{ target: 'default', value: 'x/blue' }]), 'ring/graphite')
  assert.equal(appearance(), 'ring/graphite')
})

test('a new draft keeps its allocation after list reorder, reopen and failure, never silently switching', async () => {
  const { draftModel } = require('../src/account-records.mjs')
  const first = { source: 'first', model: 'same' }
  const other = { source: 'other', model: 'same' }
  const drafts = accountDrafts()
  const slot = draftKey('', 'agent', '')
  const selected = draftModel([first, other], drafts.read(slot))
  assert.equal(selected, first)
  drafts.edit(slot, { title: 'My agent' }, { choice: selected })
  drafts.edit(slot, { text: 'Write' }, { choice: other })
  await assert.rejects(
    drafts.send(slot, () => Promise.reject(Error('offline'))),
    /offline/
  )
  const reopened = drafts.read(draftKey('', 'agent', ''))
  assert.equal(draftModel([other, first], reopened), first)
  assert.equal(draftModel([other], reopened), undefined)
  drafts.edit(slot, { model: 'other/same' })
  assert.equal(draftModel([first, other], drafts.read(slot)), other)
  assert.equal(draftModel([first, other], reopened, other), other)
})

test('draft review uses the last acknowledged thread version, including after interruption', async () => {
  const { needsReview } = require('../src/account-records.mjs')
  const drafts = accountDrafts()
  drafts.edit('a', { text: 'Continue' }, { version: 1 })
  assert.equal(needsReview(drafts.read('a'), { version: 1 }), false)
  await assert.rejects(
    drafts.send('a', () => Promise.reject(Error('interrupted'))),
    /interrupted/
  )
  const current = { version: 2 }
  drafts.edit('a', { text: 'Continue please' }, current)
  assert.equal(needsReview(drafts.read('a'), current), true)
  drafts.edit('a', { version: current.version })
  assert.equal(needsReview(drafts.read('a'), current), false)
  drafts.edit('a', { text: '' }, current)
  assert.equal(needsReview(drafts.read('a'), { version: 3 }), false)
})

test('an interrupted new chat retains its ID for reconciliation until explicitly separated or cleared', async () => {
  const drafts = accountDrafts()
  const id = draftKey('', 'chat', '')
  drafts.edit(id, { text: 'Original' })
  const interrupt = () => {
    throw Error('Response interrupted')
  }
  await assert.rejects(drafts.send(id, interrupt, 'created'), /interrupted/)
  assert.equal(drafts.read(id).attempt, 'created')
  drafts.edit(id, { text: 'Original with edits' })
  assert.equal(drafts.read(id).attempt, 'created')
  drafts.edit(id, { attempt: undefined })
  assert.equal(drafts.read(id).text, 'Original with edits')
  assert.equal(drafts.read(id).attempt, undefined)
  await assert.rejects(drafts.send(id, interrupt, 'fresh'), /interrupted/)
  drafts.edit(id, { text: '' })
  assert.equal(drafts.read(id).attempt, undefined)
  await assert.rejects(drafts.send('thread', interrupt, 'thread'), /interrupted/)
  assert.equal(drafts.read('thread').attempt, undefined)
})

test('only a verified project list exposes orphaned drafts without merging them or their retry IDs', async () => {
  const drafts = accountDrafts()
  const id = draftKey('', 'chat', 'gone')
  const unfiled = draftKey('', 'chat', '')
  drafts.edit(id, { text: 'Saved draft', model: 'original/source' })
  drafts.edit(unfiled, { text: 'Unrelated' })
  drafts.edit(draftKey('', 'agent', 'gone'), { title: 'Writer' })
  drafts.edit(draftKey('', 'chat', 'exists'), { text: 'Still filed' })
  drafts.edit(draftKey('', 'chat', 'empty'), { model: 'test' })
  drafts.edit('thread', { text: 'Existing thread' })
  const data = { records: [{ id: 'exists', kind: 'project' }] }
  assert.deepEqual(drafts.removedProjects(data), [])
  const active = { ...data, loaded: true }
  const request = Promise.withResolvers()
  const sent = drafts.send(id, () => request.promise, 'new')
  assert.deepEqual(drafts.removedProjects(active), [
    { slot: id, kind: 'chat', project: 'gone', pending: true },
    { slot: 'agent/gone', kind: 'agent', project: 'gone', pending: false },
  ])
  request.reject(Error('interrupted'))
  await assert.rejects(sent, /interrupted/)
  assert.equal(drafts.removedProjects(active)[0].pending, false)
  assert.equal(drafts.read(id).attempt, 'new')
  assert.equal(drafts.read(id).model, 'original/source')
  assert.deepEqual(accountDrafts().removedProjects(active), [])
  await drafts.send(id, () => 'saved', 'new')
  assert.equal(drafts.read(unfiled).text, 'Unrelated')
  assert.equal(drafts.read('agent/gone').title, 'Writer')
  assert.equal(drafts.removedProjects(active).length, 1)
  drafts.edit('agent/gone', { title: '' })
  assert.deepEqual(drafts.removedProjects(active), [])
})

test('all 24 silhouettes and 18 color names preserve saved, inherited and explicit choices', () => {
  assert.equal(new Set(outlines).size, 24)
  assert.equal(new Set(inks).size, 18)
  for (const shape of outlines)
    for (const ink of inks) {
      const value = shape + '/' + ink
      assert.equal(appearance([{ target: 'default', value }], 'one'), value)
      assert.equal(
        appearance(
          [
            { target: 'default', value: 'ring/blue' },
            { target: 'one', value },
          ],
          'one'
        ),
        value
      )
    }
  assert.equal(appearance([{ target: 'default', value: {} }]), 'ring/graphite')
  assert.equal(appearance([{ target: 'default', value: 'classic/iris/' }]), 'ring/graphite')
  assert.equal(appearance([{ target: 'default', value: 'unknown/aurora' }]), 'ring/graphite')
})

test('custom sRGB saves the chosen color and adapts just the outline to the background', () => {
  const value = (ink) => appearance([{ target: 'default', value: 'jellyfish/' + ink }])
  for (const ink of ['#000000', '#ffffff', '#fca5da', '#0000ff']) {
    assert.equal(customInk(ink), true)
    assert.equal(value(ink), 'jellyfish/' + ink)
  }
  for (const ink of [
    '#fff',
    '#ab12cz',
    '#FFFFFF',
    '#abcdef00',
    '#000000/',
    '#aaa111\n',
    'url(#b)',
    null,
    [],
  ]) {
    assert.equal(customInk(ink), false)
    assert.equal(outlineTint(ink, false), undefined)
    assert.equal(value(ink), 'ring/graphite')
  }
  assert.equal(outlineTint('#fca5da', false), '#986283')
  assert.equal(outlineTint('#0000ff', true), '#8d8dff')
  assert.equal(outlineTint('#ffffff', true), '#ffffff')
  assert.equal(outlineTint('#000000', false), '#000000')
  assert.equal(outlineTint('#ffffff', false), '#737373')
  assert.equal(outlineTint('#000000', true), '#999999')
})

test('interrupted title-only agent and project creation keep their identity without polling a chat', async () => {
  const drafts = accountDrafts()
  for (const kind of ['agent', 'project']) {
    const slot = draftKey('', kind, 'team')
    drafts.edit(slot, { title: 'Notes' })
    const request = Promise.withResolvers()
    const send = drafts.send(slot, () => request.promise, 'created-' + kind)
    assert.equal(drafts.read(slot).pending, true)
    assert.equal(drafts.read(slot).running, undefined)
    request.reject(Error('offline'))
    await assert.rejects(send, /offline/)
    drafts.edit(slot, { title: 'Notes edited' })
    assert.equal(drafts.read(slot).attempt, 'created-' + kind)
    drafts.edit(slot, { title: '' })
    assert.equal(drafts.read(slot).attempt, undefined)
  }
})

test('only the same account can recover an unsent draft from a removed thread without overwriting its new chat', async () => {
  const drafts = accountDrafts()
  const unfiled = draftKey('', 'chat', '')
  drafts.edit(unfiled, { text: 'Separate thought' })
  drafts.edit('gone', { text: 'Continue' }, { choice: { source: 'paid', model: 'first' }, version: 7 })
  drafts.edit('existing', { text: 'Still here' })
  drafts.edit('blank', { text: ' ' })
  drafts.edit('agent/project', { title: 'New agent' })
  const data = { loaded: true, records: [{ id: 'existing' }] }
  assert.deepEqual(drafts.removedThreads({ ...data, loaded: false }), [])
  assert.deepEqual(drafts.removedThreads(data), ['gone'])
  assert.deepEqual(accountDrafts().removedThreads(data), [])
  assert.deepEqual(drafts.removedThreads({ loaded: true, records: [...data.records, { id: 'gone' }] }), [])
  const wait = Promise.withResolvers()
  const submit = drafts.send('gone', () => wait.promise, 'new-id')
  assert.deepEqual(drafts.removedThreads(data), [])
  wait.reject(Error('offline'))
  await assert.rejects(submit, /offline/)
  assert.deepEqual(drafts.removedThreads(data), ['gone'])
  assert.equal(drafts.read('gone').model, 'paid/first')
  assert.equal(drafts.read('gone').attempt, 'new-id')
  await drafts.send('gone', () => 'sent', 'new-id')
  assert.deepEqual(drafts.removedThreads(data), [])
  assert.equal(drafts.read(unfiled).text, 'Separate thought')
})

test('unverifiable create responses leave the original draft and attempt ready for review', async () => {
  const { sendTurn } = require('../src/account-records.mjs')
  for (const [op, response] of [
    ['project', null],
    ['agent', { id: 'other' }],
    ['agent', { id: 'requested', kind: 'chat', version: 1, items: [], busy: false }],
    ['project', { id: 'requested' }],
    ['send', { id: 'requested' }],
  ]) {
    const drafts = accountDrafts()
    const slot = draftKey('', op === 'send' ? 'chat' : op, '')
    const body = { op, id: 'requested', version: 0 }
    drafts.edit(slot, { title: 'Keep', text: 'Retain' })
    const studio = { call: async () => response }
    await assert.rejects(
      drafts.send(slot, () => sendTurn(studio, 'owner', body), body.id),
      /verify/
    )
    assert.equal(drafts.read(slot).attempt, body.id)
    assert.equal(drafts.read(slot).text, 'Retain')
  }
})

test('agent and project receipts confirm the exact request without sharing other agent data', async () => {
  const { sendTurn } = require('../src/account-records.mjs')
  for (const op of ['project', 'agent']) {
    const settings = op === 'agent' ? { model: 'model', source: 'allocation', instructions: 'Plan' } : {}
    const body = { id: 'requested', version: 0, title: ' New ', op, ...settings }
    const row = { id: body.id, kind: op, version: 1, busy: false, title: 'New', items: [], ...settings }
    const accept = (response) => sendTurn({ call: async () => response }, 'owner', body)
    assert.deepEqual(await accept(row), row)
    for (const wrong of [{ version: 2 }, { title: 'Other' }, { items: null }, { busy: true }])
      await assert.rejects(accept({ ...row, ...wrong }), /verify/)
    if (op === 'agent') {
      for (const wrong of [
        { instructions: 'Changed' },
        { model: 'other' },
        { source: 'other' },
        { project: 'other' },
      ])
        await assert.rejects(accept({ ...row, ...wrong }), /verify/)
    }
  }
})

test('each entrance uses every logo dot once, reserving the opposite inner pair for the eyes', async () => {
  const { formations } = await import('../src/account-dots.mjs')
  const expected = []
  const round = (n) => Math.round(n * 1000) / 1000
  for (const [count, distance, radius] of [
    [16, 68, 10.7],
    [24, 86.5, 5.9],
    [32, 104, 3.5],
  ]) {
    for (let i = 0; i < count; i++) {
      if (count === 16 && (i === 4 || i === 12)) continue
      const angle = (2 * Math.PI * i) / count
      expected.push([round(distance * Math.sin(angle)), round(-distance * Math.cos(angle)), radius].join())
    }
  }
  for (const [shape, { origins }] of formations) {
    assert.equal(origins, formations.get('ring').origins)
    assert.deepEqual(
      origins.map((dot) => dot.join()),
      expected,
      shape
    )
  }
})

test('all account shapes use the same three dot weights and two 15.7-radius eyes', async () => {
  const { formations, eyeRadius } = await import('../src/account-dots.mjs')
  assert.deepEqual([...formations.keys()], outlines)
  assert.equal(eyeRadius, 15.7)
  for (const [shape, { spacing, eyes, dots, alpha }] of formations) {
    assert.equal(dots.length, 70)
    assert.equal(alpha.length, dots.length)
    assert.equal(alpha, formations.get('ring').alpha)
    assert.ok(spacing > eyeRadius && Math.max(spacing, Math.abs(eyes)) + eyeRadius < 115, shape)
    for (const [i, [x, y, r]] of dots.entries()) {
      assert.equal(r, i < 14 ? 7.276 : i < 38 ? 5.074 : 3.01, shape)
      assert.equal(alpha[i], i < 14 ? 0.94 : i < 38 ? 0.7 : 0.45, shape)
      assert.ok(Math.max(Math.abs(x), Math.abs(y)) + r < 115, shape)
      assert.ok(Math.hypot(Math.abs(x) - spacing, y - eyes) > eyeRadius + r, shape)
    }
  }
})
