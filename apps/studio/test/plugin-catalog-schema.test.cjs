const test = require('node:test')
const assert = require('node:assert/strict')
const { parseCatalog, parseRepo } = require('../main/plugin-catalog-schema.cjs')

const sha = 'a1'.repeat(20)
const url = 'https://github.com/Example-Lab/agent.tools.git'
const read = (source, host = 'claude') => parseCatalog({ plugins: [{ name: 'demo', source }] }, host)[0]

test('repository identities allow GitHub HTTPS or owner/name and reject ambiguous destinations', () => {
  assert.equal(parseRepo('Example-Lab/agent.tools'), 'Example-Lab/agent.tools')
  assert.equal(parseRepo(url), 'Example-Lab/agent.tools')
  assert.equal(parseRepo('https://github.com/lab/tools'), 'lab/tools')
  for (const value of [
    null,
    42,
    '',
    'a/b/c',
    '.github/name',
    'a/..',
    'a/%2e%2e',
    'a/b ',
    'org/repo\n',
    'http://github.com/a/b',
    'https://github.com.evil.org/a/b',
    'https://user@github.com/a/b',
    'https://github.com:443/a/b',
    'https://github.com/a/b?secret=x',
    'https://github.com/a/b#x',
    'file:///private/file',
    'git@github.com:a/b.git',
    'https://github.com/a/b/tree/main',
  ])
    assert.equal(parseRepo(value), null)
})

test('Codex policy, titles and roots keep disabled items visible and omit hidden entries', () => {
  const source = { source: 'local', path: './team/review/' }
  const result = parseCatalog(
    {
      metadata: { pluginRoot: './plugins' },
      plugins: [
        {
          name: 'team.review_1-beta',
          source,
          interface: { displayName: 'Code\nReview' },
          displayName: 'Other',
          category: 'Developer Tools',
          version: '1.2.3',
        },
        { name: 'Display Name', source },
        { name: 'private', source, policy: { installation: 'HIDDEN' } },
        { name: 'off', source, policy: { installation: 'DISABLED' } },
        { name: 'gone', source, policy: { installation: 'NOT_AVAILABLE' } },
      ],
    },
    'codex'
  )
  assert.deepEqual(
    result.map((p) => p.name),
    ['team.review_1-beta', 'Display-Name', 'off', 'gone']
  )
  assert.equal(result[0].title, 'Code Review')
  assert.equal(result[0].category, 'Developer Tools')
  assert.equal(result[0].version, '1.2.3')
  assert.equal(result[0].description, '')
  assert.equal(result[1].title, 'Display Name')
  assert.deepEqual(result[0].locator, { kind: 'relative', path: 'plugins/team/review' })
  for (const row of result.slice(2)) {
    assert.equal(row.locator, null)
    assert.match(row.reason, /disabled/i)
  }
})

test('root-based Claude skills stay distinct and carry only selected declarative components', () => {
  const rows = parseCatalog(
    {
      plugins: [
        {
          name: 'documents',
          source: './',
          strict: false,
          displayName: 'Documents',
          skills: ['./skills/xlsx', './skills/pdf', './skills/pdf', '../skip', './.env'],
          commands: ['./commands/write.md', './hooks/script.js'],
          agents: './agents',
          interface: { defaultPrompt: ['Review these files.', url, '/private/notes', '$API_TOKEN'] },
          env: { TOKEN: 'not-for-import' },
          hooks: { run: 'not-for-import' },
        },
        { name: 'another', source: './', skills: ['./skills/example'] },
      ],
    },
    'claude'
  )
  assert.deepEqual(rows[0].locator, { kind: 'relative', path: '' })
  assert.deepEqual(rows[0].manifest, {
    name: 'documents',
    displayName: 'Documents',
    description: '',
    skills: ['skills/xlsx', 'skills/pdf'],
    commands: ['commands/write.md'],
    agents: ['agents'],
    interface: { defaultPrompt: ['Review these files.'] },
  })
  assert.deepEqual(rows[1].manifest.skills, ['skills/example'])
})

test('remote locations pin validated revisions and support the Claude git-subdir shorthand', () => {
  const source = { source: 'git-subdir', url, path: './plugin', ref: 'release/v1.0', sha }
  const expected = { kind: 'github', repo: 'Example-Lab/agent.tools', path: 'plugin', ref: source.ref, sha }
  assert.deepEqual(read(source).locator, expected)
  const shorthand = { ...source, url: expected.repo }
  assert.deepEqual(read(shorthand).locator, expected)
  assert.equal(read(shorthand, 'codex').locator, null)
  assert.deepEqual(read({ source: 'url', url }).locator, { ...expected, path: '', ref: '', sha: '' })
  assert.deepEqual(read({ source: 'github', repo: expected.repo, sha }).locator, {
    ...expected,
    path: '',
    ref: '',
  })
  for (const bad of [
    { path: '../elsewhere' },
    { url: url + '?key=secret' },
    { sha: '123456' },
    { sha: null },
    { ref: 'a..b' },
    { ref: 'refs/heads/.bad' },
    { ref: '-option' },
    { ref: 'x.lock' },
    { ref: 'main#bad' },
    { ref: 'x//y' },
    { ref: 'x\\y' },
  ])
    assert.equal(read({ ...source, ...bad }).locator, null)
})

test('unknown and command sources are never run or exposed, and private material is dropped', () => {
  const sources = [
    { source: 'command', command: ['never-run'] },
    { source: 'npm', package: 'never-run' },
    { source: 'url', url: 'https://user:never-run@github.com/x/y' },
    { source: 'url', url: 'owner/repo' },
    '/private/never-run',
    '../never-run',
    './x/../../never-run',
    './%2e%2e/never-run',
    './.ssh/never-run',
  ]
  for (const source of sources) {
    const entry = read(source)
    assert.equal(entry.locator, null)
    assert.ok(entry.reason)
    assert.doesNotMatch(JSON.stringify(entry), /never-run/)
  }
  const data = parseCatalog(
    {
      plugins: [
        {
          name: 'safe',
          source: './',
          displayName: '/Users/demo/never-run',
          category: 'token=never-run',
          version: 'file:///never-run',
          description: 'Authorization: Bearer never-run',
          interface: { defaultPrompt: 'https://github.com/owner/never-run' },
        },
      ],
    },
    'claude'
  )
  assert.doesNotMatch(JSON.stringify(data), /never-run/)
})

test('MCP endpoints and LSP metadata cannot import process options, headers or custom commands', () => {
  const mcpServers = { 'Demo App': { type: 'http', url: 'https://demo.example.com/mcp' } }
  for (const [i, endpoint] of [
    'http://localhost/mcp',
    'https://127.0.0.1/mcp',
    'https://api.internal/mcp',
    'https://user@api.example.com',
    'https://api.example.com?secret=1',
    'https://api.example.com/#token',
    'https://demo.example.com/{tenant}',
    'https://api.example.com/Users/demo/file',
    'https://api.example.com/%2E%2E',
    'https://example.com/../private',
  ].entries())
    mcpServers['bad' + i] = { type: 'http', url: endpoint }
  mcpServers.sensitive = { ...mcpServers['Demo App'], headers: { Authorization: 'never-run' } }
  const lspServers = {
    pyright: {
      command: 'pyright-langserver',
      args: ['never-run'],
      env: { TOKEN: 'never-run' },
      extensionToLanguage: { '.py': 'python', '../bad': 'python', '.foo': 'not valid' },
    },
    clangd: { command: '/tmp/never-run', extensionToLanguage: { '.c': 'c' } },
    arbitrary: { command: 'never-run', extensionToLanguage: { '.x': 'x' } },
  }
  const [entry] = parseCatalog(
    { plugins: [{ name: 'example', source: './', lspServers, mcpServers }] },
    'claude'
  )
  assert.deepEqual(entry.manifest.mcpServers, { 'Demo App': mcpServers['Demo App'] })
  assert.deepEqual(entry.manifest.lspServers, {
    pyright: { command: 'pyright-langserver', extensionToLanguage: { '.py': 'python' } },
  })
  assert.doesNotMatch(JSON.stringify(entry), /never-run/)
})

test('catalog bounds allow 5,000 rows and reject malformed inputs', () => {
  const plugins = Array.from({ length: 5000 }, (_, i) => ({ name: 'demo-' + i, source: './local' }))
  assert.equal(parseCatalog({ plugins }, 'claude').length, 5000)
  assert.throws(() => parseCatalog({ plugins: [...plugins, plugins[0]] }, 'claude'), /5,000/)
  assert.throws(() => parseCatalog({ plugins: [] }, 'other'), /Codex/)
  assert.throws(() => parseCatalog({}, 'codex'), /catalog/)
  assert.deepEqual(parseCatalog({ plugins: [null, { name: '../x' }] }, 'codex'), [])
})
