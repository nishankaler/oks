const assert = require('node:assert/strict')
const test = require('node:test')
const {
  blocksComputerInput,
  blocksOutboundTool,
  error,
  instruction,
  isDraftOnly,
} = require('../main/shared/draft-only.cjs')

test('draft-only instruction detection covers explicit negative send requests', () => {
  for (const text of [
    "Don't send",
    'Do not send',
    'Draft only',
    'Just draft',
    'Without sending',
    "Don't post",
    "Don't email it",
    'Draft a reply to Maya, don’t send it.',
  ])
    assert.equal(isDraftOnly(text), true, text)

  for (const text of ['Send me a draft', 'Please draft a reply to Maya.', 'Write an email draft.'])
    assert.equal(isDraftOnly(text), false, text)
})

test('outbound tool names are blocked unless their description is read-only', () => {
  const outboundNames = [
    'send_message',
    'post_update',
    'reply',
    'publish',
    'submit',
    'email',
    'tweet',
    'dm',
  ]
  for (const name of outboundNames)
    assert.equal(blocksOutboundTool(name, 'Sends content to an external recipient'), true, name)
  assert.equal(blocksOutboundTool('send_message', 'Read-only search of sent messages'), false)
  assert.equal(blocksOutboundTool('history', 'Lists message history'), false)
  assert.equal(error, 'Draft only: sending is disabled for this turn.')
  assert.match(instruction, /^Draft only: return the draft text only\./)
})

test('computer typing and keypress actions are blocked in messaging apps', () => {
  for (const app of ['com.apple.MobileSMS', 'com.apple.mail', 'com.tinyspeck.slackmacgap']) {
    for (const action of ['type', 'key', 'setText', 'insertText'])
      assert.equal(blocksComputerInput({ action, app }), true, app + ' ' + action)
  }
  assert.equal(blocksComputerInput({ action: 'type', app: 'Messages' }), true)
  assert.equal(blocksComputerInput({ action: 'key', app: 'Mail' }), true)
  assert.equal(blocksComputerInput({ action: 'type', app: 'Notes' }), false)
  assert.equal(blocksComputerInput({ action: 'press', app: 'Slack' }), false)
})
