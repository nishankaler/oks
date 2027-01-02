const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter, getEventListeners } = require('node:events')
const { PassThrough, Writable } = require('node:stream')
const path = require('node:path')
const { WritingWorker } = require('../main/writing-worker.cjs')

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const children = []
  const worker = new WritingWorker({
    platform: 'darwin',
    existsSync: () => true,
    timeout: 1000,
    spawn(file, args, options) {
      const child = new EventEmitter()
      children.push(child)
      child.launch = { file, args, options }
      child.lines = []
      child.signals = []
      child.kill = (signal) => child.signals.push(signal)
      child.stdin = new Writable({
        write(data, encoding, next) {
          child.lines.push(JSON.parse(data))
          next()
        },
      })
      child.stdout = new PassThrough()
      child.reply = (value) => child.stdout.write(JSON.stringify(value) + '\n')
      return child
    },
  })
  t.after(() => {
    worker.close()
    for (const child of children) child.emit('close')
  })
  return { worker, children }
}

test('unsupported platforms, invalid request shapes and preexisting abort never launch', async (t) => {
  let launches = 0
  const linux = new WritingWorker({ platform: 'linux', existsSync: () => true, spawn: () => launches++ })
  assert.equal(linux.available(), false)
  assert.equal(await linux.request('warm'), undefined)
  const missing = new WritingWorker({
    platform: 'darwin',
    existsSync: () => false,
    spawn: () => launches++,
  })
  assert.equal(missing.available(), false)
  assert.equal(await missing.request('warm'), undefined)
  assert.equal(launches, 0)
  const { worker, children } = setup(t)
  assert.equal(await worker.request('summary', 'a', AbortSignal.abort()), undefined)
  assert.equal(await worker.request('cancel', 'id'), undefined)
  assert.equal(await worker.request('proofread', {}), undefined)
  assert.equal(await worker.request('summary', '😀'.repeat(513)), undefined)
  assert.equal(children.length, 0)
})

test('one private child handles warm and writing over fragmented UTF-8 JSON lines', async (t) => {
  const { worker, children } = setup(t)
  assert.equal(worker.available(), true)
  assert.equal(children.length, 0)
  const warm = worker.request('warm', 'ignored')
  const proofread = worker.request('proofread', 'Line one\nLine two')
  assert.equal(children.length, 1)
  const child = children[0]
  assert.equal(child.launch.file, path.resolve(__dirname, '../build/StudioWriting'))
  assert.deepEqual(child.launch.args, [])
  assert.deepEqual(child.launch.options.env, {})
  assert.deepEqual(child.launch.options.stdio, ['pipe', 'pipe', 'ignore'])
  assert.equal(child.lines.length, 1)
  const [a] = child.lines
  assert.deepEqual(a, { id: a.id, kind: 'warm' })
  child.reply({ id: a.id, ok: true })
  assert.equal(await warm, true)
  const b = child.lines[1]
  assert.deepEqual(b, { id: b.id, kind: 'proofread', text: 'Line one\nLine two' })
  child.reply({ id: b.id, ok: true, text: 'Line one.\nLine two.' })
  assert.equal(await proofread, 'Line one.\nLine two.')
  const summary = worker.request('summary', '😀'.repeat(512))
  const c = child.lines[2]
  assert.equal(c.kind, 'summary')
  assert.equal(new Set(child.lines.map((line) => line.id)).size, 3)
  for (const line of child.lines) assert.match(line.id, /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/)
  const bytes = Buffer.from(JSON.stringify({ id: c.id, ok: true, text: 'Résumé 🌍' }) + '\r\n')
  const split = bytes.indexOf('🌍') + 1
  child.stdout.write(bytes.subarray(0, split))
  const line = JSON.stringify({ id: c.id, ok: true, text: 'duplicate' }) + '\n'
  child.stdout.write(Buffer.concat([bytes.subarray(split), Buffer.from(line)]))
  assert.equal(await summary, 'Résumé 🌍')
})

test('abort cancels the targeted request and late replies cannot match the next one', async (t) => {
  const { worker, children } = setup(t)
  const controller = new AbortController()
  const one = worker.request('proofread', 'one', controller.signal)
  const child = children[0]
  const [a] = child.lines
  controller.abort()
  assert.equal(await one, undefined)
  assert.deepEqual(child.lines[1], { kind: 'cancel', id: a.id })
  const current = new AbortController()
  const two = worker.request('summary', 'two', current.signal)
  child.reply({ id: a.id, ok: true, text: 'late' })
  child.reply({ id: child.lines[2].id, ok: true, text: 'current' })
  assert.equal(await two, 'current')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.equal(getEventListeners(current.signal, 'abort').length, 0)
  t.mock.timers.tick(2000)
  assert.equal(child.lines.length, 3)
})

test('close settles work, sends EOF and isolates new requests from old output and errors', async (t) => {
  const { worker, children } = setup(t)
  const pending = [worker.request('warm'), worker.request('summary', 'old')]
  worker.close()
  worker.close()
  assert.deepEqual(await Promise.all(pending), [undefined, undefined])
  const old = children[0]
  assert.equal(old.stdin.writableEnded, true)
  assert.deepEqual(old.signals, [])
  const current = worker.request('summary', 'new')
  const fresh = children[1]
  const id = fresh.lines[0].id
  old.reply({ id, ok: true, text: 'old' })
  old.emit('error', Error('late error'))
  old.stdin.emit('error', Error('closed'))
  t.mock.timers.tick(500)
  assert.deepEqual(old.signals, ['SIGKILL'])
  fresh.reply({ id, ok: true, text: 'new' })
  assert.equal(await current, 'new')
  worker.close()
  fresh.emit('exit', 0)
  t.mock.timers.tick(5000)
  assert.deepEqual(fresh.signals, [])
  assert.equal(old.lines.length, 1)
})

test('an unresponsive worker is replaced after its final request times out', async (t) => {
  const { worker, children } = setup(t)
  const stalled = worker.request('warm')
  t.mock.timers.tick(1000)
  assert.equal(await stalled, undefined)
  assert.deepEqual(children[0].lines[1], { kind: 'cancel', id: children[0].lines[0].id })
  assert.equal(children[0].stdin.writableEnded, true)
  const next = worker.request('warm')
  children[1].reply({ id: children[1].lines[0].id, ok: true })
  assert.equal(await next, true)
})

test('spawn, process and pipe failures settle all callers and allow a later restart', async (t) => {
  const unavailable = new WritingWorker({
    platform: 'darwin',
    existsSync: () => true,
    spawn() {
      throw Error('missing')
    },
  })
  assert.equal(await unavailable.request('warm'), undefined)
  const { worker, children } = setup(t)
  for (const fail of [
    (child) => child.emit('error', Error('missing')),
    (child) => child.emit('exit', 1),
    (child) => child.emit('close', 1),
    (child) => child.stdin.emit('error', Error('EPIPE')),
    (child) => child.stdout.emit('error', Error('broken')),
    (child) => child.stdout.end('{"partial"'),
    (child) => child.stdout.write('bad json\n'),
    (child) => child.stdout.write('x'.repeat(16385)),
    (child) => child.stdin.emit('close'),
    (child) => child.stdout.write(Buffer.from([0xff, 10])),
  ]) {
    const one = worker.request('warm')
    const two = worker.request('summary', 'example')
    fail(children.at(-1))
    assert.deepEqual(await Promise.all([one, two]), [undefined, undefined])
  }
})

test('failed, invalid or oversized answers never surface as text', async (t) => {
  const { worker, children } = setup(t)
  for (const result of [
    { ok: false, text: 'private diagnostic' },
    { ok: 'true', text: 'wrong type' },
    { ok: true, text: 5 },
    { ok: true },
    { ok: true, text: 'a'.repeat(1201) },
    { ok: true, text: '\0'.repeat(16000) },
  ]) {
    const pending = worker.request('summary', 'working')
    const child = children.at(-1)
    child.reply({ id: child.lines.at(-1).id, ...result })
    assert.equal(await pending, undefined)
  }
})

test('one request at a time, with at most one caller waiting behind warm', async (t) => {
  const { worker, children } = setup(t)
  const warm = worker.request('warm')
  const abort = new AbortController()
  const waiting = worker.request('summary', 'input', abort.signal)
  assert.equal(await worker.request('summary', 'overflow'), undefined)
  abort.abort()
  assert.equal(await waiting, undefined)
  const child = children[0]
  child.reply({ id: child.lines[0].id, ok: true })
  assert.equal(await warm, true)
  assert.equal(child.lines.length, 1)
  const active = worker.request('proofread', 'ok')
  assert.equal(await worker.request('proofread', 'busy'), undefined)
  assert.equal(await worker.request('warm'), undefined)
  assert.equal(children.length, 1)
  assert.equal(child.lines.length, 2)
  worker.close()
  assert.equal(await active, undefined)
})

test('failed warmup drops the queued text and waiting consumes the writing deadline', async (t) => {
  const { worker, children } = setup(t)
  const first = worker.request('warm')
  const dropped = worker.request('proofread', 'private')
  const child = children[0]
  child.reply({ id: child.lines[0].id, ok: false })
  assert.deepEqual(await Promise.all([first, dropped]), [undefined, undefined])
  assert.equal(child.lines.length, 1)
  const second = worker.request('warm')
  const late = worker.request('proofread', 'send')
  t.mock.timers.tick(900)
  child.reply({ id: child.lines[1].id, ok: true })
  assert.equal(await second, true)
  assert.equal(child.lines[2].text, 'send')
  t.mock.timers.tick(100)
  assert.equal(await late, undefined)
  assert.deepEqual(child.lines[3], { kind: 'cancel', id: child.lines[2].id })
})
