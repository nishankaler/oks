const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Scripts } = require('../main/extensions.cjs')
const { Machines, valid } = require('../main/machines.cjs')
const { Media } = require('../main/media.cjs')
const { LocalCommands } = require('../main/cli.cjs')
const { Library } = require('../main/library.cjs')
const { Agent } = require('../main/agent.cjs')
const { capture } = require('../main/snapshots.cjs')
const { rewind } = require('../main/checkpoints.cjs')
const { command } = require('../main/commands.cjs')
function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-parity-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const yes = async () => true
test('isolated script state, cancellation, validation and extension updates', async (t) => {
  const dir = folder(t),
    s = new Scripts(dir)
  t.after(() => s.close())
  assert.deepEqual(
    await s.execute('return [typeof process,typeof require,typeof fetch, input.x]', { x: 2 }),
    ['undefined', 'undefined', 'undefined', 2]
  )
  const file = path.join(dir, 'demo.json')
  const save = (version, source) =>
    fs.writeFileSync(file, JSON.stringify({ name: 'demo', version, commands: { double: source } }))
  save('1', 'globalThis.n=(globalThis.n||0)+1;return input*2*n')
  const [row] = await s.change('add', null, yes, file)
  assert.equal(await s.invoke(row.id, 'double', 3), '6')
  assert.equal(await s.invoke(row.id, 'double', 4), '8')
  assert.equal(s.list()[0].active, true)
  s.sleep(row.id)
  assert.equal(s.list()[0].active, false)
  save('2', 'return 2+')
  await assert.rejects(s.change('check', row.id, yes))
  assert.ok(s.list()[0].error)
  save('2', 'return input+input')
  assert.equal((await s.change('check', row.id, yes))[0].available, '2')
  await s.change('update', row.id, yes)
  assert.equal(s.list()[0].version, '2')
  const controller = new AbortController()
  const job = s.execute('while(true){}', null, controller.signal)
  controller.abort()
  await assert.rejects(job, /stopped/)
  assert.equal(s.jobs.size, 0)
  await s.change('toggle', row.id, yes)
  await assert.rejects(s.invoke(row.id, 'double', 3), /enabled/)
})
test('media and dictation stay on the approved endpoint and refuse redirects, URLs and prepaid credentials', async (t) => {
  const dir = folder(t)
  const pair = { base: 'http://localhost:9999/v1', key: 'fixture', protocol: 'chat' }
  const service = new Media(dir, { read: () => pair }, yes)
  const opts = { provider: 'provider-test', prompt: 'a tree', model: 'demo' }
  const urls = []
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg=='
  const results = [
    Response.json({ data: [{ b64_json: png }] }),
    Response.json({ id: 'v01', status: 'completed' }),
    new Response('0000ftypisom'),
    Response.json({ text: 'Hello' }),
    Response.json({ data: [{ url: 'https://example.test/' }] }),
  ]
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer fixture')
    assert.equal(options.redirect, 'error')
    assert.ok(url.startsWith(pair.base + '/'))
    urls.push(url.slice(pair.base.length))
    return results.shift()
  })
  const image = await service.create({ ...opts, kind: 'image' })
  assert.equal(service.read(image), 'data:image/png;base64,' + png)
  const video = await service.create({ ...opts, kind: 'video' })
  assert.match(service.read(video), /^data:video\/mp4/)
  assert.equal(await service.create({ ...opts, kind: 'dictation', audio: new Uint8Array([1, 2]) }), 'Hello')
  await assert.rejects(service.create({ ...opts, kind: 'image' }), /base64/)
  await assert.rejects(service.create({ ...opts, kind: 'image', provider: 'key-test' }), /direct/)
  service.ask = async () => false
  await assert.rejects(service.create({ ...opts, kind: 'image' }), /Cancelled/)
  assert.deepEqual(urls, [
    '/images/generations',
    '/videos',
    '/videos/v01/content',
    '/audio/transcriptions',
    '/images/generations',
  ])
  assert.equal(service.jobs.size, 0)
  assert.throws(() => service.read('../other.png'))
})
test('machine pairing persists approved aliases and rejects unsupported remote commands', async (t) => {
  const home = folder(t),
    sent = []
  const m = new Machines(home, yes, async (host, args) => {
    sent.push([host, args])
    return { version: '0.6.0' }
  })
  for (const h of ['-o', 'other host', 'host;exit', '/bad']) assert.equal(valid(h), false)
  const [row] = await m.change('add', 'dev')
  assert.equal(new Machines(home, yes).rows[0].id, row.id)
  await m.change('update', row.id, 'studio')
  await m.run(row.id, ['sessions'])
  await assert.rejects(m.run(row.id, ['auth', 'export']))
  await m.change('remove', row.id)
  assert.equal(m.rows.length, 0)
  assert.deepEqual(sent, [
    ['dev', ['status']],
    ['studio', ['status']],
    ['studio', ['sessions']],
  ])
})
test('service settings validate and persist', (t) => {
  const agent = { home: folder(t) }
  const cli = new LocalCommands({ agent })
  cli.configure('set', 'timeout', '42')
  assert.equal(new LocalCommands({ agent }).configure('get', 'timeout'), 42)
  assert.throws(() => cli.configure('set', 'maxClients', '9999'))
  assert.throws(() => cli.configure('get', 'constructor'))
  cli.configure('unset', 'timeout')
  assert.equal(cli.configure('get', 'timeout'), 15)
})
test('shell snapshots restore edits, additions, deletions and permissions, detect conflicts and stay project-bound', async (t) => {
  const home = folder(t),
    root = folder(t),
    other = folder(t)
  const library = new Library(home),
    project = library.open(root).id
  const id = 'local-abcdef',
    chat = { id, project }
  library.data.chats.push(chat)
  const agent = new Agent(home, library, {}, () => {}, {}),
    item = { type: 'commandExecution' }
  const a = path.join(root, 'a'),
    b = path.join(root, 'b'),
    c = path.join(root, 'c')
  fs.writeFileSync(a, 'one')
  fs.writeFileSync(b, 'two', { mode: 0o700 })
  await capture(root, item, async () => {
    fs.writeFileSync(a, 'new')
    fs.unlinkSync(b)
    fs.writeFileSync(c, 'added')
    fs.writeFileSync(path.join(root, '.env'), 'ignore')
    fs.writeFileSync(path.join(root, 'binary'), Buffer.from([0, 1]))
  })
  assert.deepEqual(item.checkpoints.map((c) => c.path).sort(), ['a', 'b', 'c'])
  agent.saveHistory(id, [{ items: [item] }])
  fs.writeFileSync(a, 'outside edit')
  await assert.rejects(rewind(agent, chat, root, false, yes), /changed/)
  assert.equal(fs.existsSync(c), true)
  assert.equal(fs.existsSync(b), false)
  fs.writeFileSync(a, 'new')
  await rewind(agent, chat, root, false, yes)
  assert.equal(fs.readFileSync(a, 'utf8'), 'one')
  assert.equal(fs.statSync(b).mode & 0o777, 0o700)
  assert.equal(fs.existsSync(c), false)
  await rewind(agent, chat, root, true, yes)
  assert.equal(fs.readFileSync(c, 'utf8'), 'added')
  await command(
    { agent, library, ask: yes, directory: async () => other, reset: () => {} },
    'cd',
    id,
    project,
    null
  )
  await assert.rejects(rewind(agent, chat, other, false, yes), /original project/)
})
test('inactive history can be released without dropping active chats, queued turns or approvals', async () => {
  const { timeline, blank } = await import('../src/timeline.mjs')
  const session = { ...blank, loaded: true }
  const next = timeline(
    {
      a: session,
      b: session,
      c: { ...session, busy: true },
      d: { ...session, requests: [{}] },
      e: { ...session, queue: [{}] },
    },
    { method: 'park', params: { threadId: 'a' } }
  )
  assert.deepEqual(Object.keys(next), ['a', 'c', 'd', 'e'])
})

test('machine transfer verifies content, leaves conflicting files intact and rejects protected paths', async (t) => {
  const { fileRequest } = require('../main/transfers.cjs')
  const here = new Library(folder(t)),
    there = new Library(folder(t))
  const a = here.open(folder(t)),
    b = there.open(folder(t))
  fs.writeFileSync(path.join(a.root, 'sample'), '1234')
  const m = new Machines(folder(t), yes, async (host, args) =>
    args[0] === 'status' ? { version: '0.6.0' } : fileRequest(there, yes, args.slice(1))
  )
  await m.change('pair', 'test')
  const from = 'local:' + a.id + '/sample',
    to = 'test:' + b.id + '/out'
  await m.operation(here, ['copy', from, to])
  assert.equal(fs.readFileSync(path.join(b.root, 'out'), 'utf8'), '1234')
  await assert.rejects(m.operation(here, ['move', from, to]), /EEXIST/)
  assert.equal(fs.existsSync(path.join(a.root, 'sample')), true)
  await m.operation(here, ['move', to, from + '2'])
  assert.equal(fs.existsSync(path.join(b.root, 'out')), false)
  assert.equal(fs.readFileSync(path.join(a.root, 'sample2'), 'utf8'), '1234')
  await assert.rejects(m.operation(here, ['copy', from, 'test:' + b.id + '/.env']), /Unavailable/)
  await assert.rejects(m.operation(here, ['forward', 'test', '0', '9000']), /ports/)
})
test('ACP stdio establishes a project session, delivers a text reply and reloads saved turns', async (t) => {
  const { spawn } = require('node:child_process')
  const { createInterface } = require('node:readline')
  const dir = fs.mkdtempSync('/tmp/studio-acp-')
  const cli = new LocalCommands({ agent: { home: dir }, version: '0.6.0' })
  t.after(() => {
    cli.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  cli.command = async (args) => {
    switch (args[0]) {
      case 'status':
        return { version: '0.6.0' }
      case 'models':
        return [{ id: 'sample' }]
      case 'projects':
        return [{ id: 'project', root: dir }]
      case 'session':
        return { id: 'chat' }
      case 'sessions':
        return [{ id: 'chat', project: 'project', model: 'sample' }]
      case 'acp-prompt':
        assert.deepEqual(args, ['acp-prompt', 'chat', 'sample', 'explore', 'hello', '[]'])
        return { id: 'chat', status: 'completed', text: 'fixture reply' }
      case 'export':
        return JSON.stringify({ turns: [[{ role: 'user', text: 'hello' }]] })
      default:
        throw Error('Unexpected command')
    }
  }
  await cli.start()
  const child = spawn(process.execPath, [path.resolve(__dirname, '../main/openkey-cli.cjs'), 'acp'], {
    env: { ...process.env, STUDIO_DATA_DIR: dir },
  })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function send(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const messages = []
    while (true) {
      const data = JSON.parse((await lines.next()).value)
      if (data.id === id) {
        assert.equal(data.error, undefined)
        return { ...data.result, messages }
      }
      messages.push(data.params.update.content.text)
    }
  }
  assert.equal((await send('initialize')).protocolVersion, 1)
  const { sessionId } = await send('session/new', { cwd: dir })
  assert.deepEqual(
    (await send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hello' }] })).messages,
    ['fixture reply']
  )
  assert.deepEqual((await send('session/load', { sessionId: 'chat' })).messages, ['hello'])
  assert.equal((await send('session/list')).sessions[0].sessionId, 'chat')
  await send('session/set_mode', { sessionId, modeId: 'build' })
  assert.equal(
    (await send('session/set_config_option', { sessionId, configId: 'model', value: 'sample' }))
      .configOptions[0].currentValue,
    'sample'
  )
  await send('session/close', { sessionId })
  await send('session/resume', { sessionId })
  child.stdin.end()
})

test('transcript cooling preserves searchable prompts and restores compressed pages at their original offsets', async () => {
  const { cool, warm } = await import('../src/cold.mjs')
  const items = Array.from({ length: 170 }, (_, i) => ({
    id: String(i),
    type: i % 2 ? 'userMessage' : 'agentMessage',
    text: String(i).repeat(500),
  }))
  const packed = await cool(await cool(items, 100), 100)
  assert.equal(packed[0].text, undefined)
  assert.equal(packed[1].text, items[1].text)
  assert.equal(packed[100].text, items[100].text)
  const recent = await warm(packed, 50)
  assert.equal(recent[0].text, undefined)
  assert.equal(recent[50].text, items[50].text)
  assert.deepEqual(await warm(recent), items)
})

test('loopback HTTP service requires its per-launch credential and exposes only approved commands', async (t) => {
  const dir = fs.mkdtempSync('/tmp/studio-http-')
  const cli = new LocalCommands({
    agent: {
      home: dir,
      active: new Map(),
      library: { data: { chats: [{ id: 'local-demo', title: 'Example' }] } },
    },
    version: 'fixture',
  })
  t.after(() => {
    cli.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await cli.start()
  const child = require('node:child_process').spawn(
    process.execPath,
    [
      path.resolve(__dirname, '../main/openkey-cli.cjs'),
      'serve',
      '--port',
      '0',
      '--cors',
      'http://localhost:3030',
    ],
    { env: { ...process.env, STUDIO_DATA_DIR: dir } }
  )
  t.after(() => child.kill())
  const lines = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const { url, token } = JSON.parse((await lines.next()).value)
  const headers = { Authorization: 'Bearer ' + token }
  const preflight = await fetch(url + '/session', {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:3030' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3030')
  assert.equal((await (await fetch(url + '/session/local-demo', { headers })).json()).title, 'Example')
  const adapter = require('node:child_process').spawn(
    process.execPath,
    [path.resolve(__dirname, '../main/openkey-cli.cjs'), 'serve', '--stdio'],
    { env: { ...process.env, STUDIO_DATA_DIR: dir } }
  )
  t.after(() => adapter.kill())
  const out = require('node:readline').createInterface({ input: adapter.stdout })[Symbol.asyncIterator]()
  adapter.stdin.end('["status"]\n["auth","export"]\n')
  assert.equal(JSON.parse((await out.next()).value).result.version, 'fixture')
  assert.match(JSON.parse((await out.next()).value).error, /Unsupported/)
  assert.equal((await fetch(url + '/status')).status, 401)
  assert.equal(
    (await fetch(url + '/status', { headers: { ...headers, Origin: 'https://example.com' } })).status,
    401
  )
  assert.equal((await (await fetch(url + '/status', { headers })).json()).version, 'fixture')
  assert.equal(
    (await fetch(url + '/command', { method: 'POST', headers, body: '["auth","export"]' })).status,
    400
  )
})

test('strict unified patches support renames, creates, deletes, conflict checks and exact matching', async (t) => {
  const { patch } = require('../main/patch.cjs')
  const root = folder(t)
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
  write('a', 'one\ntwo\n')
  const op = {
    unified:
      '--- a/a\n+++ b/b\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n--- /dev/null\n+++ b/c\n@@ -0,0 +1 @@\n+new\n',
  }
  await assert.rejects(
    patch(root, op, async () => write('a', 'outside'), t.signal),
    /changed/
  )
  assert.equal(fs.existsSync(path.join(root, 'b')), false)
  write('a', 'one\ntwo\n')
  const rows = await patch(root, op, yes, t.signal)
  assert.equal(rows.length, 3)
  assert.equal(fs.readFileSync(path.join(root, 'b'), 'utf8'), 'one\nthree\n')
  await patch(root, { unified: '--- a/c\n+++ /dev/null\n@@ -1 +0,0 @@\n-new\n' }, yes, t.signal)
  assert.equal(fs.existsSync(path.join(root, 'c')), false)
  await assert.rejects(patch(root, { from: 'b', to: '../elsewhere' }, yes, t.signal))
})
test('patch accepts common headers and safely creates parents for nested adds and renames', async (t) => {
  const { patch } = require('../main/patch.cjs')
  const root = folder(t)
  await patch(
    root,
    { unified: '*** Begin Patch\n*** Add File: nested/deeper/file.txt\n+before\n*** End Patch' },
    yes,
    t.signal
  )
  assert.equal(fs.readFileSync(path.join(root, 'nested/deeper/file.txt'), 'utf8'), 'before\n')
  await patch(
    root,
    {
      unified:
        '*** Begin Patch\n*** Update File: nested/deeper/file.txt\n@@\n-before\n+after\n*** End Patch',
    },
    yes,
    t.signal
  )
  assert.equal(fs.readFileSync(path.join(root, 'nested/deeper/file.txt'), 'utf8'), 'after\n')
  await patch(
    root,
    {
      unified:
        'diff --git a/nested/deeper/file.txt b/renamed/new/file.txt\nindex 123..456 100644\n--- a/nested/deeper/file.txt\n+++ b/renamed/new/file.txt\n@@ -1 +1 @@\n-after\n+renamed\n',
    },
    yes,
    t.signal
  )
  assert.equal(fs.existsSync(path.join(root, 'nested/deeper/file.txt')), false)
  assert.equal(fs.readFileSync(path.join(root, 'renamed/new/file.txt'), 'utf8'), 'renamed\n')
  await assert.rejects(
    patch(
      root,
      { unified: '*** Begin Patch\n*** Add File: .env/file.txt\n+blocked\n*** End Patch' },
      yes,
      t.signal
    ),
    /Unavailable path|hidden/
  )
  const outside = folder(t)
  fs.symlinkSync(outside, path.join(root, 'linked'))
  await assert.rejects(
    patch(
      root,
      { unified: '*** Begin Patch\n*** Add File: linked/escape.txt\n+blocked\n*** End Patch' },
      yes,
      t.signal
    ),
    /Linked|Unavailable/
  )
})
test('pattern search runs off the main thread and skips excluded project paths', async (t) => {
  const root = folder(t)
  fs.writeFileSync(path.join(root, 'one.md'), 'line 42\nline 7\n')
  fs.writeFileSync(path.join(root, '.env'), 'line 10')
  const { search } = require('../main/pattern.cjs')
  const rows = await search(root, '^line [0-9]{2}$', t.signal)
  assert.equal(rows.results.length, 1)
  await assert.rejects(search(root, '[invalid', t.signal))
})

test('background commands stay bound to their chat, require approval, and can be inspected after completion', async (t) => {
  const { Jobs, classify } = require('../main/jobs.cjs')
  const root = folder(t),
    jobs = new Jobs(yes)
  t.after(() => jobs.close())
  assert.equal(classify(['/bin/zsh', '-c', 'test']), 'Script')
  assert.equal(classify(['git', 'status']), 'Version control')
  const { id } = await jobs.start('chat', root, ['/usr/bin/printf', 'sample'], t.signal)
  await assert.rejects(jobs.inspect('another', id, 'wait', t.signal))
  const result = await jobs.inspect('chat', id, 'wait', t.signal)
  assert.equal(result.output, 'sample')
  assert.equal(result.status, 'completed')
  const running = await jobs.start('chat', root, ['/bin/sleep', '15'], t.signal)
  await jobs.inspect('chat', running.id, 'cancel', t.signal)
  assert.equal((await jobs.inspect('chat', running.id, 'wait', t.signal)).status, 'stopped')
  jobs.ask = async () => false
  await assert.rejects(jobs.start('chat', root, ['/usr/bin/printf', 'unused'], t.signal), /Declined/)
})

test('agent research scripts can only hand off bounded assignments and combine plain results', async (t) => {
  const scripts = new Scripts(folder(t))
  t.after(() => scripts.close())
  const { orchestrate } = require('../main/research.cjs')
  const called = []
  const agent = {
    scripts,
    delegate: async (_chat, task) => {
      called.push(task)
      return JSON.stringify({ id: called.length, text: task.prompt })
    },
  }
  const op = {
    source: "return input.map(prompt=>({agent:'review',prompt,background:true}))",
    input: ['First', 'Second'],
    combine: "return input.map(x=>x.text).join(' + ')",
  }
  const execute = () => orchestrate(agent, {}, op, '', yes, t.signal)
  assert.deepEqual(JSON.parse(await execute()), { children: [1, 2], result: 'First + Second' })
  assert.equal(called[0].background, undefined)
  op.input.push('3', '4')
  await assert.rejects(execute(), /assignments/)
  op.source = "return [{agent:'build',prompt:'write'}]"
  await assert.rejects(execute(), /assignments/)
  assert.equal(called.length, 2)
})

test('artifact folders omit credentials and links and support versioned updates, paging and removal', async (t) => {
  const { manageArtifact } = require('../main/artifacts.cjs')
  const root = folder(t),
    items = []
  fs.mkdirSync(path.join(root, 'docs'))
  for (const [file, text] of [
    ['docs/index.md', 'First'],
    ['docs/second', 'Second'],
    ['docs/.env', 'private'],
    ['docs/sample.key', 'private'],
  ])
    fs.writeFileSync(path.join(root, file), text)
  fs.symlinkSync('../docs', path.join(root, 'docs', 'link'))
  const run = async (op, remove) => {
    const item = { id: String(items.length + 1) }
    const result = await manageArtifact(op, { root, item, items, remove, signal: t.signal, approve: yes })
    if (item.artifact) items.push(item)
    return result
  }
  await run({ title: 'Sample', directory: 'docs', entry: 'second' })
  assert.deepEqual(
    items[0].artifact.files.map((f) => f.name),
    ['second', 'index.md']
  )
  await run({ action: 'update', id: '1', files: { a: 'new' } })
  assert.equal(items[1].artifact.previous, '1')
  assert.equal(await run({ id: '1', action: 'read', path: 'index.md', offset: 2 }), 'rst')
  assert.equal(await run({ id: '2', action: 'read', path: 'a' }), 'new')
  await assert.rejects(run({ id: '2', action: 'delete' }), /\/artifacts/)
  await run({ id: '2', action: 'delete' }, (item) => {
    delete item.artifact
  })
  assert.deepEqual(JSON.parse(await run({ action: 'list' })), [{ id: '1', title: 'Sample' }])
  await assert.rejects(run({ title: 'Outside', directory: '..' }))
})

test('direct web search binds the endpoint to the selected provider, asks for consent and returns citations', async (t) => {
  const { searchWeb } = require('../main/search.cjs')
  const models = {
    read: () => ({
      base: 'https://example.test/v1',
      model: 'search',
      protocol: 'responses',
      key: 'test-credential',
    }),
  }
  let calls = 0
  t.mock.method(global, 'fetch', async (url, opts) => {
    calls++
    assert.equal(url, 'https://example.test/v1/responses')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers.Authorization, 'Bearer test-credential')
    assert.equal(JSON.parse(opts.body).input, 'public query')
    return Response.json({
      output: [
        { type: 'web_search_call', status: 'completed' },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: 'test-credential example',
              annotations: [{ type: 'url_citation', url: 'https://example.test/article' }],
            },
          ],
        },
      ],
    })
  })
  const run = (ask) => searchWeb(models, ask, 'provider-fixture', 'public query', t.signal)
  await assert.rejects(
    run(async () => false),
    /declined/
  )
  assert.equal(calls, 0)
  const result = await run(yes)
  assert.equal(calls, 1)
  assert.match(result, /example.test\/article/)
  assert.doesNotMatch(result, /credential/)
})
test('CLI defaults to Explore and Build uses explicit consent without a full access grant', async (t) => {
  const dir = fs.mkdtempSync('/tmp/studio-run-')
  const sent = []
  const library = new Library(dir)
  const project = library.open(dir).id
  library.data.chats.push({ id: 'local-a', model: 'model', project, title: 'Chat' })
  const agent = {
    home: dir,
    library,
    vault: { list: () => [{ id: 'model', model: 'test' }] },
    active: new Map(),
    send: async (o) => {
      sent.push(o)
      return library.chat('local-a')
    },
    emit: () => {},
    history: () => [{ status: 'completed', items: [{ type: 'agentMessage', text: 'Done' }] }],
  }
  const cli = new LocalCommands({ agent, ask: yes, navigate: () => {} })
  t.after(() => {
    cli.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await cli.start()
  const run = (...args) =>
    require('node:util').promisify(require('node:child_process').execFile)(
      process.execPath,
      [path.join(__dirname, '../main/openkey-cli.cjs'), ...args],
      { env: { ...process.env, STUDIO_DATA_DIR: dir } }
    )
  await run('run', project, 'model', 'inspect')
  await run('run', '--build', project, 'model', 'propose')
  await run('continue', '--build', 'local-a', 'edit')
  cli.ask = async () => false
  await assert.rejects(run('continue', '--build', 'local-a', 'declined'), /cancelled/)
  assert.deepEqual(
    sent.map((o) => [o.mode, o.profile, o.text, o.accessToken]),
    [
      ['read', 'explore', 'inspect', undefined],
      ['edit', 'build', 'propose', undefined],
      ['edit', 'build', 'edit', undefined],
    ]
  )
})
