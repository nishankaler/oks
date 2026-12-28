const { test } = require('node:test')
const assert = require('node:assert/strict')
const { paceUpdates } = require('../main/stream.cjs')
const { responseSummaries } = require('../main/engine/summary.cjs')
const { chatStream } = require('../main/engine/chat-stream.cjs')
const { receiveEvents } = require('../main/engine/events.cjs')

function fixture() {
  const events = [],
    items = []
  const run = {
    signal: new AbortController().signal,
    finish: Promise.withResolvers(),
    emit(method, params) {
      events.push({ method, params })
    },
    append(item) {
      items.push(item)
    },
    available: () => [],
    steering: { generation: 0 },
  }
  return { events, items, run }
}

const packet = (value) => 'data: ' + JSON.stringify(value) + '\n\n'
const delta = (value) => packet({ choices: [{ index: 0, delta: value }] })

test('the first fragment is immediate and token bursts stay in the right turn and row', (t) => {
  t.mock.method(performance, 'now', () => 0)
  const messages = []
  const emit = paceUpdates((event) => messages.push(event.params.delta || event.method))
  const write = (turnId, itemId, delta) =>
    emit({ method: 'item/agentMessage/delta', params: { turnId, itemId, delta } })
  write('a', 'first', 'one')
  assert.deepEqual(messages, ['one'])
  write('a', 'first', 'two')
  write('b', 'other', 'second chat')
  write('a', 'first', 'three')
  write('a', 'another', 'four')
  write('a', 'another', 'five')
  emit({ method: 'turn/completed', params: { turnId: 'a' } })
  assert.deepEqual(messages, ['one', 'second chat', 'twothree', 'four', 'five', 'turn/completed'])
})

test('gateway forwards the first token, merges a burst and separates public summaries from private data', async () => {
  const { events, items, run } = fixture()
  const text =
    delta({
      reasoning_details: [
        { type: 'reasoning.text', text: 'private reasoning' },
        { type: 'reasoning.summary', summary: 'Looking at the files.' },
      ],
    }) +
    delta({ content: 'Start ' }) +
    delta({ content: 'word ' }).repeat(400) +
    packet({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 432 } }) +
    'data: [DONE]\n\n'
  const frames = await Array.fromAsync(chatStream(new Response(text).body, run, 0))
  assert.equal(frames.length, 4)
  assert.match(frames[0], /Start /)
  assert.ok(frames[1].includes('word '.repeat(400)))
  assert.equal(run.usage.total_tokens, 432)
  assert.equal(items[0].text, 'Looking at the files.')
  assert.equal(events[0].params.item.id, items[0].id)
  assert.doesNotMatch(JSON.stringify({ events, items, frames }), /private reasoning/)
})

test('Responses summaries stream safely across chunk boundaries and leave the engine stream untouched', async () => {
  const { events, items, run } = fixture()
  const text =
    packet({ type: 'response.reasoning_text.delta', delta: 'private reasoning' }) +
    packet({ type: 'response.reasoning_summary_text.delta', delta: 'Checking openkey_p' }) +
    packet({ type: 'response.reasoning_summary_text.delta', delta: '1.hiddenPart now' }) +
    packet({
      type: 'response.completed',
      response: {
        output: [
          {
            type: 'reasoning',
            content: [{ text: 'private reasoning' }],
            summary: [{ type: 'summary_text', text: 'Checked.' }],
          },
        ],
      },
    })
  const source = Buffer.from(text)
  const chunks = await Array.fromAsync(responseSummaries([source.slice(0, 130), source.slice(130)], run))
  assert.deepEqual(Buffer.concat(chunks), source)
  assert.equal(items.length, 1)
  assert.equal(events.at(-1).params.item.text, 'Checking [hidden] now')
  assert.equal(items[0].text, 'Checked.')
  assert.equal(items[0].id, events.at(-1).params.item.id)
  assert.doesNotMatch(JSON.stringify({ events, items }), /hiddenPart|private reasoning/)
})

test('an aborted native command cannot publish an outstanding output read or private reasoning', async () => {
  const { events, run } = fixture()
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  const receive = receiveEvents({
    ...run,
    root: '/sample',
    api: (route, _, signal) => {
      started.resolve(signal)
      return pending.promise
    },
  })
  receive('session.reasoning.started', {})
  receive('session.reasoning.delta', { delta: 'private reasoning' })
  receive('session.tool.input.started', { id: 'call', name: 'shell' })
  receive('session.tool.called', { id: 'call', input: { command: 'echo test' } })
  receive('session.tool.progress', { id: 'call', metadata: { shellID: 'sh_sample' } })
  const signal = await started.promise
  run.finish.resolve()
  await run.finish.promise
  assert.equal(signal.aborted, true)
  pending.resolve({ output: 'late output', cursor: 11 })
  await pending.promise
  assert.doesNotMatch(JSON.stringify(events), /private reasoning|late output/)
  assert.equal(events[0].params.message, 'Thinking')
})
