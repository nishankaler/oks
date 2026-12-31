const { test } = require('node:test')
const assert = require('node:assert/strict')
const { watchRecords } = require('../src/account-poll.mjs')

const flush = () => new Promise(setImmediate)

function fixture(t, options) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = new EventTarget()
  view.document = new EventTarget()
  view.document.hasFocus = () => true
  const actions = []
  const updates = []
  const offline = []
  const stop = watchRecords(view, {
    ...options,
    load(body) {
      actions.push(body)
      return options.load(body)
    },
    publish(data, current) {
      updates.push({ data, current })
    },
    setOffline(value) {
      offline.push(value)
    },
  })
  t.after(stop)
  return { actions, updates, offline, view, stop }
}

test('a live answer still refreshes other devices’ chats and styles without rereading each partial', async (t) => {
  const initial = { id: 'agent', version: 1, items: [] }
  let row = { id: 'agent', version: 2, busy: true }
  const { actions, updates } = fixture(t, {
    selected: row.id,
    known: initial,
    live: true,
    pending: true,
    load: ({ op }) =>
      op === 'list'
        ? { records: [row, { id: 'new' }], styles: [{ target: 'agent', version: row.version }] }
        : { ...row, items: [{ text: 'Done' }] },
  })
  await flush()
  assert.equal(updates.at(-1).current, initial)
  row = { ...row, version: 3 }
  t.mock.timers.tick(8000)
  await flush()
  assert.equal(updates.at(-1).data.styles[0].version, 3)
  assert.equal(updates.at(-1).data.records[1].id, 'new')
  assert.deepEqual(actions, [{ op: 'list' }, { op: 'list' }])
  row = { ...row, version: 4, busy: false }
  t.mock.timers.tick(8000)
  await flush()
  assert.deepEqual(actions.slice(-2), [{ op: 'list' }, { op: 'read', id: 'agent' }])
  assert.equal(updates.at(-1).current.items[0].text, 'Done')
})

test('reconnection immediately loads the latest selected record, ignoring an obsolete read and detached listeners', async (t) => {
  const stale = Promise.withResolvers()
  let version = 1
  const { actions, updates, offline, view, stop } = fixture(t, {
    selected: 'a',
    load: ({ op }) => {
      const row = { id: 'a', version }
      if (op === 'list') return { records: [row] }
      return version === 1 ? stale.promise : { ...row, items: [] }
    },
  })
  await flush()
  view.dispatchEvent(new Event('offline'))
  assert.equal(offline.at(-1), true)
  version = 2
  view.dispatchEvent(new Event('online'))
  await flush()
  stale.resolve({ id: 'a', version: 1, items: [] })
  await flush()
  assert.equal(offline.at(-1), false)
  assert.deepEqual(
    updates.map(({ current }) => current.version),
    [2]
  )
  stop()
  view.dispatchEvent(new Event('online'))
  view.dispatchEvent(new Event('focus'))
  view.document.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(60000)
  await flush()
  assert.equal(actions.length, 4)
})

test('failed detail preserves the last complete transcript and backs off read-only retries until focus returns', async (t) => {
  let version = 1
  const { actions, updates, offline, view } = fixture(t, {
    selected: 'a',
    load: ({ op }) => {
      const row = { id: 'a', version, busy: true }
      if (op === 'list') return { records: [row] }
      if (version === 2) throw Error('offline')
      return { ...row, items: [] }
    },
  })
  await flush()
  version = 2
  t.mock.timers.tick(1200)
  await flush()
  assert.equal(offline.at(-1), true)
  assert.equal(updates.at(-1).current.version, 1)
  t.mock.timers.tick(1999)
  await flush()
  assert.equal(actions.length, 4)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(actions.length, 6)
  t.mock.timers.tick(3999)
  await flush()
  assert.equal(actions.length, 6)
  view.dispatchEvent(new Event('blur'))
  t.mock.timers.tick(30000)
  await flush()
  assert.equal(actions.length, 6)
  version = 3
  view.dispatchEvent(new Event('focus'))
  await flush()
  assert.equal(offline.at(-1), false)
  assert.equal(updates.at(-1).current.version, 3)
  assert.deepEqual([...new Set(actions.map(({ op }) => op))], ['list', 'read'])
})

test('a reopened panel reads the existing stream once and removes a deleted thread on the next list', async (t) => {
  const row = { id: 'a', version: 5, busy: true }
  let records = [row]
  const { actions, updates, view } = fixture(t, {
    selected: 'a',
    live: true,
    pending: true,
    load: ({ op }) => (op === 'list' ? { records } : { ...row, items: [] }),
  })
  await flush()
  assert.equal(updates.at(-1).current.version, 5)
  view.document.hidden = true
  view.document.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(12000)
  await flush()
  assert.equal(actions.length, 2)
  records = []
  view.document.hidden = false
  view.document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(updates.at(-1).current, null)
  assert.deepEqual(
    actions.map(({ op }) => op),
    ['list', 'read', 'list']
  )
})

test('selected detail failures still publish fresh sibling summaries without replacing the previous messages', async (t) => {
  const known = { id: 'a', version: 2, items: [{ text: 'Prior' }] }
  let online = false
  const { updates, offline, actions } = fixture(t, {
    selected: 'a',
    known,
    load: ({ op }) => {
      const row = { id: 'a', version: 3 }
      if (op === 'list') return { records: [row, { id: 'b', title: 'Renamed on iPhone' }] }
      if (!online) throw Error('Try again')
      return { ...row, items: [{ text: 'Latest' }] }
    },
  })
  await flush()
  assert.equal(offline.at(-1), true)
  assert.equal(updates.at(-1)?.data.records[1].title, 'Renamed on iPhone')
  assert.equal(updates.at(-1)?.current, known)
  online = true
  t.mock.timers.tick(2000)
  await flush()
  assert.equal(offline.at(-1), false)
  assert.equal(updates.at(-1).current.items[0].text, 'Latest')
  assert.deepEqual(
    actions.map((item) => item.op),
    ['list', 'read', 'list', 'read']
  )
})

test('an older poll cannot replace a newer already accepted edit or last reply', async (t) => {
  const known = { id: 'a', version: 4, items: [{ text: 'Newest' }] }
  const row = { id: 'a', version: 3 }
  const { updates } = fixture(t, {
    selected: 'a',
    known,
    load: ({ op }) => (op === 'list' ? { records: [row] } : { ...row, items: [{ text: 'Earlier' }] }),
  })
  await flush()
  assert.ok(updates.every(({ current }) => current === known))
})

test('a different device starting a new turn is read even while the local stream is still pending', async (t) => {
  const known = { id: 'chat', busy: true, version: 2, running: 'local', items: [] }
  const row = { id: 'chat', busy: true, version: 4, running: 'remote' }
  const { updates } = fixture(t, {
    selected: 'chat',
    known,
    live: 'local',
    pending: true,
    load: ({ op }) => (op === 'list' ? { records: [row] } : { ...row, items: [{ text: 'Remote' }] }),
  })
  await flush()
  assert.equal(updates.at(-1).current.items[0].text, 'Remote')
})
