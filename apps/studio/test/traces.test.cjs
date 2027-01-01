const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Traces } = require('../main/traces.cjs')

test('reply traces retain only opaque IDs, route/profile categories, counts, and durations', () => {
  const traces = new Traces()
  traces.record('opaque-run-id', { submitAt: 100, route: 'quick', profileKind: 'chat' })
  traces.modelCall('opaque-run-id', 3)
  traces.toolCall('opaque-run-id')
  traces.mark('opaque-run-id', 'routed', 110)
  traces.mark('opaque-run-id', 'ack', 125)
  traces.mark('opaque-run-id', 'firstText', 140)
  traces.finish('opaque-run-id', { at: 180 })

  assert.deepEqual(traces.list(), [
    {
      runId: 'opaque-run-id',
      route: 'quick',
      profileKind: 'chat',
      modelCalls: 3,
      toolCalls: 1,
      durations: { submit: 0, routed: 10, ack: 25, firstText: 40, final: 80 },
    },
  ])
  assert.doesNotMatch(JSON.stringify(traces.list()), /text|modelName|path|threadId/)
  assert.equal(traces.summary().spans.ack.median, 25)
  assert.equal(Object.hasOwn(traces.summary().spans.ack, 'p95'), false)
})

test('reply trace percentiles use nearest rank and p95 requires twenty samples', () => {
  const traces = new Traces()
  for (let duration = 1; duration <= 20; duration++) {
    const runId = String(duration)
    traces.record(runId, { submitAt: 1000 })
    traces.finish(runId, { at: 1000 + duration })
  }
  assert.deepEqual(traces.summary().spans.final, { count: 20, median: 10, p95: 19 })
})

test('reply traces retain only the most recent two hundred runs', () => {
  const traces = new Traces()
  for (let index = 0; index < 201; index++) {
    const runId = String(index)
    traces.record(runId, { submitAt: 0 })
    traces.finish(runId, { at: index + 1 })
  }
  assert.equal(traces.list().length, 200)
  assert.equal(traces.list()[0].runId, '1')
})
