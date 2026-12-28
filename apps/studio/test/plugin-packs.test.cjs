const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { PluginPacks } = require('../main/plugin-packs.cjs')
const { Integrations } = require('../main/integrations.cjs')
const { describe } = require('../main/plugin-sources.cjs')

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plugin-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const packs = new PluginPacks(home, home)
  function put(rel, data) {
    const file = path.join(home, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
    return file
  }
  return { home, packs, put }
}

test('Scan discovers latest local packs, import uses the reviewed snapshot, removal leaves originals', async (t) => {
  const { home, packs, put } = fixture(t)
  const root = '.codex/plugins/cache/demo/helper/'
  put(root + '1.0.9/skills/obsolete/SKILL.md', 'Old')
  const latest = root + '1.0.10/'
  put(latest + '.codex-plugin/plugin.json', {
    name: 'Helper',
    skills: './skills/',
    hooks: 'run.sh',
    mcpServers: './.mcp.json',
  })
  put(latest + '.mcp.json', {
    mcpServers: { Demo: { url: 'https://example.com/mcp', headers: { foo: 'never-import' } } },
  })
  const file = put(latest + 'skills/test/SKILL.md', '---\nname: Test\n---\nKeep this instruction.')
  put('.claude/skills/runner/SKILL.md', 'Follow the plan.')
  put('.cursor/commands/lint.md', 'Explain lint results.')
  const rows = await packs.scan()
  assert.equal(rows.length, 3)
  assert.equal(
    (await packs.inspect(rows.find((r) => r.source === 'Cursor').id)).instructions[0].name,
    'lint'
  )
  const found = rows.find((r) => r.source === 'Codex')
  assert.match(found.name, /1\.0\.10/)
  const preview = await packs.inspect(found.id)
  assert.equal(preview.instructions.length, 1)
  assert.equal(preview.servers.length, 1)
  assert.ok(preview.unsupported.includes('hooks'))
  assert.equal(JSON.stringify(preview).includes('never-import'), false)
  assert.equal(await packs.install(preview.token, () => false), false)
  assert.deepEqual(packs.list(), [])
  fs.writeFileSync(file, 'Changed after review')
  await packs.install(preview.token, () => true)
  await assert.rejects(
    packs.install(preview.token, () => true),
    /expired/
  )
  assert.equal(fs.statSync(packs.file).mode & 0o777, 0o600)
  const integrations = new Integrations(home)
  integrations.packs = new PluginPacks(home, home)
  const [row] = integrations.plugins()
  assert.equal(row.source, 'Helper')
  assert.equal(integrations.instructions(row.id), 'Selected plugin test\nKeep this instruction.')
  const next = await packs.inspect(found.id)
  await packs.install(next.token, () => true)
  assert.equal(packs.list().length, 1)
  assert.throws(() => packs.detail(row.id), /changed/)
  assert.equal(await packs.remove(found.id, () => false), false)
  assert.equal(await packs.remove(found.id, () => true), true)
  assert.equal(fs.readFileSync(file, 'utf8'), 'Changed after review')
})
test('Folder imports reject escapes and linked content without running commands or passing credentials', async (t) => {
  const { packs, put, home } = fixture(t)
  const outside = put('outside.md', 'Private')
  const file = put('demo/.claude-plugin/plugin.json', { name: 'Demo', skills: ['../outside.md'] })
  await assert.rejects(describe(file), /inside/)
  put('demo/.claude-plugin/plugin.json', { name: 'Demo' })
  const skill = put('demo/skills/item/SKILL.md', 'Body')
  fs.unlinkSync(skill)
  fs.symlinkSync(outside, skill)
  await assert.rejects(describe(file), /Linked/)
  await assert.rejects(packs.inspect(outside), /Scan/)
  const config = put('mcp.json', {
    servers: {
      test: { command: 'node', args: ['server.js', 'private-value'], env: { X: 'private-value' } },
      secret: { url: 'https://example.org/mcp?token=private-value' },
      insecure: { url: 'http://example.org/mcp' },
      safe: { url: 'https://example.org/mcp' },
    },
  })
  const pack = await describe(config)
  assert.deepEqual(pack.servers, [
    { name: 'test', type: 'stdio', command: 'node' },
    { name: 'safe', type: 'http', url: 'https://example.org/mcp' },
  ])
  assert.equal(JSON.stringify(pack).includes('private-value'), false)
  assert.equal(fs.existsSync(path.join(home, 'plugin-packs.json')), false)
})
test('VS Code import is opt-in, filters editor snippets and preserves unrelated packs', async (t) => {
  const { home, packs, put } = fixture(t)
  const dir = '.vscode/extensions/sample-0.1.0/'
  put(dir + 'package.json', {
    name: 'Example',
    main: 'do-not-run.js',
    contributes: {
      snippets: [{ language: 'javascript', path: './snippets/js.json' }],
      themes: [{ path: './dark.json' }],
    },
  })
  put(dir + 'snippets/js.json', { Greeting: { prefix: 'hi', body: 'hello $1' } })
  put(dir + 'dark.json', { colors: { 'editor.background': '#222222', 'editor.foreground': '#ffffff' } })
  const [item] = await packs.scan()
  const preview = await packs.inspect(item.id)
  assert.deepEqual(packs.snippets('demo.js'), [])
  assert.ok(preview.unsupported.includes('main'))
  assert.equal(preview.themes.length, 1)
  await packs.install(preview.token, () => true)
  assert.equal(packs.snippets('demo.js')[0].body, 'hello ')
  assert.deepEqual(packs.snippets('demo.py'), [])
  const markdown = await packs.inspect(null, put('example.md', 'Text only'))
  await packs.install(markdown.token, () => true)
  assert.equal(new PluginPacks(home, home).list().length, 2)
  await packs.remove(item.id, () => true)
  assert.equal(packs.plugins()[0].name, 'example')
})

test('Bulk review only imports checked snapshots after approval, guarding against stale or invented IDs', async (t) => {
  const { packs, put } = fixture(t)
  put('.codex/skills/story/SKILL.md', 'Write a story.')
  put('.claude/skills/greeting/SKILL.md', 'Say hello.')
  put('.vscode/extensions/unsupported/package.json', { name: 'No data', main: 'host.js' })
  const items = await packs.scan()
  const batch = await packs.reviewBatch(items.map((item) => item.id))
  assert.equal(batch.rows.length, 2)
  assert.equal(batch.skipped.length, 1)
  const token = batch.token
  await assert.rejects(
    packs.importBatch({ token, ids: ['invented'] }, () => true),
    /preview/
  )
  const ids = [batch.rows[0].id]
  assert.equal(await packs.importBatch({ token, ids }, () => false), false)
  assert.deepEqual(packs.list(), [])
  assert.equal(await packs.importBatch({ token, ids }, () => true), true)
  assert.equal(packs.list().length, 1)
  await assert.rejects(
    packs.importBatch({ token, ids }, () => true),
    /changed/
  )
  const second = await packs.reviewBatch(batch.rows.map((r) => r.id))
  await packs.remove(ids[0], () => true)
  await assert.rejects(
    packs.importBatch({ token: second.token, ids }, () => true),
    /changed/
  )
  assert.deepEqual(packs.list(), [])
})

test('Local scan includes independent snippets, Markdown agents and rules without importing settings', async (t) => {
  const { packs, put } = fixture(t)
  put('.claude/agents/check.md', 'Review the tests.')
  put('.cursor/rules/check.mdc', 'Use the project conventions.')
  put('Library/Application Support/Code/User/snippets/javascript.json', {
    Check: { prefix: 'ok', body: ['console.log("ok")'] },
  })
  put('Library/Application Support/Code/User/settings.json', { title: 'ignored' })
  const results = await packs.scan()
  assert.deepEqual(results.map((r) => r.source).sort(), ['Claude Code', 'Cursor', 'VS Code'])
  const preview = await packs.reviewBatch(results.map((r) => r.id))
  assert.equal(preview.skipped.length, 0)
  await packs.importBatch({ token: preview.token, ids: preview.rows.map((p) => p.id) }, async () => true)
  assert.equal(packs.plugins().length, 2)
  assert.equal(packs.snippets('sample.js')[0].prefix, 'ok')
  assert.equal(packs.snippets('sample.py').length, 0)
  const color = put('colors.color-theme.json', {
    colors: { 'editor.background': '#111111', 'editor.foreground': '#fff' },
  })
  assert.equal((await describe(color)).themes.length, 1)
  const file = put('web.code-snippets', { Greet: { prefix: 'greet', body: 'Hello', scope: 'html' } })
  assert.equal((await describe(file)).snippets[0].prefix, 'greet')
})
test('Select a Copilot folder to combine explicit instructions, prompts and custom agents', async (t) => {
  const { home, put } = fixture(t)
  put('.github/copilot-instructions.md', 'Conventions')
  put('.github/instructions/api.instructions.md', 'API style')
  put('.github/prompts/bug.prompt.md', 'Summarize this issue')
  put('.github/agents/helper.agent.md', 'Help write tests')
  put('.github/workflows/ci.yml', 'ignored')
  const pack = await describe(path.join(home, '.github'))
  assert.equal(pack.instructions.length, 4)
  assert.equal(pack.servers.length, 0)
})

test('App-only references show possible Studio matches and drop host identifiers, URLs and credentials', async (t) => {
  const { home, packs, put } = fixture(t)
  const root = '.codex/plugins/cache/sample/drive/1.0.0/'
  put(root + '.codex-plugin/plugin.json', {
    name: 'extension',
    interface: { displayName: 'Google Drive' },
    apps: './.app.json',
  })
  const appFile = put(root + '.app.json', {
    apps: { slot: { id: 'host-abc', url: 'https://unused.example', token: 'do-not-import' } },
  })
  const [item] = await packs.scan()
  const preview = await packs.inspect(item.id)
  assert.deepEqual(preview.apps, [{ name: 'Google Drive', provider: 'Google Drive' }])
  assert.doesNotMatch(JSON.stringify(preview), /host-abc|unused\.example|do-not-import/)
  const batch = await packs.reviewBatch([item.id])
  assert.equal(batch.rows[0].apps, 1)
  await packs.importBatch({ token: batch.token, ids: [item.id] }, () => true)
  assert.deepEqual(new PluginPacks(home, home).installed(item.id).apps, preview.apps)
  assert.deepEqual(packs.plugins(), [])
  assert.deepEqual((await describe(appFile)).apps, [{ name: 'slot' }])
})
test('A portable app declaration can identify multiple tools without binding unknown names to a provider', async (t) => {
  const { home, put } = fixture(t)
  put('tools/plugin.json', {
    name: 'Agent',
    extensions: {
      'com.openai': {
        apps: {
          github: { id: 'a' },
          'Distinct Service': { id: 'b' },
          opaque: { id: 'opaque' },
          malformed: {},
        },
      },
    },
  })
  const pack = await describe(path.join(home, 'tools'))
  assert.deepEqual(pack.apps, [{ name: 'GitHub', provider: 'GitHub' }, { name: 'Distinct Service' }])
  assert.equal(pack.servers.length, 0)
})

test('Prompt-only sources supply reviewed drafts, leaving hooks and sensitive content out', async (t) => {
  const { home, put, packs } = fixture(t)
  const root = '.codex/plugins/cache/market/sample/1/'
  put(root + '.codex-plugin/plugin.json', {
    name: 'Template',
    description: 'Try it',
    interface: {
      defaultPrompt: [
        ' Get started ',
        'Get started',
        '\u0001',
        'openkey_p1.' + 'x'.repeat(80),
        'z'.repeat(4001),
      ],
    },
    hooks: { hooks: { Stop: [{ command: 'disabled-script' }] } },
  })
  const [item] = await packs.scan()
  const preview = await packs.inspect(item.id)
  assert.deepEqual(preview.starters, ['Get started'])
  assert.equal(preview.description, 'Try it')
  assert.ok(preview.unsupported.includes('hooks'))
  assert.equal(JSON.stringify(preview).includes('disabled-script'), false)
  await packs.install(preview.token, () => true)
  const copy = new PluginPacks(home, home)
  assert.equal(copy.list()[0].starters, 1)
  assert.deepEqual(copy.plugins(), [])
  assert.equal((await copy.reviewBatch((await copy.scan()).map((p) => p.id))).rows.length, 1)
})

test('Scan, folder and manifest picks for a cached plugin share one upgrade identity in either order', async (t) => {
  const { home, put, packs } = fixture(t)
  const dir = '.codex/plugins/cache/demo/notes/'
  put(dir + '1.0.0/SKILL.md', 'Old text')
  const manifest = put(dir + '1.0.0/.codex-plugin/plugin.json', { name: 'Notes' })
  const [found] = await packs.scan()
  const scanned = await packs.inspect(found.id)
  await packs.install(scanned.token, () => true)
  for (const file of [path.join(home, dir, '1.0.0'), manifest]) {
    const next = await packs.inspect(null, file)
    assert.equal(next.id, found.id)
    await packs.install(next.token, (title) => title.startsWith('Update'))
    assert.equal(packs.list().length, 1)
  }
  put(dir + '1.1.0/SKILL.md', 'Updated text')
  const [upgrade] = await packs.scan()
  assert.equal(upgrade.id, found.id)
  await packs.install((await packs.inspect(upgrade.id)).token, () => true)
  assert.equal(packs.installed(found.id).instructions[0].instructions, 'Updated text')
  const vs = '.vscode/extensions/demo.hello-1.2.0/'
  const extension = put(vs + 'package.json', {
    name: 'Hello',
    contributes: { snippets: [{ path: './words.json' }] },
  })
  put(vs + 'words.json', { Greeting: { prefix: 'hi', body: 'hello' } })
  const chosen = await packs.inspect(null, extension)
  await packs.install(chosen.token, () => true)
  const row = (await packs.scan()).find((x) => x.source === 'VS Code')
  assert.equal(row.id, chosen.id)
  await packs.install((await packs.inspect(row.id)).token, () => true)
  assert.equal(packs.list().length, 2)
  await packs.remove(row.id, () => true)
  assert.deepEqual(
    packs.list().map((r) => r.id),
    [found.id]
  )
})
