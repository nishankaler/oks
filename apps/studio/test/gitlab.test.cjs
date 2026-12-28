const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { parse } = require('../main/gitlab.cjs')
const { sourceControl } = require('../main/source-control.cjs')
test('GitLab origin names are pinned to gitlab.com including nested groups', () => {
  for (const prefix of ['https://gitlab.com/', 'git@gitlab.com:', 'ssh://git@gitlab.com/'])
    assert.equal(parse(prefix + 'a/b/c.git'), 'a/b/c')
  for (const bad of [
    'https://gitlab.com.evil/a/b',
    'https://pat@gitlab.com/a/b',
    'git@gitlab.com:user/../target',
    'git@gitlab.com:abc',
    'https://gitlab.com/a/b\nhttps://other/a/b',
  ])
    assert.equal(parse(bad), '')
})
test('GitLab issue, review, comment, draft and SHA-guarded merge requests with simulated transport', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-lab-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => require('node:child_process').execFileSync('git', args, { cwd: root })
  const lab = 'studio/team/repo'
  git('init', '-q', '-b', 'test')
  git('remote', 'add', 'origin', 'git@gitlab.com:' + lab + '.git')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'hello'
  )
  const sha = '1'.repeat(40)
  const mr = {
    iid: 5,
    sha,
    title: 'A proposal',
    target_branch: 'main',
    source_branch: 'test',
    author: { username: 'ann' },
    state: 'opened',
    head_pipeline: { status: 'passed' },
  }
  const writes = []
  const mock = async (path, method, body) => {
    assert.ok(path.startsWith('projects/studio%2Fteam%2Frepo/'))
    if (method) {
      writes.push([path, method, body])
      return { ...mr, state: method === 'PUT' ? 'merged' : 'opened' }
    }
    return path.includes('/notes?') ? [{ body: 'One comment' }] : path.includes('?') ? [mr] : mr
  }
  const call = (action, data = {}, ask = () => true) =>
    sourceControl(
      root,
      action,
      { lab, number: 5, ...data },
      ask,
      () => true,
      () => assert.fail(),
      mock
    )
  assert.equal((await call('status')).lab, lab)
  assert.equal((await call('pulls'))[0].headRefName, 'test')
  assert.equal((await call('issues'))[0].url, 'https://gitlab.com/studio/team/repo/-/issues/5')
  assert.equal((await call('checks')).statusCheckRollup[0].status, 'passed')
  assert.equal((await call('issueView')).comments[0].body, 'One comment')
  await call('comment', { body: 'test' }, () => false)
  await call('merge', { base: 'main', sha }, () => {
    mr.sha = '2'.repeat(40)
    return true
  }).then(
    () => assert.fail(),
    (e) => assert.match(e.message, /changed/)
  )
  assert.equal(writes.length, 0)
  mr.sha = sha
  await call('comment', { body: 'Looks good', issue: true })
  await call('issue', { title: 'New', body: 'Example' })
  await call('pr', { base: 'main', title: 'New', body: 'Details', draft: 'on' })
  await call('merge', { base: 'main', sha })
  assert.match(writes[0][0], /issues\/5\/notes$/)
  assert.equal(writes[2][2].title, 'Draft: New')
  assert.equal(writes[3][2].sha, sha)
  await assert.rejects(call('issue', { lab: 'user/other' }), /origin changed/)
})
