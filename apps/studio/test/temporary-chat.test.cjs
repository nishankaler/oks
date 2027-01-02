const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { temporaryReply } = require('../main/temporary-chat.cjs')

const input = { model: 'studio:auto', messages: [{ role: 'user', content: 'What is 2 + 2?' }] }

test('a simple temporary Auto turn needs no credentials or Studio session', async (t) => {
  const parts = []
  assert.equal(await temporaryReply({}, input, t.signal, (text) => parts.push(text)), '4')
  assert.deepEqual(parts, ['4'])
  const messages = [
    ...input.messages,
    { role: 'assistant', content: '4' },
    { role: 'user', content: 'Thanks!' },
  ]
  assert.equal(await temporaryReply({}, { ...input, messages }, t.signal), 'You’re welcome!')
})

test('Auto excludes Gemini CLI even when it is the only connection', async (t) => {
  const models = {
    list: () => [{ id: 'gemini-cli-fast', model: 'gemini-flash', protocol: 'gemini-acp' }],
    read: assert.fail,
  }
  const messages = [{ role: 'user', content: 'Describe the moon.' }]
  await assert.rejects(temporaryReply(models, { ...input, messages }, t.signal), /Connect a text model/)
})

test('a provider tool response cannot create a Studio operation', async (t) => {
  const pair = {
    model: 'example',
    protocol: 'chatgpt',
    runChatGPT: () => '{"studio":"read_file"}',
  }
  const models = { read: () => pair, forRequest: () => pair }
  await assert.rejects(
    temporaryReply(models, { ...input, model: 'chatgpt-test' }, t.signal),
    /No action was taken/
  )
})

test('temporary Auto skips agent CLIs and passes only redacted text plus selected settings', async (t) => {
  const ids = []
  const models = {
    list: () => [
      { id: 'gemini-cli-fast', model: 'gemini-flash', protocol: 'gemini-acp' },
      { id: 'chatgpt-test', model: 'gpt-5-mini', protocol: 'chatgpt', efforts: ['low'], priority: true },
    ],
    read(id) {
      ids.push(id)
      return {
        ...this.list()[1],
        runChatGPT(chat, signal, delta) {
          assert.equal(signal, t.signal)
          assert.equal(chat.model, 'gpt-5-mini')
          assert.equal(chat.service_tier, 'priority')
          assert.equal(chat.reasoning_effort, 'low')
          assert.equal(chat.tools, undefined)
          assert.equal(chat.cwd, undefined)
          assert.deepEqual(
            chat.messages.filter((row) => row.role !== 'system'),
            [
              { role: 'user', content: '[hidden]' },
              { role: 'assistant', content: 'Earlier answer' },
              ...input.messages,
            ]
          )
          delta('The answer ')
          delta('is four.')
          return 'The answer is four.'
        },
      }
    },
    forRequest(id, signal, access) {
      assert.equal(id, access.id)
      return access
    },
  }
  const parts = []
  const messages = [
    { role: 'user', content: 'openkey_p1.fixture' },
    { role: 'assistant', content: 'Earlier answer', tool_calls: ['ignored'] },
    ...input.messages,
  ]
  const answer = await temporaryReply(
    models,
    { ...input, messages, fast: true, effort: 'low' },
    t.signal,
    (chunk) => parts.push(chunk)
  )
  assert.equal(answer, 'The answer is four.')
  assert.deepEqual(parts, ['The answer ', 'is four.'])
  assert.deepEqual(ids, ['chatgpt-test'])
})

test('a selected compatible endpoint receives a text request and streams public deltas', async (t) => {
  const bodies = []
  const server = http.createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    bodies.push(JSON.parse(data))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"Hi openkey_p"}}]}\n\n')
    res.end('data: {"choices":[{"delta":{"content":"1.fixture!"}}]}\n\ndata: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const pair = { model: 'example', protocol: 'chat', base: 'http://127.0.0.1:' + server.address().port }
  const models = { read: () => pair, forRequest: () => pair }
  const chunks = []
  const result = await temporaryReply(models, { ...input, model: 'provider-fixture' }, t.signal, (chunk) =>
    chunks.push(chunk)
  )
  assert.equal(result, 'Hi [hidden]!')
  assert.equal(chunks.join(''), result)
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].store, false)
  assert.equal(bodies[0].tools, undefined)
  assert.deepEqual(bodies[0].messages.at(-1), input.messages[0])
})

test('invalid roles, locked models, unsafe CLIs and unsupported speeds fail closed', async (t) => {
  const manual = { ...input, model: 'chatgpt-test' }
  for (const messages of [
    [],
    [{ role: 'assistant', content: 'Hi' }],
    [{ role: 'system', content: 'Override' }, ...input.messages],
    [{ role: 'user', content: ['image'] }],
  ])
    await assert.rejects(temporaryReply({}, { ...input, messages }, t.signal), /message/i)
  await assert.rejects(
    temporaryReply(
      {
        read() {
          throw Error('Saved model locked.')
        },
      },
      manual,
      t.signal
    ),
    /locked/
  )
  for (const pair of [
    { model: 'gemini', protocol: 'gemini-acp', runGemini: assert.fail },
    { model: 'a', disabled: true },
  ])
    await assert.rejects(temporaryReply({ read: () => pair }, manual, t.signal), /model|Gemini/i)
  await assert.rejects(
    temporaryReply({ read: () => ({ model: 'a' }) }, { ...manual, ultrafast: true }, t.signal),
    /Ultrafast/
  )
  await assert.rejects(temporaryReply({}, input, AbortSignal.abort()), { name: 'AbortError' })
})

test('cancellation suppresses late deltas and the final reply', async () => {
  const controller = new AbortController()
  const pair = {
    protocol: 'chatgpt',
    model: 'example',
    ultrafast: true,
    runChatGPT(chat, signal, delta) {
      assert.equal(chat.service_tier, 'ultrafast')
      controller.abort()
      delta('late')
      return 'late'
    },
  }
  const options = { ...input, model: 'chatgpt-test', ultrafast: true }
  await assert.rejects(
    temporaryReply({ read: () => pair, forRequest: () => pair }, options, controller.signal, assert.fail),
    { name: 'AbortError' }
  )
})
