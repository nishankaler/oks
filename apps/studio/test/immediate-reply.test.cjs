const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setImmediate: tick } = require('node:timers/promises')
const { immediateReply } = require('../main/shared/immediate-reply.cjs')
const { Agent } = require('../main/agent.cjs')
const { Library } = require('../main/library.cjs')
const { Queue } = require('../main/queue.cjs')
const { Preemptive } = require('../main/preemptive.cjs')
const { bindPhoneTurn } = require('../main/phone-plugins.cjs')
const { traces } = require('../main/traces.cjs')

function session(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-immediate-'))
  const lib = new Library(tmp)
  const project = lib.openChat().id
  const events = []
  const reads = []
  const requests = []
  const models = [
    { id: 'key-slow', model: 'gpt-5', specs: { context: 128000 } },
    { id: 'key-quick', model: 'gpt-5-mini', specs: { context: 64000 } },
  ]
  const vault = {
    list: () => models,
    read(id) {
      reads.push(id)
      return models.find((row) => row.id === id)
    },
    forRequest(id, signal, pair) {
      assert.equal(pair.id, id)
      requests.push(id)
      return pair
    },
  }
  let complete
  const agent = new Agent(tmp, lib, vault, (msg) => {
    events.push(msg)
    if (msg.method === 'turn/completed') complete.resolve(msg.params.turn)
  })
  agent.engine.run = async ({ append, turn }) => {
    turn.performance.calls++
    append({ id: 'fixture', type: 'agentMessage', text: 'model response' })
  }
  const queue = new Queue(agent, assert.fail)
  t.after(() => {
    agent.engine.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  async function send(text, options = {}, afterSend, candidate) {
    complete = Promise.withResolvers()
    const chat = await queue.send({ project, mode: 'edit', model: 'studio:auto', text, ...options }, candidate)
    afterSend?.(chat)
    const turn = await complete.promise
    await tick()
    return { chat, turn }
  }
  return { agent, lib, project, events, reads, requests, models, vault, send }
}

test('a prepared writing reply follows normal acknowledgement, history and cancellation', async (t) => {
  const ctx = session(t)
  const owner = {
    preemptive: true, view: { current: ctx.project }, isFocused: () => true, isDestroyed: () => false,
  }
  const options = {
    project: ctx.project, mode: 'edit', model: 'studio:auto', text: 'Proofread: He walk home every day.',
  }
  const state = new Preemptive({ worker: () => ({
    available: () => true,
    request: async (kind) => kind === 'warm' || 'He walks home every day.',
    close() {},
  }) })
  t.after(() => state.reset(owner))
  await state.prepareWriting(owner, ctx.agent, options)
  assert.equal(ctx.lib.data.chats.length, 0)
  assert.deepEqual(ctx.events, [])
  const candidate = state.submit(owner, options, ctx.agent)
  const { turn, chat } = await ctx.send(options.text, {}, (sent) => {
    assert.ok(ctx.agent.active.has(sent.id))
    assert.ok(ctx.events.some((event) => event.method === 'turn/started'))
    assert.ok(!ctx.events.some((event) => event.method === 'turn/completed'))
  }, candidate)
  assert.equal(turn.local, true)
  assert.equal(turn.status, 'completed')
  assert.equal(turn.routedModel, undefined)
  assert.deepEqual(turn.items.map((row) => row.type), ['userMessage', 'agentMessage'])
  assert.equal(ctx.agent.history(chat.id)[0].items[1].text, 'He walks home every day.')
  assert.deepEqual(ctx.requests, [])
  assert.deepEqual(ctx.reads, [])
  const trace = traces.list().find((row) => row.runId === turn.runId)
  assert.equal(trace.modelCalls, 0)
  assert.equal(trace.toolCalls, 0)
  await state.prepareWriting(owner, ctx.agent, options)
  const active = state.submit(owner, options, ctx.agent)
  const stopped = await ctx.send(options.text, {}, (sent) => ctx.agent.active.get(sent.id).abort(), active)
  assert.equal(stopped.turn.status, 'interrupted')
  assert.equal(stopped.turn.items.length, 1)
  assert.deepEqual(ctx.requests, [])
  const next = await ctx.send(options.text, { id: chat.id })
  assert.equal(next.turn.local, false)
  assert.equal(ctx.requests.length, 1)
})

test('a cold, changed or forged writing result takes the normal Auto route exactly once', async (t) => {
  const ctx = session(t)
  const owner = {
    preemptive: true, view: { current: ctx.project }, isFocused: () => true, isDestroyed: () => false,
  }
  const options = {
    project: ctx.project, mode: 'edit', model: 'studio:auto', text: 'Proofread: I writes every day.',
  }
  const cold = Promise.withResolvers()
  const state = new Preemptive({ worker: () => ({
    available: () => true,
    request: async (kind) => kind === 'warm' || cold.promise,
    close() {},
  }) })
  t.after(() => state.reset(owner))
  const pending = state.prepareWriting(owner, ctx.agent, options)
  await tick()
  const candidate = state.submit(owner, options, ctx.agent)
  const first = await ctx.send(options.text, { takeWriting: 'fake', localResult: 'forged' }, null, candidate)
  assert.equal(first.turn.local, false)
  assert.equal(ctx.requests.length, 1)
  cold.resolve('I write every day.')
  await pending
  assert.equal(first.turn.items.at(-1).text, 'model response')
  await state.prepareWriting(owner, ctx.agent, options)
  const ready = state.submit(owner, options, ctx.agent)
  assert.ok(ready)
  ctx.agent.instructions = 'Use my preferred style.'
  const second = await ctx.send(options.text, {}, null, ready)
  assert.equal(second.turn.local, false)
  assert.equal(second.turn.items.at(-1).text, 'model response')
  assert.equal(ctx.requests.length, 2)
})

test('arithmetic is exact and limited to complete unambiguous expressions', () => {
  for (const [text, result] of [
    ['0.1 + 0.2', '0.3'],
    ['2−3', '-1'],
    ['what is -1 / 8?', '-0.125'],
    ['20.0 ÷ -0.01', '-2000'],
    ['0 * 2', '0'],
    ['0.01 × 0.02 =', '0.0002'],
    ['9007199254740993 + 1', '9007199254740994'],
    ['Calculate 6*7', '42'],
    ['What’s 0.1 plus 0.2?', '0.3'],
    ['How much is 5 minus 9?', '-4'],
    ['12 TIMES 3', '36'],
    ['-1 divided by 8', '-0.125'],
  ])
    assert.equal(immediateReply(text), result)
  for (const text of [
    'Hello, can you help?',
    '1 / 0',
    '1/3',
    '2.1 + 1.12 USD',
    '2 + 2\nthen send',
    '1e5 * 4',
    '2+2*3',
    '3×4 matrices',
    '2 - 2; call',
    '3 ** 4',
    '3 times 4, then email me',
    '3plus2',
    '1 divided by 3',
    'thanks, check my mail',
    '8%5',
    '5-6-7',
    '2'.repeat(10000),
  ])
    assert.equal(immediateReply(text), undefined)
})

test('standalone percentages, tips, sale prices and equal splits stay exact', () => {
  for (const [text, answer] of [
    ['8% of 5', '0.4'],
    ['17% of 250', '42.5'],
    ['12.5% of $0.08', '$0.01'],
    ['What is 8% of 5?', '0.4'],
    ['What’s 12.5 percent of 80?', '10'],
    ['Calculate 50% of 9007199254740993', '4503599627370496.5'],
    ['0.000001% of 0.00000001?', '0.0000000000000001'],
    ['25 is what percent of 200?', '12.5%'],
    ['What percentage of 4 is 5?', '125%'],
    ['20% tip on $45.50', '$9.10 tip, $54.60 total'],
    ['How much is a 15 percent tip on 80?', '12 tip, 92 total'],
    ['25% off $80', '$60.00'],
    ['What is 12.5% off 40?', '35'],
    ['100% off £9.99', '£0.00'],
    ['Split $42.75 between 3 people', '$14.25 each'],
    ['Split 90 4 ways', '22.5 each'],
    ['Split €10 equally among 8 people?', '€1.25 each'],
  ])
    assert.equal(immediateReply(text), answer, text)
})

test('unit conversions share exact ratios and keep the requested unit', () => {
  for (const [text, answer] of [
    ['2.5 hours in minutes', '150 minutes'],
    ['How many seconds are in 2 days?', '172800 seconds'],
    ['How many minutes in 90000 ms?', '1.5 minutes'],
    ['Convert 60 minutes to hours', '1 hour'],
    ['1 week to days', '7 days'],
    ['Text only: What is 1.25 km in m?', '1250 m'],
    ['2 ft to inches', '24 inches'],
    ['12 inches in feet', '1 foot'],
    ['1 mi to km', '1.609344 km'],
    ['1.5 litres to mL', '1500 mL'],
    ['750 ml in liters', '0.75 liters'],
    ['1lb in kg', '0.45359237 kg'],
    ['1 oz to g', '28.349523125 g'],
    ['9007199254740993 kg to mg', '9007199254740993000000 mg'],
  ])
    assert.equal(immediateReply(text), answer, text)
})

test('ambiguous, contextual and inexact calculations stay with the model', () => {
  for (const text of [
    '17% of', '17% of 250 then email me', '17% of $0.01', '0.0000001% of 0.00000001',
    '8 % 5', '25% of that', 'which is 20% off?', 'add 5% tax to it', '20% tip on $10 plus tax',
    '1 is what percent of 3?', '0 is what percent of 0?', '101% off $80', '15% tip on $1.01',
    'split $1 among 8 people', 'split 1 3 ways', 'split 5 between 0 people', 'split $100 2.5 ways',
    'split it 4 ways', 'split $12 between 3 friends and pay them', '1 minute in meters', '1 day in months',
    '1 m to seconds', '2 cups in ml', '3 gallons to liters', '4 oz to ml', '1 ML to ml', '2 Mg to mg',
    '1 cm to in', '1 second to minutes', 'convert it to km', 'convert 2 kg to kg', '1e3 g to kg',
    '1.000000001 kg in g', '2 km in m, explain', 'Text only: 2 kg in g\nthen save', '09:00 in GMT',
  ])
    assert.equal(immediateReply(text), undefined, text)
  for (const text of ['What is 20% of 50?', '10% tip on $20', '5% off 80', '2 hr to min', 'Split $20 2 ways'])
    assert.equal(immediateReply(text, { personalized: true }), undefined, text)
})

test('Auto routes complete calculations locally on desktop and paired phone until a contextual turn', async (t) => {
  const ctx = session(t)
  const tags = []
  let checks = 0
  bindPhoneTurn(tags, () => checks++)
  const { chat, turn } = await ctx.send('Text only: Split $10 4 ways', { tags, answerDetail: 'brief' })
  assert.equal(checks, 1)
  assert.equal(turn.local, true)
  assert.equal(turn.items.at(-1).text, '$2.50 each')
  const next = await ctx.send('2 kg to g', { id: chat.id })
  assert.equal(next.turn.local, true)
  assert.equal(next.turn.items.at(-1).text, '2000 g')
  assert.deepEqual(ctx.reads, [])
  assert.deepEqual(ctx.requests, [])
  assert.equal((await ctx.send('And half of that?', { id: chat.id })).turn.local, false)
  assert.equal((await ctx.send('2 kg to g', { id: chat.id })).turn.local, false)
  assert.equal((await ctx.send('17% of 250', { id: chat.id })).turn.local, false)
  assert.equal(ctx.requests.length, 3)
})

test('new Auto chats on desktop and iPhone use the normal timeline without provider, credential or tool calls', async (t) => {
  const ctx = session(t)
  await ctx.agent.preview(
    { project: ctx.project, model: 'studio:auto', mode: 'edit', effort: 'default', text: 'Hi!' },
    {}
  )
  const hello = await ctx.send('Hi!')
  let validated = 0
  const tags = []
  bindPhoneTurn(tags, () => {
    validated++
  })
  const math = await ctx.send('2 + 4', { tags }, (chat) => {
    assert.ok(ctx.agent.active.has(chat.id))
    assert.equal(ctx.events.filter((msg) => msg.method === 'turn/completed').length, 1)
  })
  assert.equal(validated, 1)
  for (const [{ turn, chat }, answer] of [
    [hello, 'Hi! How can I help?'],
    [math, '6'],
  ]) {
    assert.equal(turn.status, 'completed')
    assert.equal(turn.local, true)
    assert.equal(chat.model, 'studio:auto')
    assert.equal(turn.routedModel, undefined)
    assert.deepEqual(
      turn.items.map((i) => i.type),
      ['userMessage', 'agentMessage']
    )
    assert.equal(ctx.agent.history(chat.id).at(-1).items.at(-1).text, answer)
    const trace = traces.list().find((row) => row.runId === turn.runId)
    assert.equal(trace.modelCalls, 0)
    assert.equal(trace.toolCalls, 0)
    assert.equal(trace.route, 'quick')
    assert.ok(Number.isFinite(trace.durations.firstText))
  }
  assert.deepEqual(ctx.reads, [])
  assert.deepEqual(ctx.requests, [])
  assert.equal(ctx.agent.grants.size, 0)
  const next = await ctx.send('Hello', { id: hello.chat.id })
  assert.equal(next.turn.local, false)
  assert.deepEqual(ctx.requests, ['key-quick'])
})

test('standalone calculations and thanks stay local until the conversation needs a model', async (t) => {
  const ctx = session(t)
  const { chat } = await ctx.send('Hi')
  for (let n = 1; n <= 9; n++) {
    const { turn } = await ctx.send(n + ' + 1', { id: chat.id, autoCompact: true })
    assert.equal(turn.local, true)
    assert.equal(turn.items.at(-1).text, String(n + 1))
  }
  const thanks = await ctx.send('Thanks!', { id: chat.id })
  assert.equal(thanks.turn.items.at(-1).text, 'You’re welcome!')
  assert.deepEqual(ctx.reads, [])
  assert.deepEqual(ctx.requests, [])
  const explain = await ctx.send('Explain the last result.', { id: chat.id })
  assert.equal(explain.turn.local, false)
  for (const text of ['What is 2 + 2?', 'Thanks!'])
    assert.equal((await ctx.send(text, { id: chat.id })).turn.local, false)
  assert.equal(ctx.requests.length, 3)
})

test('brief mobile text replies still validate pairing and respect instructions', async (t) => {
  const ctx = session(t)
  ctx.agent.defaultMemoryOff = true
  const tags = []
  let checks = 0
  bindPhoneTurn(tags, () => checks++)
  const options = { tags, answerDetail: 'brief', mode: 'read' }
  const { chat, turn } = await ctx.send('Text only: What is 2 + 2?', options)
  assert.equal(turn.items.at(-1).text, '4')
  const percent = await ctx.send('Text only: 17% of 250', options)
  assert.equal(percent.turn.local, true)
  assert.equal(percent.turn.items.at(-1).text, '42.5')
  assert.equal(checks, 2)
  assert.equal(chat.memoryOff, true)
  assert.deepEqual(ctx.reads, [])
  assert.deepEqual(ctx.requests, [])
  ctx.agent.instructions = 'Reply in Spanish.'
  for (const text of ['What is 2 + 2?', '2 times 3', 'Thanks!', 'Text only: 17% of 250'])
    assert.equal((await ctx.send(text, options)).turn.local, false)
})

test('a cancelled or revoked phone turn never receives an answer', async (t) => {
  const ctx = session(t)
  const tags = []
  bindPhoneTurn(tags, () => {
    throw Error('Pairing revoked')
  })
  const { turn } = await ctx.send('Hi', { tags })
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /revoked/)
  const cancelled = await ctx.send('1*1', {}, (chat) => ctx.agent.stop(chat.id))
  assert.equal(cancelled.turn.status, 'interrupted')
  for (const result of [turn, cancelled.turn])
    assert.deepEqual(
      result.items.map((i) => i.type),
      ['userMessage']
    )
  assert.deepEqual(ctx.requests, [])
})

test('manual choice, ordinary questions, instructions, rich answers, plans and projects retain their model', async (t) => {
  const ctx = session(t)
  const folder = ctx.lib.open(ctx.agent.home).id
  for (const [text, options] of [
    ['hello', { model: 'key-slow' }],
    ['Hi, explain why leaves grow.', {}],
    ['Hi!', { plan: true }],
    ['1+1', { answerDetail: 'thorough' }],
    ['3+5', { project: folder }],
    ['Hi', { effort: 'high' }],
  ]) {
    const { turn } = await ctx.send(text, options)
    assert.equal(turn.status, 'completed', turn.error?.message)
    assert.equal(turn.items.at(-1).text, 'model response')
  }
  ctx.agent.instructions = 'Reply in Spanish.'
  const { turn } = await ctx.send('hello')
  assert.equal(turn.items.at(-1).text, 'model response')
  assert.equal(ctx.requests.length, 7)
  assert.equal(ctx.requests[0], 'key-slow')
  assert.equal(ctx.requests[1], 'key-quick')
  assert.equal(ctx.requests[5], 'key-slow')
  assert.deepEqual(ctx.reads, ctx.requests)
})

test('Auto skips unusable credentials, rechecks the winning model and never reads disabled entries', async (t) => {
  const ctx = session(t)
  ctx.models.unshift({ id: 'key-hidden', model: 'gpt-5-mini', disabled: true })
  ctx.models.push({ id: 'key-second', model: 'gpt-5-mini' })
  const read = ctx.vault.read.bind(ctx.vault)
  ctx.vault.read = (id) => {
    const row = read(id)
    if (id === 'key-quick') throw Error('Signed out')
    if (id === 'key-second') return { ...row, disabled: true }
    return row
  }
  const { turn } = await ctx.send('Explain how leaves grow.')
  assert.equal(turn.status, 'completed')
  assert.deepEqual(ctx.reads, ['key-quick', 'key-second', 'key-slow'])
  assert.deepEqual(ctx.requests, ['key-slow'])
  ctx.vault.read = () => {
    throw Error('disconnected')
  }
  await assert.rejects(ctx.send('What is happening?'), /Connect a model/)
  assert.equal(ctx.requests.length, 1)
})

test('project grants and explicit tool attachments preserve the model path', async (t) => {
  const ctx = session(t)
  const project = ctx.lib.open(ctx.agent.home).id
  ctx.agent.tools = { context: async () => '' }
  const scope = { project, model: 'studio:auto', profile: 'build' }
  await ctx.agent.enableFullAccess(scope, async () => true)
  const accessToken = ctx.agent.grants.get(project).token
  const { chat, turn } = await ctx.send('hi', { project, accessToken })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(turn.local, false)
  assert.equal(ctx.agent.grants.get(chat.id).token, accessToken)
  assert.equal(ctx.agent.grants.get(chat.id).model, 'studio:auto')
  const tags = [{ kind: 'builtin', id: 'browser' }]
  ctx.agent.tools = {
    context: async (items) => {
      assert.equal(items[0].id, 'browser')
      return ''
    },
  }
  for (const text of ['2+2', '17% of 250']) {
    const tagged = await ctx.send(text, { tags })
    assert.equal(tagged.turn.status, 'completed', tagged.turn.error?.message)
    assert.equal(tagged.turn.local, false)
  }
  assert.equal(ctx.requests.length, 3)
})

test('Auto ranking preserves tier, price and protocol order even when earlier choices disconnect', () => {
  const { chooseAutoRow, rankAutoRows, routeDifficulty } = require('../main/shared/auto-route.cjs')
  const rows = [
    { id: 'a', model: 'gpt-5-mini', protocol: 'chatgpt' },
    { id: 'b', model: 'gpt-5-mini', input: 2, output: 3 },
    { id: 'c', model: 'gpt-5', input: 1, output: 2 },
    { id: 'd', model: 'claude-haiku', input: 1, output: 1 },
    { id: 'e', model: 'openkey/auto' },
    { id: 'f', model: 'gpt-5-mini', base: 'http://127.0.0.1:11434/v1' },
    { id: 'g', model: 'gpt-5-mini', disabled: true },
  ]
  for (const text of ['quick', 'x'.repeat(560), 'debug an algorithm']) {
    const route = routeDifficulty([{ role: 'user', content: text }])
    const ranked = [...rankAutoRows(rows, route)]
    const eligible = rows.slice()
    for (const row of ranked) {
      assert.equal(chooseAutoRow(eligible, route), row)
      eligible.splice(eligible.indexOf(row), 1)
    }
    assert.equal(chooseAutoRow(eligible, route), null)
  }
})

test('personal notes leave the literal calculator available without overriding natural language or formats', async (t) => {
  const ctx = session(t)
  ctx.agent.instructions = 'Reply in Spanish.'
  for (const fast of [false, true]) {
    const { turn } = await ctx.send('173 + 268', { fast })
    assert.equal(turn.items.at(-1).text, '441')
    assert.equal(turn.local, true)
  }
  assert.deepEqual(ctx.requests, [])
  for (const [text, opts] of [['Calculate 173 + 268', {}], ['173 + 268', { answerCard: 'calc' }]]) {
    const { turn } = await ctx.send(text, opts)
    assert.equal(turn.local, false)
  }
})

test('short Auto chats use supported lower reasoning effort only on the initial turn', async (t) => {
  const ctx = session(t)
  Object.assign(ctx.models[1], { protocol: 'chatgpt', efforts: ['low', 'high'], defaultEffort: 'high' })
  const first = await ctx.send('What is a tree?')
  assert.equal(first.turn.effort, 'low')
  assert.equal(first.chat.effort, 'default')
  assert.equal((await ctx.send('Explain more', { id: first.chat.id })).turn.effort, 'default')
  assert.equal((await ctx.send('What is a tree?', { model: 'key-quick' })).turn.effort, 'default')
})
