const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Toolkit } = require('../main/toolkit.cjs')

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-grants-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const asked = []
  const start = (answer) => {
    const kit = new Toolkit(dir)
    kit.computer.invoke = async (op) => {
      if (op.action === 'apps') return [{ app: 'com.apple.Notes', name: 'Notes' }]
      if (op.action === 'windows') return { pid: 1, windows: [] }
      return op.action === 'inspect' ? { pid: 1, controls: [{ path: '0', label: 'Window' }] } : {}
    }
    const run = (op, signal) =>
      kit.direct(
        'chat',
        { studio: 'computer', ...op },
        [{ kind: 'builtin', id: 'computer' }],
        'edit',
        signal,
        async (command, _local, _patch, _always, app) => {
          asked.push({ ...JSON.parse(command).computer, name: app?.name })
          return app ? answer : true
        }
      )
    return { kit, run }
  }
  return { dir, asked, start }
}
const notes = { action: 'inspect', app: 'com.apple.Notes' }

test('allowing an app once or for a reply does not carry into later work', async (t) => {
  const { asked, start } = setup(t)
  const once = start(true)
  await once.run(notes, t.signal)
  await once.run(notes, t.signal)
  assert.equal(asked.length, 2)
  asked.length = 0
  const reply = start('app')
  await reply.run(notes, t.signal)
  await reply.run({ action: 'press', app: notes.app, path: '0', label: 'Window' }, t.signal)
  assert.equal(asked.length, 1)
  await reply.run({ ...notes, app: 'com.apple.TextEdit' }, t.signal)
  await reply.run(notes, new AbortController().signal)
  assert.equal(asked.length, 3)
})

test('an always allowed app survives restart, ignores letter case and can be removed', async (t) => {
  const { asked, start } = setup(t)
  const first = start('always')
  await first.run({ action: 'apps' }, t.signal)
  await first.run(notes, t.signal)
  assert.equal(asked[1].name, 'Notes')
  const next = start(true)
  await next.run({ ...notes, app: 'com.apple.notes' }, new AbortController().signal)
  assert.equal(asked.length, 2)
  assert.deepEqual(next.kit.appGrants.list(), [{ app: 'com.apple.notes', name: 'Notes' }])
  assert.deepEqual(next.kit.appGrants.remove('com.apple.notes'), [])
  await next.run(notes, t.signal)
  assert.equal(asked.length, 3)
})

test('desktop-wide input and sensitive apps ask every time', async (t) => {
  const { asked, start } = setup(t)
  const { kit, run } = start('always')
  await run(notes, t.signal)
  asked.length = 0
  for (const op of [
    { action: 'click', app: notes.app, x: 1, y: 1 },
    { action: 'type', app: notes.app, text: 'Hi' },
    { action: 'key', app: notes.app, key: 'return' },
    ...[
      'com.apple.Terminal',
      'com.apple.systempreferences',
      'com.1password.1password',
      'com.microsoft.VSCode',
    ].map((app) => ({ action: 'inspect', app })),
  ]) {
    await run(op, t.signal)
    await run(op, t.signal)
  }
  assert.equal(asked.length, 14)
  assert.ok(asked.every((row) => row.name === undefined))
  assert.deepEqual(kit.appGrants.list(), [{ app: 'com.apple.notes', name: 'com.apple.Notes' }])
})
