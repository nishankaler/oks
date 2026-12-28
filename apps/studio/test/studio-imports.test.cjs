const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { git } = require('../main/library.cjs')
const { repositories, repoRoot, overview, review } = require('../main/revisions.cjs')
const { launchers, approvedCommand } = require('../main/launchers.cjs')
const { Queue } = require('../main/queue.cjs')
const { findFiles } = require('../main/workspace-tools.cjs')
function directory(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-revision-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test('Ranking keeps top matches after a broad scan, respects dotfiles, accents and Unicode', async (t) => {
  const root = directory(t)
  for (let i = 0; i < 130; i++) fs.writeFileSync(path.join(root, 'task' + i + '.txt'), '')
  fs.writeFileSync(path.join(root, 'zést.txt'), '')
  fs.writeFileSync(path.join(root, 'z.txt'), '')
  fs.writeFileSync(path.join(root, '.env'), '')
  assert.equal((await findFiles(root, 'ztxt'))[0].path, 'z.txt')
  assert.equal((await findFiles(root, './zest'))[0].path, 'zést.txt')
  assert.equal((await findFiles(root, 'txt')).length, 80)
  assert.equal((await findFiles(root, '.env')).length, 0)
  const { rank, commands } = await import('../src/palette.mjs')
  const all = commands({ active: {} })
  assert.equal(rank(all, 'diff')[0].name, 'diff')
  assert.equal(
    rank(all, 'wrktrs').some((row) => row.name === 'worktrees'),
    true
  )
  assert.equal(new Set(all.map((r) => r.id)).size, all.length)
  const { findThreadSearchOccurrences } = await import('../main/shared/threadSearch.mjs')
  assert.deepEqual(findThreadSearchOccurrences('a cafe\u0301\n  “quote”', 'café "quote"'), [2])
  const { graphemePrefix } = await import('../main/shared/graphemes.mjs')
  assert.equal(graphemePrefix('ok👩‍💻here', 4), 'ok')
  const { markdownProseDirection } = await import('../main/shared/textDirection.mjs')
  assert.equal(markdownProseDirection('API مرحبا بك اليوم'), 'rtl')
})
test('Quoted tables, multiline values, limits, speech segments, and reconstructed review positions', async () => {
  const { parseDelimitedPreview } = await import('../main/shared/delimitedPreview.mjs')
  const { splitReadAloudSpans } = await import('../main/shared/readAloud.mjs')
  assert.deepEqual(parseDelimitedPreview('\ufeffa;b\r\n"a;""a";"b\nc"', ',').rows, [
    ['a', 'b'],
    ['a;"a', 'b\nc'],
  ])
  assert.ok(parseDelimitedPreview('a,b,c', ',', { maxColumns: 2 }).truncated)
  assert.deepEqual(
    splitReadAloudSpans('One. Two. Three.', 7).map((s) => s.text),
    ['One.', 'Two.', 'Three.']
  )
  const { excerptFor } = await import('../src/review.mjs')
  assert.equal(
    excerptFor(['@@ -9,2 +9,2 @@', ' same', '-before', '+after', '@@ -99,0 +100 @@', '+tail'], 3, 6),
    '@@ -10,1 +10,1 @@\n-before\n+after\n@@ -99,0 +100,1 @@\n+tail'
  )
})
test('Prompt helpers continue tasks, numbered lists and quotes, indent selections and preserve raw Markdown', async () => {
  const { markdownEdit, quoteMessage } = await import('../src/writing.mjs')
  for (const [text, next] of [
    ['3. One', '\n4. '],
    ['- [x] One', '\n- [ ] '],
    ['> One', '\n> '],
    ['- ', ''],
  ])
    assert.equal(markdownEdit(text, text.length, text.length, { key: 'Enter', shiftKey: true }).text, next)
  assert.equal(markdownEdit('- a\n- b', 0, 7, { key: 'Tab' }).text, '  - a\n  - b')
  assert.equal(quoteMessage('hello\nthere'), '> hello\n> there\n\n')
  assert.equal(markdownEdit('word', 0, 4, { key: 'i', metaKey: true }).text, '*word*')
})
test('Pause and reorder a follow-up without losing the original options', async () => {
  const active = new Map([['chat', true]])
  const sent = []
  const queue = new Queue(
    {
      active,
      library: { chat: () => ({ project: 'root' }) },
      send: (opts) => {
        sent.push(opts.text)
        active.set('chat', true)
      },
    },
    () => {}
  )
  for (const text of ['first', 'second']) await queue.send({ project: 'root', id: 'chat', text })
  const row = queue.rows.get('chat')
  queue.change('chat', null, 'pause')
  queue.change('chat', row.items[1].key, 'up')
  active.clear()
  await queue.next('chat')
  assert.deepEqual(sent, [])
  await queue.change('chat', null, 'resume')
  assert.deepEqual(sent, ['second'])
  assert.equal(row.items[0].options.text, 'first')
})
test('Review root commits, branch comparisons, nested repositories and blocked paths', async (t) => {
  const parent = directory(t),
    root = path.join(parent, 'nested')
  fs.mkdirSync(root)
  const run = (...args) =>
    git(root, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ])
  await run('init', '-b', 'main')
  fs.writeFileSync(path.join(root, 'file name'), 'first\n')
  await run('add', '.')
  await run('commit', '-m', 'initial')
  await run('switch', '-c', 'work')
  fs.appendFileSync(path.join(root, 'file name'), 'change\n')
  await run('commit', '-am', 'change')
  assert.deepEqual(await repositories(parent), ['nested'])
  assert.equal(await repoRoot(parent, 'nested'), root)
  await assert.rejects(repoRoot(parent, '../'))
  const { commits, bases } = await overview(root)
  assert.equal(commits.length, 2)
  assert.equal((await review(root, 'commit:' + commits[1].id))[0].path, 'file name')
  assert.match(await review(root, 'base:' + bases[0].id, 'file name'), /\+change/)
  await assert.rejects(review(root, 'commit:--all'))
  await assert.rejects(review(root, 'commit:' + commits[0].id, '.env'))
})
test('Project actions require explicit review and detect changes during approval', async (t) => {
  const root = directory(t)
  const save = (command) =>
    fs.writeFileSync(
      path.join(root, 't3.json'),
      JSON.stringify({
        scripts: [{ name: 'dev', command, previewUrl: 'http://localhost:8080', runOnWorktreeCreate: true }],
      })
    )
  save('printf test')
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test', 'weird;command': 'ignored' } })
  )
  const project = { root }
  const { rows } = await launchers(project)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].previewUrl, 'http://localhost:8080/')
  assert.equal(await approvedCommand(project, rows[0], () => false), undefined)
  assert.equal(await approvedCommand(project, rows[1], () => true), 'npm run test')
  await assert.rejects(
    approvedCommand(project, rows[0], () => {
      save('echo replaced')
      return true
    }),
    /changed/
  )
})
test('Workflows checkpoint completed steps, gate writes and never restart paid work on launch', async (t) => {
  const { Sequences } = require('../main/sequences.cjs')
  const root = directory(t),
    sent = []
  const replies = new Map()
  const agent = {
    home: root,
    library: { project: () => ({ root }), save() {} },
    vault: { list: () => [{ id: 'model', model: 'name' }] },
    emit() {},
    send: async (opts) => {
      sent.push(opts)
      return { id: 'chat-' + sent.length }
    },
    history: (id) => replies.get(id),
  }
  let flows = new Sequences(agent, () => true)
  const spec = {
    name: 'One',
    steps: [
      { text: 'read', profile: 'explore' },
      { text: 'change', profile: 'build' },
    ],
    automatic: true,
    model: 'model',
  }
  const [row] = flows.create('project', spec)
  assert.equal(row.automatic, false)
  await flows.change('project', row.id, 'run')
  const turn = { status: 'completed', items: [{ type: 'agentMessage', text: 'result' }] }
  replies.set('chat-1', [turn])
  flows = new Sequences(agent, () => true)
  assert.equal(flows.list('project')[0].index, 1)
  assert.equal(sent.length, 1)
  await flows.change('project', row.id, 'run')
  assert.equal(sent[1].mode, 'edit')
  assert.match(sent[1].text, /result/)
  flows.completed({ threadId: 'chat-2', turn })
  assert.equal(flows.list('project')[0].status, 'complete')
  const [read] = flows.create('project', {
    ...spec,
    steps: spec.steps.map((s) => ({ ...s, profile: 'review' })),
  })
  await flows.change('project', read.id, 'run')
  flows.completed({ threadId: 'chat-3', turn })
  assert.equal(sent[3].mode, 'read')
  await new Promise((resolve) => setImmediate(resolve))
  flows.completed({ threadId: 'chat-4', turn: { status: 'interrupted' } })
  assert.equal(read.status, 'interrupted')
})
test('Turn review reads captured edits in order and excludes other projects and hidden paths', () => {
  const { savedReview } = require('../main/revisions.cjs')
  const agent = {
    library: { chat: () => ({ project: 'p' }) },
    history: () => [
      { id: 'old', project: 'other', items: [{ changes: [{ path: 'b', diff: 'private' }] }] },
      {
        id: 'new',
        project: 'p',
        items: [
          { type: 'userMessage', content: [{ text: 'Update\nheading' }] },
          { changes: [{ path: 'a', diff: '-first\n+second' }] },
          {
            checkpoints: [
              { path: 'a', removed: 'same\nsecond\nend', inserted: 'same\nthird\nend' },
              { path: '.env', removed: '', inserted: 'private' },
            ],
          },
        ],
      },
    ],
  }
  const read = (...args) => savedReview(agent, 'p', 'chat', ...args)
  assert.deepEqual(read(), [{ id: 'new', label: 'Turn 2 · Update heading' }])
  assert.deepEqual(
    read('new').map((r) => r.path),
    ['a']
  )
  assert.equal(read('new', 'a'), '-first\n+second\n\n--- a\n-second\n+third')
  assert.throws(() => read('old'), /unavailable/)
  assert.throws(() => read('new', '.env'), /did not record/)
  assert.throws(() => savedReview(agent, 'other', 'chat'), /project/)
})
test('Studio editor preserves concurrent edits, rejects links and respects cancel', async (t) => {
  const { saveText } = require('../main/file-editor.cjs')
  const root = directory(t)
  const name = path.join(root, 'file')
  fs.writeFileSync(name, 'one', { mode: 0o700 })
  const save = (from, to, ask = () => true) => saveText(root, 'file', from, to, ask)
  assert.equal(await save('one', 'two', () => false), false)
  await assert.rejects(
    save('one', 'two', () => {
      fs.writeFileSync(name, 'other')
      return true
    }),
    /changed/
  )
  assert.equal(fs.readFileSync(name, 'utf8'), 'other')
  await assert.rejects(save('one', 'three'), /changed/)
  await save('other', 'ok')
  assert.equal(fs.readFileSync(name, 'utf8'), 'ok')
  assert.equal(fs.statSync(name).mode & 0o777, 0o700)
  fs.symlinkSync(name, path.join(root, 'alias'))
  await assert.rejects(
    saveText(root, 'alias', 'ok', 'bad', () => true),
    /original/
  )
  fs.linkSync(name, path.join(root, 'linked'))
  await assert.rejects(save('ok', 'bad'), /linked/)
})
test('Usage counts active days, includes external agents and prices cache hits only once', async (t) => {
  const { totals } = require('../main/metrics.cjs')
  const { estimate } = await import('../src/usage.mjs')
  const root = directory(t)
  const agent = {
    library: { data: { chats: [{ id: 'one' }] } },
    file: (id) => path.join(root, id),
    vault: { list: () => [{ id: 'known', label: 'Provider', model: 'sample' }] },
  }
  const started = Date.now()
  fs.writeFileSync(
    agent.file('one'),
    JSON.stringify([
      { started, items: [], input: 800000, cached: 500000, output: 200000, model: 'known' },
      { started, items: [], tokens: 18, profile: 'acp', model: 'other' },
      { started: started - 9 * 86400000, items: [], tokens: 7, model: 'known' },
    ])
  )
  const data = await totals(agent, '', 7)
  assert.equal(data.days.length, 1)
  assert.equal(data.days[0].tokens, 1000018)
  const { cacheSavings, pricedDay } = await import('../src/usage.mjs')
  const { days } = await totals(agent, '', 7, undefined, true)
  const key = data.rows[0].rateKey
  const prices = { [key]: { input: 2, output: 6, cached: 1 } }
  assert.equal(cacheSavings(data.rows[0], prices[key]), 0.5)
  assert.equal(cacheSavings(data.rows[0], { cached: 1 }), null)
  assert.equal(pricedDay(days[0], prices).partial, true)
  assert.equal(pricedDay(days[0], prices, key).partial, false)
  assert.equal(pricedDay(days[0], prices, key).cost, 2.3)
  assert.equal(pricedDay(days[0], prices, key).tokens, 1000000)
  assert.equal(data.rows[1].label, 'Other')
  assert.equal(estimate(data.rows[0], { input: 2, output: 6, cached: 1 }), 2.3)
  assert.equal(estimate(data.rows[0], { input: 2, output: 6, cached: '' }), 2.8)
  assert.equal(estimate(data.rows[0], { input: 0, output: '0' }), 0)
  assert.equal(estimate(data.rows[0], { input: 1 }), null)
  assert.equal(estimate(data.rows[1], { input: 1, output: 1 }), null)
})
test('Agent transcript import keeps public text and drops metadata, tool results, branching and duplicate records', () => {
  const { agentTranscript } = require('../main/session-import.cjs')
  const read = (rows) => agentTranscript(rows.map((row) => JSON.stringify(row)).join('\n'))
  const user = { role: 'user', content: 'Plan' }
  const reply = {
    role: 'assistant',
    content: [
      { type: 'thinking', text: 'private' },
      { type: 'text', text: 'Done' },
    ],
  }
  const expected = [
    [
      { role: 'user', text: 'Plan' },
      { role: 'assistant', text: 'Done' },
    ],
  ]
  assert.deepEqual(
    read([
      { type: 'user', message: user },
      { type: 'assistant', message: reply, isSidechain: true },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', text: 'secret' }] } },
      { type: 'assistant', message: reply },
    ]).turns,
    expected
  )
  assert.deepEqual(
    read([
      { type: 'session' },
      { type: 'message', id: 'a', parentId: null, message: user },
      { type: 'message', id: 'b', parentId: 'a', message: user },
      { type: 'message', id: 'c', parentId: 'a', message: reply },
    ]).turns,
    expected
  )
  const a = { type: 'event_msg', payload: { type: 'user_message', message: 'Plan' } }
  const b = { type: 'response_item', payload: { type: 'message', ...user } }
  for (const pair of [
    [a, b],
    [b, a],
  ])
    assert.deepEqual(
      read([
        ...pair,
        { type: 'response_item', payload: { type: 'message', role: 'developer', content: 'private' } },
        { type: 'response_item', payload: { type: 'message', ...reply } },
      ]).turns,
      expected
    )
  assert.throws(() => read([{ type: 'system' }]), /No conversation/)
})
