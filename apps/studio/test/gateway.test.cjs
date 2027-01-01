const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { gateway } = require('../main/engine/gateway.cjs')

test('provider HTTP status and redacted message reach the model error and main-process log', async (t) => {
  const secret = 'provider-secret-for-fixture'
  const upstream = http.createServer((req, res) => {
    assert.equal(req.url, '/chat/completions')
    res.writeHead(422, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `Invalid model request using ${secret}` } }))
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    upstream.close()
    upstream.closeAllConnections()
  })

  const active = new Map()
  const control = await gateway(active)
  t.after(() => control.close())
  const run = {
    pair: {
      base: `http://127.0.0.1:${upstream.address().port}`,
      key: secret,
      model: 'fixture-model',
      protocol: 'chat',
    },
    chat: {},
    signal: new AbortController().signal,
    steering: { generation: 0 },
    observations: [],
    callLimit: 2,
    step: 0,
    emit() {},
    finish: { reject: t.mock.fn() },
  }
  active.set('fixture-session', run)
  const logs = []
  t.mock.method(console, 'error', (...values) => logs.push(values.join(' ')))
  const response = await fetch(control.origin + '/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-studio-token': control.token,
      'x-studio-session': 'fixture-session',
    },
    body: JSON.stringify({ model: 'fixture-model', messages: [], tools: [] }),
  })
  const result = await response.json()
  assert.equal(response.status, 400)
  assert.match(result.error.message, /HTTP 422/)
  assert.match(result.error.message, /Invalid model request/)
  assert.doesNotMatch(result.error.message, /provider-secret-for-fixture/)
  assert.equal(run.failure, result.error.message)
  assert.equal(run.finish.reject.mock.callCount(), 1)
  assert.equal(run.finish.reject.mock.calls[0].arguments[0].message, run.failure)
  assert.match(logs.join('\n'), /Studio model request failed/)
  assert.match(logs.join('\n'), /HTTP 422/)
  assert.doesNotMatch(logs.join('\n'), /provider-secret-for-fixture/)
})
