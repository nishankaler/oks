const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const Module = require('node:module')
const { Browsers, Computer } = require('../main/control.cjs')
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
    { action: 'screenshot', app: 'test.app' },
    { action: 'click', x: 0, y: 0, count: 5 },
    { action: 'drag', x: 0, y: 0, toX: 40, toY: -1 },
    { action: 'scroll', x: 0, y: 0, deltaX: null },
    { action: 'move', display: 0, x: 0, y: 0 },
    { action: 'key', key: 'x' },
    { action: 'type', app: 'test.app', text: '' },
    { action: 'key', app: 'test.app', key: 'x', modifiers: ['weird'] },
  ])
    await assert.rejects(control.run(op, t.signal, review))
  assert.equal(review.mock.callCount(), 0)
  const drag = {
    action: 'drag',
    app: 'test.app',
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

test('public browser tabs embed when a visible pane exists, deny unsafe popups and fall back without one', async () => {
  const sessions = []
  const surfaces = []
  class WebContents extends EventEmitter {
    loads = []
    setWindowOpenHandler(handler) {
      this.openWindow = handler
    }
    isDestroyed() {
      return !!this.destroyed
    }
    loadURL(url) {
      this.loads.push(url)
      return Promise.resolve()
    }
    close() {
      this.destroyed = true
      this.emit('destroyed')
    }
  }
  const surface = () =>
    class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = new WebContents()
        surfaces.push(this)
      }
      setTitle() {}
      destroy() {
        this.emit('closed')
      }
    }
  class Session extends EventEmitter {
    webRequest = {
      onBeforeRequest: (handler) => {
        this.request = handler
      },
    }
    setPermissionRequestHandler(handler) {
      this.permissionRequest = handler
    }
    setPermissionCheckHandler(handler) {
      this.permissionCheck = handler
    }
    clearStorageData() {
      return Promise.resolve()
    }
  }
  const electron = {
    BrowserWindow: surface(),
    WebContentsView: surface(),
    session: {
      fromPartition: (partition, options) => {
        const session = new Session()
        sessions.push({ partition, options, session })
        return session
      },
    },
  }
  const original = Module.prototype.require
  Module.prototype.require = function (id) {
    return id === 'electron' ? electron : original.call(this, id)
  }
  try {
    const browsers = new Browsers()
    const pane = {}
    browsers.embed = () => pane
    browsers.canEmbed = () => true
    const tab = browsers.openTab('visible', new URL('https://example.test/'), true, 'thread')
    assert.ok(tab.win instanceof electron.WebContentsView)
    assert.equal(tab.pane, pane)
    assert.equal(tab.win.options.webPreferences.sandbox, true)
    assert.equal(tab.win.options.webPreferences.contextIsolation, true)
    assert.equal(tab.win.options.webPreferences.nodeIntegration, false)
    assert.equal(tab.win.options.webPreferences.webviewTag, false)
    assert.deepEqual(sessions[0].options, { cache: false })
    assert.match(sessions[0].partition, /^studio-preview-/)
    let permission
    sessions[0].session.permissionRequest(null, 'media', (value) => (permission = value))
    assert.equal(permission, false)
    let request
    sessions[0].session.request({ url: 'file:///tmp/private' }, (value) => (request = value))
    assert.deepEqual(request, { cancel: true })
    const wc = tab.win.webContents
    assert.deepEqual(wc.openWindow({ url: 'https://other.test/path' }), { action: 'deny' })
    await new Promise(setImmediate)
    assert.deepEqual(wc.loads, ['https://other.test/path'])
    wc.loads.length = 0
    assert.deepEqual(wc.openWindow({ url: 'javascript:alert(1)' }), { action: 'deny' })
    await new Promise(setImmediate)
    assert.deepEqual(wc.loads, [])
    browsers.canEmbed = () => false
    const fallback = browsers.openTab('hidden', new URL('https://example.test/'), true, 'background')
    assert.ok(fallback.win instanceof electron.BrowserWindow)
    assert.equal(fallback.pane, undefined)
    browsers.closeAll()
    assert.equal(surfaces.length, 2)
  } finally {
    Module.prototype.require = original
  }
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
  await assert.rejects(control.run({ ...shot, app: 'wrong.app' }, t.signal, assert.fail), /List windows/)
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
        { studio, action: studio === 'browser' ? 'tabs' : 'windows', app: 'a.app' },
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

const controls = (labels, window = 9) => ({
  pid: 5,
  name: 'Calculator',
  windows: { 0: window },
  controls: [
    { path: '0', label: 'AXWindow • Calculator' },
    ...labels.map((name, i) => ({
      path: '0.' + i,
      label: 'AXButton • ' + name,
      actions: ['press'],
      frame: { x: i * 10, y: 20, width: 10, height: 10 },
    })),
  ],
})

test('an app name resolves to the bundle that is reviewed, opened and read', async (t) => {
  const invoke = t.mock.fn(async ({ action }) =>
    action === 'resolve'
      ? { app: 'com.apple.calculator', name: 'Calculator', path: '/' }
      : action === 'launch'
        ? { launched: 'com.apple.calculator' }
        : controls(['7'])
  )
  const reviews = []
  const result = await new Computer(invoke).run(
    { action: 'launch', app: 'Calculator' },
    t.signal,
    async (r) => reviews.push(r)
  )
  assert.equal(reviews[0].computer.app, 'com.apple.calculator')
  assert.match(reviews[0].share, /selected model/)
  assert.equal(result.controls[1].label, 'AXButton • 7')
  assert.equal(result.controls[1].path, undefined)
})

test('one reviewed request presses several controls, points at each and returns the new state', async (t) => {
  const pressed = [],
    shown = [],
    steps = [],
    reviews = []
  const control = new Computer(async (op) => {
    if (op.action === 'inspect') return controls(['7', '×', '6', '='])
    pressed.push(op.label)
    return { completed: true }
  })
  control.pointer = { show: async (target) => shown.push(target), hide() {} }
  const app = 'com.apple.calculator'
  const run = (op) =>
    control.run(
      { app, ...op },
      t.signal,
      async (r) => reviews.push(r),
      undefined,
      (p) => steps.push(p.step)
    )
  const rows = await run({ action: 'inspect' })
  const refs = rows.slice(1).map((row) => row.ref)
  for (const bad of [{ refs: [] }, { refs: ['@a999'] }, { refs, ref: refs[0] }, { action: 'raise', refs }])
    await assert.rejects(run({ action: 'press', ...bad }))
  assert.equal(pressed.length, 0)
  const result = await run({ action: 'press', refs })
  assert.deepEqual(pressed, ['AXButton • 7', 'AXButton • ×', 'AXButton • 6', 'AXButton • ='])
  assert.deepEqual(reviews.at(-1).computer.controls, pressed)
  assert.equal(steps.at(-1).target, '7, ×, 6, =')
  assert.deepEqual([shown[1].x, shown[1].y, shown[1].window, shown[1].text], [15, 25, 9, '×'])
  await assert.rejects(run({ action: 'press', refs }), /current control ref/)
  await run({ action: 'press', ref: result.controls[1].ref })
  assert.equal(pressed.length, 5)
})

test('a moved control is followed only when it is unmistakably the reviewed one', async (t) => {
  const app = 'com.apple.calculator'
  for (const [next, window, ok] of [
    [['new', 'Save'], 9, true],
    [['Save', 'Save'], 9, false],
    [['new', 'Delete'], 9, false],
    [['new', 'Save'], 10, false],
  ]) {
    let view = controls(['Save'])
    const paths = []
    const control = new Computer(async (op) => {
      if (op.action === 'inspect') return view
      paths.push(op.path)
      if (op.path === '0.0') throw Error('Control changed. Inspect the app again.')
      return { completed: true }
    })
    const [, save] = await control.run({ action: 'inspect', app }, t.signal, async () => {})
    view = controls(next, window)
    const press = control.run({ action: 'press', app, ref: save.ref }, t.signal, async () => {})
    if (ok) await press
    else await assert.rejects(press, /Control changed.*Current controls/)
    assert.deepEqual(paths, ok ? ['0.0', '0.1'] : ['0.0'])
  }
})

test('the pointer overlay is click-through, sits above the target and never blocks an action', async (t) => {
  const { Pointer } = require('../main/pointer.cjs')
  const calls = []
  class Win {
    webContents = {
      setWindowOpenHandler() {},
      executeJavaScript: async (code) => calls.push(code),
    }
    constructor(options) {
      assert.equal(options.focusable, false)
    }
    isDestroyed = () => !!this.dead
    setIgnoreMouseEvents = (value) => assert.equal(value, true)
    loadURL = async () => {}
    setBounds() {}
    getBounds = () => ({ x: 0, y: 25 })
    setAlwaysOnTop() {}
    showInactive() {}
    moveAbove = (id) => {
      calls.push(id)
      if (id.includes(':0:')) throw Error('gone')
    }
    hide = () => calls.push('hide')
    destroy = () => (this.dead = true)
  }
  const bounds = { x: 0, y: 0, width: 800, height: 600 }
  const pointer = new Pointer({
    BrowserWindow: Win,
    screen: { getDisplayNearestPoint: () => ({ bounds }) },
  })
  await pointer.show({ x: 40, y: 65, window: 9, text: '</script>', tap: true }, t.signal)
  assert.deepEqual(calls, ['window:9:0', 'move(...[40,40,"</script>",true])'])
  await pointer.show({ x: 1, y: 1, window: '0', text: '' }, t.signal)
  const { win } = pointer
  pointer.end(t.signal)
  assert.equal(win.dead, true)
})
