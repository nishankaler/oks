const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { explorer } = require('../main/explorer.cjs')
const { git } = require('../main/library.cjs')
const { review } = require('../main/revisions.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-explorer-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return {
    root,
    file: (rel) => path.join(root, rel),
    run: (action, value, ask = async () => true) => explorer({ root, ask }, action, value),
  }
}

test('Explorer creates one item at a time and preserves bytes when duplicating or renaming', async (t) => {
  const { file, run } = fixture(t)
  assert.equal(await run('create', { path: 'cancel' }, () => false), null)
  assert.ok(!fs.existsSync(file('cancel')))
  assert.deepEqual(await run('mkdir', { path: 'src' }), { path: 'src' })
  await run('create', { path: 'src/a.bin' })
  const bytes = Buffer.from([0, 1, 255, 17])
  fs.writeFileSync(file('src/a.bin'), bytes)
  await run('duplicate', { from: 'src/a.bin', path: 'copy.bin' })
  await run('rename', { from: 'copy.bin', path: 'src/b.bin' })
  assert.ok(!fs.existsSync(file('copy.bin')))
  assert.deepEqual(fs.readFileSync(file('src/a.bin')), bytes)
  assert.deepEqual(fs.readFileSync(file('src/b.bin')), bytes)
  assert.notEqual(fs.statSync(file('src/a.bin')).ino, fs.statSync(file('src/b.bin')).ino)
  for (const action of ['create', 'mkdir', 'rename', 'duplicate']) {
    await assert.rejects(run(action, { from: 'src/a.bin', path: 'src/b.bin' }), /already exists/)
  }
  await assert.rejects(run('rename', { from: 'src', path: 'folder' }), /without links/)
})

test('Explorer rejects private names, links and paths outside the project before asking', async (t) => {
  const { file, run } = fixture(t)
  fs.mkdirSync(file('real'))
  fs.writeFileSync(file('original'), 'keep')
  fs.linkSync(file('original'), file('linked'))
  fs.symlinkSync(file('real'), file('link'))
  fs.symlinkSync(file('original'), file('alias'))
  let asked = false
  const ask = () => (asked = true)
  for (const name of [
    '',
    '/bad',
    'a//bad',
    '../bad',
    './bad',
    'bad\\path',
    '.git/hooks/a',
    'secret.pem',
    '.env.local',
    '.ssh/id_rsa',
    'credentials.json',
    'link/nested',
    'alias',
    'bad\nname',
  ])
    await assert.rejects(run('create', { path: name }, ask))
  for (const from of ['alias', 'linked', 'original']) {
    await assert.rejects(run('duplicate', { from, path: 'copy' }, ask))
    await assert.rejects(run('history', { path: from }, ask))
  }
  await assert.rejects(run('__proto__', { path: 'alias' }, ask))
  assert.equal(asked, false)
})

test('Explorer rechecks both sides after approval', async (t) => {
  const { file, run } = fixture(t)
  fs.writeFileSync(file('before'), 'original')
  const request = { from: 'before', path: 'after' }
  await assert.rejects(
    run('rename', request, () => {
      fs.writeFileSync(file('after'), 'other author')
      return true
    }),
    /destination changed/
  )
  assert.equal(fs.readFileSync(file('after'), 'utf8'), 'other author')
  assert.equal(fs.readFileSync(file('before'), 'utf8'), 'original')
  await assert.rejects(
    run('duplicate', { ...request, path: 'new' }, () => {
      fs.renameSync(file('before'), file('moved'))
      fs.writeFileSync(file('before'), 'replaced')
      return true
    }),
    /original file changed/
  )
  assert.ok(!fs.existsSync(file('new')))
  fs.mkdirSync(file('here'))
  await assert.rejects(
    run('create', { path: 'here/x' }, () => {
      fs.renameSync(file('here'), file('elsewhere'))
      fs.mkdirSync(file('here'))
      return true
    }),
    /destination changed/
  )
  assert.ok(!fs.existsSync(file('here/x')))
})

test('File history and paged blame use literal paths and include local work', async (t) => {
  const { root, file, run } = fixture(t)
  const name = 'example [1].txt'
  const source = Array.from({ length: 161 }, (_, i) => 'row ' + (i + 1)).join('\n') + '\n'
  fs.writeFileSync(file(name), source)
  await git(root, ['init', '-q', '-b', 'main'])
  await git(root, ['add', '.'])
  await git(root, [
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'user.name=Casey',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Add sample',
  ])
  const entries = await run('history', { path: name })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].title, 'Add sample')
  assert.equal(entries[0].author, 'Casey')
  assert.match(await review(root, 'commit:' + entries[0].id, name), /\+row 161/)
  fs.appendFileSync(file(name), 'local')
  const first = await run('blame', { path: name })
  assert.equal(first.total, 162)
  assert.equal(first.rows.length, 160)
  assert.equal(first.rows[0].id, entries[0].id)
  assert.equal(first.rows[0].author, 'Casey')
  const last = await run('blame', { path: name, start: 161 })
  assert.deepEqual(
    last.rows.map((r) => r.text),
    ['row 161', 'local']
  )
  assert.equal(last.rows[1].line, 162)
  assert.match(last.rows[1].id, /^0+$/)
  await assert.rejects(run('blame', { path: name, start: 163 }), /Choose a line/)
  fs.writeFileSync(file('empty'), '')
  assert.deepEqual(await run('blame', { path: 'empty' }), { total: 0, rows: [] })
})
