const { test } = require('node:test')
const assert = require('node:assert/strict')
const { watchRecords } = require('../src/account-poll.mjs')

const flush = () => new Promise(setImmediate)

function fixture(t, options) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = new EventTarget()
  view.document = new EventTarget()
  let focused = options.focused ?? true
  let locked = false
  view.document.hasFocus = () => focused
  view.document.documentElement = { hasAttribute: (name) => name === 'data-screen-locked' && locked }
  view.addEventListener('focus', () => (focused = true))
  view.addEventListener('blur', () => (focused = false))
  const lock = (value) => {
    locked = value
    view.document.dispatchEvent(new Event('studio:lockchange'))
  }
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
  return { actions, updates, offline, view, stop, lock }
}

test('visible unfocused windows refresh titles every eight seconds and defer the selected read to focus', async (t) => {
  const known = { id: 'a', version: 2, items: [{ text: 'Prior' }] }
  const row = { id: 'a', version: 3, title: 'Renamed on iPhone' }
  const { view, actions, updates } = fixture(t, {
    focused: false,
    selected: 'a',
    known,
    pending: true,
    load: ({ op }) =>
      op === 'list'
        ? { records: [row, { id: 'b', busy: true, title: 'Sibling' }] }
        : { ...row, items: [{ text: 'Latest' }] },
  })
  await flush()
  assert.deepEqual(actions, [{ op: 'list' }])
  assert.equal(updates[0].current, known)
  const [selected, sibling] = updates[0].data.records
  assert.equal(selected.title, row.title)
  assert.equal(sibling.title, 'Sibling')
  // useRecords only displays a transcript at least as recent as its summary.
  assert.equal(selected.version, known.version)
  assert.equal(row.version, 3)
  t.mock.timers.tick(7999)
  await flush()
  assert.equal(actions.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(actions, [{ op: 'list' }, { op: 'list' }])
  view.dispatchEvent(new Event('focus'))
  await flush()
  assert.deepEqual(actions.slice(2), [{ op: 'list' }, { op: 'read', id: 'a' }])
  assert.equal(updates.at(-1).current.items[0].text, 'Latest')
  assert.equal(updates.at(-1).data.records[0].version, 3)
})

test('blur discards an in-flight read and focus supersedes a delayed background list', async (t) => {
  const staleRead = Promise.withResolvers()
  const staleList = Promise.withResolvers()
  let lists = 0
  const { actions, updates, view } = fixture(t, {
    selected: 'a',
    load: ({ op }) => {
      if (op === 'list' && ++lists === 2) return staleList.promise
      const row = { id: 'a', version: lists }
      if (op === 'list') return { records: [row] }
      return lists === 1 ? staleRead.promise : { ...row, items: [] }
    },
  })
  await flush()
  view.dispatchEvent(new Event('blur'))
  staleRead.resolve({ id: 'a', version: 1, items: [] })
  await flush()
  assert.equal(updates.length, 0)
  t.mock.timers.tick(8000)
  await flush()
  assert.equal(lists, 2)
  view.dispatchEvent(new Event('focus'))
  await flush()
  staleList.resolve({ records: [] })
  await flush()
  assert.deepEqual(
    updates.map(({ current }) => current.version),
    [3]
  )
  assert.deepEqual(
    actions.map(({ op }) => op),
    ['list', 'read', 'list', 'list', 'read']
  )
})

test('lock and visibility pause background sync, and reconnect stays list-only until focused', async (t) => {
  const delayed = Promise.withResolvers()
  const { actions, updates, offline, view, lock, stop } = fixture(t, {
    focused: false,
    selected: 'a',
    load: () => delayed.promise,
  })
  lock(true)
  delayed.resolve({ records: [{ id: 'a', version: 1 }] })
  await flush()
  view.dispatchEvent(new Event('online'))
  t.mock.timers.tick(16000)
  await flush()
  assert.equal(actions.length, 1)
  assert.equal(updates.length, 0)
  view.document.hidden = true
  lock(false)
  t.mock.timers.tick(16000)
  await flush()
  assert.equal(actions.length, 1)
  view.document.hidden = false
  view.document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(actions.length, 2)
  view.dispatchEvent(new Event('offline'))
  assert.equal(offline.at(-1), true)
  view.dispatchEvent(new Event('online'))
  await flush()
  assert.equal(offline.at(-1), false)
  assert.deepEqual(actions, Array(3).fill({ op: 'list' }))
  stop()
  lock(true)
  lock(false)
  t.mock.timers.tick(16000)
  await flush()
  assert.equal(actions.length, 3)
})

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
  t.mock.timers.tick(7999)
  await flush()
  assert.equal(actions.length, 6)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(actions.slice(6), [{ op: 'list' }])
  assert.equal(updates.at(-1).current.version, 1)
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
