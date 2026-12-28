// Refresh only the bundled index. Never vendor plugin code, instructions or credentials.
const fs = require('node:fs')
const path = require('node:path')
const sources = [
  {
    repo: 'openai/plugins',
    path: '.agents/plugins/marketplace.json',
    label: 'Codex official',
    host: 'codex',
  },
  {
    repo: 'openai/plugins',
    path: '.agents/plugins/api_marketplace.json',
    label: 'Codex API',
    host: 'codex',
  },
  {
    repo: 'anthropics/claude-plugins-official',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude Code official',
    host: 'claude',
  },
  {
    repo: 'anthropics/skills',
    path: '.claude-plugin/marketplace.json',
    label: 'Anthropic skills',
    host: 'claude',
  },
  {
    repo: 'anthropics/knowledge-work-plugins',
    path: '.claude-plugin/marketplace.json',
    label: 'Knowledge work',
    host: 'claude',
  },
  {
    repo: 'anthropics/financial-services',
    path: '.claude-plugin/marketplace.json',
    label: 'Financial services',
    host: 'claude',
  },
  {
    repo: 'anthropics/healthcare',
    path: '.claude-plugin/marketplace.json',
    label: 'Healthcare',
    host: 'claude',
  },
  {
    repo: 'anthropics/life-sciences',
    path: '.claude-plugin/marketplace.json',
    label: 'Life sciences',
    host: 'claude',
  },
  {
    repo: 'openai/community-plugins',
    path: '.agents/plugins/marketplace.json',
    label: 'OpenAI community',
    host: 'codex',
  },
  {
    repo: 'anthropics/claude-for-legal',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude for Legal',
    host: 'claude',
  },
  {
    repo: 'openai/mcp-extensions',
    path: '.agents/plugins/marketplace.json',
    label: 'MCP extensions · early access',
    host: 'codex',
  },
  {
    repo: 'openai/codex-plugin-cc',
    path: '.claude-plugin/marketplace.json',
    label: 'Codex for Claude Code',
    host: 'claude',
  },
  {
    repo: 'openai/openai-developers-for-claude',
    path: '.claude-plugin/marketplace.json',
    label: 'OpenAI Developers for Claude',
    host: 'claude',
  },
  {
    repo: 'anthropics/claude-for-financial-advisors',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude for Financial Advisors',
    host: 'claude',
  },
  {
    repo: 'anthropics/claude-tag-plugins',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude Tag',
    host: 'claude',
  },
  {
    repo: 'anthropics/oncall-kit',
    path: '.claude-plugin/marketplace.json',
    label: 'Oncall Kit',
    host: 'claude',
  },
  {
    repo: 'anthropics/claude-code',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude Code legacy',
    host: 'claude',
    legacy: true,
  },
  {
    repo: 'anthropics/claude-plugins-community',
    path: '.claude-plugin/marketplace.json',
    label: 'Claude community',
    host: 'claude',
    legacy: true,
  },
]
function compact(doc) {
  return {
    name: doc.name,
    plugins: doc.plugins.map((p) => {
      const row = { name: p.name }
      for (const key of ['displayName', 'version', 'category', 'skills', 'strict'])
        if (p[key] !== undefined) row[key] = p[key]
      if (p.interface?.displayName) row.displayName = p.interface.displayName
      if (p.policy?.installation) row.policy = { installation: p.policy.installation }
      if (typeof p.source === 'string') row.source = p.source
      else if (p.source) {
        row.source = {}
        for (const key of ['source', 'url', 'repo', 'path', 'ref', 'sha'])
          if (typeof p.source[key] === 'string') row.source[key] = p.source[key]
      }
      if (p.lspServers)
        row.lspServers = Object.fromEntries(
          Object.entries(p.lspServers).map(([key, v]) => [
            key,
            { command: v.command, extensionToLanguage: v.extensionToLanguage },
          ])
        )
      if (p.mcpServers)
        row.mcpServers = Object.fromEntries(
          Object.entries(p.mcpServers)
            .filter(([, v]) => v.type === 'http' && /^https:\/\/[\w.-]+(?:\/[\w./-]*)?$/.test(v.url))
            .map(([key, v]) => [key, { type: 'http', url: v.url }])
        )
      return row
    }),
  }
}
function serialize(catalogs) {
  // One entry per line keeps revisions reviewable even for large catalogs.
  return (
    '[\n' +
    catalogs
      .map(
        ({ doc, ...source }) =>
          '  ' +
          JSON.stringify({ ...source, doc: { name: doc.name } }).slice(0, -2) +
          ',"plugins":[\n' +
          doc.plugins.map((p) => '    ' + JSON.stringify(p)).join(',\n') +
          '\n  ]}}'
      )
      .join(',\n') +
    '\n]\n'
  )
}
async function main() {
  const { PublicPlugins } = require('../main/plugin-catalog-github.cjs')
  const { parseCatalog } = require('../main/plugin-catalog-schema.cjs')
  const github = new PublicPlugins()
  const catalogs = [],
    revisions = new Map()
  for (const source of sources) {
    const sha = revisions.get(source.repo) || (await github.revision(source.repo))
    revisions.set(source.repo, sha)
    const data = await github.manifest(source.repo, sha, source.path)
    const doc = compact(data)
    if (
      !doc.plugins.length ||
      parseCatalog(doc, source.host).length !== parseCatalog(data, source.host).length
    )
      throw Error('Check the source format for ' + source.label)
    catalogs.push({ ...source, sha, doc })
    console.log(source.label, doc.plugins.length, sha)
  }
  fs.writeFileSync(path.resolve(__dirname, '../main/plugin-catalogs.json'), serialize(catalogs))
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
module.exports = { sources, compact, serialize }
