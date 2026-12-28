const test = require('node:test')
const assert = require('node:assert/strict')
const { command } = require('../main/commands.cjs')

test('Attaching a folder rechecks queued messages and consultations before changing a conversation', async () => {
  const chat = { id: 'chat', project: 'group' }
  const queue = { rows: new Map() }
  const agent = { active: new Map(), consults: new Map(), history: assert.fail, saveHistory: assert.fail }
  const library = { project: () => ({ noFolder: true }), chat: () => chat, open: assert.fail }
  const change = (directory, ask) =>
    command({ library, queue, agent, directory, ask, reset: assert.fail }, 'cd', 'chat', 'group', null)
  agent.consults.set('chat', true)
  await assert.rejects(change(assert.fail, assert.fail), /reply/)
  agent.consults.clear()
  await assert.rejects(
    change(() => {
      agent.consults.set('chat', true)
      return 'chosen'
    }, assert.fail),
    /reply/
  )
  agent.consults.clear()
  await assert.rejects(
    change(
      () => 'chosen',
      () => {
        queue.rows.set('chat', { paused: true })
        return true
      }
    ),
    /queued messages/
  )
  assert.ok(queue.rows.get('chat').paused)
  assert.equal(chat.project, 'group')
})
