const test = require('node:test')
const assert = require('node:assert/strict')
const { Preemptive } = require('../main/preemptive.cjs')
const { rules } = require('../main/engine/index.cjs')

test('installed prompter defaults to local warming and leaves an explicit Off intact', () => {
  const { preemptiveMode, warmRequest } = require('../main/shared/preload.cjs')
  assert.equal(preemptiveMode(undefined, true), 'balanced')
  assert.equal(preemptiveMode('off', true), 'off')
  assert.equal(preemptiveMode('aggressive', true), 'aggressive')
  assert.equal(preemptiveMode('balanced', false), 'off')
  assert.deepEqual(warmRequest({ project: 'work', model: 'key-local', text: 'draft', accessToken: 'private',
    refs: ['file'], tags: ['tool'] }), ['prepareOpenKey', 'work', 'key-local', true])
})

function fixture({ bot, now = () => Date.UTC(2027, 0, 1, 6, 59), timeZone } = {}) {
  const state = { bot, now }
  const options = {
    id: 'local-chat',
    project: 'project-a',
    model: 'fixture-model',
    mode: 'edit',
    text: 'Can you help me today?',
    plan: false,
    effort: 'default',
    fast: false,
    progressUpdates: true,
    preload: false,
    refs: [],
    tags: [],
  }
  const signals = []
  let previews = 0
  const agent = {
    crew: {
      of(project) {
        return project === 'project-a' ? state.bot : undefined
      },
    },
    async preview(input, draft) {
      previews++
      const pair = {
        key: 'fixture-key',
        base: 'https://fixture.invalid',
        protocol: 'chatgpt',
        model: input.model,
      }
      const body = { messages: [{ role: 'user', content: input.text }] }
      draft.start({ pair, chat: { model: input.model }, finish: { resolve() {} } }, body, (signal) => {
        signals.push(signal)
        return Promise.resolve('Early answer.')
      })
    },
  }
  const preemptive = new Preemptive({
    now: () => state.now(),
    timeZone: timeZone || (() => 'America/Vancouver'),
  })
  const owner = { allowEarly: true }
  return {
    agent,
    options,
    owner,
    preemptive,
    signals,
    get previews() {
      return previews
    },
    set bot(value) {
      state.bot = value
    },
    set now(value) {
      state.now = () => value
    },
  }
}

test('preemptive replies are discarded when the exact turn scope changes', async () => {
  const bot = {
    id: 'bot-one',
    project: 'project-a',
    name: 'Helper',
    model: 'fixture-model',
    permission: 'default',
    instructions: 'Answer directly.',
  }
  const cases = [
    ['text bytes', (options) => ({ ...options, text: options.text + ' ' })],
    ['attachment refs', (options) => ({ ...options, refs: ['src/main.js'] })],
    ['chat', (options) => ({ ...options, id: 'local-other-chat' })],
    ['project', (options) => ({ ...options, project: 'project-b' })],
    ['model', (options) => ({ ...options, model: 'other-model' })],
    ['effort', (options) => ({ ...options, effort: 'high' })],
    ['access mode', (options) => ({ ...options, mode: 'read' })],
    ['access token', (options) => ({ ...options, accessToken: 'grant-two' })],
    ['permission mode', (options) => ({ ...options, limitless: true })],
  ]
  for (const [name, change] of cases) {
    const current = fixture({ bot })
    await current.preemptive.start(current.owner, current.agent, current.options)
    const result = current.preemptive.submit(current.owner, change(current.options))
    assert.equal(result, undefined, name)
    assert.equal(current.signals[0].aborted, true, name)
  }
  const current = fixture({ bot })
  await current.preemptive.start(current.owner, current.agent, current.options)
  current.bot = { ...bot, instructions: 'Use a different voice.' }
  assert.equal(current.preemptive.submit(current.owner, current.options), undefined, 'bot')
  assert.equal(current.signals[0].aborted, true, 'bot')

  const rollover = fixture()
  await rollover.preemptive.start(rollover.owner, rollover.agent, rollover.options)
  rollover.now = Date.UTC(2027, 0, 1, 7, 1)
  assert.equal(rollover.preemptive.submit(rollover.owner, rollover.options), undefined, 'local day')
  assert.equal(rollover.signals[0].aborted, true, 'local day')
})

test('attachment references are snapshotted before the renderer can mutate them', async () => {
  const current = fixture()
  await current.preemptive.start(current.owner, current.agent, current.options)
  current.options.refs.push('src/changed.js')
  assert.equal(current.preemptive.submit(current.owner, current.options), undefined)
  assert.equal(current.signals[0].aborted, true)
})

test('a bot or local-day change before dispatch discards an already submitted reply', async () => {
  const bot = {
    id: 'bot-one',
    project: 'project-a',
    name: 'Helper',
    model: 'fixture-model',
    permission: 'default',
    instructions: 'Answer directly.',
  }
  for (const change of [
    (current) => {
      current.bot = { ...bot, permission: 'full-access' }
    },
    (current) => {
      current.now = Date.UTC(2027, 0, 1, 7, 1)
    },
  ]) {
    const current = fixture({ bot })
    await current.preemptive.start(current.owner, current.agent, current.options)
    const candidate = current.preemptive.submit(current.owner, current.options)
    assert.ok(candidate?.response)
    change(current)
    assert.equal(
      await candidate.take(
        {
          pair: {
            key: 'fixture-key',
            base: 'https://fixture.invalid',
            protocol: 'chatgpt',
            model: 'fixture-model',
          },
          chat: {
            model: 'fixture-model',
            effort: 'default',
            mode: 'edit',
            plan: false,
            fast: false,
          },
          signal: new AbortController().signal,
          steering: { generation: 0 },
          metrics: {},
        },
        { messages: [{ role: 'user', content: current.options.text }] }
      ),
      undefined
    )
    assert.equal(current.signals[0].aborted, true)
  }
})

test('preemptive replies expire after 15 seconds and cancellation starts fresh', async (t) => {
  const timers = []
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} }
    timers.push(timer)
    return timer
  })
  t.mock.method(global, 'clearTimeout', () => {})
  const current = fixture()
  await current.preemptive.start(current.owner, current.agent, current.options)
  assert.equal(timers[0].delay, 15000)
  assert.equal(current.signals[0].aborted, false)
  timers[0].callback()
  assert.equal(current.signals[0].aborted, true)

  const fresh = fixture()
  await fresh.preemptive.start(fresh.owner, fresh.agent, fresh.options)
  fresh.preemptive.cancel(fresh.owner)
  assert.equal(fresh.signals[0].aborted, true)
  await fresh.preemptive.start(fresh.owner, fresh.agent, fresh.options)
  assert.equal(fresh.previews, 2)
  const candidate = fresh.preemptive.submit(fresh.owner, fresh.options)
  assert.ok(candidate?.response)
  assert.equal(fresh.signals[1].aborted, false)
  candidate.cancel()
})

test('speculative engine sessions deny every tool', () => {
  assert.deepEqual(rules({ noFolder: false, mode: 'edit', speculation: true }), [
    { action: '*', effect: 'deny', resource: '*' },
  ])
})
