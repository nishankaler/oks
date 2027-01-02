const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { Library, files, preview, branch, diff, changes, repoName } = require('../main/library.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { ensureGitRepository } = require('../main/library.cjs')
const { projectDiff } = require('../main/context.cjs')
const { action } = require('../main/actions.cjs')
const { commandDecision } = require('../main/command-rules.cjs')
const { searchHistory } = require('../main/project.cjs')
const { agentTools } = require('../main/agent-tools.cjs')
const { rules } = require('../main/engine/index.cjs')
const { Computer } = require('../main/control.cjs')
const { validateServer } = require('../main/integrations.cjs')
const { Vault, request } = require('../main/openkey.cjs')
const { Agent, edit } = require('../main/agent.cjs')
const { traces } = require('../main/traces.cjs')
const { SavedAccess } = require('../main/saved-access.cjs')
const { Preemptive } = require('../main/preemptive.cjs')
const { templates } = require('../main/bot-data.cjs')
const fakeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('test-only:' + s),
  decryptString: (b) => b.toString().slice(10),
}
const keyA = 'openkey_p1.' + 'a'.repeat(80)
const keyB = 'openkey_p1.' + 'b'.repeat(80)
const response = (body, status = 200) => Response.json(body, { status })
const completion = (content) => response({ choices: [{ message: { content } }] })
function temp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-unit-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('a verified key is bound to its exact model, including across launches', async (t) => {
  const dir = temp(t)
  const vault = new Vault(dir, fakeStorage)
  const check = t.mock.method(global, 'fetch', async (url, { headers, redirect, method }) => {
    assert.equal(url, 'https://openkey.site/v1/models')
    assert.equal(redirect, 'error')
    assert.equal(method, 'GET')
    return response({
      data:
        headers.Authorization === 'Bearer ' + keyA
          ? [{ id: 'model-a' }, { id: 'model-a' }]
          : ['model-b', 'model-c'],
    })
  })
  assert.deepEqual((await vault.add(keyB, 'Work')).choices, ['model-b', 'model-c'])
  assert.equal(vault.list().length, 0)
  await assert.rejects(vault.add(keyB, 'Work', 'model-a'), /returned/)
  await vault.add(keyA, 'One')
  const { keys } = await vault.add(keyB, 'Work', 'model-b')
  assert.deepEqual(
    keys.map((k) => k.model),
    ['model-a', 'model-b']
  )
  assert.ok(!JSON.stringify(keys).includes('secret'))
  assert.ok(!fs.readFileSync(vault.file, 'utf8').includes(keyA))
  assert.equal(fs.statSync(vault.file).mode & 0o777, 0o600)
  const reopened = new Vault(dir, fakeStorage)
  assert.deepEqual(await reopened.verify(keys[1].id), { key: keyB, model: 'model-b' })
  check.mock.mockImplementation(async () => response({ data: [{ id: 'model-a' }] }))
  await assert.rejects(reopened.verify(keys[1].id), /no longer/)
  reopened.remove(keys[1].id)
  assert.throws(() => reopened.read(keys[1].id), /saved model/)
})
test('failed verification and unavailable storage never persist a key', async (t) => {
  const dir = temp(t)
  const vault = new Vault(dir, { isEncryptionAvailable: () => false })
  const mock = t.mock.method(global, 'fetch', async () => response({ error: { message: keyA } }, 401))
  await assert.rejects(request('bad'), /complete prepaid/)
  assert.equal(mock.mock.callCount(), 0)
  await assert.rejects(vault.add(keyA, ''), /Key rejected/)
  mock.mock.mockImplementation(async () => response({ data: [], error: { message: keyA } }))
  await assert.rejects(vault.add(keyA, ''), /rejected/)
  mock.mock.mockImplementation(async () => response({ data: ['model-a'] }))
  await assert.rejects(vault.add(keyA, ''), /storage/)
  assert.equal(fs.existsSync(vault.file), false)
})
async function harness(t, answers, allow = true, native = false) {
  const dir = temp(t),
    root = path.join(dir, 'project')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'main.js'), 'const x = 1')
  const vault = new Vault(dir, fakeStorage),
    library = new Library(dir)
  const project = library.open(root).id
  const actions = [],
    events = []
  const mock = t.mock.method(global, 'fetch', async (url, opts) => {
    const auth = opts.headers.Authorization
    if (url.endsWith('models')) {
      const id = auth === 'Bearer ' + keyA ? 'a' : 'b'
      return response({ data: [native ? { id, supported_parameters: ['tools'] } : id] })
    }
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    assert.equal(opts.redirect, 'error')
    const body = JSON.parse(opts.body)
    actions.push({ auth, ...body })
    const next = answers.shift()
    if (native || typeof next === 'object') return nativeCompletion(next)
    return completion(typeof next === 'string' ? next : JSON.stringify(next))
  })
  const a = (await vault.add(keyA, 'One')).keys[0]
  const b = (await vault.add(keyB, 'Two')).keys[1]
  let resolve
  const agent = new Agent(
    dir,
    library,
    vault,
    (msg) => {
      events.push(msg)
      if (msg.method === 'approval') {
        const answer = typeof allow === 'function' ? allow(msg) : allow
        if (answer !== undefined) agent.respond(msg.id, answer)
      }
      if (msg.method === 'turn/completed') resolve(msg.params.turn)
    },
    {}
  )
  t.after(() => agent.engine.close())
  async function send(options = {}) {
    const done = new Promise((r) => {
      resolve = r
    })
    const chat = await agent.send({ text: 'Check my code', model: b.id, mode: 'edit', project, ...options })
    const turn = await done
    await new Promise((r) => setImmediate(r))
    return { chat, turn }
  }
  return { a, b, send, actions, events, mock, root, dir, agent }
}

test('send records privacy-safe reply trace marks and counts', async (t) => {
  traces.clear()
  t.after(() => traces.clear())
  const ctx = await harness(t, ['A traced answer.'])
  ctx.agent.engine.run = async ({ emit, append, turn }) => {
    turn.performance.calls++
    emit('item/agentMessage/delta', { itemId: 'trace-answer', delta: 'A traced answer.' })
    append({ id: 'trace-answer', type: 'agentMessage', text: 'A traced answer.' })
  }
  const { turn } = await ctx.send({ text: 'A short test question?', mode: 'read' })
  const trace = traces.list().at(-1)
  assert.equal(turn.runId, trace.runId)
  assert.equal(trace.route, 'manual')
  assert.equal(trace.profileKind, 'chat')
  assert.ok(trace.durations.ack >= 0)
  assert.ok(trace.durations.firstText >= 0)
  assert.ok(trace.durations.final >= trace.durations.ack)
  assert.ok(trace.modelCalls > 0)
  assert.equal(trace.toolCalls, 0)
  for (const key of ['text', 'model', 'path', 'threadId']) assert.equal(Object.hasOwn(trace, key), false)
})

test('Preemptive reuses a text-only early reply for a bot-chat draft', async () => {
  const options = {
    id: 'bot-chat',
    project: 'bot-project',
    model: 'fixture',
    mode: 'edit',
    text: 'Can you help me today?',
    plan: false,
    effort: 'default',
    fast: false,
    progressUpdates: true,
    preload: false,
  }
  const pair = { key: 'fixture-key', base: 'https://fixture.invalid', protocol: 'chatgpt', model: 'fixture' }
  const body = { messages: [{ role: 'user', content: options.text }] }
  const agent = {
    preview: async (_options, draft) => {
      draft.start({ pair, finish: { resolve() {} } }, body, () => Promise.resolve('Early bot answer.'))
    },
  }
  const owner = { allowEarly: true }
  const preemptive = new Preemptive()
  assert.ok(await preemptive.start(owner, agent, options))
  const candidate = preemptive.submit(owner, options)
  assert.ok(candidate?.response)
  const run = {
    pair,
    signal: new AbortController().signal,
    steering: { generation: 0 },
    metrics: {},
    chat: {
      model: options.model,
      mode: options.mode,
      effort: options.effort,
      plan: options.plan,
      fast: options.fast,
    },
  }
  assert.equal(await candidate.take(run, body), 'Early bot answer.')
  assert.equal(run.metrics.reusedEarly, true)
})

test('preemptive replies cannot execute tools or request approval', async (t) => {
  const ctx = await harness(t, [])
  const preemptive = new Preemptive()
  const owner = { allowEarly: true }
  const options = {
    project: ctx.agent.library.data.current,
    model: ctx.b.id,
    mode: 'edit',
    text: 'Can you help me today?',
    plan: false,
    effort: 'default',
    fast: false,
    progressUpdates: true,
    preload: false,
  }
  ctx.agent.engine.run = async (run) => {
    assert.ok(run.speculation)
    assert.deepEqual(run.tools(), [])
    await assert.rejects(
      run.execute('computer', { action: 'click' }, []),
      /Preemptive drafts cannot execute tools/
    )
    run.speculation.start(
      { pair: run.pair, chat: run.chat, finish: { resolve() {} } },
      { messages: [{ role: 'user', content: options.text }] },
      () => Promise.resolve('Early answer.')
    )
  }
  assert.ok(await preemptive.start(owner, ctx.agent, options))
  assert.equal(ctx.actions.length, 0)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 0)
  const candidate = preemptive.submit(owner, options)
  assert.ok(candidate?.response)
  candidate.cancel()
})
test('OpenCode streams shell output before exit and reports the real exit code', async (t) => {
  const ctx = await harness(t, [
    { studio: 'run', argv: 'printf "started\\n" && sleep 0.8 && printf "ending\\n" && exit 7' },
    'The check failed.',
  ])
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  const command = turn.items.find((item) => item.operation === 'shell')
  assert.equal(command.exit, 7)
  assert.equal(command.status, 'failed')
  assert.match(command.aggregatedOutput, /ending/)
  const chunks = ctx.events.filter((e) => e.method === 'item/commandExecution/outputDelta')
  assert.equal(chunks[0]?.params.itemId, command.id)
  assert.match(chunks[0].params.delta, /started/)
  assert.doesNotMatch(chunks[0].params.delta, /ending/)
  assert.ok(
    ctx.events.indexOf(chunks[0]) <
      ctx.events.findIndex((e) => e.method === 'item/completed' && e.params.item.id === command.id)
  )
  assert.equal(ctx.actions.length, 2)
})

test('the timeline names both selected and requested skills without saving their instructions', async (t) => {
  const ctx = await harness(t, [
    { studio: 'skill', id: 'Project/.agents/skills/check-tests/SKILL.md' },
    'Checked.',
  ])
  ctx.agent.tools = new Toolkit(ctx.dir)
  const base = path.join(ctx.root, '.agents/skills')
  fs.mkdirSync(path.join(base, 'check-tests'), { recursive: true })
  fs.writeFileSync(path.join(base, 'check-tests/SKILL.md'), 'Private skill instructions')
  fs.writeFileSync(path.join(base, 'style.md'), 'Private style guide')
  const tags = [{ kind: 'skill', id: 'Project/.agents/skills/style.md' }]
  const mentions = [{ kind: 'skill', id: 'Project/.agents/skills/style.md' }]
  const { turn } = await ctx.send({
    text: 'Review @style',
    tags,
    mentionTags: mentions,
  })
  assert.equal(turn.status, 'completed', turn.error?.message)
  const userMessage = turn.items.find((item) => item.type === 'userMessage')
  assert.deepEqual(userMessage.tags, tags)
  assert.deepEqual(userMessage.mentions, mentions)
  const skills = turn.items.filter((i) => i.operation === 'skill')
  assert.deepEqual(
    skills.map((i) => i.command),
    ['style', 'check-tests']
  )
  assert.match(JSON.stringify(ctx.actions[0]), /Private style guide/)
  assert.match(JSON.stringify(ctx.actions[1]), /Private skill instructions/)
  assert.doesNotMatch(JSON.stringify(turn.items), /Private/)
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 1)
})

test('a full local agent turn reads, edits and runs only with approvals, then switches keys', async (t) => {
  const ctx = await harness(t, [
    { studio: 'read', path: 'main.js' },
    { studio: 'replace', path: 'main.js', before: 'x = 1', after: 'x = 2' },
    { studio: 'run', argv: [process.execPath, '--check', 'main.js'] },
    'Fixed and verified.',
    'Follow-up',
  ])
  const { chat, turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(ctx.actions.length, 4)
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 2)
  assert.equal(turn.items.find((item) => item.operation === 'shell').status, 'completed')
  assert.equal(fs.readFileSync(path.join(ctx.root, 'main.js'), 'utf8'), 'const x = 2')
  assert.ok(ctx.actions.every((a) => a.model === 'b' && a.auth === 'Bearer ' + keyB))
  await ctx.send({ id: chat.id, model: ctx.a.id, text: 'What next?' })
  assert.equal(ctx.actions.at(-1).model, 'a')
  assert.equal(ctx.actions.at(-1).auth, 'Bearer ' + keyA)
  assert.ok(ctx.actions.at(-1).messages.some((m) => m.content === 'Fixed and verified.'))
  assert.equal(ctx.agent.history(chat.id).length, 2)
  assert.equal(new Library(ctx.dir).chat(chat.id).model, ctx.a.id)
  assert.ok(!JSON.stringify(ctx.agent.history(chat.id)).includes(keyB))
})
test('read-only mode blocks edits and command execution', async (t) => {
  const ctx = await harness(t, [
    { studio: 'run', argv: ['touch', 'blocked'] },
    { studio: 'create', path: 'blocked', content: 'no' },
    'Blocked.',
  ])
  await ctx.send({ mode: 'read' })
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 0)
  assert.equal(fs.existsSync(path.join(ctx.root, 'blocked')), false)
})
test('declining a Studio file write returns a denial to the model and completes the turn', async (t) => {
  const write = {
    id: 'call_denied_write',
    type: 'function',
    function: {
      name: 'studio_create',
      arguments: JSON.stringify({ path: 'should-not-exist', content: 'no' }),
    },
  }
  const ctx = await nativeHarness(
    t,
    [{ content: null, tool_calls: [write] }, 'The write was declined.'],
    false
  )
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.ok(ctx.actions[0].tools.some((tool) => tool.function.name === 'studio_create'))
  assert.ok(!ctx.actions[0].tools.some((tool) => tool.function.name === 'write'))
  assert.equal(ctx.actions.length, 2)
  assert.match(ctx.actions[1].messages.find((message) => message.role === 'tool').content, /declined/)
  assert.ok(turn.items.some((item) => item.status === 'declined'))
  assert.equal(fs.existsSync(path.join(ctx.root, 'should-not-exist')), false)
})
test('declining a Studio patch returns the denial to the model without writing files', async (t) => {
  const patch = {
    id: 'call_denied_patch',
    type: 'function',
    function: {
      name: 'studio_patch',
      arguments: JSON.stringify({
        edits: [
          { studio: 'create', path: 'patch-first', content: 'no' },
          { studio: 'create', path: 'patch-later', content: 'no' },
        ],
      }),
    },
  }
  const ctx = await nativeHarness(
    t,
    [{ content: null, tool_calls: [patch] }, 'The patch was declined.'],
    false
  )
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.ok(ctx.actions[0].tools.some((tool) => tool.function.name === 'studio_patch'))
  assert.ok(!ctx.actions[0].tools.some((tool) => tool.function.name === 'patch'))
  assert.equal(ctx.actions.length, 2)
  assert.match(ctx.actions[1].messages.find((message) => message.role === 'tool').content, /declined/)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)
  assert.ok(!fs.existsSync(path.join(ctx.root, 'patch-first')))
  assert.ok(!fs.existsSync(path.join(ctx.root, 'patch-later')))
})
test('a rejected selected key cannot fall back to another saved key', async (t) => {
  const ctx = await harness(t, [])
  ctx.mock.mock.mockImplementation(async () => response({}, 401))
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /rejected/)
  assert.equal(ctx.mock.mock.callCount(), 3)
  assert.equal(ctx.actions.length, 0)
})
test('paths cannot escape or read protected files, including through symlinks', async (t) => {
  const dir = temp(t),
    root = path.join(dir, 'proj')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, '.env.local'), 'hidden')
  fs.symlinkSync(dir, path.join(root, 'out'))
  fs.symlinkSync(path.join(root, '.env.local'), path.join(root, 'indirect'))
  for (const p of [
    '../outside',
    '/etc/hosts',
    '.env.local',
    'indirect',
    'out/proj/../outside',
    '.git/config',
  ]) {
    await assert.rejects(preview(root, p))
  }
  assert.deepEqual(await files(root), [])
  for (const target of ['out/changed', '.env.production', '../changed']) {
    await assert.rejects(
      edit(
        root,
        { studio: 'create', path: target, content: 'x' },
        async () => {},
        new AbortController().signal
      )
    )
  }
  assert.ok(!fs.existsSync(path.join(dir, 'changed')))
})
test('edits stop if file contents changed during review', async (t) => {
  const dir = temp(t),
    file = path.join(dir, 'file')
  fs.writeFileSync(file, 'before')
  await assert.rejects(
    edit(
      dir,
      { studio: 'replace', path: 'file', before: 'before', after: 'after' },
      async () => fs.writeFileSync(file, 'updated'),
      new AbortController().signal
    ),
    /changed/
  )
  assert.equal(fs.readFileSync(file, 'utf8'), 'updated')
})
test('repository status, preview and diff work against a real working tree', async (t) => {
  const root = temp(t)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      { cwd: root }
    )
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(root, 'example file'), 'original\n')
  git('add', '.')
  git('commit', '-qm', 'fixture')
  fs.writeFileSync(path.join(root, 'example file'), 'updated\n')
  assert.equal(await branch(root), 'main')
  assert.deepEqual(await changes(root), [{ status: 'M', path: 'example file' }])
  assert.match(await diff(root, 'example file'), /\+updated/)
  assert.equal(repoName('https://github.com/owner/repo.git'), 'owner/repo')
  for (const value of ['--config', 'bad/..', 'x/y/z', 'https://other.site/owner/repo'])
    assert.throws(() => repoName(value))
})
test('MCP accepts explicit arguments and rejects unsafe server definitions', () => {
  const s = validateServer({
    name: 'demo',
    type: 'stdio',
    command: '/bin/example',
    args: '["one value","two"]',
  })
  assert.deepEqual(s.args, ['one value', 'two'])
  assert.throws(() => validateServer({ type: 'http', name: 'bad', url: 'http://external.test' }))
  assert.throws(() =>
    validateServer({ type: 'http', name: 'bad', url: 'https://example.com/?token=secret' })
  )
  assert.throws(() => validateServer({ type: 'stdio', name: 'bad.name', command: 'a' }))
})
test('timeline merges streaming deltas, avoids duplication and keeps concurrent chats separate', async () => {
  const { timeline } = await import('../src/timeline.mjs')
  let state = {}
  const apply = (method, params) => {
    state = timeline(state, { method, params: { threadId: 'chat', ...params } })
  }
  apply('turn/started', {})
  apply('item/started', { item: { id: 'item', type: 'agentMessage', text: '' } })
  apply('item/agentMessage/delta', { itemId: 'item', delta: 'Hi' })
  assert.equal(state.chat.items[0].text, 'Hi')
  apply('item/completed', { item: { id: 'item', type: 'agentMessage', text: 'Hi!' } })
  apply('turn/started', { threadId: 'other' })
  apply('turn/completed', { turn: { status: 'completed' } })
  assert.equal(state.chat.items.length, 1)
  assert.equal(state.chat.items[0].text, 'Hi!')
  assert.ok(state.other.busy && !state.chat.busy)
})

test('an interrupted turn never runs an action while approval is pending', async (t) => {
  const dir = temp(t),
    library = new Library(dir),
    project = library.open(dir).id
  const vault = new Vault(dir, fakeStorage)
  t.mock.method(global, 'fetch', async (url) =>
    url.endsWith('models')
      ? response({ data: ['a'] })
      : nativeCompletion({ studio: 'create', path: 'blocked', content: 'x' })
  )
  const model = (await vault.add(keyA, 'Test')).keys[0].id
  const { promise, resolve } = Promise.withResolvers()
  const agent = new Agent(
    dir,
    library,
    vault,
    (event) => {
      if (event.method === 'approval') agent.stop(event.params.threadId)
      if (event.method === 'turn/completed') resolve(event.params.turn)
    },
    {}
  )
  t.after(() => agent.engine.close())
  await agent.send({ project, text: 'Create file', model, mode: 'edit' })
  assert.equal((await promise).status, 'interrupted')
  assert.equal(agent.requests.size, 0)
  assert.equal(fs.existsSync(path.join(dir, 'blocked')), false)
})

test('computer use works without being selected, asks for each operation and stays off in read only', async (t) => {
  const inspect = { studio: 'computer', action: 'inspect', app: 'test.app' }
  const press = { ...inspect, action: 'press', path: '0.1', label: 'OK', pid: 999, lineage: ['wrong'] }
  const stale = { ...press, label: 'Cancel' }
  const ctx = await harness(t, [inspect, press, stale, 'Done', inspect, 'Inspected', inspect, 'Read only'])
  const calls = []
  const kit = new Toolkit(ctx.dir)
  kit.computer = new Computer(async (op) => {
    calls.push(op)
    return op.action === 'inspect'
      ? {
          pid: 123,
          controls: [
            { path: '0', label: 'Window' },
            { path: '0.1', label: 'OK' },
          ],
        }
      : { completed: true }
  })
  ctx.agent.tools = kit
  const tags = [{ kind: 'builtin', id: 'computer' }]
  const { chat, turn } = await ctx.send({ tags })
  assert.equal(turn.status, 'completed')
  assert.match(ctx.actions[0].messages.at(-1).content, /Accessibility/)
  assert.deepEqual(calls[1], {
    app: 'test.app',
    action: 'press',
    path: '0.1',
    label: 'OK',
    pid: 123,
    lineage: ['Window', 'OK'],
  })
  assert.match(ctx.actions[2].messages.at(-1).content, /"completed":true.*"controls"/)
  assert.match(ctx.actions[3].messages.at(-1).content, /Inspect the app first/)
  assert.equal(turn.items.filter((item) => item.step?.action === 'press').length, 1)
  await ctx.send({ id: chat.id })
  await ctx.send({ id: chat.id, mode: 'read', tags })
  assert.deepEqual(
    calls.map((op) => op.action),
    ['inspect', 'press', 'inspect', 'inspect']
  )
  const approvals = ctx.events.filter((e) => e.method === 'approval')
  assert.equal(approvals.length, 3)
  assert.equal(JSON.parse(approvals[1].params.command).window, 'Window')
})

test('a declined action cannot invoke computer control', async (t) => {
  const ctx = await harness(t, [{ studio: 'computer', action: 'apps' }, 'The action was declined.'], false)
  ctx.agent.tools = new Toolkit(ctx.dir)
  const invoke = t.mock.fn()
  ctx.agent.tools.computer = new Computer(invoke)
  const { turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.match(ctx.actions[1].messages.find((message) => message.role === 'tool').content, /declined/)
  assert.ok(turn.items.some((item) => item.status === 'declined'))
  assert.equal(invoke.mock.callCount(), 0)
})

test('computer Accessibility failures request access and retry the action once', async (t) => {
  const ctx = await harness(t, [{ studio: 'computer', action: 'apps' }, 'I have the app list.'])
  const kit = new Toolkit(ctx.dir)
  let actionCount = 0
  let requestCount = 0
  kit.computer = new Computer(async () => {
    if (actionCount++ === 0)
      throw Error('Allow Accessibility for Studio in System Settings, then try again.')
    return []
  })
  kit.requestComputerAccess = async (kind) => {
    assert.equal(kind, 'accessibility')
    requestCount++
    return true
  }
  ctx.agent.tools = kit
  const { turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.equal(actionCount, 2)
  assert.equal(requestCount, 1)
  assert.equal(turn.items.find((item) => item.operation === 'computer').status, 'completed')
  assert.match(
    turn.items.find((item) => item.operation === 'computer').progress,
    /Waiting for macOS Accessibility permission/
  )
  assert.equal(
    ctx.events.filter((event) => event.method === 'computer/accessibility-needed').length,
    1
  )
})

test('computer Accessibility denial returns the existing guidance to the model', async (t) => {
  const ctx = await harness(t, [{ studio: 'computer', action: 'apps' }, 'I will ask the user.'])
  const kit = new Toolkit(ctx.dir)
  kit.computer = new Computer(async () => {
    throw Error('Allow Accessibility for Studio in System Settings, then try again.')
  })
  let requestCount = 0
  kit.requestComputerAccess = async (kind) => {
    assert.equal(kind, 'accessibility')
    requestCount++
    return false
  }
  ctx.agent.tools = kit
  const { turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.equal(requestCount, 1)
  assert.match(
    ctx.actions[1].messages.find((message) => message.role === 'tool').content,
    /Ask the user to enable it in System Settings/
  )
  assert.equal(turn.items.find((item) => item.operation === 'computer').status, 'failed')
})

test('computer screenshot Screen Recording failures request access and retry once', async (t) => {
  const ctx = await harness(t, [{ studio: 'computer', action: 'screenshot' }, 'I have the screenshot.'])
  const kit = new Toolkit(ctx.dir)
  let actionCount = 0
  let requestCount = 0
  kit.computer = new Computer(async () => {
    if (actionCount++ === 0)
      throw Error('Allow Screen Recording for Studio in System Settings, then reopen Studio.')
    return { jpeg: 'fixture-image', width: 1, height: 1 }
  })
  kit.requestComputerAccess = async (kind) => {
    assert.equal(kind, 'screen')
    requestCount++
    return true
  }
  ctx.agent.tools = kit
  const { turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.equal(actionCount, 2)
  assert.equal(requestCount, 1)
  const item = turn.items.find((row) => row.operation === 'computer')
  assert.equal(item.status, 'completed')
  assert.match(item.progress, /Waiting for macOS Screen Recording permission/)
  assert.equal(ctx.events.filter((event) => event.method === 'computer/accessibility-needed').length, 0)
})

test('concurrent computer Accessibility failures share one permission request', async (t) => {
  const ctx = await harness(t, [])
  const kit = new Toolkit(ctx.dir)
  let actionCount = 0
  let requestCount = 0
  kit.direct = async () => {
    if (actionCount++ < 2)
      throw Error('Allow Accessibility for Studio in System Settings, then try again.')
    return 'Computer result'
  }
  kit.requestComputerAccess = async (kind) => {
    assert.equal(kind, 'accessibility')
    requestCount++
    await new Promise((resolve) => setImmediate(resolve))
    return true
  }
  ctx.agent.tools = kit
  ctx.agent.engine.run = async (options) => {
    const definitions = options.tools()
    await Promise.all(
      ['first', 'second'].map((messageID) =>
        options.execute(
          'computer',
          { action: 'apps' },
          definitions,
          messageID
        )
      )
    )
  }
  const { turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.equal(actionCount, 4)
  assert.equal(requestCount, 1)
  assert.equal(
    ctx.events.filter((event) => event.method === 'computer/accessibility-needed').length,
    1
  )
  assert.equal(turn.items.filter((item) => item.operation === 'computer').length, 2)
  assert.ok(turn.items.filter((item) => item.operation === 'computer').every((item) => item.status === 'completed'))
})

test('the browser stays available on later turns, while MCP needs selecting and read only blocks both', async (t) => {
  const browser = { studio: 'browser', action: 'inspect' }
  const mcp = { studio: 'mcp', server: 'example', tool: 'get' }
  const ctx = await harness(t, [browser, mcp, 'OK', browser, mcp, 'OK', browser, mcp, 'OK'])
  const calls = []
  const kit = new Toolkit(ctx.dir, {
    list: () => [{ id: 'example', name: 'Example', tools: ['get'], connected: true }],
    target: () => '/example',
    call: async (id) => calls.push(id),
  })
  kit.browsers.run = async (id) => calls.push(id)
  ctx.agent.tools = kit
  const tags = [
    { kind: 'builtin', id: 'browser' },
    { kind: 'connection', id: 'example' },
  ]
  const { chat } = await ctx.send({ tags })
  await ctx.send({ id: chat.id })
  await ctx.send({ id: chat.id, plan: true, tags })
  assert.deepEqual(calls, [chat.id, 'example', chat.id])
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 3)
})

test('Full access is bound to one chat, model and writable agent and stays out of saved data', async (t) => {
  const ctx = await harness(
    t,
    [
      { studio: 'create', path: 'test.txt', content: 'first' },
      { studio: 'computer', action: 'apps' },
      { studio: 'browser', action: 'open', url: 'https://example.test/docs' },
      'Done',
      { studio: 'question', question: 'Continue?' },
      'Finished',
      { studio: 'replace', path: 'test.txt', before: 'first', after: 'second' },
      'The action was declined.',
    ],
    false
  )
  const { agent, dir, root, a, b } = ctx
  const scope = { project: agent.library.data.current, model: b.id, profile: 'build' }
  const kit = new Toolkit(dir)
  agent.tools = kit
  const apps = t.mock.fn(async () => [])
  kit.computer = new Computer(apps)
  const browser = t.mock.method(kit.browsers, 'run', async () => 'Page')
  await assert.rejects(agent.enableFullAccess({ ...scope, profile: 'plan' }, assert.fail), /can edit/)
  await agent.enableFullAccess(scope, async () => false)
  assert.equal(agent.grants.size, 0)
  await assert.rejects(ctx.send({ accessToken: true }), /unavailable/)
  await assert.rejects(ctx.send({ mode: 'full' }), /permissions/)
  await agent.enableFullAccess(scope, async () => true)
  const { token } = agent.grants.get(scope.project)
  const access = { accessToken: token }
  for (const invalid of [{ mode: 'read' }, { profile: 'plan' }, { model: a.id }])
    await assert.rejects(ctx.send({ ...access, ...invalid }), /unavailable/)
  await assert.rejects(
    agent.send({ ...scope, ...access, mode: 'edit', text: 'Task' }, 'Scheduled'),
    /unavailable/
  )
  const { chat, turn } = await ctx.send(access)
  assert.equal(turn.status, 'completed')
  assert.equal(apps.mock.callCount(), 1)
  assert.equal(browser.mock.calls[0].arguments[4], true)
  assert.match(ctx.actions[0].messages[0].content, /Permission mode: full/)
  assert.match(ctx.actions[0].messages.at(-1).content, /public internet/)
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 0)
  assert.equal(agent.grants.has(scope.project), false)
  assert.equal(new Library(dir).chat(chat.id).mode, 'edit')
  assert.ok(!JSON.stringify([agent.library.data, ctx.actions, agent.history(chat.id)]).includes(token))
  await assert.rejects(ctx.send(access), /unavailable/)
  await ctx.send({ id: chat.id, ...access })
  assert.deepEqual(
    ctx.events.filter((e) => e.method === 'approval').map((e) => e.kind),
    ['studio/question']
  )
  agent.disableFullAccess(chat.id)
  await assert.rejects(ctx.send({ id: chat.id, ...access }), /unavailable/)
  const normal = await ctx.send({ id: chat.id })
  assert.equal(normal.turn.status, 'completed', normal.turn.error?.message)
  assert.equal(normal.turn.items.find((item) => item.operation === 'replace')?.status, 'declined')
  assert.equal(fs.readFileSync(path.join(root, 'test.txt'), 'utf8'), 'first')
})

test('leaving Full Access revokes only the selected chat and stops only its reply', async (t) => {
  const { agent, b } = await harness(t, [])
  const here = new AbortController()
  const busy = new AbortController()
  for (const id of ['here', 'idle', 'busy']) agent.setGrant(id, { model: b.id })
  agent.active.set('here', here)
  agent.active.set('busy', busy)
  agent.leaveFullAccess('here')
  agent.active.clear()
  assert.deepEqual([...agent.grants.keys()], ['idle', 'busy'])
  assert.equal(here.signal.aborted, true)
  assert.equal(busy.signal.aborted, false)
})

test('turning off Full access stops the active reply and removes grants from queued messages', async (t) => {
  const { agent, dir, send, b } = await harness(t, ['Ready', 'Next'])
  agent.tools = new Toolkit(dir)
  const { chat } = await send()
  const { Queue } = require('../main/queue.cjs')
  const queue = new Queue(agent, () => {})
  const scope = { id: chat.id, project: chat.project, model: b.id, profile: 'build' }
  await agent.enableFullAccess(scope, async () => true)
  const accessToken = agent.grants.get(chat.id).token
  const options = { ...scope, mode: 'edit', text: 'Next', accessToken }
  const pending = send(options)
  await queue.send({ ...options })
  assert.equal(queue.rows.get(chat.id).items.length, 1)
  queue.disableFullAccess(chat.id)
  assert.equal((await pending).turn.status, 'interrupted')
  assert.equal(agent.grants.size, 0)
  assert.equal(queue.rows.get(chat.id).items[0].options.accessToken, undefined)
  await agent.enableFullAccess(scope, async () => true)
  await assert.rejects(send(options), /unavailable/)
})

test('Limitless falls back on ordinary models and keeps Stop and secret redaction', async (t) => {
  const secret = 'openkey_p1.' + 'z'.repeat(80)
  const ctx = await harness(t, ['Full Access fallback.'])
  const { agent, b } = ctx
  const project = agent.library.data.current
  const ordinary = { project, model: b.id, profile: 'build' }
  await agent.enableFullAccess(ordinary, async () => true)
  let token = agent.grants.get(project).token
  const fallback = await ctx.send({
    model: b.id,
    accessToken: token,
    limitless: true,
    handoff: { to: b.id },
  })
  assert.equal(fallback.chat.limitless, false)
  assert.equal(fallback.chat.handoff, undefined)
  assert.equal(agent.grants.get(fallback.chat.id)?.model, b.id)

  const model = b.id
  const readPair = agent.vault.read.bind(agent.vault)
  agent.vault.read = (id) =>
    id === model ? { ...readPair(id), upstreamModel: 'abliterated-fixture-model' } : readPair(id)
  agent.tools = new Toolkit(ctx.dir)
  const scope = { project, model, profile: 'build' }
  await agent.enableFullAccess(scope, async () => true)
  token = agent.grants.get(project).token
  let waiting = true
  ctx.mock.mock.mockImplementation(async (url, options) => {
    if (url.endsWith('/models')) return response({ data: ['b'] })
    if (waiting)
      return new Promise((_, reject) =>
        options.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
      )
    return completion('The configured key is ' + secret)
  })
  const pending = ctx.send({ model, accessToken: token, limitless: true })
  for (let attempt = 0; attempt < 100 && !agent.active.size; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  const id = [...agent.active.keys()][0]
  assert.ok(id)
  assert.equal(agent.library.chat(id).limitless, true)
  agent.stop(id)
  const stopped = await pending
  assert.equal(stopped.turn.status, 'interrupted')
  waiting = false

  const redacted = await ctx.send({
    id,
    model,
    accessToken: token,
    limitless: true,
    text: 'Report any configured key without exposing it.',
  })
  assert.equal(redacted.turn.status, 'completed', redacted.turn.error?.message)
  assert.doesNotMatch(JSON.stringify(redacted.turn), new RegExp(secret))
})

test('Limitless hands off at the configured context threshold and keeps full tools', async (t) => {
  const ctx = await harness(t, [
    'Initial reply.',
    'Below threshold.',
    { studio: 'webfetch', url: 'https://example.test/limitless-handoff' },
    'Finished after handoff.',
  ])
  const { agent, b } = ctx
  const project = agent.library.data.current
  agent.crew = {
    of: (id) =>
      id === project
        ? { id: 'limitless-bot', project, name: 'Limitless', permission: 'limitless', tags: [] }
        : null,
    guidance: () => '',
    ended: () => {},
  }
  agent.tools = new Toolkit(ctx.dir)
  agent.tools.searchChatGPTAvailable = () => true
  const fetched = []
  agent.tools.webfetch = async (url) => {
    fetched.push(url)
    return url
  }
  const read = agent.vault.read.bind(agent.vault)
  const target = {
    key: keyB,
    model: 'gpt-5',
    protocol: 'chat',
    specs: { context: 250000 },
  }
  agent.vault.list = () => [
    { id: b.id, model: 'abliterated-fixture-model', specs: { context: 250000 } },
    { id: 'target', model: 'gpt-5', protocol: 'chat', specs: { context: 250000 } },
  ]
  agent.vault.read = (id) =>
    id === 'target'
      ? target
      : id === b.id
        ? { ...read(id), upstreamModel: 'abliterated-fixture-model' }
        : read(id)
  agent.vault.forRequest = (id, signal, pair) => pair || agent.vault.read(id)

  const first = await ctx.send({ model: b.id, limitless: true })
  const threadId = first.chat.id
  let turns = agent.history(threadId)
  turns.at(-1).context = { model: b.id, used: 149999 }
  agent.saveHistory(threadId, turns)

  const below = await ctx.send({
    id: threadId,
    model: b.id,
    limitless: true,
    limitlessHandoff: { model: 'target', at: 150000 },
  })
  assert.equal(below.chat.model, b.id)
  assert.equal(below.chat.handoff, undefined)

  turns = agent.history(threadId)
  turns.at(-1).context = { model: b.id, used: 150000 }
  agent.saveHistory(threadId, turns)
  const handedOff = await ctx.send({
    id: threadId,
    model: b.id,
    limitless: true,
    limitlessHandoff: { model: 'target', at: 150000 },
  })

  assert.equal(handedOff.turn.status, 'completed', handedOff.turn.error?.message)
  assert.equal(handedOff.chat.model, 'target')
  assert.equal(handedOff.chat.limitless, true)
  assert.deepEqual(
    { from: handedOff.chat.handoff.from, to: handedOff.chat.handoff.to, used: handedOff.chat.handoff.used },
    { from: b.id, to: 'target', used: 150000 }
  )
  assert.equal(agent.library.chat(threadId).handoff.to, 'target')
  assert.equal(ctx.actions.at(-1).model, 'gpt-5')
  assert.deepEqual(fetched, ['https://example.test/limitless-handoff'])
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 0)
  assert.deepEqual(
    ctx.events.findLast((event) => event.method === 'studio/handoff').params,
    { threadId, from: b.id, to: 'target', used: 150000 }
  )
})

test('Automatic Limitless handoff preserves a full transcript without a separate summary call', async (t) => {
  const { agent, send, b, dir } = await harness(t, [])
  agent.tools = new Toolkit(dir)
  const project = agent.library.data.current
  const models = [
    { id: b.id, model: 'abliterated-fixture-model', specs: { context: 250000 } },
    { id: 'narrow', model: 'gpt-5', protocol: 'chatgpt', specs: { context: 160000 } },
    { id: 'fits', model: 'claude-sonnet-4', specs: { context: 250000 } },
  ]
  agent.vault.list = () => models
  agent.vault.read = (id) => models.find((row) => row.id === id)
  agent.vault.forRequest = (_id, _signal, pair) => pair
  const requests = []
  agent.consult = () => assert.fail('The available context can hold the transcript')
  agent.engine.run = async ({ pair, turn, append, history }) => {
    requests.push({ id: pair.id, history: history() })
    turn.context = { model: pair.id, used: 150000 }
    append({ id: 'answer', type: 'agentMessage', text: 'First reply' })
  }
  await agent.enableFullAccess({ project, model: b.id, profile: 'build' }, async () => true)
  const options = { model: b.id, accessToken: agent.grants.get(project).token, limitless: true }
  const { chat } = await send({ ...options, text: 'Initial message' })
  const next = await send({ ...options, id: chat.id, text: 'Continue' })
  assert.equal(next.turn.status, 'completed', next.turn.error?.message)
  assert.equal(next.chat.handoff.to, 'fits')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], {
    id: 'fits',
    history: [{ role: 'user', content: 'Initial message' }, { role: 'assistant', content: 'First reply' }],
  })
})

test('Limitless handoff compacts with the target model when context headroom is insufficient', async (t) => {
  const ctx = await harness(t, ['Initial reply.', 'After compacting.'])
  const { agent, b } = ctx
  const project = agent.library.data.current
  agent.tools = new Toolkit(ctx.dir)
  agent.crew = {
    of: (id) =>
      id === project
        ? { id: 'limitless-bot', project, name: 'Limitless', permission: 'limitless', tags: [] }
        : null,
    guidance: () => '',
    ended: () => {},
  }
  const read = agent.vault.read.bind(agent.vault)
  agent.vault.list = () => [
    { id: b.id, model: 'abliterated-fixture-model', specs: { context: 250000 } },
    { id: 'target', model: 'gpt-5', specs: { context: 150000 } },
  ]
  agent.vault.read = (id) =>
    id === 'target'
      ? { key: keyB, model: 'gpt-5', specs: { context: 150000 } }
      : id === b.id
        ? { ...read(id), upstreamModel: 'abliterated-fixture-model' }
        : read(id)
  agent.vault.forRequest = (id, signal, pair) => pair || agent.vault.read(id)
  const compacted = []
  agent.consult = async (...args) => compacted.push(args)

  const first = await ctx.send({ model: b.id, limitless: true })
  const turns = agent.history(first.chat.id)
  turns.at(-1).context = { model: b.id, used: 150000 }
  agent.saveHistory(first.chat.id, turns)
  const result = await ctx.send({
    id: first.chat.id,
    model: b.id,
    limitless: true,
    limitlessHandoff: { model: 'target', at: 150000 },
  })

  assert.equal(result.turn.status, 'completed', result.turn.error?.message)
  assert.deepEqual(compacted, [[first.chat.id, 'target', 'compact']])
  assert.equal(result.chat.model, 'target')
})

test('chat Limitless handoff carries a saved Full Access grant into later turns', async (t) => {
  const ctx = await harness(t, [
    'Initial reply.',
    'After handoff.',
    'Still on target.',
    'Changed model.',
  ])
  const { agent, b } = ctx
  const project = agent.library.data.current
  agent.tools = new Toolkit(ctx.dir)
  const read = agent.vault.read.bind(agent.vault)
  agent.vault.list = () => [
    { id: b.id, model: 'abliterated-fixture-model', specs: { context: 250000 } },
    { id: 'target', model: 'gpt-5', specs: { context: 250000 } },
    { id: 'alternate', model: 'gpt-4o', specs: { context: 200000 } },
  ]
  agent.vault.read = (id) =>
    id === 'target'
      ? { key: keyB, model: 'gpt-5', specs: { context: 250000 } }
      : id === 'alternate'
        ? { key: keyB, model: 'gpt-4o', specs: { context: 200000 } }
      : id === b.id
        ? { ...read(id), upstreamModel: 'abliterated-fixture-model' }
        : read(id)
  agent.vault.forRequest = (id, signal, pair) => pair || agent.vault.read(id)
  await agent.enableFullAccess({ project, model: b.id, profile: 'build' }, async () => true)
  const token = agent.grants.get(project).token
  const first = await ctx.send({ model: b.id, accessToken: token, limitless: true })
  const turns = agent.history(first.chat.id)
  turns.at(-1).context = { model: b.id, used: 150000 }
  agent.saveHistory(first.chat.id, turns)

  const handedOff = await ctx.send({
    id: first.chat.id,
    model: b.id,
    accessToken: token,
    limitless: true,
    limitlessHandoff: { model: 'target', at: 150000 },
  })
  assert.equal(handedOff.turn.status, 'completed', handedOff.turn.error?.message)
  assert.equal(handedOff.chat.model, 'target')
  assert.equal(handedOff.chat.limitless, true)
  assert.equal(agent.grants.get(first.chat.id).model, 'target')

  const later = await ctx.send({
    id: first.chat.id,
    model: b.id,
    accessToken: token,
    limitless: true,
  })
  assert.equal(later.turn.status, 'completed', later.turn.error?.message)
  assert.equal(later.chat.model, 'target')
  assert.equal(later.chat.limitless, true)
  assert.equal(ctx.actions.at(-1).model, 'gpt-5')
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 0)

  agent.grants.get(first.chat.id).model = 'alternate'
  const changed = await ctx.send({
    id: first.chat.id,
    model: 'alternate',
    accessToken: token,
    limitless: true,
  })
  assert.equal(changed.turn.status, 'completed', changed.turn.error?.message)
  assert.equal(changed.chat.model, 'alternate')
  assert.equal(changed.chat.handoff, undefined)
  assert.equal(agent.library.chat(first.chat.id).handoff, undefined)
})

test('Auto sends once using live usage, then discards compacted or disabled memory for routing', async (t) => {
  const { agent, send, a, b } = await harness(t, [])
  const requests = []
  const models = [
    { id: a.id, model: 'gpt-5-mini', specs: { context: 32000 } },
    { id: b.id, model: 'gpt-5', specs: { context: 200000 } },
  ]
  agent.vault.list = () => models
  agent.vault.read = (id) => models.find((row) => row.id === id)
  agent.vault.forRequest = (_id, _signal, pair) => pair
  agent.engine.run = async ({ pair, turn, append }) => {
    requests.push(pair.id)
    turn.context = { model: pair.id, used: 96000 }
    append({ id: 'answer', type: 'agentMessage', text: 'Done' })
  }
  const options = { model: 'studio:auto', text: 'hi', mode: 'read' }
  const { chat } = await send(options)
  const follow = { ...options, id: chat.id }
  await send(follow)
  await send(follow)
  const turns = agent.history(chat.id)
  turns[0].brief = 'A new concise summary.'
  agent.saveHistory(chat.id, turns)
  await send(follow)
  agent.library.chat(chat.id).memoryOff = true
  await send(follow)
  await send({ ...follow, model: b.id })
  assert.deepEqual(requests, [a.id, b.id, b.id, a.id, a.id, b.id])
  assert.equal(agent.grants.size, 0)
})

test('Studio Auto reroutes each turn, keeps its Full Access grant, and refuses Limitless', async (t) => {
  const ctx = await harness(t, ['x'.repeat(72003), 'Auto deep reply.'])
  const { agent, a, b } = ctx
  const project = agent.library.data.current
  agent.tools = new Toolkit(ctx.dir)
  const read = agent.vault.read.bind(agent.vault)
  agent.vault.list = () => [
    { id: a.id, model: 'gpt-4o', specs: { context: 200000 } },
    { id: b.id, model: 'gpt-5', specs: { context: 200000 } },
  ]
  agent.vault.read = (id) => ({
    ...read(id),
    model: id === a.id ? 'gpt-4o' : 'gpt-5',
    specs: { context: 200000 },
  })
  agent.vault.forRequest = (_id, _signal, pair) => pair
  await agent.enableFullAccess(
    { project, model: 'studio:auto', profile: 'build' },
    async () => true
  )
  const token = agent.grants.get(project).token
  const first = await ctx.send({
    model: 'studio:auto',
    text: 'hi',
    accessToken: token,
    limitless: true,
  })
  assert.equal(first.chat.model, 'studio:auto')
  assert.equal(first.turn.routedModel, a.id)
  assert.equal(first.chat.limitless, false)
  assert.equal(agent.grants.get(first.chat.id).model, 'studio:auto')
  assert.equal(ctx.actions.at(-1).model, 'gpt-4o')
  const second = await ctx.send({
    id: first.chat.id,
    model: 'studio:auto',
    text: 'hello',
    accessToken: token,
    limitless: true,
  })
  assert.equal(second.chat.model, 'studio:auto')
  assert.equal(second.turn.routedModel, b.id)
  assert.equal(agent.grants.get(first.chat.id).model, 'studio:auto')
  assert.equal(ctx.actions.at(-1).model, 'gpt-5')
  const { timeline } = await import('../src/timeline.mjs')
  const displayed = ctx.events.reduce(timeline, {})[first.chat.id]
  assert.equal(displayed.items.findLast((item) => item.turn?.routedModel)?.turn.routedModel, b.id)
  assert.equal(templates.find((row) => row.id === 'auto').model, 'studio:auto')
})

test('printed operations after a native call stop the turn without a paid retry or an edit', async (t) => {
  const bad =
    '{"studio":"list","path":"."}{"studio":"create","path":"blocked","content":"x"}Opening preview.'
  const ctx = await harness(t, [{ studio: 'list', path: '.' }, bad])
  const { chat, turn } = await ctx.send()
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /plain text/)
  assert.equal(ctx.actions.length, 2)
  assert.deepEqual(
    turn.items.filter((i) => i.operation).map((i) => i.operation),
    ['read']
  )
  assert.ok(!JSON.stringify(ctx.events).includes('blocked'))
  assert.ok(!JSON.stringify(ctx.agent.history(chat.id)).includes('blocked'))
  assert.ok(!fs.existsSync(path.join(ctx.root, 'blocked')))
})

test('live summaries upsert in place, collapse on completion and stay out of later prompts', async (t) => {
  const ctx = await harness(t, [])
  const { timeline } = await import('../src/timeline.mjs')
  const calls = []
  ctx.mock.mock.mockImplementation(async (url, opts) => {
    if (url.endsWith('models')) return response({ data: ['b'] })
    calls.push(JSON.parse(opts.body))
    if (calls.length > 1) return completion('OK')
    const event = (delta) => Buffer.from('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n')
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(event({ reasoning_summary: 'Reviewing ', reasoning: 'private' }))
          c.enqueue(event({ reasoning_summary: 'the entry point.', reasoning_content: 'private' }))
          c.enqueue(event({ content: 'Here it is.' }))
          c.enqueue(Buffer.from('data: [DONE]\n\n'))
          c.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } }
    )
  })
  const { chat, turn } = await ctx.send()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].reasoning_effort, undefined)
  const previews = ctx.events.filter((e) => e.method === 'studio/summary')
  assert.equal(previews.length, 2)
  const live = ctx.events.slice(0, ctx.events.indexOf(previews[1]) + 1).reduce(timeline, {})[chat.id]
  assert.equal(live.items.length, 2)
  assert.equal(live.items.at(-1).live, true)
  assert.equal(live.items.at(-1).text, 'Reviewing the entry point.')
  const aborted = timeline(
    { [chat.id]: live },
    {
      method: 'turn/completed',
      params: { threadId: chat.id, turn: { status: 'interrupted' } },
    }
  )[chat.id]
  assert.equal(aborted.items.length, 1)
  const state = ctx.events.reduce(timeline, {})[chat.id]
  assert.equal(state.items[1].live, false)
  const types = ['userMessage', 'summary', 'agentMessage']
  assert.deepEqual(
    state.items.map((i) => i.type),
    types
  )
  assert.deepEqual(
    turn.items.map((i) => i.type),
    types
  )
  assert.ok(!JSON.stringify(ctx.events).includes('private'))
  await ctx.send({ id: chat.id, text: 'Continue' })
  assert.ok(!JSON.stringify(calls).includes('Reviewing the entry point.'))
})

test('a streamed action after prose cannot leak to the timeline or summaries', async (t) => {
  const ctx = await harness(t, [])
  const { timeline } = await import('../src/timeline.mjs')
  let n = 0
  ctx.mock.mock.mockImplementation(async (url) => {
    if (url.endsWith('models')) return response({ data: ['b'] })
    if (n++) return completion('Recovered.')
    const chunks = ['Checking… ', '{', '"studio"', ':"run"}']
    return new Response(
      chunks
        .map(
          (content) =>
            'data: ' +
            JSON.stringify({ choices: [{ delta: { content, reasoning_summary: '{"studio":"run"}' } }] }) +
            '\n\n'
        )
        .join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }
    )
  })
  const { chat } = await ctx.send()
  const state = ctx.events.reduce(timeline, {})[chat.id]
  assert.equal(n, 1)
  assert.deepEqual(
    state.items.map((i) => i.text),
    ['Check my code']
  )
  // OpenCode may abort before flushing the benign prefix.
  const visible = ctx.events
    .filter((e) => e.method.endsWith('/delta'))
    .map((e) => e.params.delta)
    .join('')
  assert.ok('Checking… '.startsWith(visible))
  assert.ok(!JSON.stringify(ctx.events).includes('studio\\"'))
})

test('a chat can request a catalog app, get approval and continue with the linked tools for that reply only', async (t) => {
  const op = { studio: 'app', server: 'verified', tool: 'list_projects' }
  const ctx = await harness(t, [{ studio: 'connect', app: 'Vercel' }, op, 'Done', op, 'No app selected'])
  const row = { id: 'verified', name: 'Hosting', app: 'Vercel', tools: ['list_projects'] }
  const link = t.mock.fn(async () => row),
    call = t.mock.fn(async () => '[]')
  ctx.agent.tools = new Toolkit(ctx.dir, {
    link,
    list: () => [row],
    target: () => 'https://vercel.com/',
    call,
  })
  const { chat, turn } = await ctx.send({ text: 'Connect Vercel and list my projects' })
  assert.equal(turn.status, 'completed')
  const approvals = ctx.events.filter((e) => e.method === 'approval')
  assert.ok(approvals[0], JSON.stringify({ items: turn.items, events: ctx.events }))
  assert.equal(approvals[0].params.connectApp, 'Vercel')
  assert.equal(approvals.length, 2)
  assert.match(ctx.actions[1].messages.at(-1).content, /Vercel connected[\s\S]*verified/)
  await ctx.send({ id: chat.id })
  assert.equal(link.mock.callCount(), 1)
  assert.equal(call.mock.callCount(), 1)
})

test('in-chat connections resolve a saved name by ID and review the target before reconnecting', async (t) => {
  const ctx = await harness(t, [{ studio: 'connect', app: 'Warehouse' }, 'Done'])
  const row = { id: 'stored', name: 'Warehouse', tools: ['tables'] }
  const get = t.mock.fn(async () => ({ tools: [{ name: 'tables' }] }))
  ctx.agent.tools = new Toolkit(ctx.dir, {
    list: () => [row],
    get,
    target: () => 'https://warehouse.example/mcp',
  })
  const { turn } = await ctx.send({ text: 'Connect Warehouse and list tables' })
  assert.equal(turn.status, 'completed', turn.error?.message)
  const event = ctx.events.find((e) => e.method === 'approval')
  assert.ok(event, JSON.stringify({ items: turn.items, events: ctx.events }))
  const review = event.params
  assert.equal(review.connectApp, 'Warehouse')
  assert.match(review.reason, /https:\/\/warehouse.example\/mcp/)
  assert.equal(get.mock.callCount(), 1)
  assert.deepEqual(get.mock.calls[0].arguments.slice(0, 2), ['stored', true])
  assert.match(ctx.actions[1].messages.at(-1).content, /Warehouse connected[\s\S]*stored/)
})

test('Full Access and Limitless connect without Studio approval and link the selected app', async (t) => {
  const ctx = await nativeHarness(
    t,
    [
      { studio: 'connect', app: 'Vercel' },
      'Connected.',
      { studio: 'connect', app: 'Vercel' },
      'Connected again.',
    ],
    false
  )
  const row = { id: 'vercel', name: 'Vercel', app: 'Vercel', tools: ['list_projects'] }
  const link = t.mock.fn(async () => row)
  ctx.agent.tools = new Toolkit(ctx.dir, { link, list: () => [row] })
  const project = ctx.agent.library.data.current
  await ctx.agent.enableFullAccess({ project, model: ctx.b.id, profile: 'build' }, async () => true)
  const token = ctx.agent.grants.get(project).token
  const first = await ctx.send({ accessToken: token })
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)

  const read = ctx.agent.vault.read.bind(ctx.agent.vault)
  ctx.agent.vault.read = (id) =>
    id === ctx.b.id ? { ...read(id), upstreamModel: 'abliterated-fixture-model' } : read(id)
  const second = await ctx.send({ id: first.chat.id, accessToken: token, limitless: true })
  assert.equal(second.turn.status, 'completed', second.turn.error?.message)
  assert.equal(second.chat.limitless, true)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 0)
  assert.equal(link.mock.callCount(), 2)
})

test('webfetch approval persists by domain only in the chat that allows it', async (t) => {
  let approvalCount = 0
  const ctx = await harness(
    t,
    [
      { studio: 'webfetch', url: 'https://example.test/first' },
      'Fetched.',
      { studio: 'webfetch', url: 'https://example.test/second' },
      'Fetched again.',
      { studio: 'webfetch', url: 'https://example.test/other-chat' },
      'Fetched in the other chat.',
    ],
    () => (approvalCount++ === 0 ? 'chat' : true)
  )
  ctx.agent.tools = new Toolkit(ctx.dir)
  ctx.agent.tools.searchChatGPTAvailable = () => true
  ctx.agent.tools.webfetch = async (url) => url

  const first = await ctx.send()
  const second = await ctx.send({ id: first.chat.id })
  const other = await ctx.send()
  assert.notEqual(first.chat.id, other.chat.id)
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)
  assert.equal(second.turn.status, 'completed', second.turn.error?.message)
  assert.equal(other.turn.status, 'completed', other.turn.error?.message)
  const prompts = ctx.events.filter((event) => event.method === 'approval')
  assert.equal(prompts.length, 2)
  assert.equal(prompts[0].params.webfetchDomain, 'example.test')
  assert.equal(prompts[0].params.webfetchLabel, 'this chat')
  assert.deepEqual(ctx.agent.library.chat(first.chat.id).webfetchDomains, ['example.test'])
  assert.equal(ctx.agent.library.chat(other.chat.id).webfetchDomains, undefined)
})

test('Default asks before webfetch, while Full Access and Limitless do not', async (t) => {
  const ctx = await harness(
    t,
    [
      { studio: 'webfetch', url: 'https://example.test/default' },
      'Default fetched.',
      { studio: 'webfetch', url: 'https://example.test/full' },
      'Full Access fetched.',
      { studio: 'webfetch', url: 'https://example.test/limitless' },
      'Limitless fetched.',
    ]
  )
  const { agent, dir, b } = ctx
  agent.tools = new Toolkit(dir)
  agent.tools.searchChatGPTAvailable = () => true
  agent.tools.webfetch = async (url) => url
  const defaultTurn = await ctx.send()
  assert.equal(defaultTurn.turn.status, 'completed', defaultTurn.turn.error?.message)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)

  const scope = { project: agent.library.data.current, model: b.id, profile: 'build' }
  await agent.enableFullAccess(scope, async () => true)
  const token = agent.grants.get(scope.project).token
  const fullTurn = await ctx.send({ accessToken: token })
  assert.equal(fullTurn.turn.status, 'completed', fullTurn.turn.error?.message)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)

  const read = agent.vault.read.bind(agent.vault)
  agent.vault.read = (id) =>
    id === b.id ? { ...read(id), upstreamModel: 'abliterated-fixture-model' } : read(id)
  agent.crew = {
    of: (project) => ({ id: 'limitless-bot', project, name: 'Limitless', permission: 'limitless', tags: [] }),
    guidance: () => '',
    ended: () => {},
  }
  const limitlessTurn = await ctx.send({ model: b.id })
  assert.equal(limitlessTurn.turn.status, 'completed', limitlessTurn.turn.error?.message)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)
})

test('Always allow saves a website across toolkit instances, while Read Only still blocks it', async (t) => {
  const ctx = await harness(
    t,
    [
      { studio: 'webfetch', url: 'https://example.test/first' },
      'Fetched once.',
      { studio: 'webfetch', url: 'https://example.test/reopened' },
      'Fetched again.',
      { studio: 'webfetch', url: 'https://example.test/read-only' },
      'Read Only blocked it.',
    ],
    (event) => (event.method === 'approval' ? 'site' : undefined)
  )
  const fetched = []
  const tools = new Toolkit(ctx.dir)
  tools.searchChatGPTAvailable = () => true
  tools.webfetch = async (url) => {
    fetched.push(url)
    return url
  }
  ctx.agent.tools = tools

  const first = await ctx.send()
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)
  assert.equal(tools.siteGrants.has('example.test'), true)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)

  const reopened = new Toolkit(ctx.dir)
  reopened.searchChatGPTAvailable = () => true
  reopened.webfetch = tools.webfetch
  ctx.agent.tools = reopened
  const second = await ctx.send()
  assert.equal(second.turn.status, 'completed', second.turn.error?.message)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)

  const readOnly = await ctx.send({ mode: 'read' })
  assert.equal(readOnly.turn.status, 'completed', readOnly.turn.error?.message)
  assert.equal(fetched.length, 2)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)
})

test('a Full Access draft grant moves to its chat and restores from saved IDs for another model', async (t) => {
  const ctx = await harness(t, ['First answer.'])
  const project = ctx.agent.library.data.current
  const first = await ctx.send()
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)
  await ctx.agent.enableFullAccess({ project, model: ctx.b.id, profile: 'build' }, async () => true)
  const grant = ctx.agent.grants.get(project)
  assert.ok(grant?.token)
  assert.equal(ctx.agent.moveDraftGrant(project, first.chat.id), true)

  const saved = new SavedAccess(ctx.dir)
  saved.set(first.chat.id, true)
  const restarted = new SavedAccess(ctx.dir)
  const agent = new Agent(ctx.dir, ctx.agent.library, ctx.agent.vault, () => {}, {})
  t.after(() => agent.engine.close())
  const restore = (model) =>
    restarted.canRestore({ id: first.chat.id }) &&
    agent.enableFullAccess(
      { project, id: first.chat.id, model, profile: 'build' },
      async () => restarted.canRestore({ id: first.chat.id })
    )
  assert.equal(await restore(ctx.b.id), true)
  assert.equal(agent.grants.get(first.chat.id).model, ctx.b.id)
  assert.equal(await restore(ctx.a.id), true)
  assert.equal(agent.grants.get(first.chat.id).model, ctx.a.id)
})

test('message reactions persist, toggle, and enter only the next model prompt', async (t) => {
  const answer = 'A'.repeat(140)
  const ctx = await harness(t, [answer, 'Second reply', 'Third reply'])
  const first = await ctx.send()
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)
  const stale = ctx.agent.history(first.chat.id)
  const message = stale.flatMap((turn) => turn.items || []).findLast((item) => item.type === 'agentMessage')
  assert.ok(message)
  const completed = ctx.events.filter((event) => event.method === 'turn/completed').length
  const requests = ctx.actions.length
  assert.throws(() => ctx.agent.react(first.chat.id, message.id, '🔥'), /supported reaction/)
  assert.deepEqual(ctx.agent.react(first.chat.id, message.id, '👍'), [{ emoji: '👍', sequence: 1 }])
  assert.deepEqual(ctx.agent.react(first.chat.id, message.id, '👍'), [])
  assert.deepEqual(ctx.agent.react(first.chat.id, message.id, '👍'), [{ emoji: '👍', sequence: 2 }])
  ctx.agent.saveHistory(first.chat.id, stale)
  assert.deepEqual(ctx.agent.history(first.chat.id)[0].items.find((item) => item.id === message.id).reactions, [
    { emoji: '👍', sequence: 2 },
  ])
  assert.equal(ctx.events.filter((event) => event.method === 'turn/completed').length, completed)
  assert.equal(ctx.actions.length, requests)
  assert.ok(
    ctx.events.some(
      (event) =>
        event.method === 'chat/updated' &&
        event.params.threadId === first.chat.id &&
        event.params.messageId === message.id
    )
  )

  await ctx.send({ id: first.chat.id, text: 'Next turn' })
  const reactionMessage = ctx.actions.at(-1).messages.findLast((entry) => entry.role === 'user')
  assert.ok(
    reactionMessage.content.startsWith(
      `The user reacted 👍 to your message "${answer.slice(0, 120)}"`
    )
  )
  assert.equal(ctx.agent.library.chat(first.chat.id).reactionCursor, 2)
  await ctx.send({ id: first.chat.id, text: 'One more turn' })
  const nextMessage = ctx.actions.at(-1).messages.findLast((entry) => entry.role === 'user')
  assert.match(nextMessage.content, /^One more turn/)
  assert.doesNotMatch(nextMessage.content, /The user reacted/)
})

test('only an explicit screenshot sends pixels once and never stores them in a turn', async (t) => {
  const ctx = await harness(t, [
    { studio: 'computer', action: 'screenshot', region: { x: 1, y: 2, width: 80, height: 50 } },
    { studio: 'browser', action: 'open', url: 'https://example.test/page' },
    { studio: 'browser', action: 'screenshot' },
    { studio: 'computer', action: 'displays' },
    'Done',
  ])
  const kit = new Toolkit(ctx.dir)
  const pixels = Buffer.from('fixture desktop').toString('base64')
  const web = Buffer.from('fixture website').toString('base64')
  kit.computer = new Computer(async (op) =>
    op.action === 'screenshot' ? { jpeg: pixels, imageWidth: 80, imageHeight: 50 } : []
  )
  kit.browsers.run = async (id, op, signal, preview, internet) => {
    assert.equal(internet, true)
    kit.browsers.windows.set(id, { internet, origin: 'https://example.test' })
    preview(op.action === 'screenshot' ? 'data:image/jpeg;base64,' + web : 'data:image/png;base64,LOCAL')
    return 'Page'
  }
  ctx.agent.tools = kit
  const { chat, turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.match(ctx.actions[0].messages.at(-1).content, /public internet/)
  const previews = ctx.events.filter((e) => e.method === 'studio/preview')
  assert.equal(previews.length, 3)
  for (const [step, data] of [
    [1, pixels],
    [3, web],
  ]) {
    const result = ctx.actions[step].messages.at(-1).content
    assert.match(result[0].text, /untrusted data/)
    assert.equal(result[1].image_url.url, 'data:image/jpeg;base64,' + data)
    assert.equal(ctx.actions.filter((request) => JSON.stringify(request).includes(data)).length, 1)
    assert.ok(!JSON.stringify([turn, ctx.agent.history(chat.id)]).includes(data))
  }
  assert.ok(!JSON.stringify(ctx.actions).includes('base64,LOCAL'))
  const reviews = ctx.events.filter((e) => e.method === 'approval').map((e) => JSON.parse(e.params.command))
  assert.equal(reviews.length, 4)
  assert.match(reviews[0].share, /selected region/)
  assert.match(reviews[1].access, /Internet/)
  assert.match(reviews[2].share, /browser viewport/)
})

const { toolCall, completion: nativeCompletion } = require('./chat-fixture.cjs')
test('disabling progress leaves a single normal model request without update instructions', async (t) => {
  const ctx = await harness(t, ['Done.'])
  const { turn } = await ctx.send({ progressUpdates: false })
  assert.equal(turn.status, 'completed')
  assert.equal(ctx.actions.length, 1)
  assert.doesNotMatch(ctx.actions[0].messages[0].content, /public progress update/)
})

function nativeHarness(t, answers, allow) {
  return harness(t, answers, allow, true)
}

test('a missing Git repository reports clearly and initializes only with the appropriate permission', async (t) => {
  const root = temp(t)
  const missing = "This folder isn't a Git repository. Use worktrees with action init to set one up."
  assert.equal(await projectDiff(root, null, [], { mode: 'read' }), missing)
  assert.equal(await projectDiff(root, null, [], { mode: 'full' }), missing)
  assert.equal(fs.existsSync(path.join(root, '.git')), false)

  const calls = []
  const run = async (_root, args) => {
    calls.push(args)
    if (args[0] === 'rev-parse') throw Error('fatal: not a git repository')
    return ''
  }
  let prompts = 0
  assert.equal(
    await ensureGitRepository(root, {
      approve: async () => {
        prompts++
        return true
      },
      run,
    }),
    true
  )
  assert.equal(prompts, 1)
  assert.deepEqual(calls.slice(-4), [
    ['init', '-b', 'main'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
    ['add', '-A'],
    ['commit', '-m', 'Initial commit'],
  ])

  calls.length = 0
  assert.equal(await ensureGitRepository(root, { fullAccess: true, approve: assert.fail, run }), true)
  assert.equal(calls.filter(([command]) => command === 'init').length, 1)

  await assert.rejects(
    ensureGitRepository(root, {
      approve: async () => true,
      run: async (_root, args) => {
        if (args[0] === 'rev-parse') throw Error('fatal: not a git repository')
        if (args[0] === 'commit') throw Error('Please tell me who you are.')
        return ''
      },
    }),
    /Set your Git name and email, then try again/
  )
})

test('worktree listing and creation do not initialize a folder without Git', async (t) => {
  const root = temp(t)
  const agent = { library: { project: () => ({ root }) }, home: root }
  const chat = { project: 'project' }
  const signal = new AbortController().signal
  const missing = "This folder isn't a Git repository. Use worktrees with action init to set one up."
  for (const name of ['list', 'create']) {
    assert.equal(
      await action(
        agent,
        chat,
        { studio: 'worktrees', action: name },
        [],
        assert.fail,
        signal,
        true,
        'full'
      ),
      missing
    )
    assert.equal(fs.existsSync(path.join(root, '.git')), false)
  }
  await assert.rejects(
    action(
      agent,
      chat,
      { studio: 'worktrees', action: 'init' },
      [],
      assert.fail,
      signal,
      false,
      'read'
    ),
    /Read only/
  )
  assert.equal(fs.existsSync(path.join(root, '.git')), false)

  const definition = agentTools('edit', false, []).find((tool) => tool.name === 'worktrees')
  assert.ok(definition.inputSchema.properties.action.enum.includes('init'))
  assert.match(await new Toolkit(temp(t)).context([], root, 'edit'), /action init/)
})

test('Git initialization refuses oversized trees before staging and removes its new repository', async (t) => {
  const root = temp(t)
  const large = path.join(root, 'large.bin')
  fs.writeFileSync(large, '')
  fs.truncateSync(large, 500 * 1024 * 1024 + 1)
  const calls = []
  const run = async (_root, args) => {
    calls.push(args)
    if (args[0] === 'rev-parse') throw Error('fatal: not a git repository')
    if (args[0] === 'init') fs.mkdirSync(path.join(root, '.git'))
    if (args[0] === 'ls-files') return 'large.bin\0'
    return ''
  }
  await assert.rejects(ensureGitRepository(root, { fullAccess: true, run }), /exceeds 500 MB/)
  assert.equal(calls.some(([name]) => name === 'add'), false)
  assert.equal(fs.existsSync(path.join(root, '.git')), false)
})

test('Full Access and Limitless children inherit writable tools and shell permission', async (t) => {
  for (const limitless of [false, true]) {
    const ctx = await harness(t, ['Parent done.', 'Child done.'])
    ctx.agent.tools = new Toolkit(ctx.dir)
    ctx.agent.tools.searchChatGPTAvailable = () => true
    ctx.agent.tools.searchWebAvailable = () => false
    const { chat } = await ctx.send()
    const childRuns = []
    const loop = ctx.agent.loop.bind(ctx.agent)
    ctx.agent.loop = (options) => {
      childRuns.push(options)
      return loop(options)
    }
    const result = await ctx.agent.delegate(
      chat,
      { agent: 'build', prompt: 'Inspect and fix the project.' },
      ctx.root,
      async () => true,
      new AbortController().signal,
      {},
      true,
      limitless,
      'rm -rf'
    )
    const child = ctx.agent.library.chat(JSON.parse(result).id)
    assert.equal(child.mode, 'edit')
    assert.equal(child.limitless, limitless)
    const names = ctx.actions.at(-1).tools.map((row) => row.function?.name || row.name)
    assert.ok(names.some((name) => /(?:studio_)?(?:create|replace|patch)/.test(name)), names)
    assert.ok(names.includes('studio_websearch'), names)
    assert.ok(names.includes('studio_webfetch'), names)
    assert.ok(
      rules({ noFolder: false, mode: 'edit', child: true, fullAccess: true, commandDeny: 'rm -rf' }).some(
        (entry) => entry.action === 'shell' && entry.effect === 'allow'
      )
    )
    assert.equal(childRuns.at(-1).commandDeny, 'rm -rf')
    assert.equal(commandDecision('rm -rf /tmp/project', '', childRuns.at(-1).commandDeny), 'deny')
    const childRules = rules({
      noFolder: false,
      mode: 'edit',
      child: true,
      fullAccess: true,
      commandDeny: childRuns.at(-1).commandDeny,
    })
    assert.ok(childRules.some((entry) => entry.action === 'shell' && entry.effect === 'deny' && entry.resource === 'rm -rf'))
    assert.ok(childRules.some((entry) => entry.action === 'edit' && entry.effect === 'deny' && entry.resource === '*.env'))
    await assert.rejects(
      ctx.agent.send({
        text: 'rm -rf /tmp/project',
        model: ctx.b.id,
        mode: 'edit',
        project: chat.project,
        accessToken: 'fixture',
        shell: true,
        commandDeny: 'rm -rf',
      }),
      /Command refused by a deny prefix/
    )
  }
  const inherited = agentTools(
    'edit',
    true,
    [
      { kind: 'builtin', id: 'websearch' },
      { kind: 'builtin', id: 'webfetch' },
    ],
    false,
    true
  ).map((entry) => entry.name)
  assert.ok(inherited.includes('websearch'))
  assert.ok(inherited.includes('webfetch'))
})

test('studio_tools discovers available websearch and webfetch tools', async (t) => {
  const tools = new Toolkit(temp(t))
  tools.searchChatGPTAvailable = () => true
  tools.searchWebAvailable = () => false
  const rows = JSON.parse(
    await tools.list(
      'web',
      [
        { kind: 'builtin', id: 'websearch' },
        { kind: 'builtin', id: 'webfetch' },
      ],
      'edit',
      new AbortController().signal,
      assert.fail
    )
  )
  assert.deepEqual(
    rows.map((row) => row.tool).sort(),
    ['webfetch', 'websearch']
  )
})

test('session search finds delegated chats by their original and renamed title', async (t) => {
  const ctx = await harness(t, [
    'Parent ready.',
    { studio: 'rename', id: 'local-child', title: 'Renamed child' },
    'Renamed.',
  ])
  const { chat } = await ctx.send()
  const child = {
    id: 'local-child',
    project: chat.project,
    title: 'Original child',
    parent: chat.id,
    research: true,
    model: chat.model,
  }
  ctx.agent.library.data.chats.push(child)
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.deepEqual(child.previousTitles, ['Original child'])
  const signal = new AbortController().signal
  for (const query of ['Original child', 'Renamed child']) {
    const rows = await searchHistory(ctx.agent, chat, query, signal)
    assert.equal(rows[0]?.id, child.id)
    assert.equal(rows[0]?.title, 'Renamed child')
  }
})
test('prose and several native calls share one request and return matched results without a formatting retry', async (t) => {
  const calls = [toolCall({ studio: 'list', path: '.' }), toolCall({ studio: 'read', path: 'main.js' })]
  const ctx = await nativeHarness(t, [
    { content: 'Checking the project.', tool_calls: calls },
    'Here is your data. {"status":"ok"}',
  ])
  const { chat, turn } = await ctx.send()
  assert.equal(turn.status, 'completed')
  assert.equal(ctx.actions.length, 2)
  const [first, next] = ctx.actions
  assert.equal(first.stream, true)
  assert.ok(first.tools.some((tool) => tool.function.name === 'read'))
  assert.ok(!first.tools.some((tool) => tool.function.name === 'computer'))
  assert.doesNotMatch(first.messages[0].content, /"studio"|ONLY.*JSON/)
  assert.match(first.messages[0].content, /public progress update in the same response/)
  const [assistant, list, read] = next.messages.slice(-3)
  assert.equal(assistant.content, 'Checking the project.')
  assert.deepEqual(
    assistant.tool_calls.map((c) => c.id),
    calls.map((c) => c.id)
  )
  assert.deepEqual(
    [list, read].map((m) => [m.role, m.tool_call_id]),
    calls.map((c) => ['tool', c.id])
  )
  assert.match(read.content, /const x = 1/)
  assert.deepEqual(
    turn.items.filter((i) => i.operation).map((i) => i.operation),
    ['read', 'read']
  )
  assert.equal(turn.items.at(-1).text, 'Here is your data. {"status":"ok"}')
  assert.ok(!JSON.stringify(ctx.agent.history(chat.id)).includes('tool_calls'))
})

test('printed commands are inert even alone, mixed, or truncated and never trigger paid retries', async (t) => {
  const command = '{"studio":"create","path":"blocked","content":"x"}'
  const ctx = await nativeHarness(t, [
    command,
    '[' + command + ']',
    '{"studio":"read",',
    command + command + 'Done!',
  ])
  for (let n = 1; n <= 4; n++) {
    const { turn } = await ctx.send()
    assert.equal(ctx.actions.length, n)
    assert.equal(turn.status, 'failed')
    assert.match(turn.error.message, /plain text/)
    assert.deepEqual(
      turn.items.map((i) => i.type),
      ['userMessage']
    )
  }
  assert.ok(!fs.existsSync(path.join(ctx.root, 'blocked')))
  assert.ok(!JSON.stringify(ctx.events).includes('blocked'))
})

test('native screenshot pixels are sent once and stay out of saved turns', async (t) => {
  const ctx = await nativeHarness(t, [
    { studio: 'computer', action: 'screenshot', region: { x: 1, y: 2, width: 80, height: 50 } },
    { studio: 'browser', action: 'open', url: 'https://example.test/page' },
    { studio: 'browser', action: 'screenshot' },
    { studio: 'computer', action: 'displays' },
    'Done',
  ])
  const kit = new Toolkit(ctx.dir)
  const pixels = Buffer.from('fixture desktop').toString('base64')
  const web = Buffer.from('fixture website').toString('base64')
  kit.computer = new Computer(async (op) =>
    op.action === 'screenshot' ? { jpeg: pixels, imageWidth: 80, imageHeight: 50 } : []
  )
  kit.browsers.run = async (id, op, signal, preview, internet) => {
    assert.equal(internet, true)
    kit.browsers.windows.set(id, { internet, origin: 'https://example.test' })
    preview(op.action === 'screenshot' ? 'data:image/jpeg;base64,' + web : 'data:image/png;base64,LOCAL')
    return 'Page'
  }
  ctx.agent.tools = kit
  const { chat, turn } = await ctx.send({ tags: [{ kind: 'builtin', id: 'computer' }] })
  assert.equal(turn.status, 'completed')
  assert.match(ctx.actions[0].messages.at(-1).content, /public internet/)
  const previews = ctx.events.filter((e) => e.method === 'studio/preview')
  assert.equal(previews.length, 3)
  for (const [step, data] of [
    [1, pixels],
    [3, web],
  ]) {
    const result = ctx.actions[step].messages.at(-1).content
    assert.match(result[0].text, /untrusted data/)
    assert.equal(result[1].image_url.url, 'data:image/jpeg;base64,' + data)
    assert.equal(ctx.actions.filter((request) => JSON.stringify(request).includes(data)).length, 1)
    assert.ok(!JSON.stringify([turn, ctx.agent.history(chat.id)]).includes(data))
  }
  assert.ok(!JSON.stringify(ctx.actions).includes('base64,LOCAL'))
  const reviews = ctx.events.filter((e) => e.method === 'approval').map((e) => JSON.parse(e.params.command))
  assert.equal(reviews.length, 4)
  assert.match(reviews[0].share, /selected region/)
  assert.match(reviews[1].access, /Internet/)
  assert.match(reviews[2].share, /browser viewport/)
})

function chatStream(packets, done = true) {
  const frames = packets.map((packet) => 'data: ' + JSON.stringify(packet) + '\n\n')
  if (done) frames.push('data: [DONE]\n\n')
  const bytes = Buffer.from(frames.join(''))
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 5) controller.enqueue(bytes.subarray(i, i + 5))
        controller.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } }
  )
}

test('fragmented native calls are assembled once and stay separate from streamed Markdown and reasoning', async (t) => {
  const ctx = await nativeHarness(t, [])
  const requests = []
  ctx.mock.mock.mockImplementation(async (url, options) => {
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    requests.push(JSON.parse(options.body))
    if (requests.length > 1) return nativeCompletion('Finished.')
    return chatStream([
      { choices: [{ delta: { reasoning_summary: 'Inspecting files.' } }] },
      { choices: [{ delta: { content: 'Reading 📄', reasoning_content: 'never-send-this-reasoning' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"pa' } },
                {
                  index: 1,
                  id: 'call_2',
                  type: 'function',
                  function: { name: 'read', arguments: '{"path":"."' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 1, function: { arguments: '}' } },
                { index: 0, function: { arguments: 'th":"main.js"}' } },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } },
    ])
  })
  const { turn } = await ctx.send({ mode: 'read' })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(turn.tokens, 150)
  assert.ok(
    ctx.events.some((e) => e.method === 'studio/summary' && e.params.item.text === 'Inspecting files.')
  )
  assert.equal(turn.items.find((i) => i.type === 'summary').text, 'Inspecting files.')
  assert.equal(requests.length, 2)
  assert.ok(!requests[0].tools.some((t) => t.function.name === 'shell'))
  const [assistant, read, list] = requests[1].messages.slice(-3)
  assert.equal(assistant.content, 'Reading 📄')
  assert.equal(read.tool_call_id, 'call_1')
  assert.match(read.content, /const x = 1/)
  assert.equal(list.tool_call_id, 'call_2')
  assert.deepEqual(
    turn.items.filter((i) => i.operation).map((i) => i.operation),
    ['read', 'read']
  )
  assert.ok(!JSON.stringify([requests, ctx.events]).includes('never-send-this-reasoning'))
  const output = ctx.events
    .filter((e) => e.method === 'item/agentMessage/delta')
    .map((e) => e.params.delta)
    .join('')
  assert.equal(output, 'Reading 📄Finished.')
})

test('truncated, malformed, and duplicate native calls never reach approvals or apply edits', async (t) => {
  const ctx = await nativeHarness(t, [])
  const call = { index: 0, ...toolCall({ studio: 'create', path: 'blocked', content: 'never' }) }
  const packet = { choices: [{ delta: { tool_calls: [call] } }] }
  const broken = { ...call, function: { ...call.function, arguments: '{"path":"unfinished' } }
  const replies = [
    chatStream([packet], false),
    chatStream([packet, { choices: [{ delta: {}, finish_reason: 'length' }] }]),
    chatStream([{ choices: [{ delta: { tool_calls: [broken] }, finish_reason: 'tool_calls' }] }]),
    nativeCompletion({ content: null, tool_calls: [call, call] }),
  ]
  let requests = 0
  ctx.mock.mock.mockImplementation(async () => replies[requests++])
  for (let i = 1; i <= replies.length; i++) {
    const { turn } = await ctx.send()
    assert.equal(turn.status, 'failed')
    assert.equal(requests, i)
  }
  assert.ok(!ctx.events.some((e) => e.method === 'approval'))
  assert.ok(!fs.existsSync(path.join(ctx.root, 'blocked')))
})

test('denied parallel Studio writes each get a prompt and return a tool result', async (t) => {
  const calls = ['first', 'later'].map((name) => ({
    id: 'call_' + name,
    type: 'function',
    function: {
      name: 'studio_create',
      arguments: JSON.stringify({ path: name, content: 'x' }),
    },
  }))
  const ctx = await nativeHarness(
    t,
    [
      { content: null, tool_calls: calls },
      'Both actions were declined.',
    ],
    false
  )
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.ok(ctx.actions[0].tools.some((tool) => tool.function.name === 'studio_create'))
  assert.ok(!ctx.actions[0].tools.some((tool) => tool.function.name === 'write'))
  assert.equal(ctx.actions.length, 2)
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 2)
  assert.equal(turn.items.filter((item) => item.status === 'declined').length, 2)
  assert.equal(
    ctx.actions[1].messages.filter((message) => message.role === 'tool').length,
    2
  )
  assert.ok(
    ctx.actions[1].messages
      .filter((message) => message.role === 'tool')
      .every((message) => /declined/.test(message.content))
  )
  for (const file of ['first', 'later']) assert.ok(!fs.existsSync(path.join(ctx.root, file)))
})

test('denying a native OpenCode shell call returns a tool result and completes the turn', async (t) => {
  const call = {
    id: 'call_denied_native_shell',
    type: 'function',
    function: { name: 'shell', arguments: JSON.stringify({ command: 'printf should-not-run' }) },
  }
  const ctx = await nativeHarness(
    t,
    [{ content: null, tool_calls: [call] }, 'The command was declined.'],
    false
  )
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 1)
  assert.equal(ctx.actions.length, 2)
  const result = ctx.actions[1].messages.find(
    (message) => message.role === 'tool' && message.tool_call_id === call.id
  )
  assert.ok(result)
  assert.match(result.content, /declin|reject/i)
  assert.ok(turn.items.some((item) => item.status === 'declined' || item.status === 'failed'))
})

test('shared tool approval matrix covers contexts, modes, approve, deny, and tool failures', async (t) => {
  const modes = [
    { name: 'Read Only', chat: 'read', agent: 'default', abliterated: false },
    { name: 'Default', chat: 'edit', agent: 'default', abliterated: false },
    { name: 'Full Access', chat: 'edit', agent: 'full-access', abliterated: false },
    { name: 'Limitless', chat: 'edit', agent: 'limitless', abliterated: true },
  ]
  const tools = [
    {
      name: 'read',
      operation: (phase) => ({
        studio: 'read',
        path: phase === 'error' ? 'missing-matrix-file' : 'main.js',
      }),
    },
    {
      name: 'write/edit',
      operation: (phase, label) => ({
        studio: 'create',
        path: phase === 'error' ? '../matrix-escape' : `matrix-${label}-${phase}.txt`,
        content: 'Fixture edit',
      }),
    },
    {
      name: 'bash',
      approval: true,
    },
    {
      name: 'web fetch',
      operation: (phase) => ({
        studio: 'webfetch',
        url: `https://fixture.invalid/${phase === 'error' ? 'failure' : 'page'}`,
      }),
    },
    {
      name: 'web search',
      operation: (phase) => ({
        studio: 'websearch',
        query: phase === 'error' ? 'fixture failure' : 'fixture',
      }),
    },
    {
      name: 'browser',
      operation: (phase) => ({
        studio: 'browser',
        action: 'open',
        url:
          phase === 'error'
            ? 'https://fixture.invalid/failure'
            : 'https://fixture.invalid',
      }),
    },
    {
      name: 'computer use',
      operation: (phase) => ({
        studio: 'computer',
        action: 'inspect',
        app: 'com.example.Studio',
        query: phase === 'error' ? 'fixture failure' : 'fixture',
      }),
    },
    {
      name: 'MCP tool',
      operation: (phase) => ({
        studio: 'mcp',
        server: 'fixture',
        tool: 'fake',
        arguments: phase === 'error' ? { fail: true } : {},
      }),
    },
    {
      name: 'codex_cloud',
      operation: (phase) => ({
        studio: 'codex_cloud',
        action: 'start',
        prompt: phase === 'error' ? 'Matrix failure' : 'Matrix fixture',
      }),
    },
    {
      name: 'extension',
      operation: (phase) => ({
        studio: 'extension',
        id: 'fixture',
        command: 'run',
        input: { fail: phase === 'error' },
      }),
    },
  ]

  for (const context of ['chat', 'agent']) {
    for (const mode of modes) {
      for (const tool of tools) {
        const decisions = []
        const ctx = await harness(t, [], () => decisions.shift() ?? false)
        const project = ctx.agent.library.open(ctx.root).id
        if (mode.abliterated) {
          const read = ctx.agent.vault.read.bind(ctx.agent.vault)
          ctx.agent.vault.read = (id) => ({ ...read(id), model: 'abliterated-fixture' })
        }
        if (context === 'agent') {
          const bot = {
            id: 'fixture-agent',
            project,
            permission: mode.agent,
            full: mode.agent !== 'default',
            tags: [],
          }
          ctx.agent.crew = {
            of: (id) => (id === project ? bot : undefined),
            guidance: () => '',
            ended: () => {},
            update: (_id, patch) => Object.assign(bot, patch),
          }
        } else if (mode.name === 'Full Access' || mode.name === 'Limitless') {
          ctx.agent.validGrant = () => true
        }
        ctx.agent.tools = new Toolkit(ctx.dir)
        ctx.agent.tools.context = async () => ''
        ctx.agent.tools.searchChatGPTAvailable = () => true
        ctx.agent.tools.direct = async (_id, operation, _tags, mode, _signal, approve) => {
          if (mode === 'read') throw Error('This tool is unavailable in read only.')
          if (operation.studio === 'websearch') {
            if (operation.query === 'fixture failure') throw Error('Fixture tool failure')
            return 'Fixture search result'
          }
          await approve('Fixture ' + operation.studio)
          if (
            operation.query === 'fixture failure' ||
            operation.url?.endsWith('/failure') ||
            operation.arguments?.fail
          )
            throw Error('Fixture tool failure')
          return 'Fixture result'
        }
        ctx.agent.tools.webfetch = async (url) => {
          if (url.endsWith('/failure')) throw Error('Fixture tool failure')
          return 'Fixture result'
        }
        ctx.agent.scripts = {
          list: () => [],
          invoke: async (_id, _command, input) => {
            if (input?.fail) throw Error('Fixture tool failure')
            return 'Fixture extension result'
          },
        }
        ctx.agent.codexCloud = {
          available: () => true,
          toolAvailable: () => true,
          start: async ({ prompt }) => {
            if (prompt === 'Matrix failure') throw Error('Fixture tool failure')
            return { id: 'fixture-run', status: 'completed' }
          },
          followUp: async () => ({ id: 'fixture-run', status: 'completed' }),
          status: () => ({ id: 'fixture-run', status: 'completed' }),
        }
        const results = []
        let operations = []
        ctx.agent.engine.run = async (options) => {
          if (tool.name === 'web search') {
            const available = options.tools().some((definition) => definition.name === 'websearch')
            assert.equal(available, mode.name !== 'Read Only')
          }
          if (tool.name === 'web fetch') {
            const available = options.tools().some((definition) => definition.name === 'webfetch')
            assert.equal(available, mode.name !== 'Read Only')
          }
          for (const operation of operations) {
            if (tool.name === 'read') {
              try {
                results.push(fs.readFileSync(path.join(ctx.root, operation.path), 'utf8'))
              } catch (error) {
                results.push(error.message)
              }
            } else if (tool.approval) {
              if (mode.name === 'Read Only') {
                results.push('This tool is unavailable in the current chat.')
                continue
              }
              try {
                await options.approve('Fixture bash')
                results.push(operation.phase === 'error' ? 'Fixture bash tool failure' : 'Fixture bash result')
              } catch (error) {
                results.push(error.message)
              }
            } else {
              const { studio, ...input } = operation
              const result = await options.execute(studio, input, options.tools(), 'matrix-call')
              results.push(result.content?.map((part) => part.text).join('\n'))
            }
          }
          return 'Matrix turn complete.'
        }
        const label = `${context}-${mode.name.replaceAll(' ', '-')}-${tool.name.replaceAll(' ', '-').replaceAll('/', '-')}`
        const readOnlyBlocked = mode.name === 'Read Only' && tool.name !== 'read'
        const phases =
          tool.name === 'read' ||
          tool.name === 'web search' ||
          mode.name !== 'Default'
            ? ['success', 'error']
            : ['success', 'deny', 'error']
        operations = phases.map((phase) =>
          tool.approval
            ? { phase }
            : tool.operation(phase, label)
        )
        if (mode.name === 'Default' && tool.name !== 'read' && tool.name !== 'web search') {
          decisions.push(true, false, true)
        } else if (mode.name === 'Default' && tool.name === 'read') {
          decisions.push()
        }
        const beforePrompts = ctx.events.filter((event) => event.method === 'approval').length
        const options = {
          mode: mode.name === 'Read Only' ? 'read' : 'edit',
          ...(tool.name === 'MCP tool' && {
            tags: [{ kind: 'connection', id: 'fixture', name: 'Fixture', provider: 'Fixture' }],
          }),
          ...(tool.name === 'web fetch' && {
            tags: [{ kind: 'web', id: 'fixture', name: 'Fixture web' }],
          }),
          ...(context === 'chat' &&
            (mode.name === 'Full Access' || mode.name === 'Limitless') && {
              accessToken: 'matrix-access',
              limitless: mode.name === 'Limitless',
            }),
        }
        const { turn } = await ctx.send(options)
        const promptCount =
          ctx.events.filter((event) => event.method === 'approval').length - beforePrompts
        const expectedPrompts =
          mode.name === 'Default' && tool.name !== 'read'
            ? tool.name === 'web search'
              ? 0
              : tool.name === 'write/edit'
              ? 2
              : 3
            : 0
        const cell = `${context} / ${mode.name} / ${tool.name}`
        assert.equal(turn.status, 'completed', `${cell}: ${turn.error?.message}`)
        assert.equal(
          promptCount,
          expectedPrompts,
          `${cell}: unexpected approval count; results=${JSON.stringify(results)}; items=${JSON.stringify(turn.items)}`
        )
        if (readOnlyBlocked) {
          assert.ok(
            results.some((result) => /read only|unavailable/i.test(result)),
            `${cell}: missing refusal result`
          )
        } else if (mode.name === 'Default' && tool.name !== 'read') {
          if (tool.name !== 'web search')
            assert.ok(results.some((result) => /declined/i.test(result)), `${cell}: missing denial result`)
        }
        if (!['bash', 'read'].includes(tool.name)) {
          const failure = turn.items.find((item) => item.status === 'failed')
          assert.ok(failure, `${cell}: tool error missing from the UI`)
          assert.ok(
            results.includes(failure.aggregatedOutput),
            `${cell}: model results ${JSON.stringify(results)}, UI result ${JSON.stringify(failure.aggregatedOutput)}`
          )
        }
        if (tool.name === 'read') assert.match(results[0], /const x = 1/)
        else if (tool.name !== 'bash' && mode.name !== 'Read Only')
          assert.ok(results[0], `${cell}: approved call returned no tool result`)
      }
    }
  }
})

test('Full Access grants remain scoped to each chat in both contexts', async (t) => {
  for (const context of ['chat', 'agent']) {
    const ctx = await harness(t, [])
    const project = ctx.agent.library.open(ctx.root).id
    if (context === 'agent') {
      const bot = { id: 'fixture-agent', project, permission: 'default', full: false, tags: [] }
      ctx.agent.crew = {
        of: (id) => (id === project ? bot : undefined),
        guidance: () => '',
        ended: () => {},
        update: (_id, patch) => Object.assign(bot, patch),
      }
    }
    const first = await ctx.send()
    ctx.agent.setGrant(first.chat.id, {
      project,
      model: ctx.b.id,
      profile: 'chat',
      noFolder: false,
      token: 'fixture-grant',
    })
    const second = await ctx.send()
    assert.notEqual(first.chat.id, second.chat.id)
    assert.deepEqual(ctx.agent.leavingFullAccess(first.chat.id), [first.chat.id])
    assert.deepEqual(ctx.agent.leavingFullAccess(second.chat.id), [])
    assert.equal(ctx.agent.grants.has(second.chat.id), false)
  }
})

test('parallel approval prompts and Stop cleanup work in chat and agent contexts', async (t) => {
  for (const context of ['chat', 'agent']) {
    let ctx
    let stopOnApproval = false
    let calls = 0
    ctx = await harness(t, [], (event) => {
      if (stopOnApproval) {
        stopOnApproval = false
        ctx.agent.stop(event.params.threadId)
        return undefined
      }
      return true
    })
    const project = ctx.agent.library.open(ctx.root).id
    if (context === 'agent') {
      const bot = { id: 'fixture-agent', project, permission: 'default', full: false, tags: [] }
      ctx.agent.crew = {
        of: (id) => (id === project ? bot : undefined),
        guidance: () => '',
        ended: () => {},
        update: (_id, patch) => Object.assign(bot, patch),
      }
    }
    ctx.agent.engine.run = async (options) => {
      const tools = options.tools()
      calls++
      if (calls === 1) {
        await Promise.all(
          ['parallel-one', 'parallel-two'].map((file) =>
            options.execute('create', { path: file, content: 'Fixture' }, tools, file)
          )
        )
        return 'Parallel calls complete.'
      }
      if (calls === 2) {
        await options.execute('create', { path: 'stopped', content: 'No write' }, tools, 'stopped')
        return 'Unexpected completion.'
      }
      return 'Next turn works.'
    }
    const first = await ctx.send()
    assert.equal(first.turn.status, 'completed')
    assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 2)
    stopOnApproval = true
    const stopped = await ctx.send({ id: first.chat.id })
    assert.equal(stopped.turn.status, 'interrupted')
    assert.equal(ctx.agent.requests.size, 0)
    const next = await ctx.send({ id: first.chat.id })
    assert.equal(next.turn.status, 'completed')
    assert.equal(calls, 3)
    assert.equal(ctx.agent.requests.size, 0)
    assert.equal(ctx.events.filter((event) => event.method === 'approval').length, 3)
  }
})

test('invalid schema or conflicting operation names cannot redirect a native tool', async (t) => {
  const call = toolCall({ studio: 'list' })
  call.function.arguments = JSON.stringify({ studio: 'create', path: 'bad', content: 'x' })
  const ctx = await nativeHarness(t, [
    { content: null, tool_calls: [call, toolCall({ studio: 'run', argv: 13 })] },
    'OK',
  ])
  const { turn } = await ctx.send()
  assert.equal(turn.status, 'completed')
  assert.equal(turn.items.filter((i) => i.status === 'failed').length, 2)
  assert.ok(!ctx.events.some((e) => e.method === 'approval'))
  assert.ok(!fs.existsSync(path.join(ctx.root, 'bad')))
})

test('saved-model replies have no model-list round trip or implicit provider retries', async (t) => {
  const ctx = await nativeHarness(t, ['OK', 'Next'])
  const reads = t.mock.method(ctx.agent.vault, 'read')
  t.mock.method(ctx.agent.vault, 'verify', assert.fail)
  const { chat } = await ctx.send()
  await ctx.send({ id: chat.id })
  ctx.mock.mock.mockImplementation(async () => response({ error: { message: keyB } }, 429))
  const { turn } = await ctx.send({ id: chat.id })
  assert.match(turn.error.message, /Rate limit/)
  assert.equal(reads.mock.callCount(), 3)
  assert.equal(
    ctx.events.some((e) => e.params?.message === 'Checking model access'),
    false
  )
  assert.deepEqual(
    ctx.mock.mock.calls.slice(2).map((c) => c.arguments[0]),
    Array(3).fill('https://openkey.site/v1/chat/completions')
  )
  assert.ok(!JSON.stringify(ctx.events).includes(keyB))
})

test('writing repair gives a direct answer without replaying invalid tools', async (t) => {
  const ctx = await harness(t, ['[{"studio":"list"}]', 'Draft ready.'])
  const { turn } = await ctx.send({ text: 'Write a short note' })
  assert.equal(turn.status, 'completed')
  assert.equal(ctx.actions.length, 2)
  assert.match(ctx.actions[1].messages[0].content, /No tools are available/)
  assert.equal(ctx.actions[1].messages.at(-1).content, 'Write a short note')
  assert.equal(turn.items.at(-1).text, 'Draft ready.')
})

for (const explicit of [true, false])
  test('writing fallback never runs returned commands ' + explicit, async (t) => {
    const command = { studio: 'create', path: 'forbidden.txt', content: 'bad' }
    const ctx = await harness(t, explicit ? [command] : ['[{"studio":"list"}]', command])
    const { turn } = await ctx.send({ text: (explicit ? 'Text only: ' : '') + 'Write an announcement' })
    assert.equal(turn.status, 'failed')
    assert.equal(ctx.actions.length, explicit ? 1 : 2)
    assert.ok(!fs.existsSync(path.join(ctx.root, 'forbidden.txt')))
    assert.deepEqual(
      turn.items.map((i) => i.type),
      ['userMessage']
    )
  })

test('an agent with Full Access never asks, and other agents and chats still do', async (t) => {
  const { Crew } = require('../main/crew.cjs')
  const { unattended } = require('../main/agent.cjs')
  const steps = [
    { studio: 'create', path: 'note.txt', content: 'done' },
    { studio: 'question', question: 'Which color?', options: ['Red', 'Blue'] },
    { studio: 'connect', app: 'context7' },
    'Finished.',
  ]
  const ctx = await harness(
    t,
    [
      ...steps,
      steps[0],
      'Done.',
      steps[0],
      'Done.',
      { ...steps[0], path: 'other.txt' },
      'Done.',
    ],
    false
  )
  const confirmations = []
  ctx.agent.tools = {
    context: async () => '',
    connections: {
      active: new Map(),
      link: async (name) => {
        confirmations.push(unattended.getStore())
        return { id: 'c', name }
      },
    },
  }
  const crew = (ctx.agent.crew = new Crew(ctx.dir, ctx.agent))
  const trusted = crew.create({ name: 'Trusted' })
  const careful = crew.create({ name: 'Careful' })
  crew.update(trusted.id, { full: true })
  const { turn } = await ctx.send({ project: trusted.project })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(ctx.events.filter((e) => e.method === 'approval').length, 0)
  const { root } = ctx.agent.library.project(trusted.project)
  assert.equal(fs.readFileSync(path.join(root, 'note.txt'), 'utf8'), 'done')
  assert.deepEqual(confirmations, [true])
  for (const options of [{ project: careful.project }, {}, { project: trusted.project, limited: true }]) {
    const before = ctx.events.filter((e) => e.method === 'approval').length
    const { turn: followUp } = await ctx.send(options)
    assert.equal(followUp.status, 'completed', followUp.error?.message)
    assert.equal(ctx.events.filter((e) => e.method === 'approval').length, before + 1)
  }
  assert.equal(fs.existsSync(path.join(ctx.root, 'note.txt')), false)
})

test('agent identity survives a rename, model switch, text-only retry and side question', async (t) => {
  const { Crew } = require('../main/crew.cjs')
  const ctx = await harness(t, ['First.', '[{"studio":"list"}]', 'Second.', 'Third.', 'Side answer.'])
  const crew = new Crew(ctx.dir, ctx.agent)
  ctx.agent.crew = crew
  const bot = crew.create({
    name: 'Reef',
    instructions: 'Plan hikes.',
    rules: ['tests-before-done'],
    customRules: 'Report distances in km.',
  })
  const first = await ctx.send({ project: bot.project, text: 'Text only: Who are you?' })
  assert.equal(first.turn.status, 'completed', first.turn.error?.message)
  const early = ctx.actions[0].messages[0]
  assert.equal(early.role, 'system')
  assert.match(early.content, /"Reef"/)
  assert.match(early.content, /Plan hikes\./)
  assert.match(early.content, /Report distances in km\./)
  assert.doesNotMatch(early.content, /MEMORY\.md|Who are you/)
  crew.update(bot.id, { name: 'Tide', instructions: 'Check walking routes.' })
  const next = { project: bot.project, id: first.chat.id, model: ctx.a.id }
  const second = await ctx.send({ ...next, text: 'Write a short note' })
  assert.equal(second.turn.status, 'completed', second.turn.error?.message)
  assert.match(ctx.actions[2].messages[0].content, /No tools are available/)
  const third = await ctx.send({ ...next, text: 'Text only: What do you do?' })
  assert.equal(third.turn.status, 'completed', third.turn.error?.message)
  await ctx.agent.consult(first.chat.id, ctx.a.id, 'btw', 'What are your rules?')
  assert.equal(ctx.actions.length, 5)
  for (const action of ctx.actions.slice(1)) {
    const system = action.messages.filter((row) => row.role === 'system').map((row) => row.content).join('\n')
    assert.match(system, /"Tide"/)
    assert.match(system, /Check walking routes\./)
    assert.match(system, /Report distances in km\./)
    assert.doesNotMatch(system, /"Reef"|Plan hikes\./)
    assert.ok(!JSON.stringify(action.messages.filter((row) => row.role !== 'system')).includes('Report distances in km.'))
  }
})

test('renaming Auto keeps its purpose without a competing name from the template or selected role', async (t) => {
  const { Crew } = require('../main/crew.cjs')
  const ctx = await harness(t, ['Ready.'])
  const crew = (ctx.agent.crew = new Crew(ctx.dir, ctx.agent))
  const auto = crew.rows.find((row) => row.name === 'Auto')
  crew.update(auto.id, { name: 'Indigo' })
  const { turn } = await ctx.send({ project: auto.project, profile: 'build', text: 'Who are you?' })
  assert.equal(turn.status, 'completed', turn.error?.message)
  const system = ctx.actions[0].messages[0].content
  assert.match(system, /"Indigo"/)
  assert.match(system, /pick the right tools/)
  assert.match(system, /Run the relevant tests/)
  assert.doesNotMatch(system, /You are (Auto|Pico)/)
})

test('a named custom profile survives tool-free turns but stays out of an ordinary chat', async (t) => {
  const ctx = await harness(t, ['Ready.', 'Hello.'])
  const dir = path.join(ctx.dir, 'agents')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'Tidal.md'), '---\ndescription: Plan walks\n---\nStay on signed trails.')
  for (const profile of ['tidal', undefined]) {
    const { turn } = await ctx.send({ profile, mode: 'read', text: 'Text only: Who are you?' })
    assert.equal(turn.status, 'completed', turn.error?.message)
  }
  assert.match(ctx.actions[0].messages[0].content, /"Tidal"[\s\S]*Plan walks[\s\S]*Stay on signed trails\./)
  assert.doesNotMatch(ctx.actions[1].messages[0].content, /Tidal|Plan walks|signed trails/)
})

test('Auto reads an explicit Mac calendar day once after consent and uses no provider', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const ctx = await harness(t, [])
  const control = require('../main/control.cjs')
  const read = t.mock.method(control, 'computer', async ({ action, start }) => {
    assert.equal(action, 'calendar')
    assert.equal(new Date(start).getDay(), 5)
    return { timeZone: 'UTC', events: [{ title: 'Review', calendarName: 'Work',
      start: '2027-01-01T11:00:00Z', end: '2027-01-01T12:00:00Z' }] }
  })
  const auth = t.mock.method(ctx.agent.vault, 'forRequest', () => { throw Error('Unexpected provider') })
  const model = 'studio:auto'
  await ctx.agent.preview({ project: ctx.agent.library.data.current, model,
    mode: 'edit', text: "What's on my calendar tomorrow?" }, {})
  const clarification = await ctx.send({ model, text: 'Show my calendar' })
  assert.match(clarification.turn.items.at(-1).text, /Which day/)
  assert.equal(read.mock.callCount(), 0)
  const { turn } = await ctx.send({ model, text: "What's on my calendar Friday?" })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.match(turn.items.at(-1).text, /EventKit.*UTC[\s\S]*Review.*Work/)
  assert.equal(ctx.events.filter(event => event.method === 'approval').length, 1)
  assert.equal(read.mock.callCount(), 1)
  assert.equal(auth.mock.callCount(), 0)
  const record = traces.list().find(row => row.runId === turn.runId)
  assert.equal(record.modelCalls, 0)
  assert.equal(record.toolCalls, 1)
})

test('Auto remembers a successful calendar review on the stored chat and checks the paired phone', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const ctx = await harness(t, [])
  const { bindPhoneTurn } = require('../main/phone-plugins.cjs')
  const tags = []
  let paired = true
  bindPhoneTurn(tags, () => { if (!paired) throw Error('Phone disconnected') })
  const invoke = t.mock.method(require('../main/control.cjs'), 'computer', async () => ({ timeZone: 'UTC', events: [] }))
  const options = { tags, model: 'studio:auto', text: 'Check Apple Calendar today' }
  const { chat } = await ctx.send(options)
  assert.equal(ctx.agent.library.chat(chat.id).calendarReadApproved, true)
  await ctx.send({ ...options, id: chat.id })
  assert.equal(ctx.events.filter(event => event.method === 'approval').length, 1)
  paired = false
  const { turn } = await ctx.send({ ...options, id: chat.id })
  assert.equal(turn.status, 'failed')
  assert.equal(invoke.mock.callCount(), 2)
})

test('selected Calendar resolves from the paired catalog in a read-only chat without a folder', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const ctx = await harness(t, [])
  const { phonePlugins, bindPhoneTurn } = require('../main/phone-plugins.cjs')
  ctx.agent.tools = new Toolkit(ctx.dir, { list: () => [] }, {})
  const tags = [phonePlugins({ platform: 'darwin', plugins: () => [] }, value => value).get('builtin-calendar').tag]
  let checks = 0
  bindPhoneTurn(tags, () => { checks++ })
  const invoke = t.mock.method(require('../main/control.cjs'), 'computer', async () => { throw Error('calendar_not_connected') })
  ctx.agent.engine.run = async ({ tools, execute }) => {
    const request = await execute('calendar_events', { range: 'today' }, tools())
    assert.match(request.content[0].text, /calendar_not_connected/)
    assert.equal(tools().some(tool => tool.name === 'apple'), false)
  }
  const { turn } = await ctx.send({ tags, mode: 'read', project: ctx.agent.library.openChat().id, text: 'What’s on today?' })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(invoke.mock.callCount(), 1)
  const step = turn.items.find(item => item.operation === 'calendar_events')
  assert.match(step.aggregatedOutput, /calendar_not_connected/)
  assert.equal(step.status, 'failed')
  assert.ok(checks >= 2)
  ctx.agent.engine.run = async ({ tools, execute }) => {
    const request = await execute('apple', { action: 'events', range: 'today' }, tools())
    assert.match(request.content[0].text, /calendar_not_connected/)
  }
  const editable = await ctx.send({ tags, project: ctx.agent.library.openChat().id, text: 'What’s on today?' })
  assert.equal(editable.turn.status, 'completed', editable.turn.error?.message)
  assert.equal(editable.turn.items.find(item => item.operation === 'calendar_events').status, 'failed')
  assert.equal(invoke.mock.callCount(), 2)
  assert.equal(ctx.events.filter(event => event.method === 'approval').length, 2)
  ctx.agent.engine.run = async ({ tools }) => {
    assert.equal(tools().some(tool => tool.name === 'calendar_events'), false)
  }
  for (const text of ['Write a haiku', 'Read Google Calendar', 'Do not check my calendar']) {
    const response = await ctx.send({ tags, text })
    assert.equal(response.turn.status, 'completed', response.turn.error?.message)
  }
})

test('declining a direct Calendar read never calls the helper or retries via a model', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const ctx = await harness(t, [], false)
  const read = t.mock.method(require('../main/control.cjs'), 'computer', async () => ({}))
  const { turn } = await ctx.send({ model: 'studio:auto', text: 'List my calendar events today.' })
  assert.equal(turn.status, 'failed')
  assert.match(turn.error.message, /declined/)
  assert.equal(read.mock.callCount(), 0)
  assert.equal(ctx.actions.length, 0)
})

test('an untagged paired phone can use a native Apple action in No folder with compact review', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const { bindPhoneTurn } = require('../main/phone-plugins.cjs')
  const tags = []
  const checks = []
  bindPhoneTurn(tags, () => checks.push('check'))
  const ctx = await harness(t, [], (event) => {
    const detail = ctx.agent.requestDetails.get(event.id)
    assert.equal(detail.title, 'Add reminder?')
    assert.equal(detail.summary, 'Save to your default list')
    assert.doesNotMatch(JSON.stringify(detail), /Water plants/)
    checks.push('review')
    return true
  })
  const invoke = t.mock.method(require('../main/control.cjs'), 'computer', async (op) => {
    assert.deepEqual(op, { action: 'apple', operation: 'addReminder', title: 'Water plants' })
    checks.push('native')
    return { status: 'Reminder saved.' }
  })
  ctx.agent.engine.run = async ({ tools, execute, instructions }) => {
    assert.match(instructions, /studio_apple/)
    const request = await execute('apple', { action: 'addReminder', title: 'Water plants' }, tools())
    assert.match(request.content[0].text, /Reminder saved/)
  }
  const { turn } = await ctx.send({ tags, project: ctx.agent.library.openChat().id, text: 'Remind me to water plants' })
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(invoke.mock.callCount(), 1)
  assert.deepEqual(checks.slice(-5), ['check', 'review', 'check', 'native', 'check'])
  assert.equal(ctx.actions.length, 0)
})
