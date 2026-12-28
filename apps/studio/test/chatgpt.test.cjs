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
  supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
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
  assert.deepEqual(rows[1].efforts, ['high'])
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
  const row = { images: true, efforts: ['high'] }
  const prepared = prepare(input, row)
  assert.equal(prepared.input[1].url, url)
  assert.deepEqual(
    JSON.parse(prepared.input[0].text).map((x) => x.role),
    ['user', 'assistant', 'user']
  )
  assert.equal(prepared.effort, 'high')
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
    { ...item, efforts: ['high'] },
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
  assert.equal(options.env.CODEX_HOME, path.join(dir, 'chatgpt-profile'))
  assert.deepEqual(Object.keys(options.env).sort(), ['CODEX_HOME', 'HOME', 'LANG', 'PATH'])
  assert.ok(args.includes('cli_auth_credentials_store="keyring"'))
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
