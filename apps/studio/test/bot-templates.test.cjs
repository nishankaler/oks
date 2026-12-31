const { test } = require('node:test')
const assert = require('node:assert/strict')
const { blank, rules, templates } = require('../src/bot-templates.mjs')
const { customInk, inks, outlines } = require('../src/account-records.mjs')

test('bot templates have valid appearances and rule IDs', () => {
  assert.equal(templates.length, 10)
  assert.deepEqual(blank, {
    name: '',
    instructions: '',
    appearance: '',
    rules: [],
    customRules: '',
    daily: 0,
    tags: [],
  })
  for (const template of templates) {
    const [shape, ink] = template.appearance.split('/')
    assert.ok(outlines.includes(shape), template.id)
    assert.ok(inks.includes(ink) || customInk(ink), template.id)
    assert.ok(template.name)
    assert.ok(template.instructions)
    assert.ok(template.rules.every((id) => Object.hasOwn(rules, id)), template.id)
  }
  assert.deepEqual(Object.keys(rules), [
    'ask-before-spending',
    'no-push-main',
    'tests-before-done',
    'small-changes',
    'explain-changes',
    'no-secrets',
    'stay-in-project',
    'notify-done',
  ])
})
