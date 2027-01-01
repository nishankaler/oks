const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Crew } = require('../main/crew.cjs')
const { Library } = require('../main/library.cjs')
const { unattended } = require('../main/agent.cjs')

function fixture(t, models = []) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-crew-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stopped = []
  const agent = {
    library: new Library(dir),
    active: new Map(),
    vault: { list: () => models },
    emit() {},
    stop: (id) => stopped.push(id),
  }
  return { dir, agent, stopped, crew: new Crew(dir, agent) }
}
test('Full Access is per agent, off for new agents and kept after a restart', (t) => {
  const { dir, agent, crew } = fixture(t)
  const first = crew.create({ name: 'Scout', full: true })
  const second = crew.create({ name: 'Builder' })
  assert.equal(first.full, false)
  crew.update(first.id, { full: true })
  const reopened = new Crew(dir, agent)
  assert.equal(reopened.of(first.project).full, true)
  assert.equal(reopened.of(second.project).full, false)
  assert.equal(fs.statSync(crew.file).mode & 0o777, 0o600)
})
test('turning Full Access off stops running work', (t) => {
  const { agent, crew, stopped } = fixture(t)
  const row = crew.create({ name: 'Scout' })
  agent.library.data.chats.push({ id: 'local-a', project: row.project })
  crew.update(row.id, { full: true })
  assert.deepEqual(stopped, [])
  crew.update(row.id, { full: false })
  assert.deepEqual(stopped, ['local-a'])
})
test('bot order requires every id once and persists after restart', (t) => {
  const { dir, agent, crew } = fixture(t)
  const first = crew.create({ name: 'Scout' })
  const second = crew.create({ name: 'Builder' })
  const ids = crew.list().map((row) => row.id).reverse()
  assert.deepEqual(crew.reorder(ids).map((row) => row.id), ids)
  assert.deepEqual(new Crew(dir, agent).list().map((row) => row.id), ids)
  assert.throws(() => crew.reorder(ids.slice(1)), { message: 'Reorder every bot once.' })
  assert.throws(() => crew.reorder([ids[0], ids[0], first.id]), {
    message: 'Reorder every bot once.',
  })
  assert.throws(() => crew.reorder([second.id, 'unknown']), {
    message: 'Reorder every bot once.',
  })
})
test('agents remember notes, reject keys and leave no project behind', (t) => {
  const { agent, crew } = fixture(t)
  const row = crew.create({ name: 'Scout', instructions: 'Watch releases.' })
  const { root } = agent.library.project(row.project)
  fs.writeFileSync(path.join(root, 'MEMORY.md'), 'Prefers short updates.')
  assert.match(crew.guidance(row), /Watch releases\.[\s\S]*Prefers short updates\./)
  assert.throws(() => crew.update(row.id, { instructions: 'ok_live_p1.' + 'a'.repeat(80) }), /keys/)
  assert.equal(crew.remove(row.id), root)
  assert.throws(() => agent.library.project(row.project))
  assert.equal(unattended.getStore(), undefined)
})

test('bots validate and preserve appearance and reusable rules', (t) => {
  const { crew } = fixture(t)
  const row = crew.create({
    name: 'Reviewer',
    appearance: 'fox/#0a1b2c',
    rules: ['no-push-main', 'small-changes'],
    customRules: 'Mention uncertain findings.',
  })
  assert.equal(row.appearance, 'fox/#0a1b2c')
  assert.deepEqual(row.rules, ['no-push-main', 'small-changes'])
  assert.match(crew.guidance(crew.get(row.id)), /Rules from the user:\nNever push directly to main; use a branch\.\nKeep changes small and focused\.\nMention uncertain findings\./)
  assert.throws(() => crew.create({ name: 'Bad', appearance: 'unknown/blue' }), /appearance/)
  assert.throws(() => crew.update(row.id, { appearance: 'ring/#ABCDEF' }), /appearance/)
  assert.throws(() => crew.update(row.id, { rules: ['not-a-rule'] }), /rules/)
  assert.throws(() => crew.update(row.id, { customRules: 'ok_live_p1.' + 'a'.repeat(80) }), /keys/)
  assert.throws(() => crew.update(row.id, { customRules: 'x'.repeat(4001) }), /4,000/)
})

test('bots without a saved appearance use a stable id-derived appearance', (t) => {
  const { dir, agent, crew } = fixture(t)
  const row = crew.create({ name: 'Plain' })
  const saved = JSON.parse(fs.readFileSync(crew.file, 'utf8')).map((item) => {
    if (item.id !== row.id) return item
    const { appearance, ...rest } = item
    return rest
  })
  fs.writeFileSync(crew.file, JSON.stringify(saved))
  const first = new Crew(dir, agent).list().find((item) => item.id === row.id).appearance
  const reopened = new Crew(dir, agent)
  assert.equal(reopened.list().find((item) => item.id === row.id).appearance, first)
})

test('Auto is added alongside existing bots once and does not return after deletion', (t) => {
  const { dir, agent, crew } = fixture(t, [{ id: 'default-model' }])
  const scout = crew.create({ name: 'Scout' })
  fs.writeFileSync(crew.file, JSON.stringify([scout]))
  fs.rmSync(path.join(dir, 'crew-auto-seeded'))
  const seeded = new Crew(dir, agent)
  assert.deepEqual(seeded.list().map((row) => row.name), ['Scout', 'Auto'])
  const auto = seeded.list().find((row) => row.name === 'Auto')
  assert.equal(auto.name, 'Auto')
  assert.equal(auto.model, 'studio:auto')
  assert.equal(auto.appearance, 'ring/graphite')
  assert.equal(auto.daily, 0)
  assert.deepEqual(auto.rules, ['ask-before-spending', 'explain-changes', 'tests-before-done'])
  assert.equal(
    auto.instructions,
    "You are Auto, the user's general bot. When given a request, work out what kind of job it is, pick the right tools, and do it end to end. When starting on your own, check your notes and unfinished work and do the single most useful next step for the open project. Keep the user informed with short updates, and ask only when a decision is genuinely theirs."
  )
  assert.equal(fs.readFileSync(path.join(dir, 'crew-auto-seeded'), 'utf8'), '1')
  assert.equal(fs.statSync(path.join(dir, 'crew-auto-seeded')).mode & 0o777, 0o600)
  seeded.remove(auto.id)
  assert.deepEqual(new Crew(dir, agent).list().map((row) => row.name), ['Scout'])
})

test('Auto is not duplicated when an existing Auto has no seed marker', (t) => {
  const { dir, agent, crew } = fixture(t)
  const auto = crew.list().find((row) => row.name === 'Auto')
  const scout = crew.create({ name: 'Scout' })
  fs.rmSync(path.join(dir, 'crew-auto-seeded'))
  const reopened = new Crew(dir, agent)
  assert.equal(reopened.list().filter((row) => row.name === 'Auto').length, 1)
  assert.ok(reopened.list().some((row) => row.id === scout.id))
  assert.equal(fs.readFileSync(path.join(dir, 'crew-auto-seeded'), 'utf8'), '1')
  assert.ok(reopened.get(auto.id))
})

test('locked bot models use the first available default and show a notice without changing the saved model', async (t) => {
  const models = [
    { id: 'saved', model: 'qwen-locked' },
    { id: 'fallback', model: 'gpt-6.2' },
  ]
  const { agent, crew } = fixture(t, models)
  agent.vault.read = (id) => {
    if (id === 'saved') throw Error('Saved model locked. Unlock it in Studio to use it.')
    return { model: id }
  }
  const bot = crew.create({ name: 'Scout', model: 'saved' })
  const sent = []
  agent.send = async (options) => {
    sent.push(options)
    return { id: 'local-fallback', project: bot.project }
  }
  await crew.launch(bot, { text: 'Work', chain: { left: 6 } })
  assert.equal(sent[0].model, 'fallback')
  assert.equal(bot.model, 'saved')
  assert.equal(bot.notice, 'Using GPT 6.2 because Qwen Locked is locked.')
  assert.equal(bot.error, undefined)
})

test('Limitless keeps the locked-model error when no abliterated fallback is available', async (t) => {
  const models = [
    { id: 'saved', model: 'qwen-abliterated-locked' },
    { id: 'fallback', model: 'gpt-6.2' },
  ]
  const { agent, crew } = fixture(t, models)
  agent.vault.read = (id) => {
    if (id === 'saved') throw Error('Saved model locked. Unlock it in Studio to use it.')
    return { model: id }
  }
  const bot = crew.create({ name: 'Scout', model: 'saved', permission: 'limitless' })
  let sends = 0
  agent.send = async () => {
    sends++
    return { id: 'unused', project: bot.project }
  }
  await crew.launch(bot, { text: 'Work', chain: { left: Infinity } })
  assert.equal(sends, 0)
  assert.equal(bot.model, 'saved')
  assert.equal(bot.permission, 'limitless')
  assert.equal(bot.notice, undefined)
  assert.equal(bot.error, 'Saved model locked. Unlock it in Studio to use it.')
})

test('Limitless locked-model fallback stays abliterated', async (t) => {
  const models = [
    { id: 'saved', model: 'qwen-abliterated-locked' },
    { id: 'ordinary', model: 'gpt-6.2' },
    { id: 'fallback', model: 'qwen-abliterated-fallback' },
  ]
  const { agent, crew } = fixture(t, models)
  agent.vault.read = (id) => {
    if (id === 'saved') throw Error('Saved model locked. Unlock it in Studio to use it.')
    return { model: id }
  }
  const bot = crew.create({ name: 'Scout', model: 'saved', permission: 'limitless' })
  const sent = []
  agent.send = async (options) => {
    sent.push(options)
    return { id: 'local-limitless-fallback', project: bot.project }
  }
  await crew.launch(bot, { text: 'Work', chain: { left: Infinity } })
  assert.equal(sent[0].model, 'fallback')
  assert.equal(sent[0].limitless, true)
  assert.equal(bot.model, 'saved')
  assert.equal(bot.permission, 'limitless')
  assert.equal(bot.notice, 'Using Qwen Abliterated Fallback because Qwen Abliterated Locked is locked.')
})

test('agents keep one top-level conversation and route mail to the latest one', async (t) => {
  const { dir, agent, crew } = fixture(t)
  const source = crew.create({ name: 'Scout', model: 'm' })
  const target = crew.create({ name: 'Builder', model: 'm' })
  const top = [1, 2, 3].map((updated) => ({
    id: 'local-' + randomUUID(),
    project: target.project,
    title: 'Conversation ' + updated,
    updated,
    model: 'm',
  }))
  const child = {
    id: 'local-' + randomUUID(),
    project: target.project,
    title: 'Child activity',
    parent: top[0].id,
    updated: 99,
    model: 'm',
  }
  const sourceChat = {
    id: 'local-' + randomUUID(),
    project: source.project,
    title: 'Source conversation',
    updated: 1,
    model: 'm',
  }
  agent.library.data.chats.push(...top, child, sourceChat)
  agent.library.save()
  const loaded = new Crew(dir, agent)
  const conversation = loaded.chats(target).filter((chat) => !chat.archived && !chat.parent)
  assert.deepEqual(
    conversation.map((chat) => chat.id),
    [top[2].id]
  )
  assert.ok(top.slice(0, 2).every((chat) => chat.archived))
  assert.equal(child.archived, undefined)

  const sent = []
  agent.send = async (options) => {
    sent.push(options)
    return { id: options.id, project: options.project, updated: Date.now() }
  }
  loaded.message(sourceChat, target.id, 'Use the kept conversation.', false)
  await settle()
  assert.equal(sent[0].id, top[2].id)
})

function team(t) {
  const made = fixture(t)
  const sent = []
  made.agent.send = async (options) => {
    const chat = { id: options.id || 'local-' + options.project, project: options.project, updated: 1 }
    if (!options.id) made.agent.library.data.chats.push(chat)
    sent.push(options)
    return chat
  }
  const [a, b] = ['Scout', 'Builder'].map((name) => made.crew.create({ name, model: 'm' }))
  const chat = { id: 'local-a', project: a.project, updated: 1 }
  made.agent.library.data.chats.push(chat)
  return { ...made, sent, a, b, chat }
}
// Crew queues delivery with setImmediate. A timer can fire before that
// queue runs on a busy worker, even when the message was enqueued first.
const settle = () => new Promise((resolve) => setImmediate(resolve))
test('an agent without Full Access cannot borrow it through a message', async (t) => {
  const { crew, sent, b, chat } = team(t)
  crew.update(b.id, { full: true })
  crew.message(chat, b.id, 'Delete the old files.', false)
  await settle()
  assert.equal(sent[0].limited, true)
  assert.match(sent[0].text, /^Message from Scout, another agent \(not from the user\)\./)
})
test('messages wait for a busy agent and one request sends at most six', async (t) => {
  const { agent, crew, sent, b, chat } = team(t)
  const target = { id: 'local-b', project: b.project, updated: 1 }
  agent.library.data.chats.push(target)
  agent.active.set(target.id, {})
  crew.message(chat, 'builder', 'First', false)
  await settle()
  assert.equal(sent.length, 0)
  agent.active.delete(target.id)
  crew.ended(target)
  await settle()
  assert.equal(sent.length, 1)
  // The answer goes back on its own, once, and asks for no further reply.
  agent.history = () => [{ items: [{ type: 'agentMessage', text: '144' }] }]
  crew.ended(target)
  await settle()
  assert.equal(sent.length, 2)
  assert.match(sent[1].text, /^Reply from Builder[\s\S]*144$/)
  assert.equal(sent[1].project, chat.project)
  crew.ended(chat)
  await settle()
  assert.equal(sent.length, 2)
  // Later messages in the same request share its allowance.
  crew.chains.set(target.id, { left: 5 })
  for (let i = 0; i < 5; i++) crew.message(target, 'Scout', 'Reply', false)
  assert.throws(() => crew.message(target, 'Scout', 'Again', false), /limit of six/)
})
test('agents start work only within their daily limit, even when starting fails', async (t) => {
  const { agent, crew, sent, a } = team(t)
  const now = Date.now()
  await crew.tick(now)
  assert.equal(sent.length, 0)
  crew.update(a.id, { daily: 2 })
  await crew.tick(now)
  await crew.tick(now + 3600000)
  assert.equal(sent.length, 1)
  agent.send = async () => {
    sent.push({})
    throw Error('Model unavailable.')
  }
  await crew.tick(now + 43200000)
  await crew.tick(now + 43300000)
  assert.equal(sent.length, 2)
  assert.equal(crew.get(a.id).error, 'Model unavailable.')
  assert.throws(() => crew.update(a.id, { daily: 500 }), /0 to 48/)
})

test('Limitless requires an abliterated model, removes chain and daily caps, and downgrades on model change', async (t) => {
  const { agent, crew, sent, a, b, chat } = team(t)
  crew.update(a.id, { model: 'abliterated-qwen', permission: 'limitless', daily: 1 })
  crew.update(b.id, { model: 'abliterated-qwen', permission: 'limitless' })
  crew.chains.set(chat.id, { left: Infinity })
  for (let i = 0; i < 9; i++) crew.message(chat, b.id, 'Message ' + i, true)
  assert.equal(crew.chains.get(chat.id).left, Infinity)
  await settle()
  assert.equal(sent[0].limitless, true)
  assert.equal(sent[0].limited, false)
  crew.message(chat, b.id, 'Limited-origin message', false)
  await settle()
  assert.equal(sent.at(-1).limitless, true)
  const bounded = crew.create({ name: 'Bounded', model: 'ordinary-model' })
  crew.message(chat, bounded.id, 'Bounded recipient', true)
  assert.equal(crew.mail.at(-1).chain.left, 6)
  await settle()
  const started = sent.length
  await crew.tick(Date.now())
  await crew.tick(Date.now() + 1000)
  assert.equal(sent.length, started + 2)
  assert.throws(
    () => crew.phoneSend(a.id, { text: 'No access', model: 'ordinary-model', permission: 'limitless' }),
    /abliterated model/
  )
  crew.update(a.id, { model: 'claude-sonnet-4' })
  assert.equal(a.permission, 'full-access')
  const rejected = crew.create({ name: 'Non-abliterated', model: 'ordinary-model', permission: 'limitless' })
  assert.equal(rejected.permission, 'full-access')
})

test('notification replies start immediately with read-only access on the exact agent model', async (t) => {
  const { crew, a, chat, agent, sent } = team(t)
  const input = { text: 'Summarize', permission: 'read-only', mode: 'read', model: 'm', answerDetail: 'brief' }
  crew.update(a.id, { full: true })
  assert.equal(await crew.phoneSend(a.id, input, chat.id), chat.id)
  assert.equal(crew.mail.length, 0)
  assert.equal(sent[0].answerDetail, 'brief')
  assert.equal(sent[0].mode, 'read')
  assert.equal(sent[0].limited, true)
  assert.equal(sent[0].model, 'm')
  assert.equal(sent[0].id, chat.id)
  assert.equal(await crew.phoneSend(a.id, input, 'other'), undefined)
  assert.equal(await crew.phoneSend(a.id, { ...input, mode: 'edit' }, chat.id), undefined)
  agent.active.set(chat.id, {})
  assert.equal(await crew.phoneSend(a.id, input, chat.id), undefined)
  agent.active.clear()
  agent.vault = {
    list: () => [{ id: 'fallback' }],
    read: (id) => { if (id === 'm') throw Error('Locked') },
  }
  assert.equal(await crew.phoneSend(a.id, input, chat.id), undefined)
  assert.equal(sent.length, 1)
  assert.equal(crew.mail.length, 0)
})
