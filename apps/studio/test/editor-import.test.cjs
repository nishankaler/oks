const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseSync } = require('node:sqlite')
const { EditorImports } = require('../main/editor-import.cjs')

test('editor import adds chosen projects and secret-free connections without starting them', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-editors-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const support = path.join(home, 'support')
  const state = path.join(support, 'Cursor/User/globalStorage')
  const roots = ['one', 'two words'].map((name) => path.join(home, name))
  for (const dir of [...roots, state, path.join(home, '.cursor')]) fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(state, 'state.vscdb'))
  db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB)')
  db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run(
    'history.recentlyOpenedPathsList',
    JSON.stringify({
      entries: [
        ...roots.map((root) => ({ folderUri: pathToFileURL(root).href })),
        { folderUri: 'file:///missing/project' },
        { folderUri: 'vscode-remote://ssh-remote+host/app' },
        { fileUri: 'file:///tmp/a.txt' },
      ],
    })
  )
  db.close()
  fs.writeFileSync(
    path.join(home, '.cursor/mcp.json'),
    `{
      // Cursor accepts comments.
      "mcpServers": {
        "docs": { "url": "https://mcp.example.com/mcp" },
        "local": { "command": "npx", "args": ["-y", "some-server"] },
        "private": { "command": "npx", "env": { "API_KEY": "hidden-value" } },
        "argument": { "command": "npx", "args": ["--api-key", "hidden-value"] },
      },
    }`
  )
  const opened = [],
    added = []
  const imports = new EditorImports({
    home,
    support,
    library: {
      data: { projects: [{ root: roots[1] }] },
      open: (root, options) => opened.push([root, options]),
    },
    connections: {
      list: () => [],
      importDisabled: (rows) => added.push(...rows.map((row) => ({ ...row, disabled: true }))),
    },
  })
  const scan = imports.scan()
  assert.equal(scan.editors.length, 1)
  const [cursor] = scan.editors
  assert.deepEqual(
    cursor.projects.map((p) => [p.root, p.existing]),
    [
      [roots[0], false],
      [roots[1], true],
    ]
  )
  assert.deepEqual(
    cursor.servers.map((s) => [s.name, !!s.manual]),
    [
      ['docs', false],
      ['local', false],
      ['private', true],
      ['argument', true],
    ]
  )
  assert.doesNotMatch(JSON.stringify(scan), /hidden-value/)
  assert.throws(() => imports.apply('stale', [cursor.projects[0].id]), /Scan/)
  imports.apply(scan.token, [cursor.projects[0].id, ...cursor.servers.map((s) => s.id)])
  assert.deepEqual(opened, [[roots[0], { select: false }]])
  assert.deepEqual(
    added.map((row) => row.name),
    ['docs', 'local', 'private', 'argument']
  )
  assert.ok(added.slice(2).every((row) => row.disabled))
  assert.doesNotMatch(JSON.stringify(added), /hidden-value/)
})

test('editor import reports unreadable settings and skips missing editors', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-editors-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const options = {
    home,
    support: home,
    library: { data: { projects: [] } },
    connections: { list: () => [] },
  }
  assert.deepEqual(new EditorImports(options).scan().editors, [])
  fs.mkdirSync(path.join(home, 'Code/User'), { recursive: true })
  fs.writeFileSync(path.join(home, 'Code/User/mcp.json'), '{ broken')
  assert.deepEqual(new EditorImports(options).scan().editors[0].problems, ['connections'])
})
