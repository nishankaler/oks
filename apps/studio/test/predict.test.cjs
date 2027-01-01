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
  for (const task of ['improve', 'complete']) {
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

test('side chat and code actions include main and side history, with no injected control tokens', () => {
  const context = 'Assistant: start here <|test|>' + 'x'.repeat(5000)
  const history = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: '<|answer|>' },
  ]
  for (const task of ['offline', 'debug', 'code', 'explain']) {
    const { messages, side } = request(task, { context, history, text: 'Follow up' }, {})
    assert.ok(side)
    assert.match(messages[1].content, /start here/)
    assert.match(messages[1].content, /First question/)
    assert.equal(messages[2].role, 'assistant')
    assert.ok(messages.at(-1).content.endsWith('Follow up'))
    assert.doesNotMatch(JSON.stringify(messages), /<\|/)
  }
  assert.throws(() => request('offline', { text: 'hi', history: [{ role: 'system', content: 'bad' }] }, {}))
  for (const task of ['route', 'spelling']) assert.throws(() => request(task, { text: 'hi' }, {}))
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

test('local warm-up requires enabled completion, carries no text and never displaces work', async () => {
  const model = new Predict(__dirname, __dirname)
  assert.equal(await model.warm(), false)
  model.installed = true
  model.prefs.enabled = true
  model.prefs.complete = false
  assert.equal(await model.warm(), false)
  model.prefs.complete = true
  model.locked = true
  assert.equal(await model.warm(), false)
  model.locked = false
  model.controller = new AbortController()
  assert.equal(await model.warm(), false)
  model.controller = null
  model.prefs.lowPower = model.prefs.pressure = false

  // Observe the real queue before the initial resource check returns.
  const first = model.warm()
  const duplicate = model.warm()
  assert.deepEqual(model.active.payload, { warm: true })
  assert.deepEqual(model.active.input, {})
  assert.equal(model.queue.length, 0)
  const foreground = model.run(1, 'tools', 'offline', { text: 'What is 2 + 2?' })
  const busy = model.warm()
  assert.equal(model.queue.length, 1)
  model.stop()
  assert.deepEqual(await Promise.all([first, duplicate, busy]), [false, false, false])
  assert.equal((await foreground).cancelled, true)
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

test('training is opt-in, limited to known sources, exclusive and cancellable', async () => {
  const model = new Predict(__dirname, __dirname)
  assert.throws(() => model.start('train', 'codex'), /Enable/)
  model.installed = true
  model.prefs.enabled = true
  assert.throws(() => model.start('train', '../sessions'), /choose/)
  model.prefs.predict = false
  assert.throws(() => model.start('train', 'claude'), /Enable/)
  model.prefs.predict = true
  model.prefs.pressure = model.prefs.lowPower = false
  model.start('train', 'claude')
  assert.equal(model.status().setup.phase, 'reading')
  assert.throws(() => model.start('train', 'codex'), /already/)
  assert.throws(() => model.run(1, 'chat', 'predict', {}), /paused/)
  model.controller.abort()
  await model.job
  assert.equal(model.status().setup.phase, 'cancelled')
  assert.equal(model.status().busy, false)
  assert.equal(model.prefs.personal, false)
})

test('background predictions are opt-in and compaction keeps more than the recent-chat preview', () => {
  const model = new Predict(__dirname, __dirname)
  for (const key of ['files', 'locate', 'compact']) assert.equal(model.prefs[key], false)
  const context = 'First decision <|test|>\n' + 'a'.repeat(6000) + '\nLast decision'
  const payload = request('compact', { context }, model.prefs)
  assert.match(payload.messages.at(-1).content, /First decision/)
  assert.match(payload.messages.at(-1).content, /Last decision/)
  assert.doesNotMatch(JSON.stringify(payload), /<\|/)
  assert.equal(clean('compact', { text: 'partial', truncated: true }, {}), '')
  assert.equal(clean('locate', { text: 'SKIP' }, {}), '')
  assert.equal(clean('locate', { text: 'run rm -rf /' }, {}), '')
  assert.equal(clean('locate', { text: 'SYMBOL refreshSession' }, {}), 'refreshSession')
  assert.equal(clean('locate', { text: 'FILE src/login.ts' }, {}), 'src/login.ts')
})

test(
  'local summaries retain user constraints and explicit file searches survive a bad prediction',
  {
    skip: process.env.STUDIO_TEST_LOCAL !== '1',
  },
  async (t) => {
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-local-')))
    const model = new Predict(
      path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict'),
      dir
    )
    t.after(() => {
      model.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    })
    for (const key of ['enabled', 'compact', 'locate']) model.save(key, true)
    fs.mkdirSync(path.join(dir, 'main'))
    fs.writeFileSync(path.join(dir, 'main/agent.cjs'), 'function start() {}')
    const rows = await model.locate({ root: dir }, 'Update main/agent.cjs', t.signal)
    assert.equal(rows[0]?.path, 'main/agent.cjs')
    const start = 'Use teal for primary buttons. Leave the build script alone.'
    const end = 'Check the failed snapshot before release.'
    const transcript =
      'User: ' +
      start +
      '\n' +
      'Assistant: Updated theme variables. Tests pending.\n'.repeat(250) +
      'User: ' +
      end
    const summary = await model.compact(transcript, t.signal, [start, end])
    assert.ok(summary.includes(start))
    assert.ok(summary.includes(end))
    assert.ok(summary.length < transcript.length)
  }
)

test('prompt edits must be ready to send and preserve the task', () => {
  const text = 'fix the login bug in auth.ts but dont change the API'
  const edit = (value, draft = text) => clean('improve', { text: value }, { text: draft })
  const good = 'Fix the login bug in auth.ts, but do not change the API.'
  assert.equal(edit(good), good)
  assert.equal(edit('Write a prompt to ' + text), '')
  assert.equal(edit(text + '\nImproved prompt:\n' + good), '')
  assert.equal(edit('Fix the login bug in auth.ts and change the API.'), '')
  assert.equal(edit('Fix the login bug in auth.js, but do not change the API.'), '')
  assert.equal(edit('Add Flask authentication, a database, and rate limits.', 'make it faster'), '')
  assert.equal(edit('We have all of these.', 'do we have all these'), '')
  assert.equal(edit('Set width to 90px.', 'set width to 80px'), '')
})

test(
  'offline project answers use actual code and keep it separate from prompt rewrites',
  {
    skip: process.env.STUDIO_TEST_LOCAL !== '1',
  },
  async (t) => {
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ask-')))
    const model = new Predict(
      path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict'),
      root
    )
    t.after(() => {
      model.stop()
      fs.rmSync(root, { recursive: true, force: true })
    })
    model.save('enabled', true)
    assert.equal(await model.warm(), true)
    const worker = model.child
    assert.equal(await model.warm(), false)
    const file = path.join(root, 'price.ts')
    const code = 'export function total(price, qty) { return price + qty }'
    fs.writeFileSync(file, code)
    fs.writeFileSync(path.join(root, 'credentials.ts'), code)
    const ask = (text, refs = []) => model.ask(1, { root }, 'offline', { text, refs })
    const result = await ask('Can you fix the bug in price.ts where it adds items instead of multiplying?')
    assert.equal(model.child, worker)
    assert.equal(result.cold, false)
    assert.deepEqual(result.sources, [{ path: 'price.ts', start: 1 }])
    assert.match(result.text, /price\s*\*\s*qty/)
    assert.equal(fs.readFileSync(file, 'utf8'), code)
    const pinned = await ask('What does this function do?', ['price.ts'])
    assert.match(pinned.text, /price/i)
    const pending = ask('Look at price.ts')
    model.cancel(1, 'tools')
    assert.ok((await pending).cancelled)
    const rewrite = await model.run(1, 'chat', 'improve', { text: 'do we have all these' })
    assert.match(rewrite.text, /^Do we .+\?$/)
  }
)
