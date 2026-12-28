const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { projectReplace, closeProjectReplace } = require('../main/project-replace.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-replace-')))
  const project = { id: path.basename(root), root }
  const file = (name) => path.join(root, name)
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true })
    fs.writeFileSync(file(name), text)
  }
  const read = (name) => fs.readFileSync(file(name), 'utf8')
  const call = (
    action,
    value,
    ask = async () => {
      throw Error('Unexpected confirmation.')
    }
  ) => projectReplace({ root, project, ask }, action, value)
  const preview = (config) => call('preview', { find: 'old', replace: 'new', ...config })
  const apply = (plan, ask, paths = plan.rows.map((r) => r.path)) =>
    call('apply', { id: plan.id, paths }, ask)
  t.after(() => {
    closeProjectReplace(project.id)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { project, file, write, read, call, preview, apply }
}
const yes = async () => true

test('Review literal edits by file and undo exact case, punctuation, mode, BOM and mixed line endings', async (t) => {
  const { file, write, read, call, preview, apply } = fixture(t)
  const source = '\ufeffA.B\r\néa.b a.b axb\na.b_ a.b\r\n'
  write('src/a.ts', source)
  write('src/b.ts', 'a.b')
  write('elsewhere.ts', 'a.b')
  const mode = fs.statSync(file('src/a.ts')).mode
  const spec = { find: 'a.b', replace: '$&\\done', wholeWord: true, filter: 'SRC/' }
  const sensitive = await preview({ ...spec, caseSensitive: true })
  assert.deepEqual(
    sensitive.rows[0].samples.map((s) => s.line),
    [2, 3]
  )
  const plan = await preview(spec)
  assert.deepEqual(
    plan.rows.map((r) => r.path),
    ['src/a.ts', 'src/b.ts']
  )
  assert.deepEqual(
    plan.rows[0].samples.map((s) => s.line),
    [1, 2, 3]
  )
  assert.equal(read('src/a.ts'), source)
  await assert.rejects(apply(sensitive), /expired/)
  const result = await apply(
    plan,
    async (title, detail) => {
      assert.match(title, /3 matches/)
      assert.match(detail, /src\/a.ts/)
      assert.doesNotMatch(detail, /src\/b.ts/)
      return true
    },
    ['src/a.ts']
  )
  assert.equal(read('src/a.ts'), '\ufeff$&\\done\r\néa.b $&\\done axb\na.b_ $&\\done\r\n')
  assert.equal(read('src/b.ts'), 'a.b')
  assert.equal(fs.statSync(file('src/a.ts')).mode, mode)
  assert.deepEqual(await call('status'), result.undo)
  assert.equal((await call('undo', result.undo, async () => false)).changed, false)
  assert.equal((await call('undo', result.undo, yes)).changed, true)
  assert.equal(read('src/a.ts'), source)
  assert.equal(await call('status'), null)
  await assert.rejects(call('undo', result.undo), /expired/)
})

test('Preview rejects unsafe inputs, skips protected, linked and unsupported files, and never slices a batch inside a file', async (t) => {
  const { file, write, preview, apply, read, call } = fixture(t)
  for (const name of ['.env', 'build/out.js', 'secrets/key', 'node_modules/vendor.txt', 'key.pem'])
    write(name, 'old')
  write('target.txt', 'old')
  fs.linkSync(file('target.txt'), file('hardlink'))
  write('binary', Buffer.from([111, 108, 100, 0]))
  write('invalid', Buffer.from([111, 108, 100, 255]))
  write('huge', 'old' + ' '.repeat(512 * 1024))
  write('many', 'old'.repeat(251))
  write('source', 'oldOLD-tail')
  fs.symlinkSync(file('source'), file('alias'))
  await assert.rejects(preview({ find: '' }), /single-line/)
  await assert.rejects(preview({ replace: '\r\n' }), /single-line/)
  await assert.rejects(preview({ find: '\ud800' }), /single-line/)
  const plan = await preview({ replace: '' })
  assert.deepEqual(
    plan.rows.map((r) => r.path),
    ['source']
  )
  assert.equal(plan.limited, true)
  for (const fake of [[], ['alias'], ['source', 'source'], ['../other'], ['.env']])
    await assert.rejects(apply(plan, undefined, fake), /Choose/)
  assert.equal((await apply(plan, async () => false)).changed, false)
  assert.equal(read('source'), 'oldOLD-tail')
  const result = await apply(plan, yes)
  assert.equal(read('source'), '-tail')
  assert.equal(read('many'), 'old'.repeat(251))
  assert.equal(result.count, 2)
  await call('undo', result.undo, yes)
  assert.equal(read('source'), 'oldOLD-tail')
})

test('Replacement and undo compare the complete selection both before and after approval', async (t) => {
  const { write, read, preview, apply, call } = fixture(t)
  write('a', 'old old')
  write('b', 'old')
  const plan = await preview()
  write('b', 'outside change')
  await assert.rejects(apply(plan), /changed/)
  assert.equal(read('a'), 'old old')
  write('b', 'old')
  await assert.rejects(
    apply(plan, async () => {
      await assert.rejects(preview(), /open replacement review/)
      write('b', 'newer change')
      return true
    }),
    /changed/
  )
  assert.equal(read('a'), 'old old')
  assert.equal(read('b'), 'newer change')
  write('b', 'old')
  const { undo } = await apply(plan, yes)
  assert.equal(read('b'), 'new')
  write('b', 'changed again')
  await assert.rejects(call('undo', undo), /changed/)
  write('b', 'new')
  await assert.rejects(
    call('undo', undo, async () => {
      write('b', 'user edits')
      return true
    }),
    /changed/
  )
  assert.equal(read('a'), 'new new')
  assert.equal(read('b'), 'user edits')
})

test('Replacing a file with a link during review blocks the whole operation', async (t) => {
  const { write, read, file, preview, apply } = fixture(t)
  write('src/a', 'old')
  write('src/b', 'old')
  write('outside-scope', 'old')
  const plan = await preview({ filter: 'src/' })
  await assert.rejects(
    apply(plan, async () => {
      fs.unlinkSync(file('src/b'))
      fs.symlinkSync(file('outside-scope'), file('src/b'))
      return true
    }),
    /changed/
  )
  assert.equal(read('src/a'), 'old')
  assert.equal(read('outside-scope'), 'old')
})

test('Mid-batch write failure rolls back earlier writes and cleans temporary files', async (t) => {
  const { write, read, file, preview, apply, call } = fixture(t)
  write('a', 'old')
  write('b', 'old')
  const plan = await preview()
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file('b')) throw Error('Simulated interruption')
    return rename(from, to)
  })
  await assert.rejects(apply(plan, yes), /Reverted/)
  assert.deepEqual(fs.readdirSync(file('')).sort(), ['a', 'b'])
  assert.equal(read('a'), 'old')
  assert.equal(read('b'), 'old')
  assert.equal(await call('status'), null)
})

test('Reviews belong to one project and removing that project during approval cancels the write', async (t) => {
  const a = fixture(t)
  const b = fixture(t)
  a.write('doc.txt', 'old')
  b.write('doc.txt', 'old')
  const first = await a.preview()
  await b.preview()
  await assert.rejects(b.apply(first), /expired/)
  await assert.rejects(
    a.apply(first, async () => {
      closeProjectReplace(a.project.id)
      return true
    }),
    /expired/
  )
  assert.equal(a.read('doc.txt'), 'old')
  assert.equal(b.read('doc.txt'), 'old')
})
