const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Integrations } = require('../main/integrations.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { providers, requestedApp } = require('../main/shared/apps.cjs')

test('catalog entries install, persist, load individually in full and uninstall', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const catalog = new Integrations(dir)
  const rows = catalog.plugins(true).filter((row) => row.category)
  assert.equal(new Set(rows.map((row) => row.id)).size, 41)
  assert.equal(rows.filter((row) => row.source === 'T3 Code').length, 10)
  assert.equal(rows.filter((row) => row.category === 'Command').length, 7)
  assert.equal(rows.filter((row) => row.provider === 'Figma').length, 14)
  for (const row of rows) {
    assert.equal(row.installed, false)
    assert.throws(() => catalog.instructions(row.id), /Install/)
    assert.ok(row.requires && row.summary)
    assert.doesNotMatch(catalog.details(row.id).instructions, /\$ARGUMENTS|!`git /)
    catalog.change(row.id, true)
    assert.throws(() => catalog.change(row.id, true), /already installed/)
  }
  const reopened = new Integrations(dir)
  const tools = new Toolkit(dir, null, reopened)
  const installed = reopened.plugins()
  assert.equal(installed.length, rows.length)
  for (const row of installed) {
    const text = await tools.context([row], dir)
    assert.ok(text.endsWith(reopened.details(row.id).instructions.slice(-80)), row.id)
    assert.equal(row.installed, true)
  }
  await assert.rejects(tools.context(installed, dir), /fewer skills/)
  for (const row of installed) reopened.change(row.id, false)
  assert.deepEqual(new Integrations(dir).plugins(), [])
})

test('new app requests resolve only to their provider endpoints', () => {
  for (const name of ['Exa', 'Firecrawl', 'Parallel', 'Tavily', 'TinyFish']) {
    assert.equal(requestedApp('connect ' + name.toLowerCase()), name)
    assert.equal(new URL(providers[name]).protocol, 'https:')
    assert.equal(requestedApp('connect ' + name + '.example.org'), undefined)
  }
})

test('web search adapts to objective and array schemas without forwarding unreviewed arguments', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-search-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const field of ['query', 'search_queries']) {
    const name = 'web_search'
    const schema = {
      properties: {
        [field]: { type: field === 'query' ? 'string' : 'array' },
        objective: { type: 'string' },
      },
      required: [field, 'objective'],
    }
    const kit = new Toolkit(dir, {
      list: () => [{ id: 'app', name: 'Example', tools: [name] }],
      target: () => 'example',
      get: async () => ({ tools: [{ name, inputSchema: schema }] }),
      call: async (_server, _tool, args) => args,
    })
    const search = () =>
      kit.direct(
        'id',
        { studio: 'websearch', query: 'approved', objective: 'other' },
        [{ kind: 'web', id: JSON.stringify(['app', name]) }],
        'edit',
        t.signal,
        async () => {}
      )
    assert.deepEqual(await search(), {
      [field]: field === 'query' ? 'approved' : ['approved'],
      objective: 'approved',
    })
    schema.required.push('other')
    await assert.rejects(search(), /custom arguments/)
  }
})
