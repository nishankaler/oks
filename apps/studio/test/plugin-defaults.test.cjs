const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Connections } = require('../main/connections.cjs')
const { Integrations } = require('../main/integrations.cjs')
const { installDefaults } = require('../main/plugin-defaults.cjs')
const { providers, links, connectionStatus } = require('../main/shared/apps.cjs')
const { Toolkit } = require('../main/toolkit.cjs')

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-defaults-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  function start(sdk = {}) {
    const connections = new Connections(dir, null, assert.fail, sdk)
    const plugins = new Integrations(dir)
    installDefaults(dir, plugins, connections)
    return { plugins, connections, kit: new Toolkit(dir, connections, plugins) }
  }
  return { dir, start }
}

test('fresh profiles get the account-free catalog offline with no implicit selections', async (t) => {
  const { dir, start } = profile(t)
  const { connections, plugins, kit } = start()
  const catalog = plugins.plugins(true)
  assert.equal(plugins.plugins().length, 27)
  assert.equal(catalog.filter((row) => row.provider === 'Figma').length, 14)
  assert.deepEqual(
    catalog.filter((row) => row.provider === 'GitHub').map((row) => row.id),
    ['t3-contribution-triage', 'oc-issues', 'oc-pull-request']
  )
  for (const row of catalog) assert.equal(row.installed, !row.provider, row.id)
  // A project gets Git guidance even with no selected plugins. Keep
  // checking that there is no implicit plugin context in either case.
  assert.equal(await kit.context([], null), '')
  assert.match(await kit.context([], dir), /^A folder without Git [^\n]+action init [^\n]+$/)
  assert.match(await kit.context([{ kind: 'plugin', id: 'review' }], dir), /Review the changed code/)
  const rows = connections.list()
  assert.deepEqual(
    rows.map((r) => r.app),
    [
      'Exa',
      'Firecrawl',
      'Parallel',
      '1inch',
      'Aave',
      'AWS Knowledge',
      'CoinGecko',
      'Context7',
      'Convex',
      'DeepWiki',
      'GoDaddy',
      'Hugging Face',
      'Parallel MCP',
      'Svelte',
      'Twilio Docs',
    ]
  )
  for (const row of rows) {
    assert.equal(row.url, new URL(links[row.app]).href)
    assert.equal(connectionStatus(row), 'Installed')
    assert.match(row.url, /^https:/)
    assert.ok(row.tools.length)
    if (!['Exa', 'Firecrawl', 'Parallel'].includes(row.app)) continue
    const tool = row.tools.find((name) => name.includes('search'))
    const web = { kind: 'web', id: JSON.stringify([row.id, tool]) }
    assert.ok((await kit.context([web], dir)).includes(row.name + ' / ' + tool))
  }
  assert.equal(connections.active.size, 0)
  assert.equal(connections.pending.size, 0)
})

test('upgrades keep existing installations, disabled and custom servers, names and credentials', (t) => {
  const { dir, start } = profile(t)
  const old = new Integrations(dir)
  const existing = [
    { ...old.details('review'), instructions: 'Existing review workflow' },
    { ...old.details('oc-issues'), provider: undefined },
    { id: 'imported', name: 'My instructions', instructions: 'My own guide' },
  ]
  old.save(existing)
  const saved = [
    { id: 'one', url: providers.Exa, app: 'Exa', name: 'Search', tools: ['old'], disabled: true },
    { id: 'two', url: providers.Parallel, name: 'Paid search', secret: 'fixture', tools: [] },
    { id: 'three', url: 'https://example.org', name: 'firecrawl', tools: [] },
  ]
  new Connections(dir, null, assert.fail, {}).save(saved)
  const { plugins, connections } = start()
  assert.equal(plugins.plugins().length, 29)
  assert.equal(plugins.plugins().find((r) => r.id === 'oc-issues').provider, 'GitHub')
  assert.match(plugins.instructions('review'), /Existing review workflow/)
  assert.match(plugins.instructions('imported'), /My own guide/)
  assert.deepEqual(connections.rows.slice(0, 3), saved)
  assert.equal(connections.rows.length, 16)
  assert.equal(connections.rows[3].name, 'Firecrawl (2)')
  assert.equal(connections.rows[3].url, providers.Firecrawl)
  assert.deepEqual(start().connections.rows, connections.rows)
})

test('disabled and removed defaults stay that way when a new default arrives', async (t) => {
  const { dir, start } = profile(t)
  const { plugins, connections } = start()
  const [exa, firecrawl] = connections.list()
  await connections.toggle(exa.id)
  await connections.remove(firecrawl.id)
  plugins.change('review', false)
  const marker = path.join(dir, 'studio-plugin-defaults.json')
  const seen = JSON.parse(fs.readFileSync(marker, 'utf8'))
  plugins.change('test-design', false)
  fs.writeFileSync(marker, JSON.stringify(seen.filter((key) => key !== 'plugin:test-design')))
  const next = start()
  assert.throws(() => next.plugins.instructions('review'), /Install/)
  assert.ok(next.plugins.instructions('test-design'))
  assert.equal(next.connections.list().length, 14)
  await assert.rejects(next.connections.get(exa.id), /Enable/)
  assert.deepEqual(next.connections.rows, connections.rows)
  const files = [marker, plugins.file, connections.file]
  const inodes = () => files.map((file) => fs.statSync(file).ino)
  const before = inodes()
  start()
  assert.deepEqual(inodes(), before)
})

test('public search waits for approval, uses no OAuth and validates live tools before calling', async (t) => {
  const { start } = profile(t)
  const events = []
  const { connections, kit } = start({
    StreamableHTTPClientTransport: class {
      constructor(url, options) {
        events.push({ url: url.href, auth: options.authProvider, init: options.requestInit })
      }
    },
    Client: class {
      async connect() {}
      async close() {}
      async listTools() {
        return { tools: [{ name: 'web_search_exa', inputSchema: { properties: { query: {} } } }] }
      }
      async callTool(input) {
        events.push(input)
        return { content: [] }
      }
    },
  })
  const { id } = connections.list().find((r) => r.app === 'Exa')
  const tags = [{ kind: 'web', id: JSON.stringify([id, 'web_search_exa']) }]
  const search = (approve) =>
    kit.direct('id', { studio: 'websearch', query: 'test' }, tags, 'edit', t.signal, approve)
  await assert.rejects(
    search(() => {
      throw Error('Declined')
    }),
    /Declined/
  )
  assert.deepEqual(events, [])
  await search(() => events.push('approved'))
  assert.deepEqual(events, [
    'approved',
    { url: providers.Exa, auth: undefined, init: undefined },
    { name: 'web_search_exa', arguments: { query: 'test' } },
  ])
  await assert.rejects(connections.call(id, 'web_fetch_exa', {}, t.signal), /listed tool/)
  connections.close()
  assert.deepEqual(
    start()
      .connections.list()
      .find((r) => r.id === id).tools,
    ['web_search_exa']
  )
})
