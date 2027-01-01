const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setupProject, maxTree } = require('../main/codex-cloud-setup.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-cloud-setup-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test('Cloud setup confirms, respects ignored files, commits, and creates a private GitHub repo', async (t) => {
  const root = fixture(t)
  const commands = []
  let remote = ''
  const run = async (program, args) => {
    commands.push([program, args])
    if (program === 'git' && args[0] === 'rev-parse') throw Error('not a repository')
    if (program === 'git' && args[0] === 'ls-files') return { stdout: Buffer.alloc(0) }
    if (program === 'gh' && args[0] === 'repo' && args[1] === 'create') remote = 'owner/work'
    return { stdout: '' }
  }
  const prompts = []
  const result = await setupProject(root, 'Work', {
    ask: async (...args) => (prompts.push(args), true),
    run,
    getRepo: () => remote,
  })
  assert.deepEqual(prompts, [['Create a private GitHub repository for Work and upload it?', '', 'Create']])
  assert.deepEqual(result, { signIn: false, repository: 'owner/work' })
  assert.ok(commands.some(([program, args]) => program === 'git' && args[0] === 'add' && args[1] === '-A'))
  assert.ok(commands.some(([program, args]) => program === 'git' && args[0] === 'commit'))
  assert.deepEqual(commands.at(-1)[1], ['repo', 'create', 'Work', '--private', '--source', root, '--push'])
})

test('Cloud setup refuses a tree larger than 500 MB before staging it', async (t) => {
  const root = fixture(t)
  const file = path.join(root, 'large.bin')
  fs.closeSync(fs.openSync(file, 'w'))
  fs.truncateSync(file, maxTree + 1)
  const commands = []
  await assert.rejects(
    setupProject(root, 'Large', {
      ask: async () => true,
      getRepo: () => '',
      run: async (program, args) => {
        commands.push([program, args])
        if (args[0] === 'rev-parse') throw Error('not a repository')
        if (args[0] === 'ls-files') return { stdout: Buffer.from('large.bin\0') }
        return { stdout: '' }
      },
    }),
    /exceeds 500 MB/
  )
  assert.equal(commands.some(([, args]) => args[0] === 'add'), false)
})

test('Cloud setup routes missing GitHub sign-in to Studio', async (t) => {
  const root = fixture(t)
  const result = await setupProject(root, 'Work', {
    ask: async () => {
      assert.fail('GitHub-only setup must not ask to create a repository')
    },
    getRepo: () => '',
    run: async (program, args) => {
      if (program === 'git' && args[0] === 'rev-parse') return { stdout: root }
      if (program === 'gh') throw Error('not signed in')
      return { stdout: '' }
    },
  })
  assert.deepEqual(result, { signIn: true })
})
