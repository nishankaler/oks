const test = require('node:test')
const assert = require('node:assert/strict')
const { action } = require('../main/actions.cjs')

test('Full Access creates automations without a Studio approval while Default asks', async () => {
  const calls = []
  const agent = {
    library: { project: () => ({ root: '/project' }) },
    schedules: {
      list: () => [],
      create: async (...args) => (calls.push(args), { id: 'schedule' }),
    },
  }
  const chat = { project: 'project-id', model: 'model' }
  const op = {
    studio: 'automation',
    action: 'create',
    name: 'Daily check',
    prompt: 'Check the project.',
    start: new Date(Date.now() + 3600000).toISOString(),
    frequency: 'once',
  }
  let approvals = 0
  const approve = async () => {
    approvals++
  }
  await action(agent, chat, op, [], approve, new AbortController().signal, false)
  assert.equal(approvals, 1)
  await action(agent, chat, op, [], approve, new AbortController().signal, true)
  assert.equal(approvals, 1)
  assert.equal(calls.length, 2)
})
