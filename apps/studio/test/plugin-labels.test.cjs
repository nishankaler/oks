const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { pluginLibrary, filterLibrary } = require('../src/plugin-library.mjs')

// Exercise the same name formatter and card used by the Mac renderer.
const bundle = buildSync({
  stdin: {
    contents:
      "export { PluginCard } from './plugin-card'; export { connectorName } from './connector-icon'",
    resolveDir: __dirname + '/../src',
  },
  bundle: true,
  tsconfig: require.resolve('../tsconfig.json'),
  platform: 'node',
  packages: 'external',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
  write: false,
})
const component = {}
new Function('require', 'module', bundle.outputFiles[0].text)(require, component)
const { PluginCard, connectorName } = component.exports

const listing = Object.freeze({
  id: 'upstream',
  name: 'hunter-for-claude',
  title: 'Hunter for Claude Code',
  description: 'Requires Claude Code and a Hunter account.',
  marketIds: ['original'],
  repo: 'publisher/hunter-for-claude',
  revision: '1234567890',
})
const market = { id: 'original', builtin: true, label: 'Claude Code official' }

function library(installed = [], plugins = []) {
  return pluginLibrary(
    {
      data: { markets: [market], rows: [listing] },
      installed,
      plugins,
      services: { providers: { Hunter: 'https://example.org' } },
      builtins: [],
    },
    connectorName
  )
}

function render(cards, query = '') {
  const [card] = filterLibrary(cards, { query, choices: new Map() })
  return renderToStaticMarkup(
    createElement(PluginCard, {
      card,
      markets: new Map([[market.id, market]]),
      selecting: true,
      toggle: assert.fail,
    })
  )
}

test('shortened listing labels stay separate from providers and retain original search and source', () => {
  const cards = library()
  assert.equal(cards.length, 2)
  assert.equal(cards.find((c) => c.provider).provider.name, 'Hunter')
  assert.equal(cards.find((c) => c.variants).variants[0], listing)
  const html = render(cards, 'hunter-for-claude')
  assert.match(html, /<strong>Hunter<\/strong>/)
  assert.match(html, /aria-label="Select Hunter/)
  assert.match(html, /data-plugin="hunter-for-claude"/)
  assert.match(html, /<small[^>]*>publisher\/hunter-for-claude · 12345678<\/small>/)
  assert.match(html, /Requires Claude Code and a Hunter account\./)
})

test('installed packs keep the original pack and instruction metadata intact', () => {
  const pack = Object.freeze({ id: listing.id, name: 'Hunter (Claude Code)', source: 'Claude Code' })
  const cards = library([pack])
  assert.match(render(cards, 'hunter-for-claude'), /<strong>Hunter<\/strong>/)
  assert.equal(cards.find((c) => c.saved).saved.get(pack.id), pack)
  const plugin = Object.freeze({
    id: 'demo',
    name: 'Reports for Claude',
    source: 'Example Co.',
    category: 'Reports',
    requires: 'Sign in to Claude Code first.',
    installed: true,
  })
  const html = render(library([], [plugin]), 'reports')
  assert.match(html, /<strong>Reports<\/strong>/)
  assert.match(html, /Example Co\./)
  assert.match(html, /Sign in to Claude Code first\./)
})

test('only plugin titles lose host qualifiers, including slug and explicit title forms', () => {
  const { pluginLabel, tagLabel } = require('../src/plugin-label.mjs')
  for (const [name, label] of [
    ['unreal-engine-skills-for-claude-code', 'Unreal Engine Skills'],
    ['Hunter For Claude', 'Hunter'],
    ['Rootly (for Claude Code)', 'Rootly'],
    ['Monitor · Claude Code', 'Monitor'],
    ['PHP LSP Claude Code Plugin', 'PHP LSP'],
    ['Claude Code Setup', 'Claude Code Setup'],
    ['Claude Code', 'Claude Code'],
    ['Claude API', 'Claude API'],
    ['Claude Docs', 'Claude Docs'],
    ['Informatica for Claude Platform', 'Informatica for Claude Platform'],
    ['Claude for Healthcare', 'Claude for Healthcare'],
    ['Only for Claude Code 2.1', 'Only for Claude Code 2.1'],
    ['Available only for Claude Code', 'Available only for Claude Code'],
    ['Claude Code required', 'Claude Code required'],
  ]) {
    assert.equal(pluginLabel(name), label)
    assert.equal(tagLabel({ kind: 'plugin', name }), label)
    assert.equal(tagLabel({ kind: 'connection', name }), name)
  }
})
