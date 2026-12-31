const { test } = require('node:test')
const assert = require('node:assert/strict')
const { modelCallLimit } = require('../main/agent.cjs')
const { isAbliteratedModel } = require('../main/shared/model-access.cjs')

test('Limitless removes Studio call ceilings but keeps the user model-call budget', () => {
  assert.equal(modelCallLimit('Run the task.', { limitless: true, child: true }), Infinity)
  assert.equal(
    modelCallLimit('Run the task.\nMax model calls: 7', {
      limitless: true,
      unattendedEdits: true,
    }),
    7
  )
  assert.equal(modelCallLimit('Run the task.', { child: true }), 6)
  assert.equal(modelCallLimit('Run the task.', { unattendedEdits: true }), 30)
})

test('the shared model gate identifies abliterated models by the existing identity fields', () => {
  assert.equal(isAbliteratedModel('openkey/abliterated-qwen'), true)
  assert.equal(isAbliteratedModel({ id: 'base', upstreamModel: 'uncensored-model-v2' }), true)
  assert.equal(isAbliteratedModel({ id: 'base', name: 'Ordinary model' }), false)
})
