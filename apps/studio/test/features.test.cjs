const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Library } = require('../main/library.cjs')
const { Agent, edit } = require('../main/agent.cjs')
const { rewind } = require('../main/checkpoints.cjs')
const { Queue } = require('../main/queue.cjs')
const { rules, templates, template, grep, validateImages } = require('../main/context.cjs')

function fixture(t, respond) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-features-')))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const root = path.join(dir, 'project')
  fs.mkdirSync(root)
  const library = new Library(dir)
  const project = library.open(root).id
  const events = []
  const vault = {
    forRequest: async () => ({ key: 'ok_live_p1.' + 'x'.repeat(80), model: 'fixture' }),
    read: () => {},
  }
  const agent = new Agent(dir, library, vault, (m) => {
    events.push(m)
    if (m.method === 'approval') respond?.(agent, m)
  })
  t.after(() => agent.engine.close())
  const chat = { id: 'local-a', project, title: 'Example' }
  library.data.chats.push(chat)
  return { dir, root, library, chat, agent, events, project }
}
const allow = async () => true
test('undo and redo round-trip overlapping edits and creates with a clean conflict check', async (t) => {
  const { agent, chat, root } = fixture(t)
  fs.writeFileSync(path.join(root, 'file'), 'one')
  const items = []
  for (const op of [
    { studio: 'replace', path: 'file', before: 'one', after: 'two' },
    { studio: 'create', path: 'new', content: 'created' },
    { studio: 'replace', path: 'file', before: 'two', after: 'three' },
  ])
    await edit(root, op, allow, t.signal, (checkpoint) => items.push({ type: 'fileChange', checkpoint }))
  agent.saveHistory(chat.id, [{ items }])
  const undo = () => rewind(agent, chat, root, false, allow)
  const redo = () => rewind(agent, chat, root, true, allow)
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  await rewind(agent, chat, root, false, async () => false)
  assert.equal(read('file'), 'three')
  fs.writeFileSync(path.join(root, 'new'), 'my work')
  await assert.rejects(undo(), /changed/)
  assert.equal(read('file'), 'three')
  fs.writeFileSync(path.join(root, 'new'), 'created')
  await undo()
  assert.equal(read('file'), 'one')
  assert.equal(fs.existsSync(path.join(root, 'new')), false)
  assert.equal(agent.history(chat.id).length, 0)
  fs.symlinkSync('file', path.join(root, 'new'))
  await assert.rejects(redo(), /linked/)
  assert.equal(read('file'), 'one')
  fs.unlinkSync(path.join(root, 'new'))
  await redo()
  assert.equal(read('new'), 'created')
  assert.equal(read('file'), 'three')
  assert.equal(agent.history(chat.id).length, 1)
  await assert.rejects(redo(), /Nothing/)
})
test('project commands use quoted arguments, nested names and literal shell text', async (t) => {
  const { root, dir } = fixture(t)
  fs.mkdirSync(path.join(root, '.opencode/commands/team'), { recursive: true })
  const file = '.opencode/commands/team/demo.md'
  fs.writeFileSync(path.join(root, file), '---\nagent: build\n---\n$1 / $2 / $ARGUMENTS / !`echo no`')
  fs.symlinkSync(dir, path.join(root, '.opencode/commands/escape'))
  assert.deepEqual(
    (await templates(root)).map((t) => t.name),
    ['team/demo']
  )
  assert.equal(
    await template(root, file, '"two words" a b'),
    'two words / a b / "two words" a b / !`echo no`'
  )
  await assert.rejects(template(root, '../private.md', ''), /unavailable/)
})
test('literal search and scoped instructions skip protected paths, duplicates and external links', async (t) => {
  const { root, dir } = fixture(t)
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Root')
  fs.writeFileSync(path.join(root, 'src/CLAUDE.md'), 'Nested')
  fs.writeFileSync(path.join(root, 'src/a.js'), 'skip\nLiteral.*')
  fs.writeFileSync(path.join(root, '.env'), 'Literal.*')
  fs.writeFileSync(path.join(dir, 'private'), 'Literal.*')
  fs.symlinkSync(path.join(dir, 'private'), path.join(root, 'link'))
  const seen = new Set()
  assert.match(await rules(root, '', seen), /Root/)
  assert.doesNotMatch(await rules(root, 'src', seen), /Root/)
  assert.equal(await rules(root, 'src', seen), '')
  const { results } = await grep(root, 'literal.*')
  assert.deepEqual(results, [{ path: 'src/a.js', line: 2, text: 'Literal.*' }])
  assert.throws(() => validateImages([{ data: 'str', mimeType: 'image/svg+xml' }]))
})
test('summaries replace earlier context without losing history, side answers stay private to the dialog', async (t) => {
  const { agent, chat, project } = fixture(t)
  const turns = ['first', 'second', 'third'].map((text) => ({
    items: [{ type: 'userMessage', content: [{ text }] }],
  }))
  agent.saveHistory(chat.id, turns)
  const requests = []
  const replies = ['side only', 'A compact summary', 'Follow up']
  t.mock.method(global, 'fetch', async (_, o) => {
    requests.push(JSON.parse(o.body))
    return Response.json({ choices: [{ message: { content: replies.shift() } }] })
  })
  await agent.consult(chat.id, 'key', 'btw', 'Why?')
  assert.deepEqual(agent.history(chat.id), turns)
  await agent.consult(chat.id, 'key', 'compact')
  assert.equal(agent.history(chat.id).length, 3)
  assert.doesNotMatch(JSON.stringify(requests[1]), /third/)
  const done = Promise.withResolvers()
  agent.emit = (e) => {
    if (e.method === 'turn/completed') done.resolve(e.params.turn)
  }
  await agent.send({ id: chat.id, project, mode: 'read', text: 'Next', model: 'key' })
  assert.equal((await done.promise).status, 'completed')
  assert.match(JSON.stringify(requests[2]), /A compact summary/)
  assert.doesNotMatch(JSON.stringify(requests[2]), /side only/)
  assert.ok(requests[2].messages.some((m) => m.content === 'third'))
  assert.equal(agent.history(chat.id).length, 4)
})
test('queue pauses on stop, supports edit, and never changes project or model', async (t) => {
  const { agent, chat, project } = fixture(t)
  const queue = new Queue(agent, agent.emit)
  const sent = []
  agent.send = async (o) => {
    sent.push(o)
    return chat
  }
  agent.active.set(chat.id, new AbortController())
  const options = { id: chat.id, text: 'second', project, model: 'chosen' }
  await queue.send(options)
  await queue.send({ ...options, text: 'third' })
  await assert.rejects(queue.send({ ...options, project: 'other' }), /project/)
  agent.active.delete(chat.id)
  queue.completed({ threadId: chat.id, turn: { status: 'interrupted' } })
  await queue.next(chat.id)
  assert.deepEqual(sent, [])
  assert.equal(queue.change(chat.id, queue.rows.get(chat.id).items[1].key, 'edit').text, 'third')
  await queue.change(chat.id, null, 'resume')
  assert.deepEqual(sent, [options])
  assert.equal(queue.rows.size, 0)
})
test('queue enqueue exposes a queued follow-up before dispatch', async (t) => {
  const { agent, chat, project } = fixture(t)
  const events = []
  const queue = new Queue(agent, (event) => events.push(event))
  agent.active.set(chat.id, new AbortController())
  const queuedId = queue.enqueue({ id: chat.id, project, text: 'Focus on tests', model: 'chosen' })
  assert.equal(queue.rows.get(chat.id).items[0].key, queuedId)
  assert.equal(queue.rows.get(chat.id).items[0].options.text, 'Focus on tests')
  assert.equal(events.at(-1).method, 'queue')
  assert.deepEqual(events.at(-1).params.queue[0], {
    key: queuedId,
    text: 'Focus on tests',
    canSteer: false,
  })
  queue.change(chat.id, queuedId, 'remove')
  assert.equal(queue.rows.has(chat.id), false)
  agent.active.delete(chat.id)
})
test('pending request details omit raw command and path data', async (t) => {
  const { agent, chat } = fixture(t)
  const signal = new AbortController().signal
  const response = agent.interact(chat.id, {
    command: 'run /private/payload',
    cwd: '/private/project',
    reason: 'Run this command?',
  }, signal)
  const [[id, details]] = [...agent.requestDetails]
  assert.equal(details.threadId, chat.id)
  assert.equal(details.kind, 'tool')
  assert.equal(details.action, 'command')
  assert.equal(details.title, 'Review command')
  assert.equal(Object.hasOwn(details, 'command'), false)
  assert.equal(Object.hasOwn(details, 'cwd'), false)
  agent.respond(id, true)
  assert.equal(await response, true)
  assert.equal(agent.requestDetails.has(id), false)
})

const { Models } = require('../main/models.cjs')
const { batch, symbols, glob, searchHistory } = require('../main/project.cjs')
const { profiles, saveProfile, questions } = require('../main/profiles.cjs')
const { archive, restore } = require('../main/archive.cjs')
const { Schedules } = require('../main/schedules.cjs')
async function finish(agent, id) {
  for (let i = 0; i < 3000 && agent.active.has(id); i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(!agent.active.has(id), 'turn did not finish')
  return agent.history(id).at(-1)
}
function chatCompletion(content) {
  return Response.json({
    choices: [{ message: require('./chat-fixture.cjs').messageFor(content) }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  })
}
test('legacy local transcripts continue in Studio without loading external credentials or runtimes', async (t) => {
  const { dir, library, chat, agent, project } = fixture(t)
  chat.opencode = 'session-ref'
  chat.model = 'old-provider'
  library.save()
  agent.saveHistory(chat.id, [{ items: [{ type: 'agentMessage', text: 'Original answer' }] }])
  agent.library = new Library(dir)
  const row = agent.library.chat(chat.id)
  assert.equal(row.legacySession, 'session-ref')
  assert.equal(row.mode, 'read')
  assert.equal(row.model, undefined)
  assert.equal(row.opencode, undefined)
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    assert.match(opts.body, /Original answer/)
    return chatCompletion('Continued.')
  })
  await agent.send({ id: chat.id, project, mode: 'read', model: 'key', text: 'Continue' })
  assert.equal((await finish(agent, chat.id)).status, 'completed')
  assert.equal(agent.history(chat.id).length, 2)
})
test('native provider credentials stay bound to the selected endpoint and never accept prepaid keys', async (t) => {
  const { dir, agent, project } = fixture(t)
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  }
  const store = (agent.vault = new Models(dir, storage, { list: () => [] }))
  const config = {
    key: 'example-key',
    base: 'https://example.test/v1/',
    model: 'model-x',
    label: 'Fixture',
  }
  for (const change of [
    { key: 'ok_live_p1.' + 'x'.repeat(80) },
    { base: 'http://example.com' },
    { base: 'https://user:secret@example.com' },
  ])
    await assert.rejects(store.add({ ...config, ...change }, allow))
  assert.equal(await store.add(config, async () => false), undefined)
  const { id } = await store.add(config, allow)
  assert.equal(JSON.stringify(store.list()).includes(config.key), false)
  assert.equal(fs.readFileSync(store.file, 'utf8').includes(config.key), false)
  const calls = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    calls.push({ url, ...opts })
    return chatCompletion('Direct answer')
  })
  const chat = await agent.send({
    project,
    model: id,
    effort: 'high',
    profile: 'plan',
    mode: 'edit',
    text: 'Check',
  })
  const turn = await finish(agent, chat.id)
  assert.equal(turn.status, 'completed')
  assert.equal(turn.tokens, 7)
  assert.equal(calls[0].headers.Authorization, 'Bearer example-key')
  assert.equal(calls[0].redirect, 'error')
  assert.equal(calls[0].url, 'https://example.test/v1/chat/completions')
  assert.equal(JSON.parse(calls[0].body).reasoning_effort, 'high')
  assert.match(calls[0].body, /Permission mode: read/)
  store.rows[0].base = 'https://elsewhere.test'
  assert.throws(() => store.read(id), /changed/)
  store.remove(id)
  assert.throws(() => store.read(id), /connected model/)
})
test('steering before an action skips the stale edit and continues the same turn', async (t) => {
  const { agent, chat, events, project, root } = fixture(t)
  const sent = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    sent.push(JSON.parse(opts.body))
    if (sent.length === 1) {
      await agent.steer(chat.id, 'Do not create it.')
      return chatCompletion({ studio: 'create', path: 'blocked', content: 'old' })
    }
    return chatCompletion('No changes.')
  })
  await agent.send({ id: chat.id, project, model: 'key', mode: 'edit', text: 'Start working' })
  const turn = await finish(agent, chat.id)
  assert.equal(sent.length, 2)
  for (const request of sent)
    assert.ok(!request.tools.some((tool) => /^studio_(delegate|orchestrate|research)$/.test(tool.function.name)))
  assert.equal(turn.tokens, 14)
  assert.equal(turn.context.used, 7)
  assert.equal(turn.context.model, 'key')
  assert.equal(turn.status, 'completed')
  assert.match(sent[1].messages.at(-1).content, /Do not create it/)
  assert.equal(turn.items.filter((i) => i.steer).length, 1)
  assert.equal(fs.existsSync(path.join(root, 'blocked')), false)
  assert.ok(!events.some((e) => e.method === 'approval'))
  await assert.rejects(() => agent.steer(chat.id, 'late'), /follow-up/)
})
test('explicit agents can request approved read-only research and report back to the parent', async (t) => {
  const { agent, events, chat, project, root } = fixture(t, (a, e) => a.respond(e.id, true))
  const replies = [
    { studio: 'delegate', agent: 'explore', prompt: 'Inspect this folder' },
    { studio: 'create', path: 'bad', content: 'never' },
    'Found the module.',
    'I checked the module.',
  ]
  const bodies = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    bodies.push(opts.body)
    return chatCompletion(replies.shift())
  })
  await agent.send({ id: chat.id, project, profile: 'build', mode: 'edit', model: 'key', text: 'Research' })
  const done = await finish(agent, chat.id)
  assert.equal(done.status, 'completed')
  const child = agent.library.chat(done.items.find((i) => i.child).child)
  assert.equal(child.parent, chat.id)
  assert.equal(child.mode, 'read')
  assert.equal(agent.history(child.id)[0].status, 'completed')
  assert.match(bodies[0], /You are Pico/)
  assert.match(bodies[1], /You are Scout/)
  assert.match(bodies[3], /Found the module/)
  assert.equal(events.filter((e) => e.method === 'approval').length, 1)
  assert.equal(fs.existsSync(path.join(root, 'bad')), false)
})
test('project and personal agent instructions are scoped and custom profiles default to read only', async (t) => {
  const { dir, root, agent, project } = fixture(t)
  const name = saveProfile(dir, 'Docs', 'Check public docs.', 'read')
  fs.mkdirSync(path.join(root, '.openkey/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.openkey/agents/Proof.md'),
    '---\ndescription: Check examples\n---\nExample checker'
  )
  fs.symlinkSync(path.join(dir, 'agents/Docs.md'), path.join(root, '.openkey/agents/linked.md'))
  const all = await profiles(dir, root)
  assert.ok(!all.some((a) => a.id === 'linked'))
  assert.equal(all.find((a) => a.id === 'proof').readOnly, true)
  assert.throws(() => saveProfile(dir, '../outside', 'bad', 'edit'))
  assert.throws(() => saveProfile(dir, 'Build', 'bad', 'edit'))
  const sent = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    sent.push(opts.body)
    return chatCompletion('Done')
  })
  const chat = await agent.send({ project, profile: name, model: 'key', mode: 'edit', text: 'Help' })
  assert.equal((await finish(agent, chat.id)).status, 'completed')
  assert.match(sent[0], /Check public docs/)
  assert.match(sent[0], /Permission mode: read/)
  const { form } = questions({
    questions: [{ question: 'Which?', options: ['A', 'B'], multiple: true }, { question: 'Why?' }],
  })
  assert.equal(form.properties.answer_1.type, 'array')
  assert.throws(() => questions({ question: 'Your password?' }), /sensitive/)
})
test('grouped changes review once, undo as a set and roll back after mid-review conflicts', async (t) => {
  const { agent, chat, root } = fixture(t)
  const first = path.join(root, 'a.js'),
    second = path.join(root, 'b.js')
  fs.writeFileSync(first, 'const before = 42\n')
  const edits = [
    { studio: 'replace', path: 'a.js', before: 'before', after: 'after' },
    { studio: 'create', path: 'b.js', content: 'export function run(){}' },
  ]
  await assert.rejects(
    batch(root, edits, async () => fs.writeFileSync(second, 'conflict'), t.signal),
    /changed/
  )
  assert.match(fs.readFileSync(first, 'utf8'), /before/)
  assert.equal(fs.readFileSync(second, 'utf8'), 'conflict')
  fs.unlinkSync(second)
  const checks = []
  const changes = await batch(root, edits, async (diff) => checks.push(diff), t.signal)
  assert.equal(checks.length, 1)
  assert.match(checks[0], /b.js/)
  assert.match(await symbols(root, 'b.js'), /run/)
  assert.equal((await glob(root, '**/*.js', t.signal)).results.length, 2)
  agent.saveHistory(chat.id, [
    { items: [{ type: 'fileChange', checkpoints: changes.map((c) => c.checkpoint) }] },
  ])
  await rewind(agent, chat, root, false, allow)
  assert.equal(fs.existsSync(second), false)
  await rewind(agent, chat, root, true, allow)
  assert.match(fs.readFileSync(first, 'utf8'), /after/)
})
test('create makes safe missing project subfolders and rejects hidden or linked paths', async (t) => {
  const { root } = fixture(t)
  const make = (path) =>
    batch(root, [{ studio: 'create', path, content: 'nested file\n' }], async () => {}, t.signal)
  await make('subdir/demo.txt')
  assert.equal(fs.readFileSync(path.join(root, 'subdir', 'demo.txt'), 'utf8'), 'nested file\n')
  await assert.rejects(make('.env/demo.txt'), /Unavailable path/)
  const outside = path.join(path.dirname(root), 'outside')
  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(root, 'linked'))
  await assert.rejects(make('linked/demo.txt'), /Unavailable path/)
  assert.equal(fs.existsSync(path.join(outside, 'demo.txt')), false)
})
test('portable transcripts exclude executable state, credentials, and local context', async (t) => {
  const { agent, chat, project } = fixture(t)
  const turns = [
    {
      items: [
        {
          type: 'userMessage',
          content: [{ text: 'hello ok_live_p1.example' }],
          refs: ['private'],
          images: ['data'],
        },
        { type: 'agentMessage', text: 'response' },
        { type: 'fileChange', checkpoint: 'never' },
      ],
    },
  ]
  const json = archive(chat, turns)
  assert.doesNotMatch(json, /ok_live|never|private|images/)
  const obj = JSON.parse(json)
  obj.turns[0][0].checkpoint = 'injected'
  const copy = restore(agent, project, obj)
  assert.equal(copy.mode, 'read')
  assert.doesNotMatch(JSON.stringify(agent.history(copy.id)), /injected/)
  assert.equal((await searchHistory(agent, chat, 'response', t.signal)).length, 1)
  copy.archived = true
  assert.equal((await searchHistory(agent, chat, 'response', t.signal)).length, 0)
  assert.throws(() => restore(agent, project, { turns: [[]] }))
})
test('scheduled tasks skip missed intervals, use read-only runs and pause on failure', async (t) => {
  const { agent, dir, project, root } = fixture(t)
  agent.vault.list = () => [{ id: 'key', model: 'model' }]
  const task = new Schedules(dir, agent, allow)
  const old = agent.emit
  agent.emit = (e) => {
    old(e)
    if (e.method === 'turn/completed') task.completed(e.params)
  }
  const config = {
    name: 'Daily check',
    when: Date.now() + 10000,
    model: 'key',
    frequency: 'daily',
    text: 'Check docs',
  }
  const [row] = await task.create(project, config)
  const replies = [{ studio: 'create', path: 'bad', content: 'never' }, 'Checked.']
  t.mock.method(global, 'fetch', async () =>
    replies.length ? chatCompletion(replies.shift()) : Response.json({}, { status: 402 })
  )
  const late = config.when + 3 * 86400000
  await task.tick(late)
  const first = task.list(project)[0]
  await finish(agent, first.chat)
  assert.equal(first.count, 1)
  assert.equal(first.when, late + 86400000)
  assert.equal(fs.existsSync(path.join(root, 'bad')), false)
  task.update(project, row.id, 'pause')
  await task.tick(first.when)
  assert.equal(task.list(project)[0].count, 1)
  task.update(project, row.id, 'resume')
  await task.tick(first.when)
  await finish(agent, task.list(project)[0].chat)
  assert.equal(task.list(project)[0].enabled, false)
  assert.match(task.list(project)[0].error, /credit/)
  assert.equal(new Schedules(dir, agent, allow).list(project)[0].count, 2)
  assert.deepEqual(task.update(project, row.id, 'remove'), [])
})

test('edit access expires each turn and never extends to shell commands', async (t) => {
  const reviews = []
  const { agent, project, chat, root } = fixture(t, (a, e) => {
    reviews.push(e.params)
    a.respond(e.id, e.params.patch ? 'edits' : false)
  })
  const replies = [
    { studio: 'create', path: 'a', content: 'a' },
    { studio: 'create', path: 'b', content: 'b' },
    { studio: 'run', argv: ['touch', 'should-not-exist'] },
    { studio: 'create', path: 'c', content: 'c' },
    'Done',
    { studio: 'create', path: 'd', content: 'd' },
    'Done',
  ]
  t.mock.method(global, 'fetch', async () => chatCompletion(replies.shift()))
  const data = { id: chat.id, project, model: 'key', mode: 'edit', text: 'Edit' }
  await agent.send(data)
  const first = await finish(agent, chat.id)
  assert.equal(first.status, 'completed', first.error?.message)
  const denied = first.items.find((item) => item.operation === 'shell')
  assert.equal(denied?.status, 'failed')
  assert.match(denied.aggregatedOutput, /declin|reject/i)
  assert.equal(fs.existsSync(path.join(root, 'should-not-exist')), false)
  assert.equal(fs.readFileSync(path.join(root, 'b'), 'utf8'), 'b')
  assert.equal(fs.readFileSync(path.join(root, 'c'), 'utf8'), 'c')
  assert.deepEqual(
    reviews.map((r) => r.patch),
    [true, false]
  )
  await agent.send(data)
  const second = await finish(agent, chat.id)
  assert.equal(second.status, 'completed', second.error?.message)
  assert.equal(fs.readFileSync(path.join(root, 'd'), 'utf8'), 'd')
  assert.deepEqual(
    reviews.map((r) => r.patch),
    [true, false, true]
  )
})
test('formatting is checked locally and respects read-only access and checkpoints', async (t) => {
  const { agent, project, chat, root } = fixture(t, (a, e) => a.respond(e.id, true))
  const file = path.join(root, 'example.ts'),
    before = 'const x:number=1;'
  fs.writeFileSync(file, before)
  const op = { studio: 'format', path: 'example.ts', check: false }
  const replies = [op, 'No edits.', op, 'Done.']
  t.mock.method(global, 'fetch', async () => chatCompletion(replies.shift()))
  const data = { id: chat.id, project, model: 'key', text: 'Format' }
  await agent.send({ ...data, mode: 'read' })
  await finish(agent, chat.id)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  await agent.send({ ...data, mode: 'edit' })
  const turn = await finish(agent, chat.id)
  assert.equal(turn.status, 'completed')
  assert.equal(fs.readFileSync(file, 'utf8'), 'const x: number = 1;\n')
  await rewind(agent, chat, root, false, allow)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})
test('search is bound to a selected server and only invokes the reviewed tool', async (t) => {
  const { dir } = fixture(t)
  const { Toolkit } = require('../main/toolkit.cjs')
  const calls = [],
    review = []
  const tool = 'web_search'
  const kit = new Toolkit(dir, {
    list: () => [{ id: 'one', name: 'Example', tools: [tool] }],
    target: () => 'example',
    get: async () => ({
      tools: [{ name: tool, inputSchema: { properties: { query: { type: 'string' } } } }],
    }),
    call: async (...args) => {
      calls.push(args)
      return 'Results'
    },
  })
  const tag = { kind: 'web', id: JSON.stringify(['one', tool]) }
  const operation = { studio: 'websearch', query: 'example', server: 'other' }
  await assert.rejects(kit.direct('id', operation, [], 'edit', t.signal, allow), /Select/)
  await assert.rejects(kit.direct('id', operation, [tag], 'read', t.signal, allow), /Read only/)
  assert.equal(await kit.direct('id', operation, [tag], 'edit', t.signal, (d) => review.push(d)), 'Results')
  assert.equal(review.length, 1)
  assert.deepEqual(calls[0].slice(0, 3), ['one', tool, { query: 'example' }])
})

test('automatic web search falls back from ChatGPT to Responses and reports both failures', async (t) => {
  const { dir } = fixture(t)
  const { Toolkit } = require('../main/toolkit.cjs')
  const kit = new Toolkit(dir)
  kit.searchChatGPTAvailable = () => true
  kit.searchWebAvailable = () => 'responses-provider'
  let responseCalls = 0
  kit.searchChatGPT = async () => {
    throw Error('ChatGPT usage limit reached')
  }
  kit.searchWeb = async (provider) => {
    assert.equal(provider, 'responses-provider')
    responseCalls++
    return 'Responses result'
  }
  const tags = [{ kind: 'builtin', id: 'websearch' }]
  const operation = { studio: 'websearch', query: 'current weather' }
  const signal = new AbortController().signal
  assert.equal(
    await kit.direct('id', operation, tags, 'edit', signal, allow),
    'Responses result'
  )
  assert.equal(responseCalls, 1)

  kit.searchWeb = async () => {
    throw Error('Responses provider failed')
  }
  await assert.rejects(
    kit.direct('id', operation, tags, 'edit', signal, allow),
    /Web search failed: ChatGPT usage limit reached · Responses provider failed/
  )
})

test('automatic web search does not fall through after an abort', async (t) => {
  const { dir } = fixture(t)
  const { Toolkit } = require('../main/toolkit.cjs')
  const kit = new Toolkit(dir)
  kit.searchChatGPTAvailable = () => true
  kit.searchWebAvailable = () => 'responses-provider'
  let responseCalls = 0
  kit.searchChatGPT = async () => {
    throw Object.assign(Error('ChatGPT search aborted'), { name: 'AbortError' })
  }
  kit.searchWeb = async () => {
    responseCalls++
    return 'Responses result'
  }
  await assert.rejects(
    kit.direct(
      'id',
      { studio: 'websearch', query: 'current weather' },
      [{ kind: 'builtin', id: 'websearch' }],
      'edit',
      new AbortController().signal,
      allow
    ),
    /ChatGPT search aborted/
  )
  assert.equal(responseCalls, 0)
})

test('proactive web guidance appears only when websearch is offered', async (t) => {
  const { dir } = fixture(t)
  const { Toolkit } = require('../main/toolkit.cjs')
  const kit = new Toolkit(dir)
  const websearch = [{ kind: 'builtin', id: 'websearch' }]
  const guidance = await kit.context(websearch, null, 'edit')
  assert.match(guidance, /You have live web access/)
  assert.match(guidance, /current or changing information \(news, prices, weather, scores, releases/)
  assert.match(guidance, /Never scrape search engines with shell commands\./)
  assert.match(guidance, /\{"studio":"websearch","query":"search terms"\}/)

  const readOnly = await kit.context(websearch, null, 'read')
  assert.doesNotMatch(readOnly, /You have live web access/)
  const fetchOnly = await kit.context([{ kind: 'builtin', id: 'webfetch' }], null, 'edit')
  assert.match(fetchOnly, /Use webfetch with a public HTTP or HTTPS URL/)
  assert.doesNotMatch(fetchOnly, /You have live web access/)
})

test('undo from a prompt reverses a range and redo restores one turn at a time', async (t) => {
  const { root, agent, chat } = fixture(t)
  const target = path.join(root, 'a')
  fs.writeFileSync(target, 'zero')
  const turns = []
  for (const [before, after] of [
    ['zero', 'one'],
    ['one', 'two'],
    ['two', 'three'],
  ]) {
    const items = [{ type: 'userMessage', id: after, content: [{ text: after }] }]
    await edit(root, { studio: 'replace', path: 'a', before, after }, allow, t.signal, (checkpoint) =>
      items.push({ type: 'fileChange', checkpoint })
    )
    turns.push({ items })
  }
  agent.saveHistory(chat.id, turns)
  await assert.rejects(rewind(agent, chat, root, false, allow, 'missing'), /Nothing/)
  const response = await rewind(agent, chat, root, false, allow, 'two')
  assert.equal(response.history.length, 1)
  assert.equal(response.restored.content[0].text, 'two')
  assert.equal(fs.readFileSync(target, 'utf8'), 'one')
  await rewind(agent, chat, root, true, allow)
  assert.equal(fs.readFileSync(target, 'utf8'), 'two')
  await rewind(agent, chat, root, true, allow)
  assert.equal(fs.readFileSync(target, 'utf8'), 'three')
})

test('a chat folder scopes edits and undo stays relative to the project after switching back', async (t) => {
  const { root, dir, library, agent, chat, project } = fixture(t, (a, m) => a.respond(m.id, true))
  const { command } = require('../main/commands.cjs')
  const cd = (rel) => command({ library, agent, dir, ask: allow }, 'cd', chat.id, project, rel)
  fs.mkdirSync(path.join(root, 'sub'))
  fs.symlinkSync(dir, path.join(root, 'outside'))
  await assert.rejects(cd('outside'), /Unavailable/)
  await cd('sub')
  const replies = [{ studio: 'create', path: 'result.txt', content: 'inside' }, 'Ready']
  t.mock.method(global, 'fetch', async () => chatCompletion(replies.shift()))
  await agent.send({ id: chat.id, project, model: 'key', text: 'Update', mode: 'edit' })
  const turn = await finish(agent, chat.id)
  assert.equal(turn.items.find((i) => i.checkpoint)?.checkpoint.path, 'sub/result.txt')
  const file = path.join(root, 'sub', 'result.txt')
  assert.equal(fs.readFileSync(file, 'utf8'), 'inside')
  await cd('')
  await rewind(agent, chat, root, false, allow)
  assert.equal(fs.existsSync(file), false)
  await rewind(agent, chat, root, true, allow)
  assert.equal(fs.readFileSync(file, 'utf8'), 'inside')
})
test('moving chats carries only message text into the new project and archives original edits', async (t) => {
  const { dir, library, agent, chat } = fixture(t)
  const { transfer } = require('../main/workspaces.cjs')
  const target = library.open(dir)
  agent.saveHistory(chat.id, [
    {
      items: [
        { type: 'userMessage', content: [{ text: 'hello' }], refs: ['private'] },
        { type: 'fileChange', checkpoint: { path: 'do not transfer' } },
      ],
    },
  ])
  const move = (queued) => transfer(agent, chat.id, target.id, allow, queued)
  await assert.rejects(move(new Set([chat.id])), /pending/)
  const next = await move(new Set())
  assert.ok(chat.archived && next.id !== chat.id)
  assert.equal(next.mode, 'read')
  assert.equal(next.project, target.id)
  const messages = agent.history(next.id)[0].items
  assert.equal(messages.length, 1)
  assert.equal(messages[0].refs, undefined)
  assert.equal(messages[0].content[0].text, 'hello')
})
test('background research returns an ID, can be resumed and stays tied to its origin', async (t) => {
  const { agent, chat, project, root, events } = fixture(t, (a, m) => a.respond(m.id, true))
  const requests = []
  t.mock.method(global, 'fetch', async (_, opts) => {
    requests.push(opts.body)
    return chatCompletion('Here is a finding.')
  })
  const item = {}
  const { id } = JSON.parse(
    await agent.delegate(
      chat,
      { agent: 'explore', prompt: 'Inspect', background: true },
      root,
      allow,
      t.signal,
      item
    )
  )
  assert.equal(id, item.child)
  await finish(agent, id)
  assert.match(agent.researchResult(chat, id), /finding/)
  assert.throws(() => agent.researchResult({ ...chat, id: 'local-b' }, id), /unavailable/)
  await agent.delegate(chat, { id, prompt: 'Follow up' }, root, allow, t.signal, {})
  assert.equal(agent.history(id).length, 2)
  assert.match(requests[1], /Here is a finding/)
  assert.equal(agent.research.size, 0)
  assert.equal(agent.library.chat(id).project, project)
  assert.ok(events.length)
})
test('chat-local artifacts survive reload and export only inside a fresh directory', async (t) => {
  const { dir, agent, chat, project } = fixture(t)
  const { artifact, saveBundle } = require('../main/outputs.cjs')
  for (const file of ['.env', '../bad', 'a/../b', '/etc', 'a\\b'])
    assert.throws(() => artifact({ title: 'Bad', files: { [file]: 'x' } }))
  assert.throws(() => artifact({ title: 'Bad', files: { a: 'file', 'a/b': 'folder' } }))
  const replies = [
    {
      studio: 'artifact',
      title: 'Docs',
      files: { 'docs/readme.md': 'example', 'index.txt': 'ok_live_p1.secret' },
    },
    'Your files are ready',
  ]
  t.mock.method(global, 'fetch', async () => chatCompletion(replies.shift()))
  await agent.send({ id: chat.id, project, mode: 'read', model: 'key', text: 'Deliver' })
  const output = (await finish(agent, chat.id)).items.find((i) => i.artifact).artifact
  const target = await saveBundle(dir, output)
  assert.equal(fs.readFileSync(path.join(target, 'docs/readme.md'), 'utf8'), 'example')
  assert.equal(fs.readFileSync(path.join(target, 'index.txt'), 'utf8'), '[hidden]')
})
test('local shares escape HTML, hide tools, require the exact route and revoke access', async (t) => {
  const { Shares } = require('../main/outputs.cjs')
  const { chat } = fixture(t)
  const shares = new Shares()
  t.after(() => shares.close())
  const link = await shares.start(chat, [
    {
      items: [
        { type: 'agentMessage', text: '<script>secret</script>' },
        { type: 'commandExecution', aggregatedOutput: 'do not expose' },
      ],
    },
  ])
  const res = await fetch(link)
  assert.match(res.headers.get('cache-control'), /no-store/)
  const text = await res.text()
  assert.match(text, /&lt;script&gt;/)
  assert.doesNotMatch(text, /do not expose|<script>/)
  assert.equal((await fetch(link + 'x')).status, 404)
  shares.stop(chat.id)
  await assert.rejects(fetch(link))
})
test('a new named Studio checkout lists and removes safely and distinguishes index changes', async (t) => {
  const { dir, root } = fixture(t)
  const { git, changes, diff } = require('../main/library.cjs')
  const { createTree, trees, removeTree } = require('../main/workspaces.cjs')
  const file = path.join(root, 'a.txt')
  await git(root, ['init', '-b', 'main'])
  fs.writeFileSync(file, 'base\n')
  await git(root, ['add', '.'])
  await git(root, [
    '-c',
    'user.name=Studio',
    '-c',
    'user.email=studio@invalid.local',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'initial',
  ])
  const child = await createTree(root, dir, 'studio/review', allow)
  const rows = await trees(root, dir)
  assert.equal(rows.find((r) => r.managed)?.branch, 'studio/review')
  const remove = () => removeTree(root, dir, child, allow, () => false)
  await assert.rejects(
    removeTree(root, dir, root, allow, () => false),
    /unlocked/
  )
  fs.writeFileSync(path.join(child, 'new'), 'file')
  await assert.rejects(remove(), /changes/)
  fs.unlinkSync(path.join(child, 'new'))
  assert.ok(await remove())
  assert.equal(fs.existsSync(child), false)
  fs.writeFileSync(file, 'staged\n')
  await git(root, ['add', '.'])
  fs.writeFileSync(file, 'working\n')
  assert.equal((await changes(root, 'staged')).length, 1)
  assert.match(await diff(root, 'a.txt', 'staged'), /\+staged/)
  assert.match(await diff(root, 'a.txt', 'working'), /\+working/)
})
for (const native of [false, true]) {
  test(
    (native ? 'native' : 'standard') +
      ' direct APIs use distinct headers and return only public content with usage',
    async (t) => {
      const { complete, generate } = require('../main/models.cjs')
      const calls = []
      const replies = [
        {
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Result' }] }],
          usage: { input_tokens: 7 },
        },
        {
          content: [
            { type: 'thinking', thinking: 'hidden' },
            { type: 'text', text: 'Result' },
          ],
          usage: { input_tokens: 7 },
        },
        {
          candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }, { text: 'Result' }] } }],
          usageMetadata: { promptTokenCount: 7 },
        },
      ]
      t.mock.method(global, 'fetch', async (url, opts) => {
        calls.push({ url, ...opts })
        return Response.json(replies.shift())
      })
      for (const protocol of ['responses', 'messages', 'gemini']) {
        const pair = { protocol, model: 'fixture', base: 'https://example.test/v1', key: 'provider' }
        const messages = [
          { role: 'system', content: 'trusted' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'hello' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
            ],
          },
        ]
        let tokens
        const result = await (native ? generate : complete)(
          pair,
          {
            model: pair.model,
            messages,
            ...(protocol === 'responses' ? { service_tier: 'priority' } : {}),
          },
          t.signal,
          undefined,
          (u) => (tokens = u.prompt_tokens)
        )
        assert.equal(tokens, 7)
        assert.equal(native ? result.text : result, 'Result')
      }
      assert.equal(calls[0].headers.Authorization, 'Bearer provider')
      assert.equal(JSON.parse(calls[0].body).service_tier, 'priority')
      assert.equal(calls[1].headers['x-api-key'], 'provider')
      assert.equal(calls[2].headers['x-goog-api-key'], 'provider')
      assert.ok(calls.every((c) => c.redirect === 'error' && c.body.includes('AAAA')))
    }
  )
}
test('discovery checks approval and rejects prepaid keys, protocol swaps and redirects', async (t) => {
  const { dir } = fixture(t)
  const store = new Models(
    dir,
    {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    },
    { list: () => [] }
  )
  const params = {
    protocol: 'messages',
    base: 'https://fixture.test/v1',
    key: 'example',
    model: 'unit',
    label: 'Fixture',
  }
  let count = 0
  t.mock.method(global, 'fetch', async (url, opts) => {
    count++
    assert.equal(url, 'https://fixture.test/v1/models')
    assert.equal(opts.redirect, 'error')
    return Response.json({ data: [{ id: 'unit' }, { id: 'unit' }, { id: 'second' }] })
  })
  assert.equal(await store.discover(params, async () => false), undefined)
  await assert.rejects(store.discover({ ...params, key: 'openkey_p1.test' }, allow))
  assert.deepEqual(await store.discover(params, allow), ['second', 'unit'])
  assert.equal(count, 1)
  const { id } = await store.add(params, allow)
  store.rows[0].protocol = 'gemini'
  assert.throws(() => store.read(id), /changed/)
})
test('local commands serve sanitized metadata over a private socket and require approval for paid prompts', async (t) => {
  const { agent, dir, project, chat } = fixture(t)
  const { LocalCommands } = require('../main/cli.cjs')
  agent.vault.list = () => [{ id: 'first', model: 'fixture', secret: 'never', key: 'private' }]
  const cli = new LocalCommands({ agent, ask: async () => false, version: 'fixture' })
  t.after(() => cli.close())
  // Use a shorter temporary root on macOS, where Unix socket paths are limited to 104 bytes.
  const base = fs.realpathSync(fs.mkdtempSync('/tmp/studio-test-'))
  t.after(() => {
    cli.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  cli.folder = path.join(base, 'cli')
  cli.socket = path.join(cli.folder, 'studio.sock')
  await cli.start()
  const { stdout } = await require('node:util').promisify(require('node:child_process').execFile)(
    process.execPath,
    [path.join(__dirname, '../main/openkey-cli.cjs'), 'models'],
    { env: { ...process.env, STUDIO_DATA_DIR: base } }
  )
  assert.deepEqual(JSON.parse(stdout), [{ id: 'first', model: 'fixture' }])
  await assert.rejects(cli.command(['run', project, 'first', 'Help']), /cancelled/)
  await assert.rejects(cli.command(['export', chat.id]), /cancelled/)
  assert.equal(agent.active.size, 0)
})
test('diagnostics permit only scoped metrics and events, usage aggregates saved turns', async (t) => {
  const { agent, chat, project } = fixture(t)
  const { capture, totals } = require('../main/metrics.cjs')
  const data = capture({
    format: 'openkey-diagnostics/1',
    version: '0.5.0',
    events: [{ method: 'approval', text: 'private' }, { method: 'private' }],
    id: 'private',
  })
  assert.doesNotMatch(JSON.stringify(data), /private/)
  agent.vault.list = () => []
  agent.saveHistory(chat.id, [
    { started: Date.now(), status: 'completed', items: [{ type: 'tasks' }], tokens: 10 },
  ])
  const result = await totals(agent, project, 7)
  assert.equal(result.rows[0].tokens, 10)
  assert.deepEqual(result.tools, [['tasks', 1]])
})
test('automatic compaction needs opt in and a full eight turns of enabled memory', async (t) => {
  const { agent, project, chat, root, dir } = fixture(t)
  const { Preemptive } = require('../main/preemptive.cjs')
  const { FilePreload } = require('../main/file-preload.cjs')
  const { LocalCompletion } = require('../main/local-completion.cjs')
  fs.writeFileSync(path.join(root, 'config.ts'), 'export const RETRY_COUNT = 13')
  const local = new LocalCompletion(dir)
  const preload = new FilePreload({ root, id: project }, 'key', local)
  t.after(() => {
    preload.clear()
    local.stop()
  })
  const requests = []
  agent.saveHistory(
    chat.id,
    Array.from({ length: 8 }, (_, i) => ({ items: [{ type: 'agentMessage', text: 'line ' + i }] }))
  )
  t.mock.method(global, 'fetch', async (_, opts) => {
    requests.push(opts.body)
    return chatCompletion(requests.length === 1 ? 'Earlier tasks' : 'ok')
  })
  const queue = new Queue(agent, () => {})
  const options = {
    project,
    id: chat.id,
    text: 'What is RETRY_COUNT in config.ts?',
    mode: 'read',
    model: 'key',
    autoCompact: true,
    preload: true,
  }
  await preload.prepare(options)
  const candidate = new Preemptive().submit({ preload }, options)
  assert.ok(candidate.preload)
  await queue.send(options, candidate)
  await finish(agent, chat.id)
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Earlier tasks/)
  assert.doesNotMatch(requests[1], /line 0/)
  assert.doesNotMatch(requests[0], /RETRY_COUNT/)
  assert.match(requests[1], /RETRY_COUNT = 13/)
})

test('scheduled edits stay in a separate worktree, refuse commands and keep unreviewed work', async (t) => {
  const { git } = require('../main/library.cjs')
  const { agent, dir, project, root } = fixture(t)
  agent.vault.list = () => [{ id: 'key', model: 'model' }]
  const task = new Schedules(dir, agent, allow)
  const emit = agent.emit
  agent.emit = (e) => {
    emit(e)
    if (e.method === 'turn/completed') task.completed(e.params)
  }
  const config = {
    name: 'Fix docs',
    when: Date.now() + 10000,
    model: 'key',
    frequency: 'hourly',
    text: 'Use the computer to fix docs',
    edits: true,
  }
  await assert.rejects(task.create(project, config), /Git repository/)
  await git(root, ['init', '-q'])
  fs.writeFileSync(path.join(root, 'docs.md'), 'old')
  await git(root, ['add', '.'])
  await git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'one'])
  const [row] = await task.create(project, config)
  let replies = []
  const bodies = []
  t.mock.method(global, 'fetch', async (_url, options) => {
    bodies.push(options.body)
    return chatCompletion(replies.shift() || 'Done.')
  })
  const run = async (...actions) => {
    replies = [...actions, 'Done.']
    await task.tick(task.list(project)[0].when)
    const [current] = task.list(project)
    assert.equal(current.error, undefined)
    await finish(agent, current.chat)
    return task.list(project)[0]
  }
  const first = await run(
    { studio: 'run', command: 'touch', args: ['ran'] },
    { studio: 'create', path: '../escape', content: 'no' },
    { studio: 'create', path: '.env', content: 'no' },
    { studio: 'replace', path: 'docs.md', before: 'old', after: 'new' }
  )
  assert.equal(first.history[0].status, 'completed')
  assert.ok(bodies.length && bodies.every((body) => !body.includes('Computer use is selected')))
  assert.notEqual(first.workspace, root)
  assert.equal(fs.readFileSync(path.join(first.workspace, 'docs.md'), 'utf8'), 'new')
  assert.equal(fs.readFileSync(path.join(root, 'docs.md'), 'utf8'), 'old')
  assert.equal(fs.existsSync(path.join(first.workspace, 'ran')), false)
  assert.equal(fs.existsSync(path.join(first.workspace, '../escape')), false)
  assert.equal(fs.existsSync(path.join(first.workspace, '.env')), false)
  assert.equal(agent.library.data.current, project)
  const second = await run()
  assert.notEqual(second.workspace, first.workspace)
  assert.equal(fs.readFileSync(path.join(first.workspace, 'docs.md'), 'utf8'), 'new')
  const third = await run()
  assert.equal(third.workspace, second.workspace)
  const target = task.list(project)[0].history.find((h) => h.files > 0)
  assert.ok(target)
  const before = fs.readFileSync(path.join(root, 'docs.md'), 'utf8')
  const look = () => task.review(project, row.id, target.id)
  fs.writeFileSync(path.join(target.workspace, 'latin.txt'), Buffer.from([0x63, 0xe9, 0x0a]))
  const stale = await look()
  fs.writeFileSync(path.join(target.workspace, 'image.bin'), Buffer.from([0, 255, 1]))
  await assert.rejects(task.review(project, row.id, target.id, 'apply', stale.token), /Review them again/)
  const { patch, token } = await look()
  assert.match(patch, /latin\.txt/)
  fs.writeFileSync(path.join(root, 'docs.md'), 'mine')
  await assert.rejects(task.review(project, row.id, target.id, 'apply', token), /nothing was applied/)
  assert.equal(fs.readFileSync(path.join(root, 'docs.md'), 'utf8'), 'mine')
  assert.ok(!fs.existsSync(path.join(root, 'latin.txt')))
  fs.writeFileSync(path.join(root, 'docs.md'), before)
  await task.review(project, row.id, target.id, 'apply', token)
  assert.equal(fs.readFileSync(path.join(root, 'docs.md'), 'utf8'), 'new')
  assert.deepEqual(fs.readFileSync(path.join(root, 'latin.txt')), Buffer.from([0x63, 0xe9, 0x0a]))
  assert.deepEqual(fs.readFileSync(path.join(root, 'image.bin')), Buffer.from([0, 255, 1]))
  assert.equal(await git(target.workspace, ['status', '--porcelain']), '')
  assert.equal(task.list(project)[0].history.find((h) => h.id === target.id).review, 'applied')
  fs.writeFileSync(path.join(target.workspace, 'docs.md'), 'unwanted')
  await task.review(project, row.id, target.id, 'discard', (await look()).token)
  assert.equal(await git(target.workspace, ['status', '--porcelain']), '')
  assert.equal(fs.readFileSync(path.join(root, 'docs.md'), 'utf8'), 'new')
  const [updated] = await task.create(project, { ...config, id: row.id, edits: undefined })
  assert.equal(updated.edits, true)
})
test('manual schedule runs leave the due time intact and editing keeps the last result', async (t) => {
  const { agent, dir, project } = fixture(t)
  agent.vault.list = () => [{ id: 'key', model: 'model' }]
  const schedules = new Schedules(dir, agent, allow)
  agent.emit = (e) => {
    if (e.method === 'turn/completed') schedules.completed(e.params)
  }
  t.mock.method(global, 'fetch', async () => chatCompletion('Checked'))
  const config = {
    name: 'Check',
    model: 'key',
    when: Date.now() + 3600000,
    frequency: 'once',
    text: 'Inspect',
  }
  const [row] = await schedules.create(project, config)
  await schedules.update(project, row.id, 'run')
  const { chat } = schedules.list(project)[0]
  await finish(agent, chat)
  const [done] = schedules.list(project)
  assert.equal(done.count, 0)
  assert.equal(done.when, config.when)
  assert.equal(done.history[0].manual, true)
  assert.equal(done.history[0].status, 'completed')
  const [updated] = await schedules.create(project, { ...config, id: row.id, name: 'Check again' })
  assert.equal(updated.name, 'Check again')
  assert.equal(updated.chat, chat)
  assert.equal(updated.history[0].id, chat)
})
test('a disabled MCP server loses its live client without losing its definition', async (t) => {
  const { Connections } = require('../main/connections.cjs')
  const { dir } = fixture(t)
  const server = new Connections(dir, {}, () => {}, {})
  server.rows.push({ id: 'test', name: 'One', url: 'https://test.example/mcp', tools: ['search'] })
  let closed = false
  server.active.set('test', {
    client: {
      close: async () => {
        closed = true
      },
    },
  })
  server.rename('test', 'Renamed')
  await server.toggle('test')
  assert.ok(closed)
  await assert.rejects(server.get('test'), /Enable/)
  const next = new Connections(dir, {}, () => {}, {})
  assert.equal(next.list()[0].name, 'Renamed')
  assert.ok(next.list()[0].disabled)
  assert.equal((await next.toggle('test'))[0].disabled, false)
})
test('agent worktree and schedule actions are blocked in read-only and direct edit consent cannot approve commands', async (t) => {
  const { agent, project, chat, root, events } = fixture(t, (a, e) => a.respond(e.id, false))
  const replies = [
    { studio: 'worktrees', action: 'create' },
    { studio: 'automation', action: 'list' },
    'Done',
    { studio: 'create', path: 'a', content: 'ok' },
    { studio: 'run', argv: ['echo', 'blocked'] },
  ]
  t.mock.method(global, 'fetch', async () => chatCompletion(replies.shift()))
  const input = { project, id: chat.id, model: 'key', text: 'Test', autoEdit: true }
  await agent.send({ ...input, mode: 'read' })
  const first = await finish(agent, chat.id)
  assert.equal(first.items.filter((i) => i.status === 'failed').length, 2)
  assert.equal(events.filter((e) => e.method === 'approval').length, 0)
  await agent.send({ ...input, mode: 'edit' })
  await finish(agent, chat.id)
  assert.equal(fs.readFileSync(path.join(root, 'a'), 'utf8'), 'ok')
  assert.equal(events.filter((e) => e.method === 'approval').length, 1)
  assert.match(events.find((e) => e.method === 'approval').params.command, /echo/)
})

test('OpenCode reuses the active chat, restores a cold chat and isolates memory-off turns', async (t) => {
  const { agent, chat, project, dir, root } = fixture(t)
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Your unique project instructions.')
  const requests = []
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    const body = JSON.parse(opts.body)
    assert.equal(body.model, 'fixture')
    requests.push(JSON.stringify(body.messages))
    return chatCompletion('result-' + requests.length)
  })
  async function prompt(text) {
    await agent.send({ id: chat.id, project, model: 'key', mode: 'read', text })
    const turn = await finish(agent, chat.id)
    assert.equal(turn.status, 'completed', turn.error?.message)
  }
  assert.equal(agent.engine.status().running, false)
  await prompt('first request')
  const current = agent.engine.sessions.get(chat.id).id
  await prompt('second request')
  assert.equal(agent.engine.sessions.get(chat.id).id, current)
  assert.equal(requests[1].split('first request').length, 2)
  assert.equal(requests[1].split('Your unique project instructions.').length, 2)
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'engine', 'opencode.json'), 'utf8'), /ok_live_p1/)
  agent.engine.close()
  await prompt('third request')
  assert.notEqual(agent.engine.sessions.get(chat.id).id, current)
  assert.ok(requests[2].includes('first request') && requests[2].includes('result-2'))
  chat.memoryOff = true
  await prompt('new topic')
  assert.doesNotMatch(requests[3], /first request|second request|result-3/)
  assert.equal(agent.engine.sessions.size, 0)
})

test('the Studio provider requires its own token and a live OpenCode session', async (t) => {
  const { gateway } = require('../main/engine/gateway.cjs')
  const active = new Map([['one', { signal: t.signal, context: () => ({ allowed: ['read'] }) }]])
  const bridge = await gateway(active)
  t.after(() => bridge.close())
  const request = (sessionID, headers = {}) =>
    fetch(bridge.origin + '/context', {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionID }),
    })
  const auth = { authorization: 'Bearer ' + bridge.token }
  assert.equal((await request('one')).status, 403)
  assert.equal((await request('one', { ...auth, origin: 'https://example.org' })).status, 403)
  assert.equal((await request('two', auth)).status, 403)
  assert.deepEqual(await (await request('one', auth)).json(), { allowed: ['read'] })
  active.clear()
  assert.equal((await request('one', auth)).status, 403)
})

test('warming OpenCode prepares the project without sending a request, creating a chat or duplicating the send', async (t) => {
  const { agent, chat, project, root } = fixture(t)
  let sent = 0
  t.mock.method(global, 'fetch', async (url) => {
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    sent++
    return chatCompletion('One answer')
  })
  await agent.engine.warm(root)
  const ready = agent.engine.server
  await agent.engine.warm(root)
  assert.equal(sent, 0)
  assert.equal(agent.engine.status().active, 0)
  assert.equal(agent.engine.sessions.size, 0)
  assert.deepEqual(agent.history(chat.id), [])
  await agent.send({ id: chat.id, project, model: 'key', mode: 'read', text: 'Real message' })
  const turn = await finish(agent, chat.id)
  assert.equal(turn.status, 'completed', turn.error?.message)
  assert.equal(agent.engine.server, ready)
  assert.equal(sent, 1)
})

test(
  'local compaction and predicted search use MLX without a cloud summary or implicit source upload',
  {
    skip: process.env.STUDIO_TEST_LOCAL !== '1',
  },
  async (t) => {
    const { agent, project, root, chat, dir } = fixture(t)
    const { Predict } = require('../main/predict.cjs')
    const local = new Predict(
      path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict'),
      dir
    )
    t.after(() => local.stop())
    agent.predict = local
    for (const key of ['enabled', 'compact', 'locate']) local.save(key, true)
    fs.writeFileSync(
      path.join(root, 'auth.ts'),
      'export function refreshSessionToken() { return "private fixture" }'
    )
    agent.saveHistory(
      chat.id,
      Array.from({ length: 8 }, (_, i) => ({
        items: [{ type: 'agentMessage', text: 'Reviewed the login page. Build passed. Checkpoint ' + i }],
      }))
    )
    const requests = []
    t.mock.method(global, 'fetch', async (_, opts) => {
      const body = JSON.parse(opts.body)
      requests.push(body)
      return chatCompletion(requests.length === 1 && body.tools ? { studio: 'locate' } : 'Done')
    })
    await agent.send({
      project,
      id: chat.id,
      text: 'Find the definition of refreshSessionToken',
      mode: 'read',
      model: 'key',
      autoCompact: true,
    })
    const turn = await finish(agent, chat.id)
    assert.equal(turn.status, 'completed', turn.error?.message)
    assert.equal(requests.length, 2)
    assert.ok(agent.history(chat.id)[5].brief)
    assert.match(JSON.stringify(requests[0].messages), /Earlier conversation summary/)
    assert.match(JSON.stringify(requests[0].messages), /Checkpoint 7/)
    assert.doesNotMatch(JSON.stringify(requests[0].messages), /auth\.ts/)
    assert.match(JSON.stringify(requests[1].messages), /auth\.ts/)
    assert.doesNotMatch(JSON.stringify(requests), /private fixture/)
  }
)
