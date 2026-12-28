const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PluginCatalog } = require('../main/plugin-catalog.cjs')
const { PluginPacks } = require('../main/plugin-packs.cjs')
const { parseCatalog } = require('../main/plugin-catalog-schema.cjs')
const bundled = require('../main/plugin-catalogs.json')
const { serialize, compact, sources } = require('../scripts/refresh-plugin-catalogs.cjs')
const sha = 'a'.repeat(40),
  later = 'b'.repeat(40)
function fixture(t, github = {}, bundled = []) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-markets-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const packs = new PluginPacks(dir, dir)
  const open = () => new PluginCatalog(dir, dir, { github, bundled })
  const catalog = (packs._catalog = open())
  function put(key, data) {
    const file = path.join(dir, key)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
    return file
  }
  return { dir, packs, catalog, open, put }
}

test('The offline index represents every bundled listing and keeps different publishers separate', async (t) => {
  const { catalog } = fixture(
    t,
    {
      revision() {
        assert.fail('Unexpected lookup')
      },
    },
    bundled
  )
  const { rows, markets } = catalog.list()
  assert.equal(sources.length, bundled.length)
  assert.equal(markets.length, bundled.length)
  assert.deepEqual(JSON.parse(serialize(bundled)), bundled)
  assert.ok(rows.length > 2000)
  for (const [i, record] of bundled.entries()) {
    assert.equal(markets[i].count, record.doc.plugins.length)
    assert.equal(record.repo, sources[i].repo)
    assert.equal(record.path, sources[i].path)
    const actual = rows.flatMap((r) => r.variants || [r]).filter((r) => r.marketIds.includes(markets[i].id))
    assert.deepEqual(
      actual.map((r) => r.name).sort(),
      parseCatalog(record.doc, record.host)
        .map((r) => r.name)
        .sort()
    )
    for (const view of actual) assert.deepEqual(catalog.lookup(view.id).view, view)
  }
  assert.equal(rows.find((r) => r.name === 'game-studio' && r.host === 'codex').marketIds.length, 2)
  const linear = rows.filter((r) => r.name === 'linear')
  assert.equal(linear.length, 1)
  assert.equal(new Set(linear[0].variants.map((r) => r.host)).size, 2)
  for (const row of rows.filter((r) => r.variants)) {
    assert.equal(row.id, row.variants[0].id)
    assert.deepEqual(
      row.aliases,
      row.variants.map((r) => r.id)
    )
    assert.deepEqual(new Set(row.marketIds), new Set(row.variants.flatMap((r) => r.marketIds)))
  }
  // The research connector and the multi-model advisor have the same slug.
  assert.equal(rows.filter((r) => r.name === 'consensus').length, 2)
  assert.equal(rows.filter((r) => r.name === 'operations').length, 2)
  const alias = rows.find((r) => r.name === 'agentiqa')
  assert.ok(alias.variants.some((r) => r.name === 'agentiqa-plugin'))
  const aws = rows.find((r) => r.name === 'aws-core')
  assert.ok(new Set(aws.variants.map((r) => r.revision).filter(Boolean)).size > 1)
  const unavailable = rows.find((r) => r.name === 'xcode' && r.reason)
  assert.ok(unavailable)
  await assert.rejects(catalog.inspect(unavailable.id), /command/i)
  await assert.rejects(catalog.inspect('file:///tmp/random'), /changed/)
  await assert.rejects(catalog.remove(markets[0].id), /Only added/)
})

test('Bundling excludes hook commands, MCP headers and unrelated properties', () => {
  const input = {
    name: 'example',
    plugins: [
      {
        name: 'safe',
        source: { source: 'command', command: 'ignored' },
        hooks: 'ignored',
        lspServers: { x: { command: 'clangd', args: ['ignored'], extensionToLanguage: { '.c': 'c' } } },
        mcpServers: { x: { type: 'http', url: 'https://example.org/mcp', headers: { foo: 'ignored' } } },
      },
    ],
  }
  const data = compact(input)
  assert.ok(!JSON.stringify(data).includes('ignored'))
  assert.equal(data.plugins[0].lspServers.x.command, 'clangd')
})

test('Local catalog entries scope skills to selected folders and never return local paths to the renderer', async (t) => {
  const { catalog, dir, put, packs, open } = fixture(t)
  const root = '.claude/plugins/marketplaces/team/'
  const manifest = put(root + '.claude-plugin/marketplace.json', {
    name: 'Team',
    owner: { name: 'Studio' },
    plugins: [
      { name: 'solo', source: './', strict: false, skills: ['./skills/right'] },
      { name: 'project', source: './other' },
      { name: 'dangling', source: './missing' },
      { name: 'secret', source: '../else' },
      { name: 'disabled', source: './', disabled: true },
      { name: 'hidden', source: './', hidden: true },
    ],
  })
  put(root + 'skills/right/SKILL.md', 'Keep this')
  put(root + 'skills/right/references/extra.md', 'Extra material')
  put(root + 'skills/wrong/SKILL.md', 'Unrelated')
  put(root + 'AGENTS.md', 'Unrelated')
  put(root + 'other/commands/demo.md', 'Use this')
  const result = await catalog.scan()
  assert.equal(result.rows.length, 5)
  assert.ok(!JSON.stringify(result).includes(dir))
  const id = (name) => result.rows.find((r) => r.name === name).id
  const single = await packs.inspectCatalog(id('solo'))
  assert.deepEqual(
    single.instructions.map((s) => s.instructions),
    ['Keep this']
  )
  assert.equal(single.catalog.name, 'solo')
  const preview = await packs.reviewBatch(
    result.rows.map((r) => r.id),
    true
  )
  assert.deepEqual(
    preview.rows.map((r) => r.name),
    ['solo', 'project']
  )
  assert.equal(preview.skipped.length, 3)
  put(root + 'skills/right/SKILL.md', 'Edited after preview')
  assert.equal(
    await packs.importBatch({ token: preview.token, ids: [single.id] }, async () => false),
    false
  )
  assert.equal(packs.list().length, 0)
  assert.equal(await packs.install(single.token, async () => true), true)
  assert.equal(packs.installed(single.id).instructions[0].instructions, 'Keep this')
  await assert.rejects(
    packs.importBatch({ token: preview.token, ids: [single.id] }, async () => true),
    /changed/
  )
  assert.equal((await catalog.scan([manifest])).rows.length, 5)
  assert.equal(open().list().rows.length, 0)
  await catalog.remove(result.markets[0].id)
  assert.equal(catalog.list().rows.length, 0)
  assert.equal(packs.list().length, 1)
})

test('Codex default and API lists refresh together. Failed refresh keeps the previous index usable offline', async (t) => {
  let current = sha,
    lookups = 0,
    offline = false
  const github = {
    async revision() {
      lookups++
      if (offline) throw Object.assign(Error('Offline'), { code: 'GITHUB' })
      return current
    },
    async manifest(_repo, _sha, file) {
      return {
        name: 'Studio',
        plugins: [
          {
            name: 'same',
            description: 'a'.repeat(1599) + ' next word',
            source: { source: 'local', path: './plugins/same' },
            hooks: 'ignored',
            interface: { defaultPrompt: ['Start'] },
          },
          ...(file.includes('api_')
            ? [{ name: 'second', source: { source: 'local', path: './plugins/second' } }]
            : []),
        ],
      }
    },
  }
  const { open, catalog, dir } = fixture(t, github)
  await assert.rejects(
    catalog.add({ host: 'codex', repo: 'https://user:password@example.org/owner/project' })
  )
  assert.equal(lookups, 0)
  const initial = await catalog.add({ host: 'codex', repo: 'org/repo' })
  assert.equal(initial.markets.length, 2)
  assert.equal(initial.rows.length, 2)
  assert.equal(initial.rows[0].marketIds.length, 2)
  const stable = initial.rows[0].id
  assert.equal(initial.rows[0].description, 'a'.repeat(1599))
  assert.deepEqual(open().list().rows, initial.rows)
  assert.ok(!fs.readFileSync(path.join(dir, 'plugin-marketplaces.json'), 'utf8').includes('ignored'))
  current = later
  const updated = await catalog.refresh()
  assert.equal(lookups, 2)
  assert.equal(updated.rows[0].revision, later)
  assert.equal(updated.rows[0].id, stable)
  offline = true
  const result = await open().refresh()
  assert.equal(result.issues.length, 1)
  assert.deepEqual(result.rows, updated.rows)
  assert.equal((await catalog.remove(initial.markets[0].id)).markets.length, 1)
  assert.equal(open().list().markets.length, 1)
})

test('One local review imports a complete checked set, freezes contents, and expires after approval', async (t) => {
  const { put, packs, dir, catalog } = fixture(t)
  const entries = Array.from({ length: 180 }, (_, i) => ({
    name: 'tool-' + i,
    source: { source: 'local', path: './plugins/pack-' + i },
  }))
  const home = '.codex/.tmp/plugins/'
  put(home + '.agents/plugins/marketplace.json', { name: 'example', plugins: entries })
  for (let i = 0; i < entries.length; i++)
    put(home + 'plugins/pack-' + i + '/skills/use/SKILL.md', 'Example ' + i)
  const ids = (await catalog.scan()).rows.map((p) => p.id)
  assert.equal(ids.length, 180)
  const { token, rows, skipped } = await packs.reviewBatch(ids, true)
  assert.equal(rows.length, 180)
  assert.equal(skipped.length, 0)
  const id = ids[0]
  const before = packs.batchPreview({ token, id })
  assert.equal(before.instructions[0].instructions, 'Example 0')
  assert.throws(() => packs.batchPreview({ token, id: 'unknown' }), /expired/)
  assert.throws(() => packs.batchPreview({ token: 'other', id }), /expired/)
  put(home + 'plugins/pack-0/skills/use/SKILL.md', 'Changed')
  assert.equal(await packs.importBatch({ token, ids }, async () => true), true)
  assert.throws(() => packs.batchPreview({ token, id }), /expired/)
  const saved = new PluginPacks(dir, dir)
  assert.equal(saved.list().length, 180)
  assert.equal(saved.installed(id).instructions[0].instructions, 'Example 0')
  assert.equal(saved.languageServers().length, 0)
  await assert.rejects(packs.reviewBatch(Array(1025).fill(id), true), /1024/)
})

test('A public preview cannot supply arbitrary paths and limits large selections before downloading', async (t) => {
  let requests = 0
  const { catalog, packs } = fixture(
    t,
    {
      open() {
        requests++
      },
    },
    bundled
  )
  const many = catalog
    .list()
    .rows.filter((r) => r.remote)
    .slice(0, 13)
  await assert.rejects(
    packs.reviewBatch(
      many.map((r) => r.id),
      true
    ),
    /12 GitHub/
  )
  await assert.rejects(packs.inspectCatalog({ id: many[0].id, path: '/tmp/other' }), /changed/)
  await assert.rejects(packs.inspectCatalog('bad'), /changed/)
  assert.equal(requests, 0)
})

test('Local titles and page artwork use only bounded files in the approved marketplace folder', async (t) => {
  const { catalog, put, dir } = fixture(t)
  const root = '.codex/.tmp/plugins/'
  const names = ['valid', 'external', 'invalid', 'link', 'wrong', 'unsafe']
  put(root + '.agents/plugins/marketplace.json', {
    name: 'demo',
    plugins: names.map((name) => ({ name, source: { source: 'local', path: './plugins/' + name } })),
  })
  for (const name of names) {
    const prefix = root + 'plugins/' + name + '/'
    const icon =
      name === 'external'
        ? 'https://example.org/logo.png'
        : name === 'wrong'
          ? '../../file.png'
          : './assets/brand.svg'
    put(prefix + '.codex-plugin/plugin.json', {
      name,
      interface: { displayName: 'Demo ' + name, logo: icon },
    })
    const target = put(
      prefix + 'assets/brand.svg',
      name === 'unsafe'
        ? '<svg><script src="https://example.com"/></svg>'
        : name === 'invalid'
          ? 'not an image'
          : '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'
    )
    if (name === 'link') {
      fs.unlinkSync(target)
      fs.symlinkSync(put('other.svg', '<svg><path/></svg>'), target)
    }
  }
  const scanned = await catalog.scan()
  const ids = scanned.rows.map((x) => x.id)
  assert.equal(scanned.rows[0].title, 'Demo valid')
  assert.ok(!JSON.stringify(scanned).includes(dir))
  assert.ok(!JSON.stringify(scanned).includes('example.org'))
  const logos = await catalog.artwork(ids)
  assert.deepEqual(Object.keys(logos), [ids[0]])
  assert.match(logos[ids[0]], /^data:image\/svg\+xml;base64,/)
  await assert.rejects(catalog.artwork([...ids, ...ids, ...ids]), /one page/)
  await assert.rejects(catalog.artwork(['file.png']), /changed/)
})

for (const host of ['claude', 'codex'])
  test(
    host + ' standalone plugin roots can be added, inspected, refreshed offline and removed',
    async (t) => {
      const visited = []
      let revision = sha
      const file = '.' + host + '-plugin/plugin.json'
      const data = {
        name: 'one',
        version: '1.0',
        interface: {
          displayName: 'Standalone tool',
          shortDescription: 'Single repository plugin',
          defaultPrompt: 'Start with this tool.',
        },
        source: '../ignored',
        hooks: 'never-run',
        env: { KEY: 'never-cache' },
      }
      const github = {
        revision: async () => revision,
        async manifest(repo, rev, rel) {
          assert.equal(repo, 'publisher/tool')
          assert.equal(rev, revision)
          visited.push(rel)
          if (rel !== file) throw Object.assign(Error('Missing'), { code: 'ENOENT' })
          return data
        },
        async open(options) {
          assert.deepEqual(options, { repo: 'publisher/tool', sha: revision, path: '' })
          return {
            entries: () => [],
            async read(rel) {
              if (rel === file) return Buffer.from(JSON.stringify(data))
              throw Object.assign(Error('Missing'), { code: 'ENOENT' })
            },
          }
        },
      }
      const { open, catalog, dir } = fixture(t, github)
      const { rows, markets } = await catalog.add({ host, repo: 'publisher/tool' })
      assert.equal(visited.length, host === 'claude' ? 2 : 3)
      assert.equal(visited.at(-1), file)
      assert.equal(rows.length, 1)
      assert.equal(rows[0].title, 'Standalone tool')
      assert.equal(rows[0].description, 'Single repository plugin')
      assert.equal(rows[0].location, '')
      assert.equal(rows[0].revision, sha)
      const pack = await open().inspect(rows[0].id)
      assert.deepEqual(pack.starters, ['Start with this tool.'])
      assert.equal(pack.catalog.revision, sha)
      assert.ok(pack.unsupported.includes('hooks'))
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, 'plugin-marketplaces.json'), 'utf8'),
        /never-cache|never-run|ignored|Start with this tool/
      )
      revision = later
      await catalog.refresh(markets[0].id)
      assert.equal(open().list().rows[0].revision, later)
      assert.equal(open().list().rows[0].id, rows[0].id)
      await catalog.remove(markets[0].id)
      assert.equal(open().list().rows.length, 0)
    }
  )

test('Missing or invalid repositories do not become installed plugins or mask failed marketplace requests', async (t) => {
  const { catalog, open } = fixture(t, {
    revision: async () => sha,
    async manifest(repo, rev, file) {
      if (repo === 'team/bad') {
        assert.equal(file, '.claude-plugin/marketplace.json')
        throw Error('Unavailable')
      }
      if (repo === 'team/invalid' && file.endsWith('/plugin.json')) return { name: '../other' }
      throw Object.assign(Error('Missing'), { code: 'ENOENT' })
    },
  })
  await assert.rejects(catalog.add({ repo: 'team/empty', host: 'codex' }), /marketplace or root plugin/)
  await assert.rejects(catalog.add({ repo: 'team/invalid', host: 'claude' }), /usable listings/)
  await assert.rejects(catalog.add({ repo: 'team/bad', host: 'claude' }), /Unavailable/)
  assert.equal(open().list().rows.length, 0)
})

test('Offline snapshots preserve disabled and command-only reasons and never widen an invalid skills selection', async (t) => {
  const { catalog, open } = fixture(t, {
    revision: async () => sha,
    async manifest() {
      return {
        plugins: [
          { name: 'disabled', source: './', disabled: true },
          { name: 'command-only', source: { source: 'command', command: ['never-run'] } },
          { name: 'empty', source: './', skills: ['../rejected'] },
        ],
      }
    },
    async open() {
      return {
        entries: () => [],
        async read(rel) {
          if (rel === 'AGENTS.md') return Buffer.from('Wrong scope')
          throw Object.assign(Error('Absent'), { code: 'ENOENT' })
        },
      }
    },
  })
  const { rows } = await catalog.add({ repo: 'team/repo', host: 'claude' })
  assert.match(rows[0].reason, /disabled/i)
  assert.match(rows[1].reason, /command/i)
  const saved = open()
  assert.deepEqual(saved.list().rows, rows)
  assert.deepEqual((await saved.inspect(rows[2].id)).instructions, [])
})

const claudeMarket = '.claude-plugin/marketplace.json'
const codexMarket = '.agents/plugins/marketplace.json'
const apiMarket = '.agents/plugins/api_marketplace.json'
const missing = () => Object.assign(Error('Missing'), { code: 'ENOENT' })

function virtualPlugin(files) {
  return {
    entries: () => [],
    async read(file) {
      if (!Object.hasOwn(files, file)) throw missing()
      const data = files[file]
      return Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))
    },
  }
}

test('Automatic detection groups both formats and preserves the selected source across imports and updates', async (t) => {
  const requests = []
  let revision = sha
  const { catalog, open, packs } = fixture(t, {
    revision: async () => revision,
    async manifest(repo, rev, file) {
      requests.push(file)
      assert.equal(rev, revision)
      assert.equal(repo, 'vendor/tools')
      if (file === apiMarket) throw missing()
      return { plugins: [{ name: 'editor', source: './plugins/editor' }] }
    },
    async open({ repo, path, sha }) {
      assert.equal(repo, 'vendor/tools')
      assert.equal(path, 'plugins/editor')
      return virtualPlugin({
        '.claude-plugin/plugin.json': { interface: { defaultPrompt: 'First manifest' } },
        '.codex-plugin/plugin.json': { interface: { defaultPrompt: 'Other ' + sha } },
      })
    },
  })
  const initial = await catalog.add({ repo: 'vendor/tools' })
  assert.deepEqual(requests, [claudeMarket, codexMarket, apiMarket])
  assert.equal(initial.rows.length, 1)
  const [first, chosen] = initial.rows[0].variants
  assert.deepEqual((await catalog.inspect(first.id)).starters, ['First manifest'])
  const preview = await packs.inspectCatalog(chosen.id)
  assert.equal(preview.id, chosen.id)
  assert.equal(preview.catalog.location, 'plugins/editor')
  assert.equal(preview.catalog.marketId, chosen.marketIds[0])
  assert.deepEqual(preview.starters, ['Other ' + sha])
  await packs.install(preview.token, () => true)
  // A previously imported secondary listing still matches its own update.
  const saved = open()
  assert.deepEqual(saved.list().rows, initial.rows)
  packs._catalog = saved
  revision = later
  const { rows } = await saved.refresh(chosen.marketIds[0])
  const installed = packs.list()[0]
  const match = rows.find((row) => row.aliases?.includes(installed.id))
  assert.equal(match.id, first.id)
  assert.equal(match.revision, sha)
  assert.equal(match.variants.find((v) => v.id === installed.id).revision, later)
  const batch = await packs.reviewBatch([installed.id], true)
  assert.deepEqual(packs.batchPreview({ token: batch.token, id: installed.id }).starters, [
    'Other ' + later,
  ])
  await packs.importBatch({ token: batch.token, ids: [installed.id] }, () => true)
  assert.equal(packs.list().length, 1)
  assert.equal(packs.installed(chosen.id).catalog.revision, later)
  const remaining = await saved.remove(first.marketIds[0])
  assert.equal(remaining.rows[0].id, installed.id)
  assert.throws(() => saved.lookup(first.id), /changed/)
})

test('Only another manifest at the same pinned source may fill an empty preview', async (t) => {
  const opened = []
  const { catalog, packs } = fixture(t, {
    revision: async () => sha,
    async manifest(repo, _, file) {
      if (file === apiMarket) throw missing()
      const alternate = file === codexMarket
      return {
        plugins: [
          { name: 'empty', source: './empty' },
          {
            name: 'pinned',
            source: { source: 'github', repo: 'vendor/pinned', sha: alternate ? later : sha },
          },
          { name: 'scoped', source: './scoped', ...(alternate ? {} : { skills: [] }) },
          { name: 'disabled', source: './disabled', disabled: !alternate },
        ],
      }
    },
    async open({ repo, sha, path }) {
      opened.push([repo, sha, path])
      return virtualPlugin({
        '.claude-plugin/plugin.json': { name: 'Empty', hooks: 'never-run' },
        '.codex-plugin/plugin.json': { interface: { defaultPrompt: 'Ready' } },
      })
    },
  })
  const { rows } = await catalog.add({ repo: 'vendor/tools' })
  const empty = rows.find((r) => r.name === 'empty')
  const result = await packs.reviewBatch([empty.id], true)
  assert.equal(result.skipped.length, 0)
  const pack = packs.batchPreview({ token: result.token, id: empty.id })
  assert.deepEqual(pack.starters, ['Ready'])
  assert.equal(pack.catalog.marketId, empty.variants[1].marketIds[0])
  assert.ok(pack.unsupported.includes('hooks'))
  const pinned = rows.find((r) => r.name === 'pinned')
  assert.deepEqual((await catalog.inspect(pinned.id)).starters, [])
  assert.ok(!opened.some(([, revision]) => revision === later))
  const explicit = await catalog.inspect(pinned.variants[1].id)
  assert.deepEqual(explicit.starters, ['Ready'])
  assert.equal(explicit.catalog.revision, later)
  const scoped = rows.filter((r) => r.name === 'scoped')
  assert.equal(scoped.length, 2)
  assert.deepEqual((await catalog.inspect(scoped[0].id)).starters, [])
  const disabled = rows.find((r) => r.name === 'disabled' && r.reason)
  await assert.rejects(catalog.inspect(disabled.id), /disabled/)
})

test('Custom indexes cannot join a bundled product or each other by repeating its target', async (t) => {
  const { catalog } = fixture(
    t,
    {
      revision: async () => sha,
      async manifest() {
        return {
          plugins: [
            {
              name: 'linear',
              source: { source: 'github', repo: 'openai/plugins', path: 'plugins/linear' },
            },
          ],
        }
      },
    },
    bundled
  )
  await catalog.add({ repo: 'first/community', host: 'claude' })
  const { rows } = await catalog.add({ repo: 'second/community', host: 'claude' })
  const matches = rows.filter((r) => r.name === 'linear')
  assert.equal(matches.length, 3)
  assert.equal(matches.filter((r) => r.variants).length, 1)
})

test('Automatic detection finds standalone roots and never commits partial results after network failures', async (t) => {
  let fail = true
  const calls = []
  const { catalog, open } = fixture(t, {
    revision: async () => sha,
    async manifest(repo, revision, file) {
      calls.push(file)
      if (file === '.claude-plugin/plugin.json') return { name: 'tool' }
      if (file === '.codex-plugin/plugin.json') {
        if (fail) throw Object.assign(Error('Wait'), { code: 'RATE_LIMIT' })
        return { name: 'tool' }
      }
      throw missing()
    },
  })
  await assert.rejects(catalog.add({ repo: 'vendor/tool' }), { code: 'RATE_LIMIT' })
  assert.equal(open().list().rows.length, 0)
  assert.deepEqual(calls.slice(0, 3), [claudeMarket, codexMarket, apiMarket])
  fail = false
  const result = await catalog.add({ repo: 'vendor/tool' })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].variants.length, 2)
  assert.deepEqual(open().list().rows, result.rows)
})

test('The catalog scan includes local cache, skills, rules, snippets and editor extension IDs', async (t) => {
  const { catalog, packs, put, dir } = fixture(t)
  put('.cursor/rules/style.mdc', 'Keep this rule')
  put('.codex/plugins/cache/team/check/1.2.3/skills/read/SKILL.md', 'Check this')
  put('.agents/skills/common/SKILL.md', 'Common skill')
  put('.vscode/extensions/vendor.sample-1.0.0/package.json', {
    name: 'sample',
    contributes: { languages: [{ id: 'demo', extensions: ['.demo'] }] },
  })
  put('Library/Application Support/Code/User/snippets/demo.json', {
    Example: { prefix: 'demo', body: 'Hello' },
  })
  const discovered = await packs.scan()
  const result = await catalog.scan()
  assert.equal(discovered.length, 5)
  assert.deepEqual(new Set(result.rows.map((r) => r.id)), new Set(discovered.map((r) => r.id)))
  assert.ok(result.rows.every((r) => r.local && !r.remote))
  assert.ok(!JSON.stringify(result).includes(dir))
  const rule = discovered.find((r) => r.source === 'Cursor')
  const pack = await packs.inspectCatalog(rule.id)
  assert.equal(pack.instructions[0].instructions, 'Keep this rule')
  await packs.install(pack.token, () => true)
  assert.equal(packs.installed(rule.id).id, rule.id)
})

test('A second index may pin a different revision or select different folders without shadowing the first', async (t) => {
  const { catalog, open } = fixture(t, {
    revision: async () => sha,
    async manifest(repo, revision, file) {
      const api = file === apiMarket
      return {
        plugins: [
          {
            name: 'versioned',
            source: { source: 'github', repo: 'vendor/plugin', sha: api ? later : sha },
          },
          { name: 'scoped', source: './', skills: [api ? './skills/other' : './skills/first'] },
        ],
      }
    },
    async open({ sha }) {
      return virtualPlugin({
        'AGENTS.md': sha,
        'skills/first/SKILL.md': 'First',
        'skills/other/SKILL.md': 'Other',
      })
    },
  })
  const { rows } = await catalog.add({ host: 'codex', repo: 'vendor/market' })
  const versioned = rows.find((r) => r.name === 'versioned')
  assert.deepEqual(
    versioned.variants.map((v) => v.revision),
    [sha, later]
  )
  const scoped = rows.filter((r) => r.name === 'scoped')
  assert.equal(scoped.length, 2)
  const restored = open()
  assert.deepEqual(restored.list().rows, rows)
  const bodies = []
  for (const { id } of [...versioned.variants, ...scoped]) {
    const pack = await restored.inspect(id)
    assert.equal(pack.instructions.length, 1)
    bodies.push(pack.instructions[0].instructions)
  }
  assert.deepEqual(bodies, [sha, later, 'First', 'Other'])
})
