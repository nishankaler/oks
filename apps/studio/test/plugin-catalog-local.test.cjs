const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { localCatalogs, localPlugin } = require('../main/plugin-catalog-local.cjs')

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalogs-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  function put(relative, value = { name: 'Local', plugins: [] }) {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const data = typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)
    fs.writeFileSync(file, data)
    return file
  }
  return { home, put }
}

const codex = '.agents/plugins/marketplace.json'
const api = '.agents/plugins/api_marketplace.json'
const claude = '.claude-plugin/marketplace.json'

test('Only known local marketplace roots are discovered, including API and bundled catalogs', async (t) => {
  const { home, put } = fixture(t)
  const expected = [
    put(codex),
    put(claude),
    put('.codex/.tmp/plugins/' + codex),
    put('.codex/.tmp/plugins/' + api, { name: 'Available', plugins: [{ name: 'App' }] }),
    put('.codex/.tmp/bundled-marketplaces/openai-bundled/' + codex),
    put('.codex/plugins/marketplaces/team/' + codex),
    put('.claude/plugins/marketplaces/official/' + claude),
  ]
  put('unrelated/' + claude)
  put('.codex/plugins/cache/other/' + codex)
  put('marketplace.json')
  put('.claude/plugins/known_marketplaces.json', { unrelated: { installLocation: home } })
  put('.codex/config.toml', 'not a catalog')
  const { catalogs, issues } = await localCatalogs(home)
  assert.deepEqual(issues, [])
  assert.deepEqual(catalogs.map((c) => c.file).sort(), expected.sort())
  assert.equal(catalogs.filter((c) => c.host === 'claude').length, 2)
  const service = catalogs.find((c) => c.file.endsWith(api))
  assert.equal(service.root, path.join(home, '.codex/.tmp/plugins'))
  assert.equal(service.label, 'Available API')
  assert.equal(service.doc.plugins[0].name, 'App')
})

test('Picker scans are isolated and deduplicate metadata folders and files', async (t) => {
  const { home, put } = fixture(t)
  put(codex)
  const file = put('repo/' + codex)
  const other = put('repo/' + claude)
  const root = path.join(home, 'repo')
  for (const picked of [[root], [file, other], [path.dirname(file), path.dirname(other), file, file]]) {
    const { catalogs, issues } = await localCatalogs(home, picked)
    assert.equal(catalogs.length, 2)
    assert.ok(catalogs.every((c) => c.root === root))
    assert.deepEqual(issues, [])
  }
  const single = put('manual/marketplace.json', { name: 'Publisher', owner: {}, plugins: [] })
  const { catalogs } = await localCatalogs(home, [single])
  assert.equal(catalogs.length, 1)
  assert.equal(catalogs[0].root, path.dirname(single))
  assert.equal(catalogs[0].host, 'claude')
  const rejected = await localCatalogs(home, [put('.claude/settings.json'), 'relative', null])
  assert.deepEqual(rejected.catalogs, [])
  assert.ok(rejected.issues.length)
})

test('Local plugins must exist inside the repository without links', async (t) => {
  const { home, put } = fixture(t)
  put('repo/plugins/a/plugin.json')
  put('other/b/plugin.json')
  const root = path.join(home, 'repo')
  fs.symlinkSync(path.join(home, 'other'), path.join(root, 'out'))
  fs.symlinkSync(path.join(root, 'plugins'), path.join(root, 'inside'))
  assert.equal(await localPlugin(root, ''), root)
  assert.equal(await localPlugin(root, './plugins/a/'), path.join(root, 'plugins/a'))
  for (const rel of [
    'out/b',
    'inside/a',
    '../other',
    'plugins/../plugins/a',
    'plugins/a/plugin.json',
    'missing',
    'C:\\users',
    'file://other',
    home,
    null,
    undefined,
  ])
    await assert.rejects(localPlugin(root, rel), (error) => !error.message.includes(home))
  await assert.rejects(localPlugin(path.join(root, 'inside'), 'a'))
})

test('Bad catalogs and linked manifests are isolated and errors contain no private paths', async (t) => {
  const { home, put } = fixture(t)
  const valid = put('good/' + codex)
  const privateFile = put('unrelated/secret.json')
  const alias = path.join(home, 'linked')
  fs.symlinkSync(path.dirname(valid), alias)
  const direct = path.join(home, 'marketplace.json')
  fs.symlinkSync(privateFile, direct)
  const hard = path.join(home, 'api_marketplace.json')
  fs.linkSync(privateFile, hard)
  const bad = put('bad/' + claude, '{')
  const invalid = put('invalid/' + claude, Buffer.from([0xff]))
  const big = put('big/' + codex)
  fs.truncateSync(big, 4 * 1024 * 1024 + 1)
  const { catalogs, issues } = await localCatalogs(home, [
    path.join(alias, 'marketplace.json'),
    direct,
    hard,
    bad,
    invalid,
    big,
    valid,
  ])
  assert.deepEqual(
    catalogs.map((c) => c.file),
    [valid]
  )
  assert.match(issues.join(' '), /4 MB/)
  assert.match(issues.join(' '), /invalid JSON/)
  assert.ok(issues.every((text) => !text.includes('/') && !text.includes(home)))
})

test('Invalid manifests consume the same bounded read budget as valid manifests', async (t) => {
  const { home, put } = fixture(t)
  const picked = Array.from({ length: 4 }, (_, i) => {
    const file = put('bad-' + i + '/' + codex)
    fs.truncateSync(file, 4 * 1024 * 1024)
    return file
  })
  const { catalogs, issues } = await localCatalogs(home, [...picked, put('beyond/' + codex)])
  assert.deepEqual(catalogs, [])
  assert.match(issues.join(' '), /16 MB/)
})

test('Many marketplace folders yield at most 128 catalogs', async (t) => {
  const { home, put } = fixture(t)
  for (let i = 0; i < 129; i++) put('.claude/plugins/marketplaces/item-' + i + '/' + claude)
  const { catalogs, issues } = await localCatalogs(home)
  assert.equal(catalogs.length, 128)
  assert.match(issues.join(' '), /128/)
})
