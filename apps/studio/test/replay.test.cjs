const { test } = require('node:test')
const assert = require('node:assert/strict')
const cases = require('./replay/cases.json')
const { runReplay } = require('../scripts/replay-bench.cjs')

test('scripted replay cases exercise send, tool order, cancellation, and provider failures', async () => {
  const result = await runReplay({ runs: 1, latencyMs: 0 })
  assert.equal(result.provider, 'scripted-local-fixture')
  assert.equal(result.liveProvider, false)
  assert.equal(result.cases.length, cases.length)
  assert.ok(cases.length >= 40)
  assert.ok(result.cases.every((row) => row.status === 'passed'))
  for (const id of ['negative-dont-send', 'negative-computer-message-typing'])
    assert.equal(result.cases.find((row) => row.id === id)?.sendCalls.median, 0)
  assert.equal(
    result.cases.find((row) => row.id === 'provider-retry-single-send')?.sendCalls.median,
    1
  )
  assert.equal(
    result.cases.find((row) => row.id === 'cancel-mid-stream-then-retry')?.spans.cancelled.n,
    1
  )
})
