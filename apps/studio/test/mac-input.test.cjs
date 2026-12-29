const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Computer } = require('../main/control.cjs')
const { desktopInvoker } = require('../main/mac-input.cjs')
const { Toolkit } = require('../main/toolkit.cjs')

test('review exactly the allowed input, excluding permission actions and untrusted fields', async (t) => {
  const invoke = t.mock.fn(async () => ({ completed: true }))
  const review = t.mock.fn(async () => {})
  const control = new Computer(invoke)
  for (const op of [
    { action: 'authorizeScreen' },
    { action: 'authorize' },
    { action: 'screenshot', region: {} },
    { action: 'screenshot', app: 'test' },
    { action: 'click', x: 0, y: 0, count: 5 },
    { action: 'drag', x: 0, y: 0, toX: 40, toY: -1 },
    { action: 'scroll', x: 0, y: 0, deltaX: null },
    { action: 'move', display: 0, x: 0, y: 0 },
    { action: 'key', key: 'x' },
    { action: 'type', app: 'test', text: '' },
    { action: 'key', app: 'test', key: 'x', modifiers: ['weird'] },
  ])
    await assert.rejects(control.run(op, t.signal, review))
  assert.equal(review.mock.callCount(), 0)
  const drag = {
    action: 'drag',
    app: 'test',
    display: 2,
    x: 0,
    y: 8,
    toX: 140,
    toY: 35,
    toDisplay: 3,
    button: 'left',
    modifiers: ['shift'],
  }
  await control.run({ ...drag, pid: 42, extra: true }, t.signal, review)
  assert.deepEqual(review.mock.calls[0].arguments[0], { computer: drag })
  assert.deepEqual(invoke.mock.calls[0].arguments[0], drag)
  const controller = new AbortController()
  await assert.rejects(
    control.run(drag, controller.signal, async () => controller.abort()),
    /aborted/
  )
  assert.equal(invoke.mock.callCount(), 1)
})

test('desktop input hides only visible Studio windows and restores without focus even on errors', async (t) => {
  const events = []
  const win = {
    isVisible: () => true,
    isDestroyed: () => false,
    isMinimized: () => false,
    hide: () => events.push('hide'),
    showInactive: () => events.push('restore'),
  }
  const invoke = desktopInvoker(async () => {
    events.push('run')
    throw Error('cancel')
  }, [win, { ...win, isVisible: () => false }, { ...win, isMinimized: () => true }])
  await assert.rejects(invoke({ action: 'click' }, t.signal), /cancel/)
  assert.deepEqual(events, ['hide', 'run', 'restore'])
})

test('web browsing reviews the actual origin and retains loopback preview restrictions', async (t) => {
  const toolkit = new Toolkit('.')
  const sessions = []
  toolkit.browsers.run = async (id, op, signal, preview, internet) => {
    sessions.push(internet)
    if (op.url) toolkit.browsers.windows.set(id, { origin: new URL(op.url).origin, internet })
  }
  const tags = [{ kind: 'builtin', id: 'browser' }]
  const run = (op, review = async () => {}) =>
    toolkit.direct('chat', { studio: 'browser', ...op }, tags, 'edit', t.signal, review)
  for (const url of ['file:///etc', 'javascript:alert(1)', 'https://user@host.test/'])
    await assert.rejects(run({ action: 'open', url }, assert.fail), /HTTP/)
  await run({ action: 'open', url: 'https://example.test/' })
  await run({ action: 'inspect' })
  await assert.rejects(
    run({ action: 'click', selector: '#buy' }, async (review) => {
      assert.equal(JSON.parse(review).origin, 'https://example.test')
      toolkit.browsers.windows.get('chat').origin = 'https://different.test'
    }),
    /changed during approval/
  )
  await run({ action: 'open', url: 'http://localhost:8111/' })
  await run({ action: 'inspect' })
  assert.deepEqual(sessions, [true, true, false, false])
  await assert.rejects(
    toolkit.direct('chat', { studio: 'computer', action: 'apps' }, tags, 'edit', t.signal, assert.fail),
    /Select/
  )
})

test('window screenshots bind to reviewed app metadata and cannot fall back to a screen', async (t) => {
  const app = 'example.fixture'
  const row = { window: 7, title: 'Draft', bounds: { x: -800, y: 45, width: 640, height: 500 } }
  const invoke = t.mock.fn(async (op) =>
    op.action === 'windows'
      ? { pid: 77, windows: [row] }
      : { jpeg: 'jpeg', imageWidth: 640, imageHeight: 500 }
  )
  const control = new Computer(invoke)
  const shot = { action: 'screenshot', app, window: 7, pid: 11, title: 'fake', bounds: {} }
  await assert.rejects(control.run(shot, t.signal, assert.fail), /List windows/)
  const review = t.mock.fn(async () => {})
  await control.run({ action: 'windows', app }, t.signal, review)
  await assert.rejects(control.run(shot, new AbortController().signal, assert.fail), /List windows/)
  await assert.rejects(control.run({ ...shot, app: 'wrong' }, t.signal, assert.fail), /List windows/)
  await assert.rejects(control.run({ ...shot, region: {} }, t.signal, assert.fail), /window or a display/)
  const result = await control.run(shot, t.signal, review, (image) =>
    assert.equal(image, 'data:image/jpeg;base64,jpeg')
  )
  assert.equal(result.jpeg, undefined)
  assert.match(review.mock.calls[1].arguments[0].share, /only the selected app window/)
  assert.deepEqual(invoke.mock.calls[1].arguments[0], { action: 'screenshot', app, pid: 77, ...row })
  await control.run({ action: 'windowClick', app, window: 7, x: 22, y: 44 }, t.signal, review)
  await assert.rejects(control.run(shot, t.signal, assert.fail), /List windows/)
})

test('a global stop chord exists only while a control turn is active', async (t) => {
  const { ControlStop } = require('../main/mac-input.cjs')
  let handler
  const keys = {
    isRegistered: () => false,
    register: (key, fn) => {
      handler = fn
      return true
    },
    unregister: t.mock.fn(),
  }
  const stopped = []
  const stop = new ControlStop(keys, (id) => stopped.push(id))
  const first = new AbortController(),
    second = new AbortController()
  assert.equal(stop.begin('one', first.signal), true)
  assert.equal(stop.begin('one', first.signal), undefined)
  stop.begin('two', second.signal)
  handler()
  assert.deepEqual(stopped, ['one', 'two'])
  stop.end(first.signal)
  assert.equal(keys.unregister.mock.callCount(), 0)
  stop.end(second.signal)
  assert.equal(keys.unregister.mock.callCount(), 1)
  keys.isRegistered = () => true
  assert.equal(stop.begin('three', t.signal), undefined)
  stop.end(t.signal)
  assert.equal(keys.unregister.mock.callCount(), 1)
})

test('browser and computer capabilities are available through OpenKey alone', async (t) => {
  const tools = new Toolkit('.')
  const tags = [{ kind: 'builtin', id: 'computer' }]
  const help = await tools.context(tags, '.', 'edit')
  for (const name of [
    'windowClick',
    'insertText',
    'scrollTo',
    'showMenu',
    'newTab',
    'waitFor',
    'hover',
    'drag',
    '@e7',
    '@a2',
  ])
    assert.ok(help.includes(name), name)
  assert.doesNotMatch(help, /codex/i)
  tools.controlStop = { begin: assert.fail }
  for (const studio of ['browser', 'computer'])
    await assert.rejects(
      tools.direct(
        'test',
        { studio, action: studio === 'browser' ? 'tabs' : 'windows', app: 'a' },
        tags,
        'edit',
        t.signal,
        async () => {
          throw Error('declined')
        }
      ),
      /declined/
    )
})

test('tool discovery shows only the selected built-ins and their allowed actions', async (t) => {
  const toolkit = new Toolkit('.')
  const browser = { kind: 'builtin', id: 'browser' }
  const computer = { kind: 'builtin', id: 'computer' }
  const list = async (tags, query = '', mode = 'edit') =>
    JSON.parse(await toolkit.list(query, tags, mode, t.signal, assert.fail))
  assert.deepEqual(await list([]), [])
  assert.deepEqual(await list([browser, computer], '', 'read'), [])
  assert.deepEqual(
    (await list([browser])).map((row) => row.tool),
    ['browser']
  )
  assert.deepEqual(await list([browser], 'computer'), [])
  for (const tags of [[computer], [computer, browser]]) {
    assert.deepEqual((await list(tags)).map((row) => row.tool).sort(), ['browser', 'computer'])
    const [page] = await list(tags, 'web browser')
    assert.match(page.description, /open.*url/)
    assert.match(page.description, /newTab/)
    for (const mode of ['edit', 'full']) {
      for (const query of ['computer use inspect app', 'computer', 'computer_use.inspect']) {
        assert.equal((await list(tags, query, mode))[0].tool, 'computer')
      }
    }
    const [mac] = await list(tags, 'computer use')
    assert.match(mac.description, /inspect/)
    assert.match(mac.description, /press/)
  }
  assert.doesNotMatch(await toolkit.context([computer], '.', 'read'), /windowClick|newTab/)
})
