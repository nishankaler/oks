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

test('Auto prefers a connected loopback provider for quick text only, never a local login flag', () => {
  const rows = [
    { id: 'remote', model: 'gpt-5-mini', protocol: 'chatgpt', context: 200000, local: true },
    { id: 'strong', model: 'gpt-5', protocol: 'chatgpt', context: 200000 },
    { id: 'similar', model: 'small', base: 'https://localhost.example.com/v1', context: 32000 },
    { id: 'on-device', model: 'small', base: 'http://127.0.0.1:11434/v1', context: 8192 },
  ]
  assert.equal(chooseAutoRow(rows, route('hi')).id, 'on-device')
  assert.equal(chooseAutoRow(rows, { ...route('hi'), tools: 1 }).id, 'remote')
  assert.equal(chooseAutoRow(rows, { ...route('hi'), images: true }).id, 'remote')
  assert.equal(chooseAutoRow(rows.slice(0, 3), route('hi')).id, 'remote')
  assert.equal(chooseAutoRow(rows, route('implement sorting')).id, 'strong')
  assert.equal(chooseAutoRow(rows, route('query', 8)).id, 'strong')
  assert.equal(chooseAutoRow(rows, route('hello', 0, 'high'), 'high'), null)
})

test('Auto respects input limits, explicit tool exclusions and requested image and speed support', () => {
  const rows = [
    { id: 'small', model: 'small', specs: { context: 32000, maxInput: 100 } },
    { id: 'basic', model: 'basic', context: 32000, inputs: ['text'], capabilities: { tools: false } },
    { id: 'multimodal', model: 'multimodal', context: 32000, inputs: ['text', 'image'], ultrafast: true },
  ]
  const query = route('x'.repeat(600), 1)
  assert.equal(chooseAutoRow(rows, query).id, 'multimodal')
  assert.equal(chooseAutoRow(rows, { ...query, images: true }).id, 'multimodal')
  assert.equal(chooseAutoRow(rows, { ...route('hi'), ultrafast: true }).id, 'multimodal')
  assert.equal(chooseAutoRow([rows[1]], { ...route('hi'), images: true }), null)
  assert.equal(chooseAutoRow([rows[1]], route('hi')).id, 'basic')
})

test('Auto respects provider usage and elevated effort even on a short follow-up', () => {
  for (const level of ['xhigh', 'max', 'ultra', 'persistent'])
    assert.equal(route('hi', 0, level).tier, 'deep')
  const follow = routeDifficulty([{ role: 'user', content: 'go on!' }], 0, 'default', 96000)
  assert.equal(follow.tokens, 96002)
  assert.equal(follow.tier, 'deep')
  assert.equal(chooseAutoRow([{ id: 'tiny', specs: { context: 64000 } }], follow), null)
})
