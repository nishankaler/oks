const test = require('node:test')
const assert = require('node:assert/strict')
const { readContributions, languageForFile, snippetsForFile } = require('../main/vscode-import.cjs')

function pack(contributes, files = {}, reads = []) {
  const entries = { ...files, 'package.json': JSON.stringify({ name: 'Sample', contributes }) }
  return readContributions(async (file) => {
    reads.push(file)
    if (!Object.hasOwn(entries, file)) throw Object.assign(Error('Missing file'), { code: 'ENOENT' })
    return Buffer.from(entries[file])
  })
}

test('language metadata and JSONC comments enable custom scopes without loading grammar files', async () => {
  const reads = []
  const result = await pack(
    {
      languages: [
        {
          id: 'OrbitScript',
          aliases: ['Orbit Script', 'Orbit'],
          extensions: ['.orbitx'],
          filenames: ['Orbitfile'],
          configuration: './syntax/language.jsonc',
          firstLine: 'ignored',
          filenamePatterns: ['**/*.other'],
        },
      ],
      snippets: [{ path: 'snippets.json' }],
      grammars: [{ language: 'OrbitScript', path: 'never-load.json' }],
    },
    {
      'syntax/language.jsonc': [
        '{ // use only the marker',
        '  "comments": { "lineComment": "%%", "blockComment": ["/*", "*/"], },',
        '  "wordPattern": "never compiled",',
        '}',
      ].join('\n'),
      'snippets.json': JSON.stringify({
        Local: { scope: 'orbitscript', body: 'show(${1:item})' },
        Alias: { scope: 'orbit', body: 'by alias' },
        Global: { body: 'everywhere' },
      }),
    },
    reads
  )
  assert.deepEqual(reads, ['package.json', 'snippets.json', 'syntax/language.jsonc'])
  assert.deepEqual(result.languages, [
    {
      id: 'orbitscript',
      name: 'Orbit Script',
      aliases: ['Orbit Script', 'Orbit'],
      extensions: ['.orbitx'],
      filenames: ['Orbitfile'],
      lineComment: '%%',
    },
  ])
  assert.ok(result.unsupported.includes('grammars'))
  assert.equal(languageForFile(result.languages, 'src/unknown.other'), null)
  for (const file of ['src/MAIN.ORBITX', 'src/Orbitfile']) {
    assert.equal(languageForFile(result.languages, file).lineComment, '%%')
    assert.deepEqual(
      snippetsForFile(result.snippets, file, result.languages).map((s) => s.body),
      ['show(item)', 'by alias', 'everywhere']
    )
  }
  assert.deepEqual(
    snippetsForFile(result.snippets, 'a.py', result.languages).map((s) => s.name),
    ['Global']
  )
})

test('basenames take priority over compound suffixes, then first installed wins ties', () => {
  const rows = [
    { id: 'plain', extensions: ['.xyz'] },
    { id: 'compound', extensions: ['.query.xyz'] },
    { id: 'tie', extensions: ['.query.xyz'] },
    { id: 'literal', filenames: ['config.query.xyz'] },
  ]
  assert.equal(languageForFile(rows, 'src/file.xyz').id, 'plain')
  assert.equal(languageForFile(rows, 'src/main.query.xyz').id, 'compound')
  assert.equal(languageForFile(rows, 'src/config.query.xyz').id, 'literal')
  assert.equal(languageForFile(rows, 'src/config.query.xyz.bak'), null)
  assert.equal(languageForFile(undefined, 'src/file.xyz'), null)
})

test('built-in snippet associations stay active, including when a pack claims a known suffix', () => {
  const rows = [{ id: 'other', extensions: ['.js', '.go'], filenames: ['Makefile'], lineComment: '!' }]
  for (const file of ['demo.js', 'main.go', 'Makefile']) assert.equal(languageForFile(rows, file), null)
  const snippets = ['javascript', 'js', 'other'].map((id) => ({ body: id, languages: [id] }))
  assert.deepEqual(snippetsForFile(snippets, 'demo.js', rows), snippetsForFile(snippets, 'demo.js'))
  assert.deepEqual(
    snippetsForFile(snippets, 'demo.js', rows).map((s) => s.body),
    ['javascript', 'js']
  )
})

test('incomplete configurations retain safe associations and cannot supply executable markers', async () => {
  const reads = []
  const result = await pack(
    {
      languages: [
        { id: 'no-config', extensions: ['.nx'] },
        { id: 'missing', extensions: ['.mx'], configuration: 'missing.json' },
        { id: 'invalid', filenames: ['ConfigX'], configuration: 'broken.json' },
        { id: 'unsafe', extensions: ['.ux', '*.bad'], configuration: 'unsafe.json' },
        { id: 'duplicate', extensions: ['.dx'], configuration: './unsafe.json' },
        { id: 'skip', extensions: ['.sx'], configuration: 'never.js' },
        { id: 'invalid id', extensions: ['.bad'] },
        { id: 'patterns', filenames: ['../escape', 'a*b', 'a/b', '..'] },
        { id: 'guarded', when: 'enabled', extensions: ['.guard'] },
        null,
      ],
    },
    { 'broken.json': '{', 'unsafe.json': '{"comments":{"lineComment":"call()"}}' },
    reads
  )
  assert.deepEqual(reads, ['package.json', 'missing.json', 'broken.json', 'unsafe.json'])
  assert.equal(result.languages.length, 6)
  assert.ok(result.languages.every((row) => row.lineComment === ''))
  assert.equal(languageForFile(result.languages, 'file.bad'), null)
  assert.equal(languageForFile(result.languages, 'file.guard'), null)
  assert.ok(result.unsupported.includes('Unsupported line comment marker'))
  for (const lineComment of ['x', '/* text */', '#\n', '/////', {}, ['//']]) {
    const row = { id: 'demo', extensions: ['.demo'], lineComment }
    assert.equal(languageForFile([row], 'file.demo').lineComment, '')
  }
})

test('language configs cannot escape the package, suppress read failures or exceed declared limits', async () => {
  const language = { id: 'orbit', extensions: ['.orb'] }
  for (const configuration of ['../outside.json', '/absolute.json', '.ssh/file.json', 'https://x/a.json']) {
    const reads = []
    await assert.rejects(pack({ languages: [{ ...language, configuration }] }, {}, reads), /path/)
    assert.deepEqual(reads, ['package.json'])
  }
  const manifest = {
    name: 'Example',
    contributes: { languages: [{ ...language, configuration: 'x.json' }] },
  }
  await assert.rejects(
    readContributions(async (file) => {
      if (file === 'package.json') return Buffer.from(JSON.stringify(manifest))
      throw Error('Extension links are not supported.')
    }),
    /links/
  )
  await assert.rejects(pack({ languages: Array(129).fill(language) }), /language contributions/)
  assert.equal((await pack({})).languages, undefined)
})
