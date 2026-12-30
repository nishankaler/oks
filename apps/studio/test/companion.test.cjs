const test = require('node:test')
const assert = require('node:assert/strict')
const { Companion, hostURL } = require('../main/companion.cjs')
const { Background } = require('../main/background.cjs')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const p = { id: 'p', name: 'Demo', root: '/project' }
async function fixture(t) {
  const model = { id: 'gpt', model: 'gpt-demo', name: 'Fixture' }
  const queue = []
  const library = {
    data: {
      projects: [p],
      chats: [
        { project: 'p', title: 'Test', id: 'a' },
        { project: 'q', id: 'hidden', title: 'Private' },
        { project: 'p', id: 'deleted', archived: true },
      ],
    },
  }
  const agent = {
    active: new Set(),
    file: () => __filename,
    history: (id) => [
      {
        items: [
          { id: 'i', type: 'agentMessage', text: 'Hello ok_live_p1.fake' },
          { id: 'j', type: 'commandExecution', text: 'Private' },
        ],
      },
    ],
  }
  const host = new Companion({
    agent,
    models: () => [model],
    submit: async (options) => {
      queue.push(options)
      return { id: 'new' }
    },
    notify() {},
    library,
  })
  const { link, origin } = await host.start(p)
  t.after(() => host.stop())
  const post = async (url, key, data = {}, from = origin) =>
    fetch(origin + '/' + url, {
      method: 'POST',
      headers: { Origin: from, 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(data),
    })
  return { host, queue, library, agent, model, post, invite: link.split('#')[1], origin }
}
test('Pairing is single use, project scoped and requires local approval. The guest host cannot call desktop IPC.', async (t) => {
  const { host, post, invite, origin } = await fixture(t)
  const html = await fetch(origin)
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.ok(!(await html.text()).includes('COMPANION_NONCE'))
  assert.equal((await post('pair', invite, {}, 'https://other.invalid')).status, 403)
  const { session, code } = await (await post('pair', invite)).json()
  assert.equal((await post('pair', invite)).status, 403)
  assert.equal((await post('state', session)).status, 202)
  const [device] = host.status().clients
  assert.equal(code, device.code)
  host.approve(device.id)
  const state = await (await post('state', session, { id: 'a' })).json()
  assert.deepEqual(
    state.chats.map((r) => r.id),
    ['a']
  )
  assert.deepEqual(state.messages, [{ user: false, text: 'Hello [hidden]' }])
  assert.equal((await post('ask', session, { text: 'yes' })).status, 409)
  assert.equal((await post('run', session)).status, 404)
  host.revoke(device.id)
  assert.equal((await post('state', session)).status, 403)
})
test('Companion pins model and access, expires requests and never forwards flags or private data', async (t) => {
  const { host, post, queue, library, agent, invite, model } = await fixture(t)
  const { session } = await (await post('pair', invite)).json()
  const [device] = host.status().clients
  host.approve(device.id, model)
  assert.equal((await post('ask', session, { text: 'ok_live_p1.private' })).status, 400)
  assert.equal(
    (
      await post('ask', session, {
        id: 'a',
        mode: 'edit',
        shell: true,
        text: 'hello',
        accessToken: 'no',
        model: 'other',
      })
    ).status,
    201
  )
  assert.deepEqual(queue, [{ project: 'p', text: 'hello', model: 'gpt', mode: 'read', profile: 'explore' }])
  agent.active.add('new')
  assert.equal((await post('ask', session, { text: 'busy' })).status, 409)
  agent.active.clear()
  model.base = 'https://other.invalid'
  assert.equal((await post('ask', session, { text: 'changed' })).status, 409)
  delete model.base
  for (let i = 0; i < 9; i++) assert.equal((await post('ask', session, { text: 'next' })).status, 201)
  assert.equal((await post('ask', session, { text: 'limit' })).status, 409)
  const row = host.client(device.id)
  assert.deepEqual(host.state(row, 'hidden').messages, [])
  host.event({ method: 'approval', id: 'req', params: { threadId: 'a' } })
  assert.equal(host.state(row, 'a').chats[0].attention, true)
  host.event({ method: 'approval/resolved', params: { threadId: 'a', requestId: 'req' } })
  assert.equal(host.state(row, 'a').chats[0].attention, false)
  row.expires = 0
  assert.equal((await post('state', session)).status, 403)
  host.expire()
  assert.equal(host.status().clients.length, 0)
  library.data.projects = []
  host.expire()
  assert.equal(host.status().running, false)
})
test('Background mode is off initially and never intercepts Quit. Proxy URLs require a dedicated HTTPS origin.', (t) => {
  for (const value of [
    'http://example.com',
    'file:///tmp',
    'https://x/a',
    'https://name@x',
    'https://x?q=1',
  ])
    assert.throws(() => hostURL(value))
  assert.equal(hostURL('https://example.org:8877/'), 'https://example.org:8877')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-background-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  // The Node test process has no Electron menu bar. Exercise the real preference and quit handling.
  t.mock.method(Background.prototype, 'showTray', () => {})
  const app = new EventEmitter(),
    host = new Background(app, dir)
  assert.equal(host.status().enabled, false)
  host.set('keep', true)
  assert.equal(new Background(new EventEmitter(), dir).status().enabled, true)
  const win = {
    hide() {
      this.hidden = true
    },
  }
  assert.equal(host.hide(win, false), false)
  assert.equal(host.hide(win, true), true)
  assert.equal(win.hidden, true)
  app.emit('before-quit')
  assert.equal(host.hide(win, true), false)
})
