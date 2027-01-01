const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { Library, git } = require('../main/library.cjs')
const { compare } = require('../main/compare.cjs')

test('Organization keeps chat groups independent of folders and wakes conversations on input', async () => {
  const { arrange, reorder, sleeping, snoozeUntil } = await import('../src/organize.mjs')
  const library = {
    projects: [{ id: 'one' }, { id: 'two' }],
    chats: [
      { id: 'a', project: 'one', title: 'One', updated: 90 },
      { id: 'b', project: 'two', title: 'Two', updated: 100 },
      { id: 'c', project: 'one', title: 'Three', updated: 101 },
      { id: 'd', project: 'one', archived: true, title: 'Four', updated: 101 },
    ],
  }
  const rows = { a: { group: 'Today' }, b: { group: 'Today' }, c: { until: 400, since: 200 } }
  const chats = (view = {}, sessions = {}, now = 250) =>
    arrange(library, sessions, ['a'], { rows, working: true }, view, now).flatMap((s) =>
      s.chats.map((c) => s.key + '/' + c.id)
    )
  assert.deepEqual(chats(), ['group/Today/b', 'group/Today/a', 'snoozed/c'])
  assert.deepEqual(
    arrange(library, {}, [], { rows }, {}, 250)
      .filter((section) => section.project)
      .map((section) => section.project.id),
    ['one', 'two']
  )
  assert.deepEqual(chats({ status: 'unread' }), ['group/Today/a'])
  assert.deepEqual(chats({ project: 'two' }), ['group/Today/b'])
  assert.deepEqual(chats({ query: 'three' }, { c: { requests: [{ id: 3 }] } }), ['one/c'])
  assert.deepEqual(chats({ status: 'working' }, { c: { busy: true } }, 450), ['working/c'])
  assert.equal(sleeping(rows.c, { updated: 201 }, {}, 250), false)
  assert.equal(sleeping({ ...rows.c, until: -1 }, { updated: 100 }, { error: 'Notice' }, 250), false)
  assert.equal(sleeping({ ...rows.c, until: 'settled' }, { updated: 100 }, { busy: true }, 250), false)
  assert.deepEqual(reorder(['c', 'b', 'a'], 'a', 'c'), ['a', 'c', 'b'])
  const monday = new Date(2026, 0, 5, 10)
  assert.equal(new Date(snoozeUntil('monday', +monday)).getDate(), 12)
  assert.equal(new Date(snoozeUntil('tomorrow', +monday)).getHours(), 9)
  assert.equal(snoozeUntil('forever'), -1)
})

test('Comparisons require consent, keep shared work read-only, and start separate checkouts at a common commit', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-compare-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'project')
  fs.mkdirSync(root)
  const library = new Library(dir)
  const project = library.open(root).id
  const sent = []
  const queue = {
    send: async (options) => {
      sent.push(options)
      const chat = { id: 'local-' + sent.length, title: 'Fixture', project: options.project }
      library.data.chats.push(chat)
      return chat
    },
  }
  const models = { list: () => ['a', 'b'].map((id) => ({ id, model: id })), read: () => true }
  const options = {
    project,
    text: 'Compare this',
    effort: 'high',
    ids: ['a', 'b'],
    isolated: false,
    accessToken: 'unused',
    autoEdit: true,
  }
  const run = (opts, ask = async () => true) =>
    compare({ library, queue, models, dir, ask }, { ...options, ...opts })
  await assert.rejects(run({ ids: ['b', 'b'] }), /distinct/)
  await assert.rejects(run({ ids: ['a', 'c'] }), /no longer/)
  await run({}, async () => false)
  assert.equal(sent.length, 0)
  await run({})
  assert.ok(
    sent.every(
      (s) =>
        s.mode === 'read' && s.project === project && !s.accessToken && !s.autoEdit && s.effort === 'high'
    )
  )
  await git(root, ['init', '-b', 'main'])
  await git(root, [
    '-c',
    'user.name=Local',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-m',
    'start',
  ])
  fs.writeFileSync(path.join(root, 'local-only'), 'local')
  const { results } = await run({ isolated: true })
  assert.equal(results.length, 2)
  const lanes = results.map((r) => library.chat(r.id))
  assert.notEqual(lanes[0].project, lanes[1].project)
  assert.equal(lanes[0].comparison.batch, lanes[1].comparison.batch)
  for (const lane of lanes) {
    const target = library.project(lane.project).root
    assert.equal((await git(target, ['rev-parse', 'HEAD'])).trim(), lane.comparison.sha)
    assert.equal(fs.existsSync(path.join(target, 'local-only')), false)
  }
  assert.equal(library.data.current, project)
  assert.ok(sent.slice(2).every((s) => s.mode === 'edit' && !s.accessToken && !s.autoEdit))
  const chat = library.openChat()
  await assert.rejects(run({ project: chat.id, isolated: true }, assert.fail), /project folder/)
  const direct = await run({ project: chat.id }, async (_, detail) => {
    assert.ok(!detail.includes(chat.root))
    return true
  })
  assert.equal(direct.results.length, 2)
  assert.equal(library.chat(direct.results[0].id).comparison.branch, 'No folder')
  assert.ok(
    sent.slice(-2).every((s) => s.project === chat.id && s.mode === 'read' && !s.accessToken && !s.autoEdit)
  )
})
test('Prompt links are text only and reject malformed or credential-bearing drafts', () => {
  const { promptLink, promptFromURL } = require('../main/prompt-link.cjs')
  const text = 'Check the queue\nwith + & = and 🍎'
  assert.equal(promptFromURL(promptLink(text)), text)
  assert.equal(
    promptFromURL('https://app.t3.codes/new?prompt=Review&model=other&permission=full'),
    'Review'
  )
  assert.equal(promptFromURL('https://app.t3.codes.invalid/new?prompt=Example'), undefined)
  assert.equal(promptFromURL('openkey-studio://command?prompt=Example'), undefined)
  assert.throws(() => promptLink('ok_live_p1.fixture'))
  assert.throws(() => promptLink('a'.repeat(8001)))
})
test('Question answers keep attachments tied to custom fields and send images as separate content parts', () => {
  const { questionReply } = require('../main/question-files.cjs')
  const { form } = require('../main/profiles.cjs').questions({ question: 'Which file?', options: ['One'] })
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' }
  const reply = questionReply(
    {
      attachments: [
        { key: 'answer_custom', name: 'test.png', image },
        { key: 'answer_custom', name: 'example.txt', text: 'Sample' },
      ],
    },
    form
  )
  assert.deepEqual(reply.images, [image])
  assert.ok(!reply.text.includes(image.data))
  assert.equal(JSON.parse(reply.text).files[1].text, 'Sample')
  assert.throws(() => questionReply({ attachments: [{ key: 'answer', name: 'a', text: 'a' }] }, form))
  assert.throws(() =>
    questionReply({ attachments: [{ key: 'answer_custom', name: 'a', text: 'a'.repeat(30000) }] }, form)
  )
})
