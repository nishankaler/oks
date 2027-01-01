const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path')
const {
  ChatGPTAccount,
  limitsFrom,
  summaryFrom,
  authAddress,
  modelsFor,
  identify,
} = require('../main/chatgpt-account.cjs')
const { ChatGPTServer, launchOptions, findCodex } = require('../main/chatgpt-rpc.cjs')
const { completeChatGPT, prepare } = require('../main/chatgpt-turn.cjs')
const { Models, complete } = require('../main/models.cjs')
const { Agent } = require('../main/agent.cjs')
const { Library } = require('../main/library.cjs')
const { setImmediate: tick } = require('node:timers/promises')

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const auth = {
  userId: 'just-a-fixture',
  account: { type: 'chatgpt', email: 'studio@example.invalid', planType: 'plus', workspaceName: 'Team' },
}
const address =
  'https://auth.openai.com/oauth/authorize?redirect_uri=' +
  encodeURIComponent('http://localhost:1455/auth/callback')
const item = {
  model: 'gpt-fixture',
  inputModalities: ['text', 'image'],
  supportedReasoningEfforts: [
    { reasoningEffort: 'high' },
    { reasoningEffort: 'minimal' },
    { reasoningEffort: 'none' },
  ],
  isDefault: true,
}
const chat = {
  model: item.model,
  messages: [
    { role: 'system', content: 'Studio rules' },
    { role: 'user', content: 'Explain a loop' },
  ],
}
class Fake extends EventEmitter {
  constructor() {
    super()
    this.calls = []
    this.auth = auth
    this.apps = false
  }
  async start() {
    return this
  }
  async request(method, params) {
    this.calls.push([method, params])
    switch (method) {
      case 'account/read':
        return this.auth || { account: null }
      case 'account/login/start':
        if (params.type === 'chatgptDeviceCode') return {
          type: 'chatgptDeviceCode',
          loginId: 'private-id',
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: 'ABCD-1234',
          ...this.deviceCode,
        }
        return { loginId: 'one', type: 'chatgpt', authUrl: address }
      case 'account/login/cancel':
        return { status: 'canceled' }
      case 'account/rateLimits/read':
        return {
          rateLimits: {
            primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 2000000000 },
            secondary: null,
          },
        }
      case 'account/usage/read':
        return { summary: { lifetimeTokens: 5500, peakDailyTokens: 1200 }, private: 'omitted' }
      case 'account/logout':
        this.auth = null
        return {}
      case 'model/list':
        return { data: [item, { ...item, hidden: true, model: 'hidden' }] }
      case 'turn/start':
        return { turn: { id: 'turn', status: 'inProgress' } }
      case 'turn/interrupt':
        return {}
      default:
        throw Error('unexpected ' + method)
    }
  }
  async newThread(params) {
    this.thread = params
    return 'thread'
  }
  release(id) {
    this.released = id
  }
  close() {
    this.closed = true
    this.emit('stopped', Error('closed'))
  }
  send(method, params = {}) {
    this.emit('notification', method, { threadId: 'thread', turnId: 'turn', ...params })
  }
}
function setup(t, openExternal = assert.fail) {
  const dir = tmp(t),
    server = new Fake(),
    events = []
  const service = new ChatGPTAccount({
    dir,
    executable: () => '/fixture',
    createServer: () => server,
    openExternal,
    notify: (v) => events.push(v),
  })
  t.after(() => service.shutdown())
  const models = new Models(
    dir,
    {},
    { list: () => [{ id: 'prepaid' }], read: assert.fail, verify: assert.fail, unlock: assert.fail },
    service
  )
  return { server, events, service, models, dir }
}
test('signing in downloads Codex only when it is missing and the user asks', async (t) => {
  const { server, events, service } = setup(t)
  server.auth = auth
  let program
  let downloads = 0
  service.executable = () => program
  service.runtimes = {
    size: () => 100,
    async install(name, { progress }) {
      downloads++
      progress(50)
      program = '/downloaded/' + name
    },
  }
  assert.equal(service.status().downloadSize, 100)
  await service.start()
  await service.refresh()
  assert.equal(downloads, 0)
  await service.refresh(true)
  assert.ok(events.some((e) => e.state === 'downloading' && e.progress === 50))
  assert.equal(service.status().connected, true)
  await service.refresh(true)
  assert.equal(downloads, 1)
})
test('ChatGPT stays opt-in, accepts only a matching managed browser login and shares no credentials', async (t) => {
  const { server, events, service, models, dir } = setup(t, async (url) => {
    assert.equal(url, address)
    server.send('account/login/completed', { loginId: 'other', success: false })
    server.auth = auth
    server.send('account/login/completed', { loginId: 'one', success: true })
  })
  server.auth = null
  await service.start()
  assert.equal(server.calls.length, 0)
  await service.refresh(true)
  assert.ok(events.some((e) => e.state === 'browser'))
  const status = service.status()
  assert.equal(status.limits[0].windows[0].remaining, 60)
  assert.equal(status.summary.lifetime, 5500)
  assert.equal(status.plan, 'Plus')
  assert.equal(status.models.length, 1)
  const rows = models.list()
  assert.equal(rows[0].id, 'prepaid')
  assert.equal(rows[1].model, item.model)
  assert.equal(rows[1].protocol, 'chatgpt')
  assert.deepEqual(rows[1].efforts, ['high', 'minimal', 'none'])
  assert.doesNotMatch(JSON.stringify([status, rows, events]), /authUrl|redirect_uri|just-a-fixture|omitted/)
  assert.equal(fs.readFileSync(path.join(dir, 'chatgpt-enabled'), 'utf8'), 'enabled\n')
  const id = rows[1].id
  await models.unlock(id)
  const pair = await models.verify(id)
  assert.equal(pair.key, undefined)
  const deltas = [],
    tokens = []
  const reply = complete(
    pair,
    chat,
    new AbortController().signal,
    (c) => deltas.push(c),
    (u) => tokens.push(u)
  )
  await tick()
  assert.match(server.thread.instructions, /Studio rules/)
  assert.equal(server.calls.at(-1)[0], 'turn/start')
  assert.equal(server.calls.at(-1)[1].input[0].text, 'Explain a loop')
  server.send('item/started', { item: { type: 'agentMessage', phase: 'commentary', id: 'private' } })
  server.send('item/agentMessage/delta', { itemId: 'private', delta: 'private' })
  server.send('item/started', { item: { type: 'agentMessage', phase: 'final_answer', id: 'answer' } })
  server.send('item/agentMessage/delta', { threadId: 'another', itemId: 'answer', delta: 'wrong' })
  server.send('item/agentMessage/delta', { turnId: 'other', itemId: 'answer', delta: 'wrong' })
  server.send('item/agentMessage/delta', { itemId: 'answer', delta: 'Hello' })
  server.send('item/agentMessage/delta', { itemId: 'answer', delta: ' there.' })
  server.send('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Hello there.' } })
  for (const n of [2, 3])
    server.send('thread/tokenUsage/updated', {
      tokenUsage: { total: { inputTokens: n, cachedInputTokens: 1, outputTokens: 4 } },
    })
  server.send('turn/completed', { turn: { id: 'turn', status: 'completed' } })
  assert.equal(await reply, 'Hello there.')
  assert.equal(deltas.join(''), 'Hello there.')
  assert.deepEqual(tokens, [
    {
      prompt_tokens: 3,
      completion_tokens: 4,
      total_tokens: 7,
      prompt_tokens_details: { cached_tokens: 1 },
    },
  ])
  assert.equal(server.released, 'thread')
  server.send('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 73 } } })
  assert.equal(service.status().limits[0].windows[0].remaining, 27)
  await service.disconnect()
  assert.equal(service.status().connected, false)
  assert.equal(fs.existsSync(path.join(dir, 'chatgpt-enabled')), false)
  assert.throws(() => models.read(id), /ChatGPT/)
  assert.deepEqual(models.list(), [{ id: 'prepaid' }])
})
test('A changed identity invalidates saved models before a new turn, without using an API key', async (t) => {
  const { server, service, models } = setup(t)
  await service.refresh(true)
  const id = service.list()[0].id
  server.auth = { account: { type: 'apiKey' } }
  await assert.rejects(models.verify(id), /session changed/)
  assert.equal(service.list().length, 0)
  assert.equal(service.status().connected, false)
  assert.equal(
    server.calls.some(([m]) => m === 'turn/start'),
    false
  )
  assert.notEqual(identify(auth).id, identify({ ...auth, userId: 'other' }).id)
})
test('Optional limits and activity endpoints may be unavailable without inventing usage or hiding models', async (t) => {
  const { service, server } = setup(t)
  const request = server.request.bind(server)
  server.request = (method, ...args) =>
    /usage|rateLimits/.test(method) ? Promise.reject(Error('not supported')) : request(method, ...args)
  await service.refresh(true)
  const { limits, summary, updated, models } = service.status()
  assert.deepEqual([limits, summary, updated, models.length], [[], null, null, 1])
})
test('Login cancellation ends the pending OAuth flow and leaves the normal CLI alone', async (t) => {
  const { server, service } = setup(t, async () => {
    service.cancel()
  })
  server.auth = null
  const result = await service.refresh(true)
  assert.equal(result.enabled, false)
  assert.equal(result.state, 'idle')
  assert.deepEqual(server.calls.at(-1), ['account/login/cancel', { loginId: 'one' }])
  assert.ok(!server.calls.some(([m]) => m === 'account/logout'))
})
test('After browser approval Studio waits for the matching ChatGPT account to become readable', async (t) => {
  const { server, service, events } = setup(t, () => {
    server.send('account/login/completed', { loginId: 'one', success: true })
    server.send('account/updated', { authMode: 'chatgpt' })
  })
  const request = server.request.bind(server)
  let reads = 0
  server.request = async (method, ...args) => {
    if (method === 'account/read') {
      reads++
      if (reads < 3) return { account: null }
      if (reads === 3) return { account: { type: 'chatgpt', email: null }, userId: null }
    }
    return request(method, ...args)
  }
  const result = await service.refresh(true)
  assert.equal(result.state, 'ready')
  assert.equal(result.email, auth.account.email)
  assert.equal(result.models.length, 1)
  assert.equal(reads, 4)
  assert.deepEqual(
    server.calls.filter(([m]) => m === 'account/login/start'),
    [['account/login/start', { type: 'chatgpt' }]]
  )
  assert.ok(events.some((e) => e.state === 'verifying' && !e.connected))
  assert.ok(!events.some((e) => e.state === 'error'))
})
test('An older Codex keeps its sign-in while Studio runs a newer copy, downloaded only when asked', async (t) => {
  const dir = tmp(t)
  const started = []
  let downloaded = false
  const service = new ChatGPTAccount({
    dir,
    codexHome: dir,
    executable: () => '/older',
    runtimes: {
      size: () => 1,
      find: () => (downloaded ? '/newer' : undefined),
      install: async () => {
        downloaded = true
        return '/newer'
      },
    },
    createServer: ({ program, codexHome }) => {
      started.push([program, codexHome])
      const rpc = new Fake()
      rpc.auth = auth
      rpc.version = program === '/newer' ? '0.180.0' : '0.174.0'
      return rpc
    },
  })
  t.after(() => service.shutdown())
  await service.discover()
  assert.equal(downloaded, false)
  assert.equal(service.status().models.length, 0)
  assert.match(service.status().message, /Select Refresh/)
  const status = await service.refresh()
  assert.equal(status.models.length, 1)
  assert.equal(status.local, true)
  assert.deepEqual(started, [
    ['/older', dir],
    ['/newer', dir],
  ])
})
test('Codex versions missing isolation metadata are detected before browser sign-in', async (t) => {
  const { server, service } = setup(t)
  server.version = '0.107.0'
  server.auth = null
  await assert.rejects(service.refresh(true), /Update the Codex CLI/)
  assert.equal(service.status().codexVersion, server.version)
  assert.equal(server.calls.length, 0)
  assert.equal(service.status().enabled, false)
})
test('An unrelated, rejected or non-ChatGPT sign-in never enables models', async (t) => {
  const { server, service } = setup(t, () => {
    server.send('account/login/completed', { loginId: 'different', success: true })
    server.auth = { account: { type: 'apiKey' } }
    server.send('account/login/completed', { loginId: 'one', success: true })
  })
  server.auth = null
  await assert.rejects(service.refresh(true), /couldn’t verify/)
  assert.equal(service.status().enabled, false)
  assert.equal(service.list().length, 0)
  assert.ok(!server.calls.some(([m]) => m === 'model/list'))
  await assert.rejects(service.refresh(true, { sessionOnly: true }), /Try signing in/)
})
test('A temporary login belongs to one managed process and disappears if Codex stops', async (t) => {
  let rpc
  const dir = tmp(t)
  const service = new ChatGPTAccount({
    dir,
    executable: () => '/fixture',
    createServer: ({ sessionOnly }) => {
      rpc = new Fake()
      rpc.sessionOnly = sessionOnly
      rpc.auth = null
      return rpc
    },
    openExternal: () => {
      if (rpc.sessionOnly) rpc.auth = auth
      rpc.send('account/login/completed', { loginId: 'one', success: rpc.sessionOnly, error: 'keyring' })
    },
  })
  t.after(() => service.shutdown())
  await assert.rejects(service.refresh(true), /Keychain/)
  assert.ok(service.status().offerSession)
  const status = await service.refresh(true, { sessionOnly: true })
  assert.equal(status.connected, true)
  assert.equal(status.enabled, false)
  assert.equal(fs.existsSync(path.join(dir, 'chatgpt-enabled')), false)
  assert.equal((await service.refresh()).models.length, 1)
  await assert.rejects(service.appServer(), /Keychain/)
  rpc.close()
  assert.equal(service.status().sessionOnly, false)
  assert.equal(service.status().connected, false)
  assert.equal(service.list().length, 0)
})
test('A delayed account check can be cancelled without connecting or saving a preference', async (t) => {
  const { server, service, dir } = setup(t, () => {
    server.send('account/login/completed', { loginId: 'one', success: true })
    setImmediate(() => service.cancel())
  })
  server.auth = null
  const status = await service.refresh(true)
  assert.equal(status.state, 'idle')
  assert.equal(status.connected, false)
  assert.ok(!fs.existsSync(path.join(dir, 'chatgpt-enabled')))
  assert.ok(!server.calls.some(([m]) => m === 'model/list'))
})
test('Codex login failures give specific advice without echoing callback details', async (t) => {
  for (const [reason, expected] of [
    ['Sign-in completed but credentials could not be saved locally.', /Keychain/],
    ['Codex is not enabled for your workspace.', /workspace administrator/],
    ['Token exchange failed', /connection/],
    ['Login timed out', /expired/],
    ['Login cancelled', /cancelled/],
    ['Something else', /could not finish/],
  ]) {
    const { server, service, events } = setup(t, () => {
      server.send('account/login/completed', {
        loginId: 'one',
        success: false,
        error: 'Login server error: ' + reason + ' https://localhost/callback?code=fixture-private',
      })
    })
    server.auth = null
    await assert.rejects(service.refresh(true), expected)
    assert.equal(service.status().connected, false)
    assert.equal(service.status().enabled, false)
    assert.doesNotMatch(JSON.stringify(events), /fixture-private|localhost/)
  }
})
test('Model discovery can recover after login without repeating the browser flow', async (t) => {
  let opens = 0
  const { server, service } = setup(t, () => {
    opens++
    server.auth = auth
    server.send('account/login/completed', { loginId: 'one', success: true })
  })
  server.auth = null
  const request = server.request.bind(server)
  let offline = true
  server.request = async (method, ...args) => {
    if (method === 'model/list' && offline) throw Error('timed out')
    return request(method, ...args)
  }
  const signedIn = await service.refresh(true)
  assert.equal(signedIn.connected, true)
  assert.equal(signedIn.models.length, 0)
  assert.match(signedIn.message, /signed in.*Refresh/i)
  offline = false
  const refreshed = await service.refresh()
  assert.equal(refreshed.models.length, 1)
  assert.equal(refreshed.message, '')
  assert.equal(opens, 1)
})
test('An authorization refusal during model discovery never leaves stale models enabled', async (t) => {
  const { server, service } = setup(t)
  await service.refresh(true)
  const request = server.request.bind(server)
  server.request = async (method, ...args) => {
    if (method === 'model/list') throw Object.assign(Error('unavailable'), { kind: 'auth' })
    return request(method, ...args)
  }
  await assert.rejects(service.refresh(), /session changed/i)
  assert.equal(service.status().connected, false)
  assert.deepEqual(service.list(), [])
})
test('Only secure browser addresses for managed sign-in are accepted', () => {
  assert.equal(authAddress(address), address)
  assert.equal(authAddress('https://chatgpt.com/login'), 'https://chatgpt.com/login')
  for (const value of [
    'http://auth.openai.com/login',
    'https://auth.openai.com.invalid/',
    'https://name@chatgpt.com/',
    'https://chatgpt.com:3000/',
    'https://chatgpt.com/?redirect_uri=https://example.org',
    'file:///tmp/log',
    'about:blank',
  ])
    assert.throws(() => authAddress(value), /invalid/)
})
test('Normalize plan limits without mixing fallback windows or trusting null fields', () => {
  const primary = { usedPercent: 0, resetsAt: 1800000000, windowDurationMins: 300 }
  const value = limitsFrom({
    rateLimits: { limitId: 'codex', primary: { usedPercent: 98 } },
    rateLimitsByLimitId: {
      other: { secondary: { usedPercent: 103 } },
      codex: { primary, secondary: { usedPercent: 21.5, windowDurationMins: 10080 } },
      invalid: { primary: { usedPercent: null } },
    },
  })
  assert.deepEqual(
    value.map((r) => r.id),
    ['codex', 'other']
  )
  assert.deepEqual(value[0].windows, [
    { remaining: 100, minutes: 300, resetsAt: 1800000000000 },
    { remaining: 78.5, minutes: 10080, resetsAt: null },
  ])
  assert.equal(value[1].windows[0].remaining, 0)
  assert.deepEqual(limitsFrom({ rateLimits: { primary: null, secondary: null } }), [])
  assert.equal(summaryFrom({ summary: { lifetimeTokens: null } }), null)
  assert.deepEqual(summaryFrom({ summary: { lifetimeTokens: 0 } }), { lifetime: 0, peak: null })
})
test('Model pagination hides unavailable entries, deduplicates ids and rejects cursor loops', async () => {
  const server = {
    request: async (_m, { cursor }) =>
      cursor
        ? { data: [item] }
        : {
            data: [{ model: 'second' }, { model: 'bad\nid' }, { ...item, hidden: true }],
            nextCursor: 'p2',
          },
  }
  assert.deepEqual(
    (await modelsFor(server, identify(auth))).map((m) => m.model),
    [item.model, 'second']
  )
  await assert.rejects(
    modelsFor({ request: async () => ({ data: [], nextCursor: 'repeat' }) }, identify(auth)),
    /incomplete model list/
  )
})
test('Ultrafast is read from service-tier catalog objects by id', async () => {
  const rows = await modelsFor(
    {
      request: async () => ({
        data: [
          {
            model: 'tiered-model',
            serviceTiers: [{ id: 'ultrafast', name: 'Ultra Fast', description: 'Available tier' }],
          },
        ],
      }),
    },
    identify(auth)
  )
  assert.equal(rows[0].ultrafast, true)
})
test('Only inline images and valid effort reach a text turn, history preserves roles', () => {
  const url = 'data:image/png;base64,aW1hZ2U='
  const image = {
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url } },
      { type: 'text', text: 'Image?' },
    ],
  }
  const input = {
    ...chat,
    messages: [...chat.messages, { role: 'assistant', content: 'Earlier' }, image],
    reasoning_effort: 'high',
  }
  const row = { images: true, protocol: 'chatgpt', efforts: ['high', 'minimal', 'none'] }
  const prepared = prepare(input, row)
  assert.equal(prepared.input[1].url, url)
  assert.deepEqual(
    JSON.parse(prepared.input[0].text).map((x) => x.role),
    ['user', 'assistant', 'user']
  )
  assert.equal(prepared.effort, 'high')
  for (const effort of ['minimal', 'none'])
    assert.equal(prepare({ ...input, reasoning_effort: effort }, row).effort, effort)
  for (const summary of ['auto', 'concise', 'detailed'])
    assert.equal(prepare({ ...input, reasoningSummary: summary }, row).summary, summary)
  assert.equal('summary' in prepare({ ...input, reasoningSummary: 'off' }, row), false)
  assert.equal(
    'summary' in
      prepare(
        { ...input, reasoning_effort: undefined, reasoningSummary: 'detailed' },
        {
          ...row,
          efforts: [],
        }
      ),
    false
  )
  assert.throws(() => prepare(input, { images: false }), /images/)
  assert.throws(() => prepare({ ...input, reasoning_effort: 'low' }, row), /effort/)
  assert.throws(() => prepare({ ...input, service_tier: 'priority' }, row), /priority/)
  image.content[0].image_url.url = 'https://example.invalid/a.png'
  assert.throws(() => prepare(input, row), /attachment/)
})
test('account transport requests public summaries and ignores raw reasoning and other turns', async () => {
  const rpc = new Fake()
  const parts = []
  const reply = completeChatGPT(
    rpc,
    { ...item, protocol: 'chatgpt', efforts: ['high'] },
    chat,
    new AbortController().signal,
    undefined,
    undefined,
    (text) => parts.push(text)
  )
  await tick()
  assert.equal(rpc.calls.at(-1)[1].summary, 'auto')
  rpc.send('item/reasoning/textDelta', { delta: 'private' })
  rpc.send('item/reasoning/summaryTextDelta', { turnId: 'unrelated', delta: 'other' })
  rpc.send('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: 'Public summary' })
  assert.deepEqual(parts, ['Public summary'])
  rpc.send('turn/completed', {
    turn: { id: 'turn', status: 'completed', items: [{ type: 'agentMessage', text: 'Done' }] },
  })
  assert.equal(await reply, 'Done')
})
test('Stop interrupts only the active thread and action envelopes are never streamed', async () => {
  const ctrl = new AbortController(),
    rpc = new Fake()
  const reply = completeChatGPT(rpc, item, chat, ctrl.signal, assert.fail)
  await tick()
  rpc.send('item/started', { item: { type: 'agentMessage', id: 'one' } })
  rpc.send('item/agentMessage/delta', { itemId: 'one', delta: '{"studio":"read"}' })
  ctrl.abort()
  await assert.rejects(reply, /abort/i)
  assert.deepEqual(rpc.calls.at(-1), ['turn/interrupt', { threadId: 'thread', turnId: 'turn' }])
  assert.equal(rpc.listenerCount('notification'), 0)
  assert.equal(rpc.released, 'thread')
})
test('ChatGPT/Codex RPC tool calls use Studio approval, return denials, and respect Read Only', async (t) => {
  for (const scenario of [
    { name: 'approved', mode: 'edit', answer: true, prompts: 1, file: true },
    { name: 'denied', mode: 'edit', answer: false, prompts: 1, file: false },
    { name: 'read-only', mode: 'read', answer: true, prompts: 0, file: false },
  ]) {
    await t.test(scenario.name, async (t) => {
      const dir = tmp(t)
      const root = path.join(dir, 'project')
      fs.mkdirSync(root)
      const library = new Library(dir)
      const project = library.open(root).id
      const pair = { id: 'codex-fixture', model: item.model, protocol: 'chatgpt', efforts: [] }
      const vault = {
        read: (id) => (id === pair.id ? pair : undefined),
        forRequest: async () => pair,
      }
      const rpc = new Fake()
      const events = []
      let resolveTurn
      const done = new Promise((resolve) => {
        resolveTurn = resolve
      })
      const agent = new Agent(dir, library, vault, (event) => {
        events.push(event)
        if (event.method === 'approval') agent.respond(event.id, scenario.answer)
        if (event.method === 'turn/completed') resolveTurn(event.params.turn)
      })
      t.after(() => agent.engine.close())
      agent.engine.withServer = async (work) => work(rpc)
      agent.engine.prompt = async (server, options) => {
        assert.equal(server, rpc)
        await server.newThread({ model: pair.model })
        await server.request('turn/start', { threadId: 'thread', input: [{ text: 'fixture' }] })
        const result = await options.execute(
          'create',
          { path: 'rpc-approved.txt', content: 'fixture' },
          options.tools(),
          'rpc-call'
        )
        return result.content[0].text
      }
      await agent.send({ project, text: 'Use a fixture tool.', model: pair.id, mode: scenario.mode })
      const turn = await done
      assert.equal(turn.status, 'completed', `${scenario.name}: ${turn.error?.message}`)
      assert.equal(events.filter((event) => event.method === 'approval').length, scenario.prompts)
      assert.equal(fs.existsSync(path.join(root, 'rpc-approved.txt')), scenario.file)
      if (scenario.name === 'denied') {
        assert.match(turn.items.find((item) => item.status === 'declined').aggregatedOutput, /declined/i)
      }
      if (scenario.name === 'read-only') {
        assert.match(turn.items.find((item) => item.status === 'failed').aggregatedOutput, /unavailable/i)
      }
    })
  }
})
test('Server failures never expose private failure payloads and invalid tools always stop', async () => {
  for (const [method, value, expected] of [
    [
      'turn/completed',
      { turn: { id: 'turn', status: 'failed', error: { message: 'rate limit Bearer secret' } } },
      /usage limit/,
    ],
    ['item/started', { item: { type: 'commandExecution' } }, /Studio tools/],
    ['turn/completed', { turn: { id: 'turn', status: 'completed', items: [] } }, /no answer/],
  ]) {
    const server = new Fake()
    const reply = completeChatGPT(server, item, chat, new AbortController().signal)
    await tick()
    server.send(method, value)
    await assert.rejects(reply, (e) => expected.test(e.message) && !e.message.includes('secret'))
  }
})
test('The managed CLI uses an isolated profile, Keychain and a minimal environment', (t) => {
  const dir = tmp(t)
  const { args, options } = launchOptions(dir, dir, false)
  assert.deepEqual(args.slice(0, 3), ['app-server', '--listen', 'stdio://'])
  assert.equal(options.env.CODEX_HOME, path.join(dir, 'chatgpt-profile'))
  assert.deepEqual(Object.keys(options.env).sort(), ['CODEX_HOME', 'HOME', 'LANG', 'PATH'])
  // With any other home, macOS reports that a default keychain could not be found.
  assert.equal(options.env.HOME, require('node:os').homedir())
  assert.ok(args.includes('cli_auth_credentials_store="keyring"'))
  // Otherwise the model reads Codex's sandbox as the project's and refuses to edit.
  assert.ok(args.includes('include_permissions_instructions=false'))
  for (const flag of [
    'shell_tool',
    'plugins',
    'hooks',
    'apps',
    'unified_exec',
    'computer_use',
    'view_image',
  ])
    assert.ok(args.includes('features.' + flag + '=false'))
  assert.ok(launchOptions(dir, dir, true).args.includes('features.apps=true'))
  const local = path.join(dir, '.local/bin')
  fs.mkdirSync(local, { recursive: true })
  const binary = path.join(local, 'codex')
  fs.writeFileSync(binary, 'fixture', { mode: 0o700 })
  assert.equal(findCodex(dir), binary)
  const nodeBin = path.join(dir, '.nvm/versions/node/v24.1.0/bin')
  const temporary = launchOptions(dir, dir, false, path.join(nodeBin, 'codex'), true)
  assert.equal(temporary.options.env.PATH.split(path.delimiter)[0], nodeBin)
  assert.equal(temporary.options.env.CODEX_HOME, path.join(dir, 'chatgpt-session'))
  assert.equal(temporary.options.env.HOME, path.join(dir, 'chatgpt-session'))
  assert.ok(temporary.args.includes('cli_auth_credentials_store="ephemeral"'))
  assert.ok(!temporary.args.includes('cli_auth_credentials_store="file"'))
})
test('JSONL dispatch handles split unicode, declines server requests and rejects malformed messages', async (t) => {
  const dir = tmp(t),
    child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  const frames = []
  child.stdin.on('data', (chunk) => frames.push(JSON.parse(chunk)))
  child.stdin.on('finish', () => child.emit('close'))
  const rpc = new ChatGPTServer({ dir, program: 'codex', launch: () => child })
  const started = rpc.start()
  assert.equal(frames[0].method, 'initialize')
  const packet = Buffer.from(JSON.stringify({ id: frames[0].id, result: { note: '日' } }) + '\n')
  child.stdout.write(packet.subarray(0, packet.length - 5))
  child.stdout.write(packet.subarray(packet.length - 5))
  await started
  assert.equal(frames.at(-1).method, 'initialized')
  child.stdout.write('{"method":"item/commandExecution/requestApproval","id":91}\n')
  assert.equal(frames.at(-1).error.code, -32601)
  const failed = rpc.request('account/read')
  child.stdout.write(
    JSON.stringify({ id: frames.at(-1).id, error: { message: 'Never echo private tokens' } }) + '\n'
  )
  await assert.rejects(failed, (e) => !e.message.includes('private'))
  const dead = rpc.request('account/read')
  child.stdout.write('oops\n')
  await assert.rejects(dead, /response from Codex/)
  assert.equal(rpc.pending.size, 0)
})

test('managed device login presents only the user code and loads the real Studio catalog', async (t) => {
  const { server, service, models, events } = setup(t)
  server.auth = null
  const codes = []
  const status = await service.refresh(true, {
    onDeviceCode: (...values) => {
      codes.push(values)
      server.send('account/login/completed', { loginId: 'other', success: false })
      server.auth = auth
      server.send('account/login/completed', { loginId: 'private-id', success: true })
    },
  })
  assert.deepEqual(codes, [['ABCD-1234']])
  assert.equal(status.connected, true)
  assert.equal(status.limits[0].windows[0].remaining, 60)
  assert.equal(models.list().find((m) => m.protocol === 'chatgpt').model, item.model)
  assert.doesNotMatch(JSON.stringify(events), /ABCD-1234|private-id|verificationUrl/)
  assert.deepEqual(server.calls.filter(([m]) => m === 'account/login/start'), [
    ['account/login/start', { type: 'chatgptDeviceCode' }],
  ])
})

test('closing the phone flow cancels only that Codex login before it returns', async (t) => {
  const { server, service } = setup(t)
  server.auth = null
  const controller = new AbortController()
  const status = await service.refresh(true, { cancel: controller.signal, onDeviceCode: () => controller.abort() })
  assert.equal(status.connected, false)
  assert.equal(status.enabled, false)
  assert.deepEqual(server.calls.at(-1), ['account/login/cancel', { loginId: 'private-id' }])
  assert.ok(!server.calls.some(([method]) => method === 'account/logout'))
})

test('unexpected verification origins and non-device strings never reach the user', async (t) => {
  const { server, service } = setup(t)
  server.auth = null
  for (const deviceCode of [{ verificationUrl: 'https://example.invalid/codex/device' },
    { verificationUrl: 'https://auth.openai.com/codex/device?test' }, { userCode: 'invalid instructions' }]) {
    server.deviceCode = deviceCode
    await assert.rejects(service.refresh(true, { onDeviceCode: assert.fail }), /invalid device sign-in/)
    assert.deepEqual(server.calls.at(-1), ['account/login/cancel', { loginId: 'private-id' }])
    assert.equal(service.status().connected, false)
  }
})

test('additional system messages keep Studio agent rules out of ChatGPT user history', () => {
  const result = prepare({
    model: 'fixture',
    messages: [
      { role: 'system', content: 'Studio context.' },
      { role: 'system', content: 'You are Indigo. Plan walks.' },
      { role: 'user', content: 'Who are you?' },
    ],
  }, { efforts: [] })
  assert.match(result.instructions, /Studio context\.[\s\S]*You are Indigo\. Plan walks\./)
  assert.doesNotMatch(result.instructions, /Who are you/)
  assert.doesNotMatch(JSON.stringify(result.input), /Indigo/)
})
