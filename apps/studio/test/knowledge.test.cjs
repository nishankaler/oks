const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { knowledge } = require('../main/knowledge.cjs')

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-knowledge-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'repo')
  fs.mkdirSync(root)
  const run = (action, value, id = 'primary') =>
    knowledge({ dir, root, project: { id, root } }, action, value)
  return { dir, root, run }
}

test('Project notes are local, revision checked and isolated across project IDs', async (t) => {
  const { run, dir, root } = fixture(t)
  const saved = await run('save', { kind: 'note', title: 'Layout', body: 'Use existing controls.' })
  assert.deepEqual(await run('list'), [saved])
  assert.deepEqual(await run('list', null, 'other'), [])
  assert.equal(fs.statSync(path.join(dir, 'knowledge-primary.json')).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(root), [])
  assert.match(await run('draft', saved), /Use existing controls/)
  await assert.rejects(run('save', saved, 'other'), /changed/)
  const updated = await run('save', { ...saved, title: 'Navigation' })
  assert.equal(updated.revision, saved.revision + 1)
  await assert.rejects(run('delete', saved), /changed/)
  await assert.rejects(run('save', saved), /changed/)
  await assert.rejects(run('draft', saved), /changed/)
  assert.deepEqual(await run('list'), [updated])
  await run('delete', updated)
  assert.deepEqual(await run('list'), [])
})

test('Playbooks substitute literal inputs once per occurrence and never store their values', async (t) => {
  const { run } = fixture(t)
  const row = await run('save', {
    kind: 'playbook',
    title: 'Check',
    body: ' Trace {{area}}.\n\nCheck {{case}} in {{area}}. ',
  })
  assert.deepEqual(row.params, ['area', 'case'])
  await assert.rejects(run('draft', { ...row, values: { area: 'UI' } }), /case/)
  const values = { area: 'UI', case: '$& {{area}}' }
  assert.equal(
    await run('draft', { ...row, values }),
    'Playbook · Check\n1. Trace UI.\n2. Check $& {{area}} in UI.'
  )
  await assert.rejects(run('draft', { ...row, values: { ...values, area: 'line\n2' } }), /single line/)
  await assert.rejects(run('save', { ...row, body: 'Test {{bad name}}' }), /braces/)
  assert.deepEqual(await run('list'), [row])
})

test('Reject credentials, unsafe paths, symlinked data and oversized entries', async (t) => {
  const { run, dir } = fixture(t)
  const note = { kind: 'note', title: 'Info', body: 'Read below' }
  await assert.rejects(run('save', { ...note, body: 'openkey_p1.example' }), /credentials/)
  await assert.rejects(run('save', { ...note, body: 'x'.repeat(12001) }), /12,000/)
  await assert.rejects(run('save', note, '../elsewhere'), /project/)
  for (const file of ['../README.md', '.env.md', 'docs/secrets.md', '/tmp/notes.md']) {
    const source = { path: file, line: 1 }
    await assert.rejects(run('save', { ...note, source }), /section/)
    await assert.rejects(run('excerpt', source), /section/)
  }
  fs.writeFileSync(path.join(dir, 'other'), '[]')
  fs.symlinkSync('other', path.join(dir, 'knowledge-primary.json'))
  await assert.rejects(run('save', note), /open project knowledge/)
  assert.equal(fs.readFileSync(path.join(dir, 'other'), 'utf8'), '[]')
})

test('Wiki indexes files, skips links and secrets, and checks line anchors', async (t) => {
  const { run, root } = fixture(t)
  const write = (file, body) => fs.writeFileSync(path.join(root, file), body)
  write('README.md', '# Setup\n~~~sh\n# example\n~~~\n## Build\nRun tests.\n## Ship\nReview.')
  write('main.ts', 'export default 1')
  write('main.test.ts', 'test()')
  write('package.json', '{}')
  write('credentials.md', '# Omit')
  write('private.md', 'openkey_p1.example')
  write('binary.md', '\0')
  fs.mkdirSync(path.join(root, 'docs'))
  write('docs/help.md', 'Help\n====\nSee README')
  fs.symlinkSync('README.md', path.join(root, 'alias.md'))
  fs.symlinkSync('docs', path.join(root, 'link'))
  const wiki = await run('wiki')
  assert.equal(wiki.partial, true)
  assert.deepEqual(
    wiki.pages.map((p) => [p.title, p.line]),
    [
      ['Setup', 1],
      ['Build', 5],
      ['Ship', 7],
      ['Help', 1],
    ]
  )
  assert.deepEqual(wiki.links.map((p) => p.label).sort(), ['Configuration', 'Entry points', 'Tests'])
  const page = wiki.pages[1]
  const body = await run('excerpt', page)
  assert.equal(body, '## Build\nRun tests.')
  const row = await run('save', { kind: 'note', title: 'Build', body, source: page })
  assert.match(await run('draft', row), /README\.md:5/)
  await assert.rejects(run('excerpt', { ...page, path: 'alias.md' }), /linked/)
  await assert.rejects(run('excerpt', { ...page, path: 'link/help.md' }), /linked/)
  write('README.md', '# New title')
  await assert.rejects(run('excerpt', page), /moved/)
})
