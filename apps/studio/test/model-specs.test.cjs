const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Models } = require('../main/models.cjs')
const { Vault } = require('../main/openkey.cjs')
const {
  declaredSpecs,
  modelSpecs,
  specLine,
  specFields,
  usageContext,
} = require('../main/shared/model-specs.cjs')
const fields = (raw) => Object.fromEntries(specFields(modelSpecs(raw)))
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
}
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-specs-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('provider metadata beats the bundled reference without copying arbitrary fields or prices', () => {
  const m = {
    id: 'openai/gpt-5.4',
    context_length: 128000,
    max_output_tokens: 8192,
    details: { parameter_size: '32B', label: 'hidden' },
    active_parameters: '3B',
    architecture: { input_modalities: ['image', 'text', 'hidden'], output_modalities: ['text'] },
    supported_parameters: ['temperature', 'top_p', 'top_p', 'hidden'],
    apiKey: 'hidden',
    input: 4,
    output: 12,
  }
  assert.deepEqual(declaredSpecs(m), {
    parameters: 32e9,
    activeParameters: 3e9,
    context: 128000,
    maxOutput: 8192,
    inputs: ['image', 'text'],
    outputs: ['text'],
    options: ['temperature', 'top_p'],
  })
  assert.equal(specLine(modelSpecs(m)), '32B params · 128K context · 8.2K output')
  assert.equal(fields(m).Parameters, '32B total · 3B active')
  assert.equal(fields(m)['Max output'], '8,192 tokens')
  assert.equal(fields(m)['Max input'], undefined)
  assert.doesNotMatch(JSON.stringify(fields(m)), /hidden/)
  assert.deepEqual(
    declaredSpecs({
      input: 3,
      output: 10,
      context: -4,
      max_output_tokens: Infinity,
      parameter_count: '4B unknown',
      inputs: { text: true },
    }),
    {}
  )
})

test('model cards, exact provider IDs and size suffixes fill gaps while unknowns stay visible', () => {
  assert.equal(fields('qwen/qwen4-35b-a3b').Parameters, '35B total · 3B active')
  assert.equal(fields('local/example-8b-instruct').Parameters, '8B')
  assert.equal(fields('deepseek-v4.1-flash').Parameters, 'Not reported')
  assert.match(fields('deepseek-v4.1-flash').Details, /8B active for prefill/)
  assert.equal(fields('openai/gpt-5.4').Parameters, 'Not reported')
  assert.equal(fields('openai/gpt-5.4')['Context window'], '1,050,000 tokens')
  assert.equal(fields('custom/gpt-5.4')['Context window'], 'Not reported')
  assert.equal(fields('gpt-5.4-private')['Context window'], 'Not reported')
  assert.equal(
    fields({ model: 'gpt-5.4', protocol: 'chatgpt', efforts: ['low'] })['Supported settings'],
    'reasoning_effort'
  )
  assert.equal(specLine(modelSpecs('__proto__')), 'Specs unavailable')
  assert.equal(specLine(modelSpecs({ id: 'photo', type: 'Image', output: 33 })), 'Image output')
  assert.equal(fields('text-embedding-3-small')['Max input'], '8,192 tokens')
  assert.equal(fields('text-embedding-3-small')['Max output'], undefined)
  assert.equal(fields('text-embedding-3-small').Output, 'Embedding')
})

test('only the last context report contributes to window usage, including thinking when reported', () => {
  const model = { id: 'key-test', model: 'gpt-5.4' }
  assert.deepEqual(usageContext(model, { prompt_tokens: 25, completion_tokens: 10, total_tokens: 50 }), {
    model: model.id,
    used: 50,
    size: 1050000,
    reported: false,
  })
  assert.deepEqual(
    usageContext(model, { total_tokens: 64000, context_tokens: 34, modelContextWindow: 123456 }),
    { model: model.id, used: 34, size: 123456, reported: true }
  )
  assert.deepEqual(usageContext({ id: 'custom' }, { prompt_tokens: 12, completion_tokens: 4 }), {
    model: 'custom',
    used: 16,
    reported: false,
  })
  assert.equal(usageContext(model, { completion_tokens: 27 }), undefined)
})

test('discovered limits are scoped to the exact endpoint, protocol and ID and survive reopening', async (t) => {
  const dir = folder(t)
  const make = () => new Models(dir, storage, { list: () => [] })
  const store = make(),
    allow = async () => true
  const params = {
    protocol: 'gemini',
    base: 'https://fixture.test/v1',
    key: 'example',
    model: 'unit',
    label: 'Fixture',
  }
  t.mock.method(global, 'fetch', async () =>
    Response.json({
      models: [
        { name: 'models/unit', inputTokenLimit: 32000, outputTokenLimit: 4096, secret: 'hidden' },
        { name: 'models/example-private' },
        { name: 'models/plain' },
      ],
    })
  )
  const found = await store.discover(params, allow, true)
  assert.deepEqual(found, [
    { id: 'plain', specs: {} },
    { id: 'unit', specs: { maxInput: 32000, maxOutput: 4096 } },
  ])
  const { id } = await store.add(params, allow)
  assert.deepEqual(make().read(id).specs, found[1].specs)
  assert.deepEqual(make().list()[0].specs, found[1].specs)
  assert.doesNotMatch(fs.readFileSync(store.file, 'utf8'), /hidden/)
  for (const diff of [{ base: 'https://other.test' }, { protocol: 'chat' }, { model: 'custom' }]) {
    const second = await store.add({ ...params, ...diff }, allow)
    assert.equal(store.read(second.id).specs, undefined)
  }
})

test('OpenKey discovery uses fresh provider limits for the exact saved model', async (t) => {
  const dir = folder(t),
    store = new Vault(dir, storage)
  let length = 16384
  t.mock.method(global, 'fetch', async (url) => {
    assert.equal(url, 'https://openkey.site/v1/models')
    return Response.json({
      data: [{ id: 'unit', context_length: length, max_output_tokens: 4096, private: 'hidden' }],
    })
  })
  const { keys } = await store.add('ok_live_p1.' + 'a'.repeat(80), 'Fixture')
  assert.deepEqual(keys[0].specs, { context: 16384, maxOutput: 4096 })
  length = 65536
  await store.unlock(keys[0].id)
  const pair = await store.verify(keys[0].id)
  assert.equal(pair.specs.context, 65536)
  assert.deepEqual(store.list()[0].specs, pair.specs)
  assert.doesNotMatch(JSON.stringify(store.list()), /hidden|ok_live_p1/)
})

test('reference limits stay scoped by model and provider, and variable host numbers never fill the gauge', () => {
  const key = { id: 'key-1', model: 'deepseek-v4-pro' }
  assert.equal(modelSpecs(key).context, 1000000)
  assert.equal(modelSpecs({ ...key, id: 'provider-2', base: 'https://example.test/v1' }).context, 1048576)
  assert.equal(modelSpecs({ ...key, specs: { context: 32000 } }).context, 32000)
  const variant = { id: 'custom', model: 'glm-5.3-uncensored' }
  assert.equal(usageContext(variant, { total_tokens: 400 }).size, undefined)
  assert.match(specLine(modelSpecs(variant)), /context elsewhere/)
  assert.equal(modelSpecs({ ...variant, context: 14000 }).alternatives, undefined)
  assert.equal(modelSpecs({ model: 'custom', max_input_tokens: 6000, max_tokens: 1024 }).maxOutput, 1024)
  assert.match(specLine(modelSpecs('deepseek-r1')), /671B params/)
})
test('a browsed catalog improves matching OpenKey models without sharing the model list or credentials', (t) => {
  const store = new Vault(folder(t), storage)
  store.keys = [{ id: 'key-a', label: 'A', model: 'alpha' }]
  const models = [
    { id: 'alpha', context: 1000, private: 'secret' },
    { id: 'beta', context: 3000 },
  ]
  assert.equal(store.rememberCatalog(models), true)
  assert.equal(store.rememberCatalog(models), false)
  assert.deepEqual(store.list()[0].specs, { context: 1000 })
  assert.doesNotMatch(JSON.stringify(store.list()), /secret|beta/)
  assert.equal(store.rememberCatalog([]), true)
  assert.equal(store.list()[0].specs, undefined)
})
