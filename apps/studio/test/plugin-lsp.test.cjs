const test = require('node:test')
const assert = require('node:assert/strict')
const { languageSuggestions, matchingLanguageServers } = require('../main/plugin-lsp.cjs')

test('Language plugin maps keep declarative data and drop all launch settings', () => {
  const extensionToLanguage = { '.ts': 'typescript', '.tsx': 'typescriptreact' }
  const config = {
    typescript: {
      command: 'typescript-language-server',
      args: ['--stdio', 'secret'],
      env: { TOKEN: 'private' },
      hooks: { start: 'never' },
      initializationOptions: { key: 'sensitive' },
      extensionToLanguage,
    },
  }
  const expected = [{ name: 'typescript', command: 'typescript-language-server', extensionToLanguage }]
  assert.deepEqual(languageSuggestions(config), expected)
  assert.deepEqual(languageSuggestions({ lspServers: config }), expected)
  const result = languageSuggestions(config)
  extensionToLanguage['.ts'] = 'changed'
  assert.equal(result[0].extensionToLanguage['.ts'], 'typescript')
})

test('Skip unsupported commands, credentials, scripts, templates and malformed declarations', () => {
  const entry = (command) => ({ command, extensionToLanguage: { '.go': 'go' } })
  for (const command of [
    null,
    {},
    ['gopls'],
    'gopls serve',
    './gopls',
    '/bin/gopls',
    'bin\\gopls',
    'npx',
    'node',
    'bash',
    'python3',
    'start.sh',
    'run.js',
    'gopls;id',
    'openkey_p1.private',
    'ghp_example',
    'API_KEY',
    'gopls\n',
    'a'.repeat(65),
    '$HOME',
    '$' + '{PLUGIN_ROOT}/gopls',
    'a\u202eb',
  ])
    assert.deepEqual(languageSuggestions({ go: entry(command) }), [])
  for (const data of [null, [], 'config.json', { lspServers: './.lsp.json' }, { go: [] }])
    assert.deepEqual(languageSuggestions(data), [])
  assert.deepEqual(
    languageSuggestions({
      'unsafe name': entry('gopls'),
      github_pat_example: entry('gopls'),
      remote: { ...entry('gopls'), transport: 'socket' },
      missing: { command: 'gopls' },
      invalid: { command: 'gopls', extensionToLanguage: { '*': 'go', '.go': 'go\n' } },
      go: {
        command: 'gopls',
        transport: 'stdio',
        extensionToLanguage: {
          '.go': 'go',
          '.md': '../other',
          '.token': 'private',
          './bad': 'bad',
          '.xx': 'ok_live_p1.private',
        },
      },
    }),
    [{ name: 'go', command: 'gopls', extensionToLanguage: { '.go': 'go' } }]
  )
})

test('Suggestions match exact extension case, prefer compound suffixes and recheck stored packs', () => {
  const rows = [
    {
      name: 'clangd',
      command: 'clangd',
      packName: 'C++ plugin',
      extensionToLanguage: { '.c': 'c', '.C': 'cpp', '.gen.c': 'generated' },
    },
  ]
  assert.deepEqual(matchingLanguageServers(rows, 'src/test.C'), [
    { name: 'clangd', command: 'clangd', languageId: 'cpp', packName: 'C++ plugin' },
  ])
  assert.equal(matchingLanguageServers(rows, 'abc.c')[0].languageId, 'c')
  assert.equal(matchingLanguageServers(rows, 'abc.gen.c')[0].languageId, 'generated')
  assert.deepEqual(matchingLanguageServers(rows, 'folder.c/test.txt'), [])
  assert.deepEqual(matchingLanguageServers(undefined, 'test.c'), [])
  rows[0].command = '/bin/sh'
  assert.deepEqual(matchingLanguageServers(rows, 'abc.c'), [])
})

test('Bound server and association counts in a plugin', () => {
  const mapping = Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['.ext' + i, 'go']))
  const data = Object.fromEntries(
    Array.from({ length: 110 }, (_, i) => [
      'server' + i,
      { command: 'gopls', extensionToLanguage: mapping },
    ])
  )
  const rows = languageSuggestions(data)
  assert.equal(rows.length, 100)
  assert.equal(Object.keys(rows[0].extensionToLanguage).length, 64)
})
