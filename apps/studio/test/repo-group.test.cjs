const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Library, git } = require('../main/library.cjs')
const { nested, add, list, create, readWorkspace } = require('../main/repo-group.cjs')
const { repoRoot } = require('../main/revisions.cjs')
test('One branch spans checked repositories, respects t3 exclusions and keeps uncommitted changes local', async (t) => {
  const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'multi-repo-')))
  t.after(() => fs.rmSync(data, { recursive: true, force: true }))
  const root = path.join(data, 'sample')
  const lib = new Library(data)
  for (const name of ['sample/packages/api', 'sample/skip', 'external']) {
    const dir = path.join(data, name)
    fs.mkdirSync(dir, { recursive: true })
    await git(dir, ['init', '-b', 'main'])
    fs.writeFileSync(path.join(dir, 'example'), 'version one')
    await git(dir, ['add', 'example'])
    await git(dir, [
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'user.name=Test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'initial',
    ])
    fs.writeFileSync(path.join(dir, 'example'), 'pending changes')
  }
  fs.writeFileSync(path.join(root, 't3.json'), JSON.stringify({ ignoreRepositories: ['skip'] }))
  const user = lib.open(root)
  const conf = path.join(root, 'demo.code-workspace')
  fs.writeFileSync(conf, JSON.stringify({ folders: [{ path: '../external' }] }))
  assert.deepEqual(await nested(root), ['packages/api'])
  assert.equal(await repoRoot(root, 'packages/api'), path.join(root, 'packages/api'))
  await assert.rejects(repoRoot(root, '../external'))
  await add(lib, user, await readWorkspace(conf), async () => true)
  const repos = await list(user)
  assert.equal(repos.length, 2)
  const opts = { roots: repos.map((row) => row.root), branch: 'feature/sample' }
  assert.equal(await create(lib, user, data, opts, async () => false), undefined)
  const next = await create(lib, user, data, opts, async () => true)
  const place = lib.project(next.current)
  assert.deepEqual(await nested(place.root), ['external', 'packages/api'])
  for (const repo of repos) {
    const dir = path.join(place.root, repo.label)
    assert.equal((await git(dir, ['branch', '--show-current'])).trim(), opts.branch)
    assert.equal(fs.readFileSync(path.join(dir, 'example'), 'utf8'), 'version one')
    assert.equal(fs.readFileSync(path.join(repo.root, 'example'), 'utf8'), 'pending changes')
  }
  await assert.rejects(
    create(lib, user, data, opts, async () => true),
    /already exists/
  )
})
test('GitHub stack navigation orders dependency layers and avoids ambiguous forks and cycles', async () => {
  const { stackOf } = await import('../src/stacks.mjs')
  const rows = ['a', 'b', 'c'].map((headRefName, i) => ({
    headRefName,
    baseRefName: ['main', 'a', 'b'][i],
    number: i + 1,
  }))
  assert.deepEqual(stackOf(rows, rows[1]), rows)
  rows[2].isCrossRepository = true
  assert.deepEqual(stackOf(rows, rows[1]), rows.slice(0, 2))
  rows[2].isCrossRepository = false
  rows[0].baseRefName = 'c'
  assert.deepEqual(stackOf(rows, rows[1]), [])
})
