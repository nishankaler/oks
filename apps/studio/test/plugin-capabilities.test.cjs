const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { PluginPacks } = require('../main/plugin-packs.cjs')
const { describe } = require('../main/plugin-sources.cjs')
const { providers } = require('../main/shared/apps.cjs')

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-portable-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, 'pack')
  const put = (rel, value) => {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
    return target
  }
  return { dir, put, home }
}

test('Portable declarations import named commands, starter drafts and nested skills once', async (t) => {
  const { dir, put } = fixture(t)
  put('plugin.json', {
    name: 'Writing',
    skills: [{ path: './library' }],
    commands: {
      revise: { source: './tasks/revise.md', description: 'Change tone' },
      outline: { content: 'Create an outline.' },
      unsafe: { command: 'do-not-copy', prompt: 'blocked' },
    },
    agents: [{ file: 'guides/editor.md' }],
    prompts: [{ prompt: 'Draft a memo.' }, './tasks/guide.md'],
    extensions: {
      'com.openai': {
        onboardingSkill: './skills/welcome',
        interface: { defaultPrompt: [{ text: 'Review this draft.' }] },
        promptStarters: ['Draft a memo.', 'Check spelling.'],
      },
    },
  })
  put('skills/welcome/SKILL.md', 'Get familiar with the project.')
  put('library/section/syntax/SKILL.md', 'Check syntax.')
  put('library/section/syntax/notes.md', 'do-not-copy')
  put('tasks/revise.md', '---\r\ncommand: do-not-copy\r\n---\r\nCheck tone.')
  put('guides/editor.md', 'Edit the text.')
  put('tasks/guide.md', 'Compare these versions.')
  const pack = await describe(dir)
  assert.deepEqual(pack.starters, ['Review this draft.', 'Draft a memo.', 'Check spelling.'])
  assert.deepEqual(
    pack.instructions.map((row) => row.name),
    ['welcome', 'syntax', 'revise', 'outline', 'editor', 'guide']
  )
  assert.equal(pack.instructions[2].instructions, 'Check tone.')
  assert.doesNotMatch(JSON.stringify(pack), /do-not-copy|blocked/)
  assert.ok(pack.unsupported.includes('Unsupported commands declaration'))
})

test('Only explicitly linked skill guides are separate selectable instructions', async (t) => {
  const { dir, put, home } = fixture(t)
  const skill = [
    'Consult [style](./references/style.md) and \x60references/forms.md\x60.',
    '[Repeat](references/style.md) [Missing](references/missing.md)',
    '[Outside](references/../../sibling/notes.md) [Remote](https://example.org/references/demo.md)',
  ].join('\n')
  put('skills/write/SKILL.md', skill)
  put('skills/write/references/style.md', 'Style guide. [Other](references/extra.md)')
  put('skills/write/references/forms.md', 'Use short forms.')
  put('skills/write/references/references/extra.md', 'never-import')
  put('skills/write/references/unrelated.md', 'never-import')
  put('skills/sibling/notes.md', 'never-import')
  const packs = new PluginPacks(home, home)
  const preview = await packs.inspect(null, dir)
  assert.deepEqual(
    preview.instructions.map((row) => row.name),
    ['write', 'write · style', 'write · forms']
  )
  assert.ok(preview.unsupported.includes('Unavailable skill references'))
  assert.doesNotMatch(JSON.stringify(preview), /never-import/)
  await packs.install(preview.token, () => true)
  const saved = new PluginPacks(home, home)
  assert.equal(saved.detail(preview.instructions[0].id).instructions, skill)
  assert.equal(saved.detail(preview.instructions[2].id).instructions, 'Use short forms.')
})

test('Prompt hooks are manual instructions only, with no runtime arguments or commands', async (t) => {
  const { dir, put } = fixture(t)
  put('.claude-plugin/plugin.json', { name: 'Check', hooks: './hooks/hooks.json' })
  const hooks = put('hooks/hooks.json', {
    hooks: {
      Stop: [
        {
          matcher: 'never-copy',
          hooks: [
            { type: 'command', command: 'never-copy' },
            { type: 'agent', prompt: 'never-copy' },
            { type: 'prompt', prompt: 'Review the test results.' },
            { type: 'prompt', prompt: 'Inspect $ARGUMENTS' },
            { type: 'prompt', prompt: 'Check {{input}}' },
            { type: 'prompt', prompt: 'token=never-copy' },
            { type: 'prompt', prompt: 'never-copy', command: 'never-copy' },
          ],
        },
      ],
    },
  })
  for (const source of [dir, hooks]) {
    const pack = await describe(source)
    assert.deepEqual(
      pack.instructions.map(({ name, instructions }) => ({ name, instructions })),
      [{ name: 'Stop (manual prompt)', instructions: 'Review the test results.' }]
    )
    assert.ok(pack.unsupported.includes('hooks'))
    assert.ok(pack.unsupported.includes('Dynamic or sensitive hook prompts'))
    assert.doesNotMatch(JSON.stringify(pack), /never-copy|ARGUMENTS|\{\{input/)
  }
  put('hooks/hooks.json', '{')
  const invalid = await describe(dir)
  assert.deepEqual(invalid.instructions, [])
  assert.ok(invalid.unsupported.includes('Unreadable hook declaration'))
})

test('App and HTTP declarations retain display hints without host settings or automatic tools', async (t) => {
  const { dir, put, home } = fixture(t)
  put('gemini-extension.json', {
    name: 'Services',
    apps: [
      { id: 'opaque-id', name: 'Google Drive', auth: 'private-setting' },
      { id: 'other-id', displayName: 'Custom Tool', provider: 'unknown' },
      'private-setting',
    ],
    mcpServers: [
      { name: 'Tracker', httpUrl: providers.Linear, headers: { key: 'private-setting' } },
      { name: 'Custom', url: 'https://example.org/mcp', env_vars: ['private-setting'] },
      { name: 'Templated', url: providers.GitHub, urlTemplates: ['private-setting'] },
      { name: 'Legacy', type: 'sse', url: providers.GitHub },
    ],
  })
  const packs = new PluginPacks(home, home)
  const preview = await packs.inspect(null, dir)
  assert.deepEqual(preview.apps, [
    { name: 'Google Drive', provider: 'Google Drive' },
    { name: 'Custom Tool' },
    { name: 'Linear', provider: 'Linear' },
  ])
  assert.deepEqual(preview.servers, [
    { name: 'Tracker', type: 'http', url: providers.Linear },
    { name: 'Custom', type: 'http', url: 'https://example.org/mcp' },
    { name: 'Legacy', type: 'sse', url: providers.GitHub },
  ])
  assert.doesNotMatch(JSON.stringify(preview), /opaque-id|other-id|private-setting/)
  assert.ok(preview.unsupported.includes('Templated or unsupported MCP transport'))
  await packs.install(preview.token, () => true)
  assert.deepEqual(packs.plugins(), [])
  assert.deepEqual(packs.installed(preview.id).apps, preview.apps)
})

test('Scoped public entries never request root declarations, prompts, apps or sibling commands', async () => {
  const requested = []
  const reader = {
    entries() {
      throw Error('Unexpected directory scan')
    },
    async read(rel) {
      requested.push(rel)
      assert.equal(rel, 'tasks/selected.md')
      return Buffer.from('Only this command.')
    },
  }
  const entry = { name: 'Only', commands: ['tasks/selected.md'], interface: { defaultPrompt: 'Start.' } }
  const pack = await describe('/catalog/shared', 'Claude Code', 'scoped', { reader, entry })
  assert.deepEqual(requested, ['tasks/selected.md'])
  assert.deepEqual(pack.starters, ['Start.'])
  assert.deepEqual(
    pack.instructions.map((row) => row.instructions),
    ['Only this command.']
  )
  assert.deepEqual(pack.apps, [])
})

test('New manifest paths keep containment checks and sensitive values stay out of previews', async (t) => {
  const { dir, put } = fixture(t)
  for (const target of ['../outside.md', '/tmp/outside.md', '.env/secrets.md', 'credentials/data.md']) {
    put('plugin.json', { commands: { hidden: { source: target } } })
    await assert.rejects(describe(dir), /inside their folder/)
  }
  put('plugin.json', {
    defaultPrompt: ['Review these notes.', 'Bearer private-setting', 'Check $API_TOKEN'],
    prompts: [{ prompt: 'api_key=private-setting' }],
    instructions: { name: 'Example', content: 'ghp_1234567890123456' },
    apps: { github: { id: 'private-setting', token: 'private-setting' } },
  })
  const pack = await describe(dir)
  assert.deepEqual(pack.starters, ['Review these notes.'])
  assert.deepEqual(pack.apps, [{ name: 'GitHub', provider: 'GitHub' }])
  assert.deepEqual(pack.instructions, [])
  assert.doesNotMatch(JSON.stringify(pack), /private-setting|ghp_|API_TOKEN/)
})
