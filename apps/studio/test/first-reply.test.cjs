const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: tick } = require('node:timers/promises')
const { Engine } = require('../main/engine/index.cjs')
const { completeChatGPT } = require('../main/chatgpt-turn.cjs')
const { accountReply } = require('../main/engine/account.cjs')
const { gateway } = require('../main/engine/gateway.cjs')
const { phoneReady, prepareTransport } = require('../main/engine/prepare.cjs')
const { base, useTransport } = require('../main/openkey.cjs')

function turn(runChatGPT) {
  return {
    pair: { protocol: 'chatgpt', model: 'fixture', runChatGPT },
    chat: {},
    observations: [],
    signal: new AbortController().signal,
    steering: { generation: 0 },
    callLimit: 2,
    metrics: { calls: 0 },
    emit() {},
    finish: { reject: assert.fail },
  }
}

test(
  'plain account replies reach the gateway before completion, redacted and without duplicate text',
  { timeout: 5000 },
  async (t) => {
    const rpc = new EventEmitter()
    const ready = Promise.withResolvers()
    const item = { type: 'agentMessage', phase: 'final_answer', id: 'answer' }
    const send = (method, params) =>
      rpc.emit('notification', method, { threadId: 'thread', turnId: 'turn', ...params })
    rpc.newThread = async () => 'thread'
    rpc.release = () => {}
    rpc.request = async (method) => {
      assert.equal(method, 'turn/start')
      ready.resolve()
      return { turn: { id: 'turn', status: 'inProgress' } }
    }
    const run = turn((...args) => completeChatGPT(rpc, run.pair, ...args))
    const server = await gateway(new Map([['session', run]]))
    t.after(() => {
      rpc.emit('stopped', Error('Test finished.'))
      server.close()
    })
    const response = fetch(server.origin + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-studio-token': server.token, 'x-studio-session': 'session' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
      signal: t.signal,
    })
    await ready.promise
    send('item/started', { item: { ...item, id: 'private', phase: 'commentary' } })
    send('item/agentMessage/delta', { itemId: 'private', delta: 'private' })
    send('item/started', { item })
    send('item/agentMessage/delta', { itemId: 'answer', delta: 'One openkey_p' })
    const reader = (await response).body.pipeThrough(new TextDecoderStream()).getReader()
    const first = (await reader.read()).value
    assert.match(first, /"content":"One "/)
    send('item/agentMessage/delta', { itemId: 'answer', delta: '1.fixture two,' })
    send('item/completed', { item: { ...item, text: 'One openkey_p1.fixture two, done.' } })
    send('turn/completed', { turn: { id: 'turn', status: 'completed' } })
    let result = first
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      result += value
    }
    assert.doesNotMatch(result, /private|openkey_p|fixture/)
    assert.match(result, /data: \[DONE\]/)
    const frames = result
      .split('\n\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)).choices[0])
    assert.equal(frames.map((choice) => choice.delta.content).join(''), 'One [hidden] two, done.')
    assert.equal(frames.at(-1).finish_reason, 'stop')
    assert.equal(run.metrics.calls, 1)
  }
)

test('complete structured replies work without deltas and conflicting prose cannot trigger a second call', async () => {
  const res = {
    writeHead() {},
    write: assert.fail,
    end(data) {
      assert.match(data, /"content":"Done"/)
    },
  }
  const structured = turn(async (body, signal, publish) => {
    assert.ok(body.outputSchema)
    return JSON.stringify({ name: 'answer', payload: 'Done' })
  })
  await accountReply(structured, { tools: [{ function: { name: 'read' } }] }, res, structured.signal)
  const conflict = turn(async (body, signal, publish) => {
    publish('First')
    return 'Different'
  })
  await assert.rejects(
    accountReply(conflict, {}, { ...res, write() {} }, conflict.signal),
    /invalid control reply/
  )
  assert.equal(conflict.metrics.calls, 1)
})

function discovery(t, lookup = () => 'active') {
  const engine = new Engine('/fixture')
  const reads = []
  const server = {
    async api(route, body, signal) {
      assert.ok(route.startsWith('plugin?'))
      assert.equal(body, undefined)
      assert.equal(signal.aborted, false)
      const root = new URLSearchParams(route.slice(7)).get('location[directory]')
      reads.push(root)
      const status = await lookup(root, reads.length)
      return [{ id: 'openkey.studio', state: { status } }]
    },
  }
  let controller
  const stream = new ReadableStream({
    start(value) {
      controller = value
    },
  })
  const watching = engine.watch(server, stream)
  t.after(async () => {
    controller.close()
    await watching
    engine.close()
  })
  engine.pending = Promise.resolve(server)
  async function event(type, directory) {
    const location = directory && { directory }
    controller.enqueue(Buffer.from('data: ' + JSON.stringify({ type, location, data: {} }) + '\n\n'))
    await tick()
  }
  return { engine, server, reads, event }
}

test('shared startup caches A/B/A per root until that location changes or the server invalidates all', async (t) => {
  const { engine, reads, event } = discovery(t)
  await engine.warm('/A')
  await event('plugin.updated', '/B')
  await engine.warm('/B')
  await engine.warm('/A')
  assert.deepEqual(reads, ['/A', '/B'])
  await event('location.shutdown', '/A')
  await engine.warm('/B')
  await engine.warm('/A')
  assert.deepEqual(reads, ['/A', '/B', '/A'])
  await event('plugin.updated')
  await engine.warm('/A')
  await engine.warm('/B')
  assert.deepEqual(reads, ['/A', '/B', '/A', '/A', '/B'])
  const other = discovery(t)
  await other.engine.warm('/A')
  assert.deepEqual(other.reads, ['/A'])
})

test('an update during plugin discovery rejects stale readiness and a failed discovery can retry', async (t) => {
  const pending = Promise.withResolvers()
  const { engine, server, reads, event } = discovery(t, (_, n) => [pending.promise, 'failed', 'active'][n - 1])
  const first = engine.prepare(server, '/A')
  await event('plugin.updated', '/A')
  const second = engine.prepare(server, '/A')
  pending.resolve('active')
  await Promise.all([first, second].map((work) => assert.rejects(work, /plugin could not load/)))
  assert.deepEqual(reads, ['/A', '/A'])
  await engine.warm('/A')
  await engine.warm('/A')
  assert.deepEqual(reads, ['/A', '/A', '/A'])
})

test('an unscoped shutdown supersedes pending plugin failures, including a cancelled server read', async (t) => {
  const pending = Promise.withResolvers()
  const { engine, server, reads, event } = discovery(t, (root, n) => {
    if (n > 2) return 'active'
    if (root === '/A') return pending.promise
    return pending.promise.then(() => {
      throw Error('Location closed')
    })
  })
  const both = Promise.all([engine.prepare(server, '/A'), engine.prepare(server, '/B')])
  await event('location.shutdown')
  pending.resolve('failed')
  await both
  assert.deepEqual(reads.sort(), ['/A', '/A', '/B', '/B'])
})

test('cancelling one chat does not cancel discovery or recheck an unrelated root', async (t) => {
  const pending = Promise.withResolvers()
  const { engine, server, reads, event } = discovery(t, () => pending.promise)
  const controller = new AbortController()
  const first = engine.prepare(server, '/A', controller.signal)
  const second = engine.prepare(server, '/A')
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  await event('plugin.updated', '/B')
  pending.resolve('active')
  await second
  await assert.rejects(engine.prepare(server, '/B', controller.signal), { name: 'AbortError' })
  await engine.prepare(server, '/A')
  assert.deepEqual(reads, ['/A'])
})

test('phone reconnect and Auto share warmup without drafts, provider keys or model requests', () => {
  const calls = []
  const hints = []
  const warmed = []
  useTransport({
    webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} },
    preconnect(options) {
      calls.push(options)
    },
    async fetch(url, options) {
      hints.push({ url, options })
    },
  })
  const row = { id: 'key-test', model: 'gpt-5-mini' }
  prepareTransport('provider-1', assert.fail, true)
  prepareTransport(
    'studio:auto',
    () => [
      { ...row, disabled: true },
      { ...row, needsSync: true },
    ],
    true
  )
  assert.equal(hints.length, 0)
  const phone = {
    library: { data: { projects: [{ root: 'project' }, { root: 'space', noFolder: true }] } },
    agent: {
      engine: {
        async warm(root) {
          warmed.push(root)
        },
      },
    },
    models: () => [row],
  }
  phoneReady(phone)
  phoneReady(phone)
  prepareTransport('studio:auto', phone.models, false)
  assert.deepEqual(warmed, ['space'])
  assert.deepEqual(calls, [{ url: base, numSockets: 1 }])
  assert.equal(hints.length, 0)
  const local = { id: 'provider-1', base: 'http://127.0.0.1:11434/v1', model: 'small', context: 8192 }
  prepareTransport('studio:auto', () => [row, local], true)
  assert.equal(hints.length, 0)
  prepareTransport('studio:auto', () => [row, { ...local, disabled: true }], true)
  assert.equal(hints.length, 1)
  prepareTransport('studio:auto', phone.models, true)
  prepareTransport('key-test', assert.fail, true)
  assert.equal(hints.length, 1)
  assert.equal(hints[0].url, base + '/chat/completions')
  assert.equal(hints[0].options.method, 'HEAD')
  assert.equal(hints[0].options.body, undefined)
  assert.equal(hints[0].options.headers, undefined)
})

async function structured(t, partial, final, expectFirst) {
  const rpc = new EventEmitter()
  rpc.newThread = async () => 'thread'
  rpc.release = () => {}
  const chunks = []
  const res = {
    writeHead() {
      this.headersSent = true
    },
    write(data) {
      chunks.push(JSON.parse(data.split('\n')[0].slice(6)).choices[0].delta)
    },
    end(data) {
      this.write(data)
    },
  }
  const run = turn((...args) => completeChatGPT(rpc, run.pair, ...args))
  const body = {
    model: 'fixture',
    messages: [{ role: 'user', content: 'fixture' }],
    tools: [{ function: { name: 'read', description: 'Read file', parameters: { type: 'object' } } }],
  }
  run.updates = true
  const send = (method, params) =>
    rpc.emit('notification', method, { threadId: 'thread', turnId: 'turn', ...params })
  rpc.request = async () => {
    const item = { type: 'agentMessage', phase: 'final_answer', id: 'answer' }
    send('item/started', { item })
    for (const delta of partial.split('')) send('item/agentMessage/delta', { itemId: 'answer', delta })
    assert.equal(chunks.map((d) => d.content).join(''), expectFirst)
    send('item/completed', { item: { ...item, text: final } })
    send('turn/completed', { turn: { id: 'turn', status: 'completed' } })
    return { turn: { id: 'turn', status: 'inProgress' } }
  }
  await accountReply(run, body, res, t.signal)
  assert.equal(run.metrics.calls, 1)
  return chunks
}

test('account answer payload streams at every JSON boundary without exposing metadata or tool calls', async (t) => {
  const partial = String.raw`{"name":"answer","update":"","payload":"Hello \"you\"\n\ud83c\udf1e openkey_p1.fixture hi"`
  const chunks = await structured(
    t,
    partial,
    partial + ',"onSuccess":"hidden metadata"}',
    'Hello "you"\n🌞 [hidden] hi'
  )
  assert.equal(chunks.map((d) => d.content).join(''), 'Hello "you"\n🌞 [hidden] hi')
  const tool = JSON.stringify({ name: 'read', update: '', payload: '{"path":"fixture"}' })
  const action = await structured(t, tool, tool, '')
  assert.equal(action.length, 1)
  assert.equal(action[0].tool_calls[0].function.name, 'read')
  const reordered = '{"payload":"Hi","name":"answer","update":""}'
  assert.equal((await structured(t, reordered, reordered, ''))[0].content, 'Hi')
  await assert.rejects(
    structured(t, partial, tool, 'Hello "you"\n🌞 [hidden] hi'),
    /changed during streaming/
  )
})

test(
  'an idle iPhone receives stream headers without waiting for its first event or a successful warmup',
  { timeout: 3000 },
  async (t) => {
    const { Phone } = require('../main/phone.cjs')
    const http = require('node:http')
    let warmed = 0
    const phone = {
      library: { data: { projects: [{ root: 'space', noFolder: true }] } },
      agent: {
        engine: {
          async warm() {
            warmed++
            throw Error('offline')
          },
        },
      },
      models() {
        throw Error('catalog not ready')
      },
      events: [],
      streams: new Map(),
      activities: { streamChanged() {} },
      changed() {},
    }
    const server = http.createServer((req, res) => Phone.prototype.stream.call(phone, req, res, 'device'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    const response = await fetch('http://127.0.0.1:' + server.address().port, { signal: t.signal })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    assert.equal(warmed, 1)
    await response.body.cancel()
  }
)
