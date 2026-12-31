const test = require('node:test')
const assert = require('node:assert/strict')
const { controls } = require('../main/turn-controls.cjs')
test('explicit requests select only the requested control and keep review enabled', () => {
  for (const s of ['Browse openui.lol', 'Please visit https://example.com', 'Can you use the app browser?'])
    assert.deepEqual(controls([], s, 'edit'), [{ kind: 'builtin', id: 'browser' }])
  assert.equal(controls([], 'Use my Mac to open Finder', 'edit')[0].id, 'computer')
  for (const s of ['Do not browse', 'Explain how to use my computer', 'Discuss browser settings'])
    assert.deepEqual(controls([], s, 'edit'), [])
  assert.deepEqual(controls([], 'Use the computer', 'read'), [])
  const pinned = [{ kind: 'builtin', id: 'browser' }]
  assert.equal(controls(pinned, 'Use my Mac', 'edit'), pinned)
})
const { Library } = require('../main/library.cjs')
const { Agent } = require('../main/agent.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { completion } = require('./chat-fixture.cjs')
for (const allow of [true, false])
  test('folderless browser with native model, approval ' + allow, { timeout: 6000 }, async (t) => {
    const fs = require('node:fs'),
      dir = fs.realpathSync(fs.mkdtempSync(require('node:os').tmpdir() + '/studio-route-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const library = new Library(dir),
      project = library.openChat().id
    const tools = new Toolkit(dir),
      calls = [],
      reviews = [],
      requests = []
    tools.browsers.run = async (_, op) => {
      calls.push(op.action)
      return 'fixture'
    }
    const pair = { key: 'openkey_p1.' + 'a'.repeat(80), model: 'a', specs: { options: ['tools'] } }
    const vault = { read: () => pair, forRequest: async () => pair }
    t.mock.method(global, 'fetch', async (url, o) => {
      requests.push(JSON.parse(o.body))
      return completion(
        requests.length === 1 ? { studio: 'browser', action: 'open', url: 'https://example.com' } : 'done'
      )
    })
    const done = Promise.withResolvers()
    const a = new Agent(
      dir,
      library,
      vault,
      (msg) => {
        if (msg.method === 'approval') {
          reviews.push(msg.id)
          a.respond(msg.id, allow)
        }
        if (msg.method === 'turn/completed') done.resolve(msg.params.turn)
        if (msg.method === 'error') done.reject(Error(msg.params.error.message))
      },
      tools
    )
    t.after(() => a.engine.close())
    await a.send({ project, text: 'Browse example.com', mode: 'edit', model: 'a' })
    const turn = await done.promise
    assert.equal(turn.status, 'completed', JSON.stringify(turn.items.map((i) => i.text)))
    assert.equal(
      turn.items.find((item) => item.operation === 'browser')?.status,
      allow ? 'completed' : 'declined'
    )
    const names = requests[0].tools.map((t) => t.function.name)
    assert.ok(
      names.includes('studio_browser') &&
        !names.some((n) => ['studio_computer', 'shell', 'read', 'write'].includes(n))
    )
    assert.equal(reviews.length, 1)
    assert.deepEqual(calls, allow ? ['open'] : [])
    assert.equal(requests.length, 2)
  })
test('hosted desktop requests never inherit local controls', () => {
  const tags = [
    { kind: 'builtin', id: 'computer' },
    { kind: 'builtin', id: 'browser' },
  ]
  assert.deepEqual(controls(tags, 'Use the cloud computer from Codex', 'full'), [])
  assert.deepEqual(controls([], 'Use computer use on a remote desktop', 'edit'), [])
})
test('only explicit capability flags enable native tools', () => {
  const { declaredSpecs } = require('../main/shared/model-specs.cjs')
  assert.deepEqual(declaredSpecs({ capabilities: { tools: true, other: true } }).options, ['tools'])
  assert.equal(declaredSpecs({ capabilities: { tools: 'false' } }).options, undefined)
})
test('single completed event from a compatible chat model is readable', async () => {
  const { streamText } = require('../main/stream.cjs')
  const data = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ready' } }] })
  assert.equal(await streamText(new Response('data: ' + data + '\n\ndata: [DONE]\n\n')), 'ready')
})
test('current Mac selection supersedes old discovery failures and follow-ups keep both controls available', () => {
  const { builtinControls, controlStatus } = require('../main/turn-controls.cjs')
  for (const prompt of ['can you access computer use', 'Computer use: inspect Finder']) {
    const tags = controls([], prompt, 'edit')
    assert.equal(tags[0].id, 'computer')
    assert.match(controlStatus(tags, 'edit'), /Computer use is selected/)
    assert.match(controlStatus(tags, 'read'), /disabled/)
  }
  for (const prompt of ['okay now', 'disable computer use', 'computer use is unavailable']) {
    assert.deepEqual(controls([], prompt, 'edit'), [])
  }
  assert.match(controlStatus(builtinControls, 'edit', true), /are available/)
  assert.match(controlStatus([], 'edit'), /not selected/)
})
for (const selected of [true, false]) {
  test('computer discovery and follow-up with selection ' + selected, { timeout: 6000 }, async (t) => {
    const fs = require('node:fs')
    const dir = fs.realpathSync(fs.mkdtempSync(require('node:os').tmpdir() + '/studio-lookup-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const library = new Library(dir)
    const project = library.openChat().id
    const tools = new Toolkit(dir)
    const requests = [],
      reviews = [],
      actions = []
    tools.computer.run = async (op, signal, review) => {
      await review({ computer: op })
      actions.push(op.action)
      return { title: 'Fixture window' }
    }
    const pair = { key: 'openkey_p1.' + 'a'.repeat(80), model: 'a', specs: { options: ['tools'] } }
    const vault = { read: () => pair, forRequest: async () => pair }
    t.mock.method(global, 'fetch', async (url, options) => {
      requests.push(JSON.parse(options.body))
      if (requests.length === 1) {
        const lookup = { studio: 'tools', query: 'computer use inspect app' }
        return completion(lookup)
      }
      if (requests.length === 2)
        return completion({ studio: 'computer', action: 'inspect', app: 'site.openkey.test.fixture' })
      return completion('done')
    })
    const done = Promise.withResolvers()
    const agent = new Agent(
      dir,
      library,
      vault,
      (msg) => {
        if (msg.method === 'approval') {
          reviews.push(msg.id)
          agent.respond(msg.id, true)
        }
        if (msg.method === 'turn/completed') done.resolve(msg.params.turn)
        if (msg.method === 'error') done.reject(Error(msg.params.error.message))
      },
      tools
    )
    t.after(() => agent.engine.close())
    await agent.send({ project, text: selected ? 'Use my Mac' : 'okay now', mode: 'edit', model: 'a' })
    assert.equal((await done.promise).status, 'completed')
    const result = requests[1].messages.at(-1).content
    assert.match(result, /Control this Mac/)
    assert.deepEqual(actions, ['inspect'])
    assert.equal(reviews.length, 1)
  })
}
