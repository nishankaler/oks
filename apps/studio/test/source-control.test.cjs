const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { sourceControl, githubOrigin } = require('../main/source-control.cjs')
const { git } = require('../main/library.cjs')

const yes = async () => true
async function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scm-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const run = (action, data, ask = yes, idle = () => true, remote) =>
    sourceControl(root, action, data, ask, idle, remote)
  assert.ok((await run('status')).missing)
  await run('init')
  await git(root, ['config', 'user.name', 'Local Fixture'])
  await git(root, ['config', 'user.email', 'test@example.invalid'])
  await git(root, ['config', 'commit.gpgsign', 'false'])
  await git(root, ['config', 'core.hooksPath', '/dev/null'])
  return { root, run }
}
test('Source Control stages literal paths, handles initial commits and respects declines and conflicts', async (t) => {
  const { root, run } = await fixture(t)
  for (const name of ['*.txt', 'two.txt', '.env']) fs.writeFileSync(path.join(root, name), 'test')
  const paths = ['*.txt']
  await assert.rejects(run('stage', { paths: ['.env'] }), /Unavailable/)
  await assert.rejects(run('stage', { paths: ['../one'] }), /Refresh/)
  await assert.rejects(
    run('stage', { paths }, yes, () => false),
    /Finish/
  )
  await run('stage', { paths }, async () => false)
  assert.equal(
    (await run('status')).files.some((f) => f.staged),
    false
  )
  await run('stage', { paths })
  assert.deepEqual(
    (await run('status')).files.filter((f) => f.staged).map((f) => f.path),
    paths
  )
  await run('unstage', { paths })
  await run('stage', { paths })
  await run('commit', { message: 'Initial' })
  const status = await run('status')
  assert.equal(status.log[0][1], 'Initial')
  assert.equal(status.branch, 'main')
  fs.appendFileSync(path.join(root, paths[0]), ' changed')
  await run('stage', { paths })
  await run('unstage', { paths })
  assert.equal((await run('status')).files.find((f) => f.path === paths[0]).staged, false)
  await run('stage', { paths })
  await assert.rejects(
    run('commit', { message: 'Changed' }, async () => {
      await git(root, ['add', 'two.txt'])
      return true
    }),
    /staged content changed/
  )
  assert.equal((await run('status')).log.length, 1)
})
test('GitHub origin validation, issues, checks, draft PR and cancellation without network access', async (t) => {
  const { root, run } = await fixture(t)
  assert.equal(githubOrigin('git@github.com:example/repo.git'), 'example/repo')
  assert.equal(githubOrigin('https://token@github.com/owner/project'), '')
  assert.equal(githubOrigin('https://github.com.example.com/owner/project'), '')
  await git(root, ['remote', 'add', 'origin', 'https://github.com/fixture/example.git'])
  await git(root, ['commit', '--allow-empty', '-m', 'start'])
  await git(root, ['switch', '-c', 'feature'])
  const requests = []
  const mock = async (args) => {
    requests.push(args)
    return args.includes('view')
      ? JSON.stringify({ statusCheckRollup: [{ name: 'Build', conclusion: 'SUCCESS' }] })
      : args.includes('POST')
        ? '{"html_url":"https://github.com/fixture/example/pull/1"}'
        : '[{"title":"Hello","number":1}]'
  }
  const rpc = (action, data, ask) => run(action, data, ask, () => true, mock)
  for (const action of ['issues', 'pulls']) assert.equal((await rpc(action))[0].title, 'Hello')
  assert.equal((await rpc('checks', { number: 1 })).statusCheckRollup[0].status, 'SUCCESS')
  const pr = { title: 'Example', base: 'main', body: 'Sample', draft: true }
  await rpc('push', {}, async () => false)
  await rpc('pr', pr, async () => false)
  assert.equal(requests.length, 3)
  assert.ok((await rpc('pr', pr)).url.endsWith('/pull/1'))
  assert.ok(requests.at(-1).includes('draft=true'))
})
test('GitHub writes respect refusals and merging requires the reviewed PR revision', async (t) => {
  const { root, run } = await fixture(t)
  const repo = 'fixture/example'
  await git(root, ['remote', 'add', 'origin', 'https://github.com/' + repo + '.git'])
  const writes = []
  const pr = { repo, number: 23, base: 'main', sha: 'a'.repeat(40) }
  let tip = pr.sha
  const remote = async (args) => {
    if (args[1] === '--method') {
      writes.push(args)
      return JSON.stringify(
        args[2] === 'POST' ? { html_url: 'https://github.com/' + repo + '/issues/11' } : { merged: true }
      )
    }
    assert.deepEqual(args, ['api', 'repos/' + repo + '/pulls/23'])
    return JSON.stringify({
      state: 'open',
      draft: false,
      title: 'ready',
      head: { sha: tip },
      base: { ref: 'main' },
    })
  }
  const rpc = (action, data, ask = yes) => run(action, data, ask, () => true, remote)
  const issue = { title: 'New', body: 'Details' }
  await rpc('issue', issue, async () => false)
  await rpc('merge', pr, async () => false)
  await assert.rejects(rpc('merge', { ...pr, repo: 'another/repo' }), /Refresh/)
  await assert.rejects(
    rpc('merge', pr, async () => {
      tip = 'b'.repeat(40)
      return true
    }),
    /changed/
  )
  assert.equal(writes.length, 0)
  tip = pr.sha
  assert.ok((await rpc('issue', issue)).url.endsWith('/issues/11'))
  assert.equal((await rpc('merge', pr)).ok, true)
  assert.deepEqual(
    writes.map((args) => args.slice(2, 4)),
    [
      ['POST', 'repos/fixture/example/issues'],
      ['PUT', 'repos/fixture/example/pulls/23/merge'],
    ]
  )
  assert.ok(writes[1].includes('sha=' + tip))
  assert.ok(writes[1].includes('merge_method=squash'))
})
test('Pull request watches pin the repository, compare snapshots, and stop on merge or origin change', async (t) => {
  const { Watches } = require('../main/pr-watch.cjs')
  const { root } = await fixture(t)
  const req = { number: 44, repo: 'demo/app' }
  await git(root, ['remote', 'add', 'origin', 'https://github.com/demo/app.git'])
  const log = []
  let calls = 0
  const data = {
    headRefOid: 'a',
    state: 'OPEN',
    comments: [],
    reviews: [],
    mergeable: 'MERGEABLE',
    statusCheckRollup: [{ name: 'test', status: 'QUEUED' }],
  }
  const watch = new Watches(
    () => root,
    (project, number, message) => log.push(message),
    async (args) => {
      calls++
      assert.deepEqual(args.slice(0, 5), ['pr', 'view', '44', '--repo', 'demo/app'])
      return JSON.stringify(data)
    }
  )
  t.after(() => watch.close())
  await assert.rejects(watch.change('fixture', 'start', { ...req, repo: 'other/repo' }), /Refresh/)
  assert.equal(calls, 0)
  const [row] = await watch.change('fixture', 'start', req)
  assert.match(row.summary, /pending/)
  const entry = [...watch.rows.values()][0]
  data.headRefOid = 'b'
  data.comments.push({ id: '3', body: 'Private comment' })
  data.reviews.push({ id: 'u', state: 'APPROVED' })
  data.statusCheckRollup[0].conclusion = 'SUCCESS'
  await watch.poll(entry)
  assert.equal(log.at(-1), 'New commit · Checks passed · Review updated · Comments updated')
  await watch.poll(entry)
  assert.equal(log.at(-1), '')
  data.state = 'MERGED'
  await watch.poll(entry)
  assert.equal(log.at(-1), 'Merged')
  assert.deepEqual(watch.list('fixture'), [])
  data.state = 'OPEN'
  await watch.change('fixture', 'start', req)
  const before = calls
  await git(root, ['remote', 'set-url', 'origin', 'git@github.com:demo/changed.git'])
  await watch.poll([...watch.rows.values()][0])
  assert.equal(calls, before)
  assert.match(log.at(-1), /repository change/)
  assert.equal(watch.rows.size, 0)
})
