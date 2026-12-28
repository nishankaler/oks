const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { digest } = require('../main/checkpoints.cjs')
const { previewRename, applyRename } = require('../main/language-rename.cjs')

const saved = '\ufeff// hi\r\n🧭foo(foo)\nfoo'
const edit = (line = 1, character = 2, newText = 'longer') => ({
  range: { start: { line, character }, end: { line, character: character + 3 } },
  newText,
})
const yes = async () => true

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-rename-')))
  const file = (s) => path.join(root, s)
  const uri = (s) => pathToFileURL(file(s)).href
  const write = (s, text) => fs.writeFileSync(file(s), text)
  const read = (s) => fs.readFileSync(file(s), 'utf8')
  const main = uri('first file.ts'),
    other = uri('second.ts')
  write('first file.ts', saved)
  write('second.ts', 'foo')
  const workspace = { changes: { [main]: [edit(2, 0), edit(1, 6), edit()], [other]: [edit(0, 0)] } }
  const params = { textDocument: { uri: main }, position: { line: 1, character: 3 } }
  const session = {
    root,
    project: root,
    file: 'first file.ts',
    digest: digest(saved),
    stopped: false,
    stop() {
      this.stopped = true
    },
    check() {
      if (this.stopped) throw Error('Session closed.')
    },
    rpc: {
      async request(method, input) {
        assert.equal(method, 'textDocument/rename')
        assert.deepEqual(input, { ...params, newName: 'longer' })
        return session.response
      },
    },
  }
  const preview = (response = workspace, newName = 'longer') => {
    session.response = response
    return previewRename(session, params, newName)
  }
  const apply = ({ token }, ask = yes) => applyRename(session, { id: 'modal', token }, ask)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { session, preview, apply, read, write, file, uri, main, other, workspace }
}

test('Preview all UTF-16 edits in source order, preserve BOM, line endings and file mode', async (t) => {
  const { preview, apply, session, file, read } = fixture(t)
  const mode = fs.statSync(file('first file.ts')).mode
  const plan = await preview()
  assert.equal(read('first file.ts'), saved)
  assert.equal(plan.count, 4)
  assert.equal(plan.rows.length, 2)
  assert.deepEqual(
    plan.rows[0].samples.map((s) => [s.line, s.column]),
    [
      [2, 3],
      [2, 7],
      [3, 1],
    ]
  )
  const result = await apply(plan, async (title, detail) => {
    assert.match(title, /foo to longer/)
    assert.ok(
      detail.includes(session.root) && detail.includes('first file.ts') && detail.includes('second.ts')
    )
    assert.equal(read('second.ts'), 'foo')
    return true
  })
  assert.equal(result.changed, true)
  assert.equal(result.files, 2)
  assert.equal(session.stopped, true)
  assert.equal(read('first file.ts'), '\ufeff// hi\r\n🧭longer(longer)\nlonger')
  assert.equal(read('second.ts'), 'longer')
  assert.equal(fs.statSync(file('first file.ts')).mode, mode)
  const { projectReplace } = require('../main/project-replace.cjs')
  const context = { root: session.root, project: { id: session.project, root: session.root }, ask: yes }
  const undo = await projectReplace(context, 'status')
  assert.equal(undo.count, 4)
  fs.writeFileSync(file('second.ts'), 'new work')
  await assert.rejects(projectReplace(context, 'undo', undo), /changed/)
  assert.equal(read('second.ts'), 'new work')
  assert.match(read('first file.ts'), /longer/)
  fs.writeFileSync(file('second.ts'), 'longer')
  assert.equal((await projectReplace(context, 'undo', undo)).changed, true)
  assert.equal(read('first file.ts'), saved)
  assert.equal(read('second.ts'), 'foo')
  assert.equal(await projectReplace(context, 'status'), null)
})

test('Document changes require known versions and one complete, unannotated edit set', async (t) => {
  const { preview, apply, main, other, read } = fixture(t)
  const doc = (uri, version, change = edit()) => ({ textDocument: { uri, version }, edits: [change] })
  const first = doc(main, 1)
  const second = doc(other, null, edit(0, 0))
  for (const documentChanges of [
    [doc(main, 2)],
    [doc(main, undefined)],
    [first, doc(other, 1, edit(0, 0))],
    [first, first],
    [first, { kind: 'delete', uri: other }],
    [first, { kind: 'create', uri: other }],
    [first, { kind: 'rename', oldUri: main, newUri: other }],
    [
      first,
      doc(other, null, {
        ...edit(0, 0),
        annotationId: 'approval',
      }),
    ],
  ])
    await assert.rejects(preview({ documentChanges }), /expired|Unsupported/)
  await assert.rejects(preview({ changes: {}, documentChanges: [first] }), /Unsupported/)
  await assert.rejects(preview({ documentChanges: [first], changeAnnotations: {} }), /Unsupported/)
  const plan = await preview({ documentChanges: [first, second] })
  assert.equal((await apply(plan, async () => false)).changed, false)
  assert.equal(read('first file.ts'), saved)
  await assert.rejects(apply(plan), /expired/)
})

test('Reject unrelated, partial, overlapping, invalid and oversized plans without applying a subset', async (t) => {
  const { preview, main, other, read, write, uri, file } = fixture(t)
  for (const name of ['foo', '', 'two names', 'x;y', 'ab\nc', 'a'.repeat(129)])
    await assert.rejects(preview(undefined, name), /name|identifier/)
  write('key.ts', 'foo\nconst password = "sensitive"')
  write('other.ts', 'foobar')
  await assert.rejects(
    preview({ changes: { [main]: [edit()], [uri('other.ts')]: [edit(0, 0)] } }),
    /Unsupported/
  )
  write('private.ts', 'foo\n// openkey_p1.private')
  write('.env', 'foo')
  write('large.ts', 'foo' + ' '.repeat(512 * 1024))
  fs.symlinkSync('second.ts', file('alias.ts'))
  fs.linkSync(file('other.ts'), file('hard.ts'))
  for (const target of [
    uri('large.ts'),
    uri('key.ts'),
    uri('private.ts'),
    uri('alias.ts'),
    uri('hard.ts'),
    uri('.env'),
    uri('missing.ts'),
    uri('../outside.ts'),
    'https://example.org',
    other + '?x=1',
  ])
    await assert.rejects(preview({ changes: { [main]: [edit()], [target]: [edit(0, 0)] } }))
  for (const edits of [
    [],
    [edit(), edit()],
    [edit(-1)],
    [edit(99)],
    [edit(1, -1)],
    [edit(1, 1)],
    [edit(1, 6)],
    [edit(1, 2, 'different')],
    [edit(1, 2, 'a\nb')],
    [edit(1, 2.5)],
    Array(251).fill(edit()),
    [{ newText: 'longer', range: { start: edit().range.start, end: edit(2, 0).range.end } }],
  ])
    await assert.rejects(preview({ changes: { [main]: edits } }), /Unsupported|overlapping|exceeds/)
  await assert.rejects(preview({ changes: { [other]: [edit(0, 0)] } }), /Unsupported/)
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [uri(i + '.ts'), [edit()]]))
  await assert.rejects(preview({ changes: many }), /exceeds/)
  assert.equal(read('first file.ts'), saved)
})

test('Bind review to the latest token, full contents and live owner before and after approval', async (t) => {
  const { preview, apply, read, write, session } = fixture(t)
  const old = await preview()
  await preview()
  await assert.rejects(apply(old), /expired/)
  const plan = await preview()
  await assert.rejects(applyRename(session, { token: plan.token, paths: ['second.ts'] }, yes), /expired/)
  const stale = await preview()
  write('second.ts', 'foo updated')
  await assert.rejects(
    apply(stale, async () => assert.fail('Unexpected approval')),
    /changed/
  )
  await assert.rejects(
    apply(await preview(), async () => {
      write('second.ts', 'foo concurrent edit')
      return true
    }),
    /changed/
  )
  await assert.rejects(
    apply(await preview(), async () => {
      session.stop()
      return true
    }),
    /closed/
  )
  assert.equal(read('first file.ts'), saved)
  assert.equal(read('second.ts'), 'foo concurrent edit')
})

test('Failure writing a later file reverts prior writes and leaves no temporary files', async (t) => {
  const { preview, apply, file, read } = fixture(t)
  const plan = await preview()
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file('second.ts')) throw Error('Simulated interruption')
    return rename(from, to)
  })
  await assert.rejects(apply(plan), /reverted/)
  assert.equal(read('first file.ts'), saved)
  assert.equal(read('second.ts'), 'foo')
  assert.deepEqual(fs.readdirSync(file('')).sort(), ['first file.ts', 'second.ts'])
})

test('Rollback never overwrites concurrent edits and reports any unresolved files', async (t) => {
  const { preview, apply, file, read, write } = fixture(t)
  const plan = await preview()
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file('second.ts')) {
      write('first file.ts', 'new work')
      throw Error('Simulated interruption')
    }
    return rename(from, to)
  })
  const result = await apply(plan)
  assert.equal(result.changed, true)
  assert.match(result.error, /first file\.ts/)
  assert.equal(read('first file.ts'), 'new work')
  assert.equal(read('second.ts'), 'foo')
})
