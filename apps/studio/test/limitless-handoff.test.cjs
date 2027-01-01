const test = require('node:test')
const assert = require('node:assert/strict')
const {
  clampHandoffAt,
  normalizeLimitlessHandoff,
  chooseHandoffModel,
} = require('../main/shared/limitless-handoff.cjs')

test('Limitless handoff threshold is clamped to 100K–200K tokens', () => {
  assert.equal(clampHandoffAt(1), 100000)
  assert.equal(clampHandoffAt(150000), 150000)
  assert.equal(clampHandoffAt(300000), 200000)
  assert.equal(clampHandoffAt('invalid'), 150000)
  assert.deepEqual(normalizeLimitlessHandoff({ model: 'bad model', at: 90000 }), {
    model: 'auto',
    at: 100000,
  })
})

test('Auto handoff prefers the largest ChatGPT context, then Claude, OpenKey Auto, and largest vault model', () => {
  const rows = [
    { id: 'largest', model: 'general-large', context: 900000 },
    { id: 'openkey-auto', model: 'openkey/auto', payAsYouGo: true, context: 100000 },
    { id: 'claude', model: 'claude-sonnet-4', protocol: 'messages', context: 300000 },
    { id: 'chatgpt-small', model: 'gpt-4o', protocol: 'chatgpt', context: 220000 },
    { id: 'chatgpt-large', model: 'gpt-5', protocol: 'chatgpt', context: 400000 },
    { id: 'abliterated', model: 'abliterated-gpt', protocol: 'chatgpt', context: 1000000 },
  ]

  assert.equal(chooseHandoffModel(rows).id, 'chatgpt-large')
  assert.equal(chooseHandoffModel(rows.filter((row) => row.protocol !== 'chatgpt')).id, 'claude')
  assert.equal(chooseHandoffModel(rows.filter((row) => row.id !== 'claude' && !row.protocol)).id, 'openkey-auto')
  assert.equal(chooseHandoffModel(rows.filter((row) => row.id !== 'claude' && row.id !== 'openkey-auto' && !row.protocol)).id, 'largest')
  assert.equal(chooseHandoffModel(rows, 'largest').id, 'largest')
  assert.equal(chooseHandoffModel([rows.at(-1)], 'abliterated'), null)
})
