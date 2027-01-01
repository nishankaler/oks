// Opt-in only. Run with node scripts/check-public-apps.cjs --live [provider ...]
// Each provider receives one fixed, unauthenticated public read. Never use a real profile.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
if (process.argv[2] !== '--live') throw Error('Pass --live to run the public provider checks.')
const { Connections } = require('../main/connections.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { Phone } = require('../main/phone.cjs')
const { publicTools, publicApp } = require('../main/shared/apps.cjs')
const { installDefaults } = require('../main/plugin-defaults.cjs')
const { Integrations } = require('../main/integrations.cjs')
const assert = require('node:assert/strict')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-public-check-'))
const c = new Connections(dir, null, assert.fail, require('../main/mcp-sdk.cjs'))
const integrations = new Integrations(dir)
installDefaults(dir, integrations, c)
const kit = new Toolkit(dir, c, integrations)
const phone = new Phone({
  dir,
  platform: 'test',
  library: { data: { projects: [], chats: [] } },
  agent: { active: new Map(), tools: kit },
  models: () => [],
  crew: { list: () => [] },
  queue: { rows: new Map() },
  plugins: () => [],
  phoneConnections: () => c.list(),
})
const page = 'https://example.com/'
const reads = {
  Exa: ['web_fetch_exa', { urls: [page] }],
  Firecrawl: ['firecrawl_scrape', { url: page, objective: 'Read the example domain title' }],
  Parallel: ['web_fetch', { urls: [page] }],
  'Parallel MCP': ['web_fetch', { urls: [page] }],
  '1inch': ['list_examples'],
  Aave: ['get_chains'],
  'AWS Knowledge': ['aws___list_regions'],
  Svelte: ['list-sections'],
  Convex: ['get_convex_guide', { topic: 'test' }],
  CoinGecko: ['search_docs', { query: 'ping', language: 'typescript' }],
  Context7: ['resolve-library-id', { query: 'Array mapping examples', libraryName: 'lodash' }],
  DeepWiki: ['read_wiki_structure', { repoName: 'facebook/react' }],
  GoDaddy: ['search_catalog', { query: 'domain' }],
  'Hugging Face': ['hub_repo_details', { repo_ids: ['google-bert/bert-base-uncased'] }],
  'Twilio Docs': ['twilio__search', { query: 'documentation', limit: 1 }],
}

const expected = {
  Exa: /example domain/i,
  Firecrawl: /example domain/i,
  Parallel: /example domain/i,
  'Parallel MCP': /example domain/i,
  '1inch': /example|swap/i,
  Aave: /ethereum|avalanche/i,
  'AWS Knowledge': /us-east-1/,
  Svelte: /svelte/i,
  Convex: /test/i,
  CoinGecko: /ping/i,
  Context7: /lodash/i,
  DeepWiki: /react/i,
  GoDaddy: /domain/i,
  'Hugging Face': /bert-base-uncased/i,
  'Twilio Docs': /twilio/i,
}
async function audit(row) {
  const signal = AbortSignal.timeout(20000)
  assert(publicApp(row))
  const live = await c.get(row.id, false, signal, false)
  const advertised = publicTools[row.app]
  for (const name of advertised)
    assert.equal(live.tools.filter((t) => t.name === name).length, 1, 'Missing or duplicate tool ' + name)
  const selector = phone.catalog().plugins.find((p) => p.name === row.name && p.kind === 'connection')
  assert(selector?.selectable)
  const { tags, mode } = await phone.turnOptions(
    { text: 'Check public documentation', pluginIds: [selector.id] },
    { noFolder: true },
    'default'
  )
  assert.equal(tags[0].id, row.id)
  const [tool, args = {}] = reads[row.app]

  assert(advertised.includes(tool))
  const listed = JSON.parse(await kit.list(tool, tags, mode, signal, assert.fail))
  const schema = listed.find((t) => t.tool === tool)?.arguments
  assert(schema && (schema.required || []).every((k) => Object.hasOwn(args, k)))
  let approved = 0
  const result = await kit.direct(
    'check',
    { studio: 'app', server: row.id, tool, arguments: args },
    tags,
    mode,
    signal,
    (details) => {
      const v = JSON.parse(details)
      assert.equal(v.tool, tool)
      assert.deepEqual(v.arguments, args)
      assert.equal(++approved, 1)
    }
  )
  assert.equal(approved, 1)
  assert(result.length > 20)
  const data = JSON.parse(result)
  assert(!data?.error && !data?.isError)

  assert(expected[row.app].test(result), 'Read did not return the expected public data')
  console.log(row.app, advertised.length, 'tools verified, passed', tool)
}
async function run() {
  try {
    const requested = new Set(process.argv.slice(3))
    const rows = c.list().filter((r) => !requested.size || requested.has(r.app))
    assert.equal(rows.length, requested.size || Object.keys(reads).length)
    for (let i = 0; i < rows.length; i += 2) {
      const group = rows.slice(i, i + 2)
      const results = await Promise.allSettled(group.map(audit))
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') return
        // Do not log server bodies, account details or credentials.
        console.error(
          group[index].app,
          'failed',
          result.reason.code || result.reason.name,
          result.reason.stack
            ?.split('\n')
            .find((line) => line.includes('check-public-apps.cjs'))
            ?.trim()
        )
        process.exitCode = 1
      })
    }
  } finally {
    await phone.dispose()
    c.close()
    fs.rmSync(dir, { recursive: true })
  }
}
run().catch((error) => {
  console.error(error.name, error.code)
  process.exitCode = 1
})
