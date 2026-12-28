const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Guests } = require('../main/guest.cjs')
test('Guest session shares one transcript as plain text, requires host review and revokes immediately', async (t) => {
  const events = []
  const rooms = new Guests((e) => events.push(e.params.rooms))
  t.after(() => rooms.close())
  const sample = {
    title: 'fixture',
    items: [
      { type: 'userMessage', content: [{ type: 'text', text: 'Hello' }], refs: ['private.md'] },
      { type: 'commandExecution', aggregatedOutput: 'private result' },
      { type: 'agentMessage', text: '<h1>Demo</h1> ok_live_p1.test123' },
    ],
  }
  const { link } = await rooms.start('chat', () => sample)
  const { origin, hash } = new URL(link)
  const page = await fetch(origin)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.doesNotMatch(await page.text(), /GUEST_NONCE|private result|ok_live_p1/)
  const invite = hash.slice(1)
  function post(path, key, body = {}, from = origin) {
    return fetch(origin + path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { Origin: from, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    })
  }
  assert.equal((await post('/join', invite, {}, 'https://example.org')).status, 403)
  assert.equal((await post('/chat', invite)).status, 403)
  const { session } = await (await post('/join', invite)).json()
  assert.ok(session)
  assert.equal((await post('/join', invite)).status, 403)
  assert.equal(rooms.get('chat').link, null)
  rooms.event({
    method: 'item/started',
    params: { threadId: 'chat', item: { type: 'agentMessage', id: 'sample', text: '' } },
  })
  rooms.event({
    method: 'item/agentMessage/delta',
    params: { threadId: 'chat', itemId: 'sample', delta: 'Streaming' },
  })
  const chat = await (await post('/chat', session)).json()
  assert.deepEqual(
    chat.messages.map((m) => m.text),
    ['Hello', '<h1>Demo</h1> [hidden]', 'Streaming']
  )
  assert.doesNotMatch(JSON.stringify(chat), /private/)
  assert.equal((await post('/suggest', session, { text: 'Please explain' })).status, 201)
  assert.equal(events.at(-1)[0].pending, 1)
  assert.equal((await post('/send', session, { text: 'No' })).status, 404)
  const proposal = rooms.get('chat').pending[0]
  assert.equal(rooms.dismiss('chat', proposal.id), 'Please explain')
  assert.throws(() => rooms.dismiss('chat', proposal.id))
  assert.equal((await post('/suggest', session, { text: 'a'.repeat(4010) })).status, 400)
  rooms.stop('chat')
  assert.equal(rooms.get('chat'), null)
  await assert.rejects(post('/chat', session))
})
