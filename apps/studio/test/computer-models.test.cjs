const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { Agent } = require('../main/agent.cjs')
const { Library } = require('../main/library.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { toolCall } = require('./chat-fixture.cjs')

function response(protocol, action, native, index) {
  const call = native && typeof action !== 'string'
  const text = typeof action === 'string' ? action : JSON.stringify(action)
  const id = 'request-' + index
  const { studio, ...args } = action
  const name = 'studio_' + studio
  if (protocol === 'responses')
    return {
      status: 'completed',
      output: [
        call
          ? {
              type: 'function_call',
              status: 'completed',
              call_id: id,
              name,
              arguments: JSON.stringify(args),
            }
          : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
      ],
    }
  if (protocol === 'messages')
    return {
      content: [call ? { type: 'tool_use', id, name, input: args } : { type: 'text', text }],
      stop_reason: call ? 'tool_use' : 'end_turn',
    }
  if (protocol === 'gemini')
    return {
      candidates: [
        {
          content: { role: 'model', parts: [call ? { functionCall: { name, args } } : { text }] },
          finishReason: 'STOP',
        },
      ],
    }
  return {
    choices: [
      {
        message: call ? { content: null, tool_calls: [toolCall(action)] } : { content: text },
        finish_reason: call ? 'tool_calls' : 'stop',
      },
    ],
  }
}
const inspect = { studio: 'computer', action: 'inspect', app: 'site.test.fixture' }
const press = { ...inspect, action: 'press', ref: '@a2' }
async function runCase(t, protocol, native, limit = 4, stopAt = 0) {
  const dir = fs.realpathSync(fs.mkdtempSync(require('node:os').tmpdir() + '/studio-model-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = new Library(dir),
    project = library.openChat().id
  const tools = new Toolkit(dir),
    requests = [],
    actions = [],
    reviews = []
  tools.computer.run = async (op, signal, approve) => {
    await approve({ computer: op })
    actions.push(op.action)
    if (actions.length === stopAt) agent.stop([...agent.active.keys()][0])
    return { title: actions.length === 3 ? 'Confirmed' : 'Fixture', ref: '@a2', label: 'Test button' }
  }
  const replies = !limit
    ? [...Array(32).fill(inspect), 'Confirmed']
    : limit === 1
      ? ['{"studio":"computer",']
      : [inspect, press, inspect, 'Confirmed']
  function next(body) {
    const index = requests.length
    requests.push(body)
    return replies[index] || 'unexpected'
  }
  const pair = {
    model: protocol === 'openkey' ? 'qwen4-max-uncensored' : 'fixture',
    ...(protocol === 'openkey'
      ? { key: 'openkey_p1.' + 'a'.repeat(80) }
      : { protocol, base: 'https://example.test/v1', key: '' }),
    ...(native ? { specs: { options: ['tools'] } } : {}),
  }
  if (protocol === 'chatgpt')
    pair.runChatGPT = async (chat) => {
      const r = next(JSON.stringify(chat))
      if (typeof r === 'string') return JSON.stringify({ name: 'answer', update: '', payload: r })
      const { studio, ...args } = r
      return JSON.stringify({ name: 'studio_' + studio, update: '', payload: JSON.stringify(args) })
    }
  t.mock.method(global, 'fetch', async (_, options) =>
    Response.json(response(protocol, next(options.body), native, requests.length))
  )
  const done = Promise.withResolvers()
  const agent = new Agent(
    dir,
    library,
    { read: () => pair, forRequest: async () => pair },
    (msg) => {
      if (msg.method === 'approval') {
        reviews.push(msg.id)
        agent.respond(msg.id, true)
      }
      if (msg.method === 'turn/completed') done.resolve(msg.params.turn)
      if (msg.method === 'error') done.reject(Error(msg.params.error.message))
    },
    tools
  )
  t.after(() => agent.engine.close())
  await agent.send({
    project,
    mode: 'edit',
    model: pair.model,
    text: 'Use computer use on the disposable fixture.' + (limit ? '\nMax model calls: ' + limit : ''),
  })
  const turn = await done.promise
  if (!limit) {
    assert.equal(turn.status, stopAt ? 'interrupted' : 'completed')
    assert.equal(requests.length, stopAt || 33)
    assert.equal(actions.length, stopAt || 32)
    assert.equal(reviews.length, actions.length)
    return
  }
  assert.equal(requests.length, limit, protocol + ' ' + turn.status)
  if (limit === 1) {
    assert.equal(turn.status, 'failed')
    assert.deepEqual(actions, [])
    return
  }
  assert.equal(turn.status, 'completed')
  assert.deepEqual(actions, ['inspect', 'press', 'inspect'])
  assert.equal(reviews.length, 3)
  assert.match(requests[1], /Test button/)
  assert.match(requests[3], /Confirmed/)
  assert.ok(turn.items.some((item) => item.text === 'Confirmed'))
}
for (const protocol of ['openkey', 'chat', 'responses', 'gemini', 'messages', 'chatgpt'])
  for (const native of protocol === 'chatgpt' ? [false] : [false, true])
    test(protocol + ' Mac control via ' + (native ? 'native' : 'text'), { timeout: 6000 }, (t) =>
      runCase(t, protocol, native)
    )
test('repair cannot exceed the requested call budget', { timeout: 6000 }, (t) =>
  runCase(t, 'openkey', false, 1)
)

for (const native of [false, true]) {
  for (const stopAt of [0, 17])
    test('long turn native=' + native + ' stopAt=' + stopAt, { timeout: 10000 }, (t) =>
      runCase(t, 'openkey', native, 0, stopAt)
    )
}
