const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { languageTools, languageToolsBusy, closeLanguageTools } = require('../main/language-tools.cjs')
const { connect } = require('../main/language-rpc.cjs')

const mockServer = require('./fixtures/language-server.cjs')

function fixture(t, mode = 'ok') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-language-')))
  const project = { id: path.basename(root), root }
  const owner = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
  })
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
  write('server.cjs', '(' + mockServer.toString() + ')()')
  write('sample file.ts', '// hi\r\n🧭foo')
  write('other.ts', '// hi\n  foo')
  write('.env', 'hidden')
  fs.symlinkSync('other.ts', path.join(root, 'link.ts'))
  const ctx = { project, root, owner, ask: async () => true, choose: async () => process.execPath }
  const invoke = (action, extra = {}, overrides = {}) =>
    languageTools({ ...ctx, ...overrides }, action, {
      id: 'modal',
      path: 'sample file.ts',
      args: ['server.cjs', mode],
      line: 2,
      column: 3,
      ...extra,
    })
  t.after(() => {
    closeLanguageTools(project.id)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { project, root, owner, write, invoke }
}

test('Language launch requires a reviewed executable, the saved file and the same owner', async (t) => {
  const { invoke, root, write, owner } = fixture(t)
  for (const file of ['../invalid', '.env', 'link.ts', '/etc/hosts'])
    await assert.rejects(invoke('start', { path: file }), /project text file/)
  await assert.rejects(invoke('start', { args: ['--stdio\nmore'] }), /arguments/)
  await assert.rejects(invoke('start', { args: ['openkey_p1.test'] }), /arguments/)
  assert.equal(await invoke('start', { bin: '/tmp/ignored' }, { choose: async () => null }), null)
  assert.equal(
    await invoke(
      'start',
      {},
      {
        ask: async (_, detail) => {
          assert.ok(
            detail.includes(root) && detail.includes('sample file.ts') && detail.includes('Mac permissions')
          )
          assert.ok(
            detail.includes(JSON.stringify([fs.realpathSync(process.execPath), 'server.cjs', 'ok']))
          )
          return false
        },
      }
    ),
    null
  )
  await assert.rejects(
    invoke(
      'start',
      {},
      {
        ask: async () => {
          write('sample file.ts', 'different')
          return true
        },
      }
    ),
    /changed during review/
  )
  await assert.rejects(
    invoke(
      'start',
      {},
      {
        ask: async () => {
          owner.emit('closed')
          return true
        },
      }
    ),
    /cancelled/
  )
  assert.equal(languageToolsBusy(), false)
})

test('Language server handshake, read-only methods, plain text and scoped results', async (t) => {
  const { invoke, project, write } = fixture(t)
  const old = process.env.LANGUAGE_TEST_SECRET
  process.env.LANGUAGE_TEST_SECRET = 'do-not-inherit'
  t.after(() => {
    if (old === undefined) delete process.env.LANGUAGE_TEST_SECRET
    else process.env.LANGUAGE_TEST_SECRET = old
  })
  assert.equal((await invoke('start')).pull, true)
  assert.ok(languageToolsBusy(project.id))
  await assert.rejects(invoke('start'), /Stop the current/)
  await assert.rejects(invoke('hover', { column: 9 }), /line and column/)
  await assert.rejects(invoke('workspace/executeCommand'), /Unknown/)
  await invoke('stop', {}, { owner: {} })
  await invoke('stop', { id: 'stale' })
  closeLanguageTools('different')
  assert.deepEqual((await invoke('definition')).rows, [{ path: 'other.ts', line: 2, column: 3 }])
  assert.deepEqual((await invoke('references')).rows, [{ path: 'sample file.ts', line: 2, column: 3 }])
  assert.equal((await invoke('hover')).text, '🧭 <b>text</b> [hidden]')
  assert.equal((await invoke('completion')).text, 'foo')
  assert.deepEqual((await invoke('status')).diagnostics, [
    { path: 'sample file.ts', line: 2, column: 3, level: 'warning', message: 'Check [hidden]' },
  ])
  assert.deepEqual((await invoke('diagnostic')).diagnostics, [])
  write('sample file.ts', 'changed')
  await assert.rejects(invoke('hover'), /Saved file changed/)
  await invoke('stop')
  assert.equal(languageToolsBusy(), false)
})

test('Malformed frames, oversized responses, disconnects and incompatible encoding fail closed', async (t) => {
  const { invoke, owner, root } = fixture(t)
  for (const mode of ['oversize', 'invalid', 'exit', 'encoding']) {
    await assert.rejects(
      invoke('start', { args: ['server.cjs', mode] }),
      /frame size|message|disconnected|UTF-16/
    )
    assert.equal(languageToolsBusy(), false)
    assert.equal(owner.listenerCount('closed'), 0)
  }
  const rpc = connect(
    process.execPath,
    ['server.cjs', 'silent'],
    root,
    () => {},
    () => {}
  )
  t.after(() => rpc.close())
  await assert.rejects(rpc.request('initialize', {}, 50), /timed out/)
  await invoke('start', { args: ['server.cjs', 'error'] })
  await assert.rejects(invoke('hover'), { message: 'The language server could not complete the request.' })
  owner.webContents.emit('render-process-gone')
  assert.equal(languageToolsBusy(), false)
  await invoke('start')
  owner.emit('closed')
  assert.equal(languageToolsBusy(), false)
})

test('Opt-in language IDs require an exact imported match and review of the user-picked command', async (t) => {
  const { invoke } = fixture(t, 'language-id')
  const imported = [
    {
      name: 'custom',
      command: 'suggested-server',
      extensionToLanguage: { '.ts': 'typescriptreact' },
    },
  ]
  const languageId = 'typescriptreact'
  const noPicker = async () => assert.fail('Unexpected executable picker')
  for (const id of [null, '', 'bad\nid', 'openkey_p1.private', '--stdio', 'a'.repeat(65), 'python'])
    await assert.rejects(
      invoke('start', { languageId: id }, { languageServers: () => imported, choose: noPicker }),
      /language ID|suggestion changed/
    )
  let rows = imported
  await assert.rejects(
    invoke(
      'start',
      { languageId },
      {
        languageServers: () => rows,
        ask: async () => {
          rows = []
          return true
        },
      }
    ),
    /suggestion changed/
  )
  assert.equal(languageToolsBusy(), false)
  await invoke(
    'start',
    { languageId },
    {
      languageServers: () => imported,
      ask: async (_, detail) => {
        assert.ok(detail.includes('Language ID  ' + languageId))
        assert.ok(
          detail.includes(fs.realpathSync(process.execPath)) && !detail.includes('suggested-server')
        )
        return true
      },
    }
  )
  assert.equal((await invoke('completion')).text, 'foo')
  await invoke('stop')
  assert.equal(languageToolsBusy(), false)
})
