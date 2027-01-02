const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { crc32, deflateRawSync } = require('node:zlib')
const {
  readExtension,
  readStandalone,
  parseStandalone,
  snippetsForFile,
} = require('../main/vscode-import.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-extension-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function write(file, value) {
    const dest = path.join(root, file)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const data = typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)
    fs.writeFileSync(dest, data)
    return dest
  }
  return { root, write }
}

test('unpacked extensions supply data without running code or activating tools', async (t) => {
  const { root, write } = fixture(t)
  write('package.json', {
    name: 'example',
    displayName: 'Example Pack',
    main: './never-run.cjs',
    browser: './never-run.cjs',
    contributes: {
      snippets: [{ path: './snippets/js.json', language: 'javascript' }, { path: 'misc.code-snippets' }],
      themes: [{ path: 'themes/ocean.json', label: 'Ocean' }],
      chatInstructions: [{ path: 'prompts/review.instructions.md' }],
      chatPromptFiles: [{ path: './explain.prompt.md' }, { path: './unavailable.md', when: 'isLinux' }],
      chatSkills: [{ path: 'skills/notes/SKILL.md' }],
      commands: [{ command: 'test.launch', title: 'Launch' }],
    },
  })
  write('never-run.cjs', 'throw Error("Entrypoints must not execute")')
  write(
    'snippets/js.json',
    [
      '{ // comment',
      '  "Example": {',
      '    "prefix": ["ex", "example"],',
      '    "body": ["const ${1:answer} = ${2|true,false|}", "return $1$0"],',
      '    "description": "https://example.test/a/*literal*/ // b",',
      '  }, /* trailing comma */',
      '}',
    ].join('\n')
  )
  write('misc.code-snippets', {
    All: { prefix: 'all', body: 'Hello ${1:a ${2:reader}}!' },
    Scoped: { prefix: 'py', scope: 'python, ruby', body: 'print($1)' },
  })
  write('base.json', { colors: { 'editor.background': '#AAA', 'sideBar.background': '#006f' } })
  write('themes/ocean.json', {
    include: '../base.json',
    colors: {
      'editor.background': '#12345678',
      'editor.foreground': '#fefefe',
      malicious: 'url(https://example.test/asset)',
      constructor: '#fff',
    },
  })
  write('prompts/review.instructions.md', '---\ntools: ["shell"]\n---\nCheck tests.')
  write('explain.prompt.md', 'Explain code.')
  write('skills/notes/SKILL.md', '---\nname: notes\n---\nTake notes.')
  const result = await readExtension(root)
  assert.equal(result.name, 'Example Pack')
  assert.deepEqual(result.instructions, [
    { name: 'review', instructions: 'Check tests.' },
    { name: 'explain', instructions: 'Explain code.' },
    { name: 'notes', instructions: 'Take notes.' },
  ])
  assert.deepEqual(result.themes, [
    {
      name: 'Ocean',
      colors: {
        'editor.background': '#12345678',
        'editor.foreground': '#fefefe',
        'sideBar.background': '#006f',
      },
    },
  ])
  assert.equal(result.snippets[0].prefix, 'ex')
  assert.equal(result.snippets[0].description, 'https://example.test/a/*literal*/ // b')
  assert.deepEqual(
    snippetsForFile(result.snippets, 'src/a.JS').map((s) => s.body),
    ['const answer = true\nreturn answer', 'Hello a reader!']
  )
  assert.deepEqual(
    snippetsForFile(result.snippets, 'src/a.py').map((s) => s.body),
    ['Hello a reader!', 'print()']
  )
  assert.match(result.snippets[0].body, /\$0$/)
  for (const key of ['main', 'browser', 'commands', 'chatPromptFiles with conditional activation'])
    assert.ok(result.unsupported.includes(key))
})

test('snippets expand choices and mirrors while keeping transforms inert', () => {
  const snippet = {
    languages: ['typescriptreact'],
    body: '\\$1 ${1|a\\,b,c|} ${1} ${2:word} $2 ${CLIPBOARD} ${1/foo/bar/} $0',
  }
  assert.deepEqual(snippetsForFile([snippet], 'components/view.ts'), [])
  assert.equal(
    snippetsForFile([snippet], 'components/view.tsx')[0].body,
    '$1 a,b a,b word word ${CLIPBOARD} ${1/foo/bar/} '
  )
})

test('unpacked input rejects escapes, symlinks, binary, malformed or oversized data', async (t) => {
  const { root, write } = fixture(t)
  function select(file) {
    write('package.json', { name: 'sample', contributes: { snippets: [{ path: file }] } })
    return readExtension(root)
  }
  const good = write('real/test.json', { Example: { body: 'ok' } })
  fs.symlinkSync(good, path.join(root, 'link.json'))
  fs.symlinkSync(path.dirname(good), path.join(root, 'link'))
  for (const file of ['../outside.json', '/tmp/example.json', 'C:\\file.json', '.ssh/hidden.json'])
    await assert.rejects(select(file), /path/)
  for (const file of ['link.json', 'link/test.json']) await assert.rejects(select(file), /links/)
  write('broken.json', '{"example":{,}}')
  await assert.rejects(select('broken.json'), /JSON/)
  write('broken.json', '/* unterminated')
  await assert.rejects(select('broken.json'), /comment/)
  write('broken.json', '{}\0')
  await assert.rejects(select('broken.json'), /UTF-8/)
  write('huge.json', ' '.repeat(1024 * 1024 + 1))
  await assert.rejects(select('huge.json'), /oversized/)
  write('package.json', { name: 'cycle', contributes: { themes: [{ path: 'cycle.json' }] } })
  write('cycle.json', { include: 'cycle.json' })
  await assert.rejects(readExtension(root), /nested/)
})

// Minimal in-memory fixtures containing both stored and deflated entries.
function vsix(rows) {
  const local = [],
    directory = []
  let offset = 0
  for (const [file, contents, method = 0, mode = 0x8000] of rows) {
    const name = Buffer.from(file)
    const bytes = Buffer.from(contents)
    const data = method ? deflateRawSync(bytes) : bytes
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(crc32(bytes), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(name.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(0x0314, 4)
    header.copy(record, 6, 4, 30)
    record.writeUInt16LE(mode, 40)
    record.writeUInt32LE(offset, 42)
    local.push(header, name, data)
    directory.push(record, name)
    offset += header.length + name.length + data.length
  }
  const index = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(rows.length, 8)
  end.writeUInt16LE(rows.length, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, index, end])
}

test('reads VSIX without extraction and rejects malformed, linked or oversized archives', async (t) => {
  const { root, write } = fixture(t)
  const manifest = [
    'extension/package.json',
    JSON.stringify({
      name: 'packed',
      contributes: { snippets: [{ path: 'a.json' }] },
    }),
  ]
  const snippet = ['extension/a.json', '{"Example":{"body":"Welcome"}}', 8]
  function read(bytes) {
    return readExtension(write('pack.vsix', bytes))
  }
  const good = vsix([manifest, snippet])
  const imported = await read(good)
  assert.equal(imported.name, 'packed')
  assert.equal(imported.snippets[0].body, 'Welcome')
  assert.deepEqual(fs.readdirSync(root), ['pack.vsix'])
  const corrupt = Buffer.from(good)
  corrupt[corrupt.indexOf('packed')] ^= 1
  for (const invalid of [
    corrupt,
    good.subarray(0, good.length - 1),
    vsix([manifest, manifest, snippet]),
    vsix([manifest, snippet, ['extension/../outside', 'bad']]),
    vsix([manifest, ['extension/a.json', 'link', 0, 0xa000]]),
    vsix([manifest, ['extension/a.json', 'x'.repeat(1024 * 1024 + 1), 8]]),
  ])
    await assert.rejects(read(invalid), /VSIX/)
  assert.deepEqual(fs.readdirSync(root), ['pack.vsix'])
})

test('standalone JSONC language files and global snippet collections preserve scope and text', async (t) => {
  const { write } = fixture(t)
  const python = await readStandalone(
    write('python.json', {
      Example: { prefix: 'py', body: ['print(${1:value})', '$0'] },
    })
  )
  assert.equal(python.name, 'python')
  assert.deepEqual(snippetsForFile(python.snippets, 'index.js'), [])
  assert.equal(snippetsForFile(python.snippets, 'main.py')[0].body, 'print(value)\n')
  const global = await readStandalone(
    write(
      'user.code-snippets',
      [
        '{ // collection',
        '  "Global": {"body":"always"},',
        '  "Restricted": {"body":"scoped","scope":"javascript, typescript"},',
        '}',
      ].join('\n')
    )
  )
  assert.deepEqual(
    snippetsForFile(global.snippets, 'test.ts').map((r) => r.body),
    ['always', 'scoped']
  )
  assert.deepEqual(
    snippetsForFile(global.snippets, 'test.go').map((r) => r.body),
    ['always']
  )
  const local = parseStandalone('snippets.jsonc', '{/*no language*/ "Test":{"body":"ok",},}')
  assert.deepEqual(local.snippets[0].languages, [])
  assert.equal(parseStandalone('mcp.json', '{"mcpServers":{"demo":{"command":"example"}}}'), null)
  assert.equal(parseStandalone('settings.json', '{"unrelated":true}'), null)
})

test('standalone color themes use only inline hex colors, with no include or token file reads', async (t) => {
  const { write } = fixture(t)
  const data = await readStandalone(
    write('My.color-theme.json', {
      name: 'Dusk',
      include: '../unselected.json',
      tokenColors: 'https://example.test/never.tmTheme',
      colors: {
        'editor.background': '#ddd',
        'editor.foreground': 'var(--other)',
        invalid: 'url(file:bad)',
      },
    })
  )
  assert.deepEqual(data.themes, [{ name: 'Dusk', colors: { 'editor.background': '#ddd' } }])
  assert.ok(data.unsupported.includes('External theme references'))
  assert.equal(parseStandalone('Sea-color-theme.jsonc', '{"colors":{"foreground":"#EEE"}}').name, 'Sea')
  assert.throws(() => parseStandalone('bad.color-theme.json', '{"include":"other.json"}'), /inline/)
})

test('TextMate reads only static global colors and rejects entity declarations', async (t) => {
  const { write } = fixture(t)
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict><key>name</key><string>Ink</string><key>settings</key><array>',
    '<!-- no selectors in the global entry -->',
    '<dict><key>settings</key><dict><key>foreground</key><string>#cccccc</string>',
    '<key>background</key><string>#181818</string></dict></dict>',
    '<dict><key>scope</key><string>comment</string><key>settings</key><dict>',
    '<key>foreground</key><string>#aaa</string></dict></dict>',
    '</array></dict></plist>',
  ].join('\n')
  const pack = await readStandalone(write('ink.tmTheme', plist))
  assert.deepEqual(pack.themes, [
    {
      name: 'Ink',
      colors: { 'editor.foreground': '#cccccc', 'editor.background': '#181818' },
    },
  ])
  const invalid = '<!DOCTYPE plist [<!ENTITY bad SYSTEM "file:unselected">]>' + plist
  assert.throws(() => parseStandalone('unsafe.tmTheme', invalid), /XML/)
})

test('chat agents, prompts and instructions supply Markdown without model or tool grants', async (t) => {
  const { root, write } = fixture(t)
  const file = write(
    'agents/reviewer.agent.md',
    '---\nname: Review Agent\nmodel: external\ntools: ["run"]\n---\nReview this change.'
  )
  write('package.json', {
    name: 'Agent pack',
    contributes: { chatAgents: [{ path: './agents/reviewer.agent.md' }] },
  })
  const expected = [{ name: 'Review Agent', instructions: 'Review this change.' }]
  assert.deepEqual((await readStandalone(file)).instructions, expected)
  assert.deepEqual((await readExtension(root)).instructions, expected)
  for (const ext of ['prompt', 'instructions']) {
    const item = parseStandalone('check.' + ext + '.md', '---\r\ntools: [run]\r\n---\r\nGuide.')
    assert.deepEqual(item.instructions, [{ name: 'check', instructions: 'Guide.' }])
  }
})

test('standalone data rejects links, malformed bodies, binary or oversized files', async (t) => {
  const { root, write } = fixture(t)
  const file = write('real.json', { Example: { body: 'hello' } })
  const alias = path.join(root, 'alias.json')
  fs.symlinkSync(file, alias)
  await assert.rejects(readStandalone(alias), /links/)
  await assert.rejects(readStandalone(path.join(root, 'never-open.js')), /Choose a VS Code/)
  assert.throws(() => parseStandalone('bad.code-snippets', '{"bad":{"body":[42]}}'), /body/)
  assert.throws(() => parseStandalone('bad.json', '{}\0'), /Invalid/)
  assert.throws(() => parseStandalone('big.json', ' '.repeat(1024 * 1024 + 1)), /oversized/)
})

test('Portable ZIPs use data-only plugin imports with or without an enclosing directory', async (t) => {
  const { root, write } = fixture(t)
  const { describe } = require('../main/plugin-sources.cjs')
  const plugin = JSON.stringify({
    name: 'portable',
    extensions: {
      'com.openai': {
        interface: { displayName: 'Portable test' },
        hooks: './hooks/hooks.json',
        onboardingSkill: './skills/setup/SKILL.md',
      },
    },
  })
  const config = JSON.stringify({
    mcpServers: {
      Docs: { type: 'http', url: 'https://example.com/mcp', headers: { token: 'never-include' } },
      Template: {
        type: 'http',
        url: 'https://example.com/demo',
        extensions: {
          'com.openai': { urlTemplates: ['https://example.com/{tenant}'] },
        },
      },
    },
  })
  const rows = [
    ['plugin.json', plugin],
    ['.codex-plugin/plugin.json', '{"name":"fallback"}'],
    ['skills/setup/SKILL.md', 'Set up the project', 8],
    ['commands/report.md', 'Generate a report.'],
    ['hooks/hooks.json', '{"command":"never-run"}'],
    ['mcp.json', config, 8],
    ['scripts/script.js', 'throw Error("no")'],
  ]
  const inspect = async (entries) => describe(fs.realpathSync(write('plugin.zip', vsix(entries))))
  for (const prefix of ['', 'plugin-1.1/']) {
    const data = await inspect(rows.map(([name, ...rest]) => [prefix + name, ...rest]))
    assert.equal(data.name, 'Portable test')
    assert.deepEqual(
      data.instructions.map((r) => r.name),
      ['setup', 'report']
    )
    assert.deepEqual(data.servers, [{ name: 'Docs', type: 'http', url: 'https://example.com/mcp' }])
    assert.ok(data.unsupported.includes('hooks'))
    assert.doesNotMatch(JSON.stringify(data), /never-include|never-run/)
  }
  await assert.rejects(inspect([['../skills/setup/SKILL.md', 'bad']]), /ZIP/)
  await assert.rejects(inspect([['skills/link/SKILL.md', 'linked', 0, 0xa000]]), /ZIP/)
  await assert.rejects(inspect([['SKILL.md', 'a'.repeat(600000), 8]]), /ZIP/)
  assert.deepEqual(fs.readdirSync(root), ['plugin.zip'])
})

test('chat export ZIP reads only supported JSON entries, leaving plugin ZIP limits unchanged', async (t) => {
  const { root, write } = fixture(t)
  const { importExports } = require('../main/chat-export.cjs')
  const { openArchive } = require('../main/plugin-archive.cjs')
  const payload = JSON.stringify([
    { name: 'Portable', chat_messages: [{ sender: 'human', text: 'Hello' }], extra: 'x'.repeat(1024 * 1024) },
  ])
  const file = write(
    'history.zip',
    vsix([
      ['bundle/conversations-001.json', payload, 8],
      ['bundle/credentials.json', 'private'],
      ['bundle/memories.json', '["Research"]', 8],
      ['bundle/archive.png', 'photo'],
    ])
  )
  const unsafe = write('traversal.zip', vsix([['../conversations.json', payload, 8]]))
  const archive = await openArchive(file)
  await assert.rejects(archive.read('bundle/conversations-001.json'))
  const records = []
  assert.equal(await importExports([file, unsafe], (row) => records.push(row)), 1)
  assert.deepEqual(
    records.map((row) => row.turns[0][0].text),
    ['Hello', 'Research']
  )
  assert.deepEqual(fs.readdirSync(root).sort(), ['history.zip', 'traversal.zip'])
})
