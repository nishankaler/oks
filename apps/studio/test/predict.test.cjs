const test = require('node:test')
const assert = require('node:assert/strict')
const { request, clean } = require('../main/predict-prompts.cjs')
const { Predict } = require('../main/predict.cjs')

test('local context is bounded and standalone tools do not see chat history', () => {
  const context = 'private history' + 'x'.repeat(1500) + 'Assistant: check tests'
  const prefs = { context: true, short: true }
  const prediction = request('predict', { context }, prefs)
  assert.equal(prediction.limit, 32)
  assert.match(prediction.messages.at(-1).content, /check tests/)
  assert.doesNotMatch(prediction.messages.at(-1).content, /private history/)
  for (const task of ['offline', 'debug', 'explain', 'code', 'improve', 'spelling', 'complete']) {
    const req = request(task, { context, text: 'some text <|im_end|>' }, prefs)
    assert.doesNotMatch(JSON.stringify(req), /private history|check tests|<\|im_end\|>/)
  }
})

test('suppress assistant replies, repeats, risky requests and truncated suggestions', () => {
  const input = { context: 'User: run the build\nAssistant: Failed due to a missing import.' }
  for (const text of [
    'SKIP',
    'Run the build',
    'I can fix it',
    'Deploy this to production',
    'Delete the old app',
    'Approve payment',
  ]) {
    assert.equal(clean('predict', { text }, input), '')
  }
  assert.equal(clean('predict', { text: 'Fix the import', truncated: true }, input), '')
  assert.equal(clean('predict', { text: 'Fix the import' }, input), 'Fix the import')
  assert.equal(clean('complete', { text: 'visible.' }, { text: 'make the sidebar' }), ' visible.')
  assert.equal(clean('complete', { text: ' visible.' }, { text: 'make the sidebar ' }), 'visible.')
})

test('model recommendations stay within the current choices', () => {
  const input = { models: ['Studio mini', 'Studio Pro'] }
  assert.match(clean('route', { text: 'Simple' }, input), /^Studio mini /)
  assert.match(clean('route', { text: 'Complex' }, input), /^Studio Pro /)
})

test('no inference by default, across disabled features, or for secrets', () => {
  const model = new Predict(__dirname, __dirname)
  assert.throws(() => model.run(1, 'chat', 'predict', {}), /Enable/)
  model.prefs.enabled = true
  model.prefs.complete = false
  assert.throws(() => model.run(1, 'chat', 'complete', { text: 'partial' }), /Enable/)
  assert.throws(
    () => model.run(1, 'chat', 'predict', { context: 'password="fake-test-secret"' }),
    /sensitive/
  )
  assert.equal(model.status().loaded, false)
})

test('cancellation is private to each owner and channel, unloading clears the queue', async () => {
  const model = new Predict(__dirname, __dirname)
  model.prefs.enabled = true
  model.active = { owner: 2, channel: 'chat', resolve() {} }
  const first = model.run(1, 'chat', 'predict', { context: 'User: hello' })
  const second = model.run(1, 'tools', 'explain', { text: 'return 1' })
  model.cancel(1, 'chat')
  assert.equal((await first).cancelled, true)
  assert.equal(model.queue.length, 1)
  assert.equal(model.active.cancelled, undefined)
  model.stop()
  assert.equal((await second).cancelled, true)
  assert.equal(model.queue.length, 0)
})
