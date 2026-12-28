const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { randomUUID } = require('node:crypto')
const { editorAssist } = require('../main/editor-assist.cjs')

// Fake approval, a disposable provider and intercepted HTTP. No account or network is used.
function fixture() {
  const row = {
    id: 'provider-one',
    base: 'https://editor.invalid/v1',
    protocol: 'chat',
    model: 'example',
    label: 'Test',
  }
  const project = { id: 'project-one', root: '/private/project', name: 'local project' }
  const owner = Object.assign(new EventEmitter(), {
    id: 1,
    webContents: new EventEmitter(),
    isDestroyed: () => false,
  })
  const calls = []
  const ctx = {
    project,
    owner,
    models: { list: () => [{ ...row }] },
    ask: async (title, detail) => {
      calls.push({ title, detail })
      return true
    },
    agent: {
      library: { project: () => project },
      consults: new Map(),
      vault: {
        forRequest: async (id, signal) => {
          signal.throwIfAborted()
          calls.push({ verify: id })
          return { ...row, key: 'test-credential' }
        },
      },
    },
  }
  const input = {
    id: randomUUID(),
    model: row.id,
    language: 'js',
    operation: 'edit',
    instruction: 'Use const',
    selected: 'var x = 2',
    includeContext: false,
    before: '',
    after: '',
  }
  const request = (fields) => editorAssist(ctx, 'request', { ...input, ...fields })
  const clean = () => {
    assert.equal(ctx.agent.consults.size, 0)
    assert.equal(owner.listenerCount('closed'), 0)
    assert.equal(owner.webContents.listenerCount('render-process-gone'), 0)
    assert.equal(owner.webContents.listenerCount('did-start-navigation'), 0)
  }
  return { row, ctx, calls, input, request, clean }
}

function response(content) {
  return Response.json({ choices: [{ message: { content } }] })
}

test('inline OpenKey edits go straight to completion and a denial never triggers a retry', async (t) => {
  const fs = require('node:fs')
  const path = require('node:path')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-inline-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { Vault } = require('../main/openkey.cjs')
  const { Models } = require('../main/models.cjs')
  const { ctx, request, clean } = fixture()
  const storage = { decryptString: () => 'openkey_p1.' + 'k'.repeat(80) }
  const vault = new Vault(dir, storage)
  const model = 'key-inline'
  vault.save([{ id: model, model: 'example', label: 'Test', secret: 'ZXhhbXBsZQ==' }])
  ctx.models = ctx.agent.vault = new Models(dir, storage, vault)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([options.method, url])
    if (calls.length >= 3) return new Response(null, { status: 403 })
    return response('const x = 2')
  })
  for (let i = 0; i < 2; i++) {
    assert.equal(await request({ id: randomUUID(), model }), 'const x = 2')
    clean()
  }
  await assert.rejects(request({ id: randomUUID(), model }), /cannot access/)
  assert.deepEqual(calls, Array(3).fill(['POST', 'https://openkey.site/v1/chat/completions']))
  clean()
})

test('Consent and verification precede each edit with only the approved fields', async (t) => {
  const { request, calls, clean } = fixture()
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://editor.invalid/v1/chat/completions')
    assert.equal(calls.at(-1).verify, 'provider-one')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'example')
    assert.equal(body.messages.length, 2)
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      language: 'js',
      instruction: 'Use const',
      selected: 'var x = 2',
    })
    assert.doesNotMatch(options.body, /private\/project|test-credential|unselected|local project/)
    return response('\x60\x60\x60js\r\n  const x = 2\r\n\x60\x60\x60')
  })
  for (let i = 0; i < 2; i++) {
    assert.equal(await request({ id: randomUUID(), path: 'unselected' }), '  const x = 2')
    assert.equal(calls.length, (i + 1) * 2)
    assert.match(calls.at(-2).detail, /example.*Test/)
    assert.match(calls.at(-2).detail, /editor.invalid/)
    assert.match(calls.at(-2).detail, /quota/)
    assert.match(calls.at(-2).detail, /No surrounding code/)
    clean()
  }
})

test('Cursor generation and opt-in completion preserve whitespace and context boundaries', async (t) => {
  const { request, clean } = fixture()
  const sent = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const messages = JSON.parse(options.body).messages
    sent.push(JSON.parse(messages[1].content))
    return response('\n  return sum\n')
  })
  assert.equal(await request({ operation: 'generate', selected: '' }), '\n  return sum\n')
  assert.equal(sent[0].before, undefined)
  assert.equal(
    await request({
      operation: 'complete',
      selected: '',
      instruction: '',
      includeContext: true,
      before: '{',
      after: '}',
    }),
    '\n  return sum\n'
  )
  assert.deepEqual(sent[1], { language: 'js', instruction: '', selected: '', before: '{', after: '}' })
  clean()
})

test('Invalid selections, ambiguous context, unrelated models and credentials are never sent', async (t) => {
  const { ctx, request, calls, clean } = fixture()
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected HTTP request'))
  for (const invalid of [
    { operation: 'execute' },
    { operation: 'generate' },
    { selected: '' },
    { instruction: ' ' },
    { operation: 'complete', selected: '' },
    { includeContext: false, after: 'private' },
    { includeContext: true, before: 'x'.repeat(2001) },
    { selected: 'x'.repeat(12001) },
    { model: 'missing' },
    { selected: 'ok_live_p1.fake_token' },
    { language: '/private/project' },
  ])
    await assert.rejects(request(invalid))
  assert.equal(calls.length, 0)
  ctx.ask = async () => false
  assert.equal(await request(), null)
  assert.equal(calls.length, 0)
  ctx.ask = async () => true
  await assert.rejects(request({ selected: 'test-credential' }), /credentials/)
  clean()
})

test('A changed model or project invalidates the review before sending', async (t) => {
  const { row, ctx, request, clean } = fixture()
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected HTTP request'))
  ctx.ask = async () => {
    row.base = 'https://other.invalid/v1'
    return true
  }
  await assert.rejects(request(), /changed/)
  ctx.ask = async () => true
  ctx.agent.library.project = () => ({ ...ctx.project })
  await assert.rejects(request(), /changed/)
  clean()
})

test('Cancellation is owner-scoped, stops a pending approval and drops late consent', async () => {
  const { ctx, request, calls, clean, input } = fixture()
  const gate = Promise.withResolvers()
  ctx.ask = () => gate.promise
  const running = request()
  await assert.rejects(request(), /duplicate/)
  const other = { ...ctx, owner: { id: 2 } }
  assert.equal(await editorAssist(other, 'cancel', { id: input.id }), false)
  assert.equal(await editorAssist(ctx, 'cancel', { id: input.id }), true)
  assert.equal(await running, null)
  gate.resolve(true)
  await Promise.resolve()
  assert.deepEqual(calls, [])
  clean()
})

test('Closing, navigating or losing the originating window aborts the provider request', async (t) => {
  let posted
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    posted.resolve(options.signal)
    return new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    })
  })
  for (const event of ['closed', 'render-process-gone', 'did-start-navigation']) {
    const { ctx, request, clean } = fixture()
    posted = Promise.withResolvers()
    const running = request()
    const signal = await posted.promise
    ctx.owner.webContents.emit('did-start-navigation', { isMainFrame: false })
    assert.equal(signal.aborted, false)
    if (event === 'closed') ctx.owner.emit(event)
    else ctx.owner.webContents.emit(event, { isMainFrame: true })
    assert.equal(signal.aborted, true)
    assert.equal(await running, null)
    clean()
  }
})

test('Code is always data and invalid, oversized or secret-bearing answers are rejected', async (t) => {
  const { request, clean } = fixture()
  let answer = '{"studio":"run","argv":["echo","hello"]}'
  t.mock.method(globalThis, 'fetch', async () => response(answer))
  assert.equal(await request(), answer)
  for (answer of ['x'.repeat(32001), 'a\0b', 'test-credential']) await assert.rejects(request())
  clean()
})
