const { test } = require('node:test')
const assert = require('node:assert/strict')
const { commandDecision, commandPrefixes } = require('../main/command-rules.cjs')
const { rules } = require('../main/engine/index.cjs')

test('command prefixes match complete command names and deny takes precedence', () => {
  assert.deepEqual(commandPrefixes(' git status \n\nnpm test\n' + 'x'.repeat(1001)), [
    'git status',
    'npm test',
  ])
  assert.equal(commandDecision('git status --short', 'git status', ''), 'allow')
  assert.equal(commandDecision('git status --short', 'git', 'git status'), 'deny')
  assert.equal(commandDecision('git statusx', 'git status', ''), 'ask')
  assert.equal(commandDecision('npm test', '', ''), 'ask')
})

test('allow prefixes never approve compound commands and deny checks every command segment', () => {
  for (const separator of [';', '&', '|', '`', '$(', '>', '<', '\n']) {
    const command = 'git status ' + separator + ' rm -rf x'
    assert.equal(commandDecision(command, 'git status', ''), 'ask', separator)
    assert.equal(commandDecision(command, 'git status', 'rm'), 'deny', separator)
  }
  assert.equal(commandDecision('ls; rm -rf x', 'ls', 'rm -rf'), 'deny')
})

test('command prefixes only change shell permissions in Default mode', () => {
  const permissions = rules({
    noFolder: false,
    mode: 'edit',
    child: false,
    textOnly: false,
    fullAccess: false,
    commandAllow: 'git status',
    commandDeny: 'rm -rf',
  })
  assert.ok(
    permissions.some(
      (row) => row.action === 'shell' && row.effect === 'allow' && row.resource === 'git status'
    )
  )
  assert.ok(
    permissions.some((row) => row.action === 'shell' && row.effect === 'deny' && row.resource === 'rm -rf')
  )
  for (const options of [
    { mode: 'read', fullAccess: false },
    { mode: 'edit', fullAccess: true },
  ]) {
    const restricted = rules({
      noFolder: false,
      child: false,
      textOnly: false,
      commandAllow: 'git status',
      commandDeny: 'rm -rf',
      ...options,
    })
    assert.equal(
      restricted.some((row) => ['allow', 'deny'].includes(row.effect) && row.action === 'shell'),
      false
    )
  }
})
