const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { git } = require('../main/library.cjs')
const { reviewNotes } = require('../main/review-notes.cjs')

async function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-review-')))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const root = path.join(dir, 'project')
  fs.mkdirSync(root)
  const context = { dir, root, project: { id: 'sample' } }
  const call = (action, value) => reviewNotes(context, action, value)
  const write = (file, value) => fs.writeFileSync(path.join(root, file), value)
  const commit = async () => {
    await git(root, ['add', 'demo file'])
    await git(root, [
      '-c',
      'user.name=Local Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'Fixture',
    ])
    return (await git(root, ['rev-parse', 'HEAD'])).trim()
  }
  await git(root, ['init', '-b', 'main'])
  write('demo file', 'one\ntwo\nthree\n')
  const base = await commit()
  write('demo file', 'one\ntwo changed\nthree\n')
  return { context, call, write, commit, base, root, dir }
}

test('Review threads and marks stay private, anchored and separate from Git', async (t) => {
  const { context, call, root, dir } = await fixture(t)
  const before = await git(root, ['status', '--porcelain'])
  const file = { path: 'demo file' }
  const { version, rows } = await call('patch', file)
  assert.ok(rows.some((r) => r.left === 2 && !r.right && r.text === '-two'))
  assert.ok(rows.some((r) => !r.left && r.right === 2 && r.text === '+two changed'))
  const anchor = { ...file, version, line: 2, side: 'new', text: 'Check this condition' }
  await call('add', anchor)
  await call('mark', { ...file, version, reviewed: true })
  const { files, threads } = await call('list')
  assert.ok(files[0].reviewed)
  assert.equal(threads.length, 1)
  const { id, revision } = threads[0]
  const target = { ...file, id, revision, version }
  const storage = path.join(
    dir,
    fs.readdirSync(dir).find((p) => p.startsWith('review-notes-'))
  )
  assert.equal(fs.statSync(storage).mode & 0o777, 0o600)
  assert.doesNotMatch(fs.readFileSync(storage, 'utf8'), /two changed/)
  const other = { ...context, project: { id: 'other' } }
  assert.deepEqual((await reviewNotes(other, 'list')).threads, [])
  assert.deepEqual((await call('list', { source: 'working' })).threads, [])
  await call('reply', { ...target, text: 'Needs a test' })
  await assert.rejects(call('remove', target), /thread changed/)
  const summary = await call('draft', { ids: [id] })
  assert.match(summary, /demo file:2/)
  assert.match(summary, /Check this condition[\s\S]+Needs a test/)
  assert.doesNotMatch(summary, /two changed/)
  await call('resolve', { ...target, revision: 2, resolved: true })
  await assert.rejects(call('draft', { ids: [id] }), /open threads/)
  await call('resolve', { ...target, revision: 3, resolved: false })
  await call('remove', { ...target, revision: 4 })
  assert.deepEqual((await call('list')).threads, [])
  assert.equal(await git(root, ['status', '--porcelain']), before)
})

test('A different patch invalidates review state and blocks stale feedback', async (t) => {
  const { call, write, root } = await fixture(t)
  const file = { path: 'demo file' }
  const { version } = await call('patch', file)
  const anchor = { ...file, version, line: 2, side: 'old', text: 'Why remove this?' }
  await call('add', anchor)
  await call('mark', { ...file, version, reviewed: true })
  const { id } = (await call('list')).threads[0]
  assert.match(await call('draft', { ids: [id] }), /demo file:2 \(removed\)/)
  write(file.path, 'a different change\n')
  const stale = await call('list')
  assert.equal(stale.files[0].reviewed, false)
  assert.equal(stale.threads[0].stale, true)
  await assert.rejects(call('add', anchor), /patch changed/)
  await assert.rejects(call('draft', { ids: [id] }), /patch changed/)
  write(file.path, 'one\ntwo\nthree\n')
  const missing = await call('list')
  assert.equal(missing.files[0].missing, true)
  assert.equal(missing.threads[0].stale, true)
  assert.equal(await git(root, ['status', '--porcelain']), '')
})

test('Only listed safe paths and real line anchors can receive notes', async (t) => {
  const { call, write, root } = await fixture(t)
  write('.env', 'hidden')
  write('new.txt', '@@ -999 +999 @@\n+looks like a hunk\n')
  fs.symlinkSync(path.join(root, 'demo file'), path.join(root, 'link'))
  assert.ok(!(await call('list')).files.some((f) => f.path === '.env'))
  for (const file of ['.env', '../demo file', 'link', 'not a change'])
    await assert.rejects(call('patch', { path: file }))
  await assert.rejects(call('list', { source: 'commit:--all' }))
  await assert.rejects(call('list', { repo: '../project' }))
  const file = { path: 'new.txt' }
  const { version, rows } = await call('patch', file)
  assert.deepEqual(
    rows.map((r) => r.right),
    [1, 2]
  )
  const note = { ...file, version, side: 'new', line: 1, text: 'check' }
  for (const extra of [{ line: 999 }, { side: 'old' }, { text: '' }, { text: 'openkey_p1.fixture' }])
    await assert.rejects(call('add', { ...note, ...extra }))
  await Promise.all([call('add', note), call('add', { ...note, text: 'second' })])
  assert.equal((await call('list')).threads.length, 2)
})

test('Committed comparisons, index and worktree have independent review identities', async (t) => {
  const { call, write, root, base, commit } = await fixture(t)
  const head = await commit()
  write('demo file', 'staged\n')
  await git(root, ['add', 'demo file'])
  write('demo file', 'working\n')
  for (const source of ['base:' + base, 'commit:' + head, 'staged', 'working']) {
    const scope = { path: 'demo file', source }
    const { version, rows } = await call('patch', scope)
    const add = rows.find((row) => row.right && !row.left)
    assert.ok(add)
    await call('add', { ...scope, version, side: 'new', line: add.right, text: source })
    assert.deepEqual(
      (await call('list', scope)).threads.map((t) => t.comments),
      [[source]]
    )
  }
  assert.deepEqual((await call('list')).threads, [])
})
