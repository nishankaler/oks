const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { PreviewInspector, consoleEntry } = require('../main/preview-inspect.cjs')

const origin = 'http://127.0.0.1:4000'
function fixture() {
  const wc = new EventEmitter()
  wc.mainFrame = {}
  wc.isDestroyed = () => false
  wc.getURL = () => origin + '/home'
  const debug = (wc.debugger = new EventEmitter())
  debug.isAttached = () => !!debug.attached
  debug.attach = () => (debug.attached = true)
  debug.detach = () => (debug.attached = false)
  debug.sendCommand = async () => ({})
  const state = {}
  const inspector = new PreviewInspector(wc, origin, (data) => Object.assign(state, data))
  const log = (message, frame = wc.mainFrame) => wc.emit('console-message', { message, frame })
  return { wc, debug, inspector, state, log }
}

test('preview console strips common secrets, URLs, control characters and cross-origin sources', () => {
  const row = consoleEntry(
    {
      level: 'error',
      message:
        'Crash\nsee https://example.test/private?k=asdf ok_live_p1.demo USER@site.test authorization: abc',
      sourceId: origin + '/private/user/main.js?foo=123',
      lineNumber: 7,
    },
    origin
  )
  assert.deepEqual(row, {
    message: 'Crash see [URL] [hidden] [email] [hidden]',
    source: 'main.js:7',
    level: 'error',
  })
  assert.equal(consoleEntry({ sourceId: 'https://example.test/code.js', message: 'no' }, origin).source, '')
  assert.ok(consoleEntry({ message: 'a '.repeat(10000) }, origin).message.length <= 360)
})

test('preview console is opt-in, bounded, main-frame only and cleared on navigation', async () => {
  const { wc, inspector, state, log } = fixture()
  log('before')
  inspector.listening = true
  log('child', {})
  assert.equal(inspector.rows.length, 0)
  for (let index = 0; index < 50; index++) log('sample ' + index)
  await delay(200)
  assert.equal(state.consoleRows.length, 40)
  assert.equal(state.consoleRows[0].message, 'sample 10')
  wc.emit('did-start-navigation', { isMainFrame: false })
  assert.equal(state.consoleRows.length, 40)
  log('pending')
  wc.emit('did-start-navigation', { isMainFrame: true })
  await delay(200)
  assert.deepEqual(state.consoleRows, [])
  wc.getURL = () => 'https://other.test'
  log('other origin')
  assert.deepEqual(inspector.rows, [])
})

test('preview picker never takes over or detaches a debugger owned elsewhere', async () => {
  const { debug, inspector, state } = fixture()
  debug.attach()
  await inspector.pick()
  assert.match(state.inspectError, /Could not inspect/)
  assert.equal(debug.isAttached(), true)
  inspector.stop()
  assert.equal(debug.isAttached(), true)
})

test('cancellation and navigation release the overlay and invalidate pending responses', async () => {
  const { wc, debug, inspector, state } = fixture()
  await inspector.pick()
  assert.equal(state.inspecting, true)
  debug.emit('message', {}, 'Overlay.inspectModeCanceled', {})
  assert.equal(debug.isAttached(), false)
  assert.equal(state.inspecting, false)
  await inspector.pick()
  const pending = Promise.withResolvers()
  debug.sendCommand = () => pending.promise
  debug.emit('message', {}, 'Overlay.inspectNodeRequested', { backendNodeId: 10 })
  wc.emit('did-start-navigation', { isMainFrame: true })
  pending.resolve({ frameTree: { frame: { id: 'old' } } })
  await delay(0)
  assert.equal(debug.isAttached(), false)
  assert.equal(debug.listenerCount('message'), 0)
  assert.equal(state.element, null)
  assert.equal(state.inspectError, '')
})

test('preview intercepts the click before dispatch and resolves the highlighted node', async () => {
  const { wc, debug, inspector, state } = fixture()
  await inspector.pick()
  debug.sendCommand = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'root' } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 3 }
    if (method === 'DOM.resolveNode') {
      assert.equal(params.executionContextId, 3)
      assert.equal(params.nodeId, 42)
      return { object: { objectId: 'element' } }
    }
    if (method === 'Runtime.callFunctionOn') return { result: { value: { selector: '#example' } } }
    throw Error('Unexpected method')
  }
  debug.emit('message', {}, 'Overlay.nodeHighlightRequested', { nodeId: 42 })
  let prevented = 0
  const event = { preventDefault: () => prevented++ }
  for (const type of ['mouseDown', 'mouseUp'])
    wc.emit('before-mouse-event', event, { type, button: 'left' })
  await delay(0)
  assert.equal(state.element.selector, '#example')
  assert.equal(prevented, 2)
  assert.equal(debug.isAttached(), false)
  wc.emit('before-mouse-event', event, { type: 'mouseDown', button: 'left' })
  assert.equal(prevented, 2)
})
