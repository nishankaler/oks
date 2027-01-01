const test = require('node:test')
const assert = require('node:assert/strict')
const { routeDifficulty, chooseAutoRow } = require('../main/shared/auto-route.cjs')

const route = (text, tools = 0, effort = 'default') =>
  routeDifficulty([{ role: 'user', content: text }], tools, effort)

test('Studio Auto classifies quick, standard, and deep requests', () => {
  assert.equal(route('hi').tier, 'quick')
  assert.equal(route('debug this crash').tier, 'deep')
  assert.equal(route('x'.repeat(72003)).tier, 'deep')
  assert.equal(
    routeDifficulty(
      [
        { role: 'assistant', content: 'x'.repeat(72003) },
        { role: 'user', content: 'hi' },
      ],
      0
    ).tier,
    'deep'
  )
  assert.equal(route('question', 10).tier, 'deep')
  assert.equal(route('x'.repeat(600)).tier, 'standard')
  assert.equal(route('ordinary', 0, 'high').tier, 'deep')
  assert.equal(route('```\n' + 'line\n'.repeat(41) + '```').tier, 'deep')
})

test('Studio Auto orders eligible rows by tier, plan, and cost', () => {
  const rows = [
    { id: 'metered-mini', model: 'gpt-5-mini', context: 400000, input: 2, output: 1 },
    { id: 'cheap-haiku', model: 'claude-3-haiku', context: 400000, input: 1, output: 1 },
    { id: 'chatgpt-mini', model: 'gpt-5-mini', protocol: 'chatgpt', context: 400000, input: 100, output: 100 },
    { id: 'local-mini', model: 'gpt-5-mini', local: true, context: 400000, input: 100, output: 100 },
    { id: 'strong', model: 'gpt-5', context: 400000, input: 5, output: 4 },
    { id: 'abliterated', model: 'abliterated-gpt-5', context: 500000, input: 0, output: 0 },
    { id: 'small', model: 'gpt-5', context: 8000, input: 0, output: 0 },
  ]
  assert.equal(chooseAutoRow(rows, route('hi')).id, 'chatgpt-mini')
  assert.equal(
    chooseAutoRow(rows.filter((row) => !row.local && row.protocol !== 'chatgpt'), route('hi')).id,
    'cheap-haiku'
  )
  assert.equal(chooseAutoRow(rows, route('debug this crash')).id, 'strong')
  assert.equal(
    chooseAutoRow(rows.filter((row) => !row.local), route('hi')).id,
    'chatgpt-mini'
  )
  assert.equal(
    chooseAutoRow(
      [
        { id: 'openkey-auto', model: 'openkey/auto', context: 10000, input: 0, output: 0 },
        { id: 'standard', model: 'gpt-4o', context: 10000, input: 5, output: 5 },
      ],
      route('x'.repeat(600))
    ).id,
    'standard'
  )
  assert.equal(chooseAutoRow(rows, route('x'.repeat(72000))).id, 'strong')
  assert.equal(chooseAutoRow(rows.filter((row) => row.id === 'abliterated'), route('hi')), null)
  assert.equal(chooseAutoRow([], route('hi')), null)
})

test('Studio Auto ignores ChatGPT local-login metadata when choosing quick families', () => {
  const rows = [
    {
      id: 'chatgpt-gpt-5',
      model: 'gpt-5',
      protocol: 'chatgpt',
      local: true,
      context: 400000,
      input: 1,
      output: 1,
    },
    {
      id: 'chatgpt-gpt-5-mini',
      model: 'gpt-5-mini',
      protocol: 'chatgpt',
      context: 400000,
      input: 100,
      output: 100,
    },
  ]
  assert.equal(chooseAutoRow(rows, route('hi')).id, 'chatgpt-gpt-5-mini')
})

test('Studio Auto allows unknown context only under 32K required context and ranks it last', () => {
  assert.equal(
    chooseAutoRow([{ id: 'unknown', model: 'gpt-4o' }], route('hi')).id,
    'unknown'
  )
  assert.equal(chooseAutoRow([{ id: 'unknown', model: 'gpt-4o' }], route('x'.repeat(120000))), null)
  assert.equal(
    chooseAutoRow(
      [
        {
          id: 'unknown-mini',
          model: 'gpt-5-mini',
          protocol: 'chatgpt',
          input: 0,
          output: 0,
        },
        {
          id: 'known-mini',
          model: 'gpt-5-mini',
          protocol: 'chatgpt',
          context: 32000,
          input: 100,
          output: 100,
        },
      ],
      route('hi')
    ).id,
    'known-mini'
  )
})
