const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Library } = require('../main/library.cjs')
const { taskBoard } = require('../main/task-board.cjs')

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tasks-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = new Library(dir)
  const projects = ['one', 'two'].map((name) => {
    const root = path.join(dir, name)
    fs.mkdirSync(root)
    return library.open(root)
  })
  const sent = []
  const turns = new Map()
  const requests = []
  const model = { id: 'fixture', model: 'test-model', label: 'Personal', base: 'https://example.org' }
  const agent = {
    active: new Map(),
    emit() {},
    async send(options, title) {
      const id = 'local-' + (sent.length + 1)
      sent.push({ ...options, title, id })
      const chat = { id, title, project: options.project }
      library.data.chats.push(chat)
      agent.active.set(id, new AbortController())
      return chat
    },
    history(id) {
      return turns.get(id) || []
    },
    stop(id) {
      agent.active.get(id).abort()
      agent.active.delete(id)
      turns.set(id, [{ id, status: 'interrupted', items: [] }])
    },
  }
  const ctx = {
    dir,
    library,
    agent,
    models: { list: () => [model] },
    ask: async (...args) => {
      requests.push(args)
      return true
    },
  }
  const call = (action, value, project = projects[0]) => taskBoard({ ...ctx, project }, action, value)
  const run = (tasks, project) =>
    call('run', { tasks, model: model.id, mode: 'edit', autoEdit: true }, project)
  return { dir, projects, agent, sent, turns, requests, model, ctx, call, run }
}

test('Tasks and pasted checklists stay local, versioned and scoped to the selected project', async (t) => {
  const { dir, projects, sent, requests, call, run } = setup(t)
  const { tasks } = await call('create', {
    list: '- [x] One\n- [ ] Two\n3. Three\n',
    criteria: 'Check four cases',
    priority: 'high',
  })
  assert.deepEqual(
    tasks.map((r) => r.title),
    ['One', 'Two', 'Three']
  )
  assert.deepEqual(
    tasks.map((r) => r.status),
    ['done', 'todo', 'todo']
  )
  assert.equal(fs.statSync(path.join(dir, 'task-board.json')).mode & 0o777, 0o600)
  assert.deepEqual((await call('list')).tasks, tasks)
  assert.deepEqual((await call('list', {}, projects[1])).tasks, [])
  await assert.rejects(run([tasks[1]], projects[1]), /changed/)
  await assert.rejects(run([tasks[0]]), /open tasks/)
  await assert.rejects(call('create', { title: 'Test', profile: 'build' }), /read-only/)
  await assert.rejects(call('create', { title: 'Test', criteria: 'ok_live_p1.hidden' }), /credentials/)
  await assert.rejects(call('create', { list: 'One\n'.repeat(26) }), /25 tasks/)
  const edited = await call('edit', { ...tasks[1], title: 'Edited', profile: 'review', status: 'running' })
  assert.equal(edited.tasks[1].status, 'todo')
  assert.equal(edited.tasks[1].criteria, 'Check four cases')
  await assert.rejects(call('move', { ...tasks[1], status: 'done' }), /changed/)
  await assert.rejects(call('move', { ...edited.tasks[1], status: 'running' }), /available/)
  const moved = await call('move', { ...edited.tasks[1], status: 'doing' })
  assert.equal(moved.tasks[1].status, 'doing')
  assert.equal(sent.length, 0)
  assert.equal(requests.length, 0)
})

test('Task launches revalidate approval, reject duplicate submissions and never replay after restart', async (t) => {
  const { projects, ctx, call, run, model, sent, agent } = setup(t)
  const { tasks } = await call('create', { title: 'Check paths', instructions: 'Walk the source tree.' })
  ctx.ask = async () => false
  assert.equal((await run(tasks)).cancelled, true)
  assert.equal((await call('remove', tasks[0])).tasks.length, 1)
  ctx.ask = async () => {
    model.base = 'https://example.net'
    return true
  }
  await assert.rejects(run(tasks), /model changed/)
  ctx.ask = async () => {
    projects[0].root = projects[1].root
    return true
  }
  const root = projects[0].root
  await assert.rejects(run(tasks), /project changed/)
  projects[0].root = root
  assert.equal(sent.length, 0)
  ctx.ask = async () => {
    await assert.rejects(run(tasks), /current task review/)
    await assert.rejects(call('remove', tasks[0]), /current task review/)
    return true
  }
  await run(tasks)
  agent.active.clear()
  const next = await call('list')
  assert.equal(next.tasks[0].status, 'interrupted')
  assert.equal(next.active, 0)
  assert.equal(sent.length, 1)
})

test('Bounded read-only batches support stop, review, retry and continue without mixing turns', async (t) => {
  const { projects, ctx, call, run, sent, agent, turns, requests } = setup(t)
  const { tasks } = await call('create', {
    list: 'Trace events\nFind handlers',
    profile: 'explore',
    criteria: 'Include source lines.',
  })
  const more = await call('create', { title: 'A third task' }, projects[1])
  await assert.rejects(run([tasks[0], tasks[0]]), /distinct/)
  const launched = await run(tasks)
  assert.equal(launched.active, 2)
  assert.equal(requests.length, 1)
  assert.match(requests[0][1], /example.org/)
  assert.match(requests[0][1], /Include source lines/)
  assert.match(requests[0][1], /two extra requests/)
  assert.equal(sent.length, 2)
  for (const message of sent) {
    assert.equal(message.mode, 'read')
    assert.equal(message.profile, 'explore')
    assert.equal(message.autoEdit, undefined)
    assert.equal(message.accessToken, undefined)
    assert.match(message.title, /^Task · /)
    assert.match(message.text, /Include source lines/)
  }
  await assert.rejects(run(more.tasks, projects[1]), /up to two/)
  await assert.rejects(call('remove', launched.tasks[0]), /Stop/)
  const [first, second] = sent.map((s) => s.id)
  turns.set(first, [
    {
      id: 'initial',
      status: 'completed',
      items: [{ type: 'agentMessage', text: 'Result ok_live_p1.fake' }],
    },
    { id: 'later', status: 'completed', items: [{ type: 'agentMessage', text: 'User follow-up' }] },
  ])
  const continuation = new AbortController()
  agent.active.set(first, continuation)
  await assert.rejects(call('stop', launched.tasks[0]), /changed/)
  assert.equal(continuation.signal.aborted, false)
  const board = await call('stop', launched.tasks[1])
  assert.deepEqual(
    board.tasks.map((r) => r.status),
    ['review', 'interrupted']
  )
  assert.equal(board.active, 0)
  const result = await call('result', { ...board.tasks[0], chat: first })
  assert.equal(result.answer, 'Result [hidden]')
  await assert.rejects(call('result', { ...board.tasks[0], chat: second }), /previous run/)
  ctx.library.chat(first).project = projects[1].id
  await assert.rejects(call('result', { ...board.tasks[0], chat: first }), /another project/)
  const again = await run([board.tasks[1]])
  assert.equal(requests.length, 2)
  assert.equal(again.tasks[1].runs.length, 2)
  assert.equal(again.tasks[1].runs[1].chat, second)
  agent.active.delete(sent[2].id)
  turns.set(sent[2].id, [{ id: 'retry', status: 'failed', error: { message: 'Unavailable' }, items: [] }])
  const failed = await call('list')
  assert.equal(failed.tasks[1].error, 'Unavailable')
  assert.equal(failed.tasks[1].status, 'failed')
  assert.equal((await call('remove', failed.tasks[1])).tasks.length, 1)
  assert.equal(ctx.library.chat(second).id, second)
  assert.equal(sent.length, 3)
})

test('A failed launch stays editable and does not replay its successfully launched neighbor', async (t) => {
  const { agent, call, run, sent } = setup(t)
  const { tasks } = await call('create', { list: 'Unavailable\nAvailable' })
  const start = agent.send
  agent.send = (options, title) => {
    if (options.text === 'Unavailable') throw Error('Connection failed for openkey_p1.fixture')
    return start(options, title)
  }
  const board = await run(tasks)
  assert.equal(board.tasks[0].status, 'failed')
  assert.equal(board.tasks[0].error, 'Connection failed for [hidden]')
  assert.equal(board.tasks[0].runs.length, 0)
  assert.equal(board.tasks[1].status, 'running')
  const retry = await call('edit', { ...board.tasks[0], title: 'Another title' })
  const resumed = await run([retry.tasks[0]])
  assert.equal(resumed.active, 2)
  assert.equal(resumed.tasks[0].error, undefined)
  assert.deepEqual(
    sent.map((m) => m.text),
    ['Available', 'Another title']
  )
})

test('Approved Build runs start from a pinned commit in their own checkout and retain the source board', async (t) => {
  const { ctx, projects, model, call, sent, agent, turns } = setup(t)
  const { execFileSync } = require('node:child_process')
  const source = projects[0]
  const git = (root, ...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Studio Task',
        '-c',
        'user.email=task@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, encoding: 'utf8' }
    ).trim()
  const current = ctx.library.data.current
  const { tasks } = await call('create', { list: 'Implement feature\nTask two' })
  const request = { model: model.id, worktree: true, tasks: [tasks[0]] }
  await assert.rejects(call('run', request), /committed starting point/)
  await assert.rejects(call('run', { ...request, tasks }), /one task/)
  git(source.root, 'init', '-q', '-b', 'main')
  const file = path.join(source.root, 'demo.txt')
  fs.writeFileSync(file, 'version one')
  git(source.root, 'add', '.')
  git(source.root, 'commit', '-qm', 'First snapshot')
  const base = git(source.root, 'rev-parse', 'HEAD')
  fs.writeFileSync(file, 'local changes')
  ctx.ask = async () => false
  assert.ok((await call('run', request)).cancelled)
  assert.equal(ctx.library.data.projects.length, 2)
  assert.equal(sent.length, 0)
  ctx.ask = async (_title, detail) => {
    assert.match(detail, /Implement feature/)
    assert.ok(detail.includes(base.slice(0, 12)))
    assert.match(detail, /studio\/task-/)
    return true
  }
  const result = await call('run', request)
  const chat = result.implementation
  const workspace = ctx.library.project(chat.project)
  assert.equal(ctx.library.data.current, current)
  assert.notEqual(workspace.root, source.root)
  assert.equal(git(workspace.root, 'rev-parse', 'HEAD'), base)
  assert.match(git(workspace.root, 'branch', '--show-current'), /^studio\/task-/)
  assert.equal(fs.readFileSync(path.join(workspace.root, 'demo.txt'), 'utf8'), 'version one')
  assert.equal(fs.readFileSync(file, 'utf8'), 'local changes')
  assert.equal(sent[0].project, workspace.id)
  assert.equal(sent[0].profile, 'build')
  assert.equal(sent[0].mode, 'edit')
  for (const flag of ['shell', 'autoEdit', 'accessToken', 'title']) assert.equal(sent[0][flag], undefined)
  agent.active.delete(chat.id)
  turns.set(chat.id, [
    { id: 'build', status: 'completed', items: [{ type: 'agentMessage', text: 'Ready' }] },
  ])
  const reviewed = (await call('list')).tasks[0]
  assert.equal(reviewed.status, 'review')
  assert.equal((await call('result', { ...reviewed, chat: chat.id })).answer, 'Ready')
  chat.project = source.id
  await assert.rejects(call('result', { ...reviewed, chat: chat.id }), /moved/)
})
