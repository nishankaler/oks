const { test } = require('node:test')
const assert = require('node:assert/strict')
const { accountDrafts, appearance, draftKey } = require('../src/account-records.mjs')

test('each account retains independent drafts for threads and new project items in memory', () => {
  const first = accountDrafts()
  const second = accountDrafts()
  const thread = draftKey('id', 'chat', 'project')
  first.edit(thread, { text: 'Private' })
  assert.equal(first.read(draftKey('id', 'chat', '')).text, 'Private')
  assert.equal(first.read('other').text, '')
  assert.equal(second.read(thread).text, '')
  const agent = draftKey('', 'agent', 'project')
  first.edit(agent, { title: 'Explorer' })
  first.edit(agent, { text: 'Write notes' })
  assert.equal(first.read(agent).title, 'Explorer')
  assert.equal(first.read(draftKey('', 'chat', 'project')).text, '')
  assert.equal(first.read(draftKey('', 'agent', '')).text, '')
})

test('an outstanding reply stays pending across reopening, failure keeps text, success clears it', async () => {
  const drafts = accountDrafts()
  drafts.edit('one', { text: 'Unsent' })
  const result = Promise.withResolvers()
  const sending = drafts.send('one', () => result.promise)
  assert.equal(drafts.read('one').pending, true)
  await assert.rejects(
    drafts.send('one', () => assert.fail('repeat send')),
    /pending/
  )
  result.reject(Error('offline'))
  await assert.rejects(sending, /offline/)
  assert.equal(drafts.read('one').pending, false)
  assert.equal(drafts.read('one').text, 'Unsent')
  assert.equal(await drafts.send('one', () => 'reply'), 'reply')
  assert.equal(drafts.read('one').text, '')
})

test('an agent inherits the account appearance unless a valid override exists', () => {
  const styles = [
    { target: 'default', value: 'jellyfish/violet' },
    { target: 'one', value: 'heart/teal' },
    { target: 'two', value: '' },
  ]
  assert.equal(appearance(styles, 'one'), 'heart/teal')
  assert.equal(appearance(styles, 'two'), 'jellyfish/violet')
  assert.equal(appearance(styles, 'three'), 'jellyfish/violet')
  assert.equal(appearance([{ target: 'default', value: 'x/blue' }]), 'ring/graphite')
  assert.equal(appearance(), 'ring/graphite')
})
