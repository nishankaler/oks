// A listing is a view of an independently inspectable source. Grouping changes
// discovery only. Imported packs keep their source IDs, permissions and history.
function compatible(pack) {
  return [
    'instructions',
    'snippets',
    'themes',
    'servers',
    'apps',
    'starters',
    'languages',
    'languageServers',
  ].some((key) => pack[key]?.length)
}

// These bundled integrations use different repositories for the same service.
// Match the exact package name AND destination. A custom marketplace, a fork
// or another package sharing a name cannot claim a place in these groups.
const counterparts = {
  linear: [
    'anthropics/claude-plugins-official/external_plugins/linear',
    'anthropics/claude-tag-plugins/linear',
  ],
  slack: ['slackapi/slack-mcp-plugin'],
  canva: ['canva-sdks/canva-skills/plugins/canva'],
  figma: ['figma/mcp-server-guide'],
  stripe: ['stripe/ai/providers/claude/plugin'],
  vercel: ['vercel/vercel-plugin'],
  superpowers: ['obra/superpowers'],
  github: ['anthropics/claude-plugins-official/external_plugins/github'],
  'google-drive': ['anthropics/claude-tag-plugins/google-drive'],
  notion: ['makenotion/claude-code-notion-plugin', 'anthropics/claude-tag-plugins/notion'],
  cloudflare: ['cloudflare/skills'],
  sentry: ['getsentry/plugin-claude', 'anthropics/claude-tag-plugins/sentry'],
  expo: ['expo/skills/plugins/expo'],
  coderabbit: ['coderabbitai/skills'],
  'monday-com': ['mondaycom/monday-claude-cowork-plugin'],
  temporal: ['temporalio/claude-temporal-plugin'],
  hyperframes: ['heygen-com/hyperframes'],
  supabase: ['supabase-community/supabase-plugin'],
  'twilio-developer-kit': ['twilio/ai'],
  'openai-developers': ['openai/openai-developers-for-claude/plugins/openai-developers'],
  datadog: ['datadog-labs/claude-code-plugin', 'anthropics/claude-tag-plugins/datadog'],
  airtable: ['airtable/skills/plugins/airtable'],
  posthog: ['posthog/ai-plugin'],
  magicpath: ['magicpathai/agent-skills'],
  dropbox: ['dropbox/dropbox-ai-plugins/claude'],
  lovable: ['lovablelabs/mcp'],
  qodo: [
    'qodo-ai/qodo-skills/codex-packages/qodo',
    'qodo-ai/qodo-skills/packages/qodo',
    'qodo-ai/qodo-skills',
  ],
  adobe: ['adobe/skills/plugins/creative-cloud/adobe-for-creativity'],
  nvidia: ['nvidia/skills/plugins/nvidia-skills'],
  'atlassian-rovo': ['atlassian/atlassian-mcp-server'],
}
const alternateNames = {
  adobe: 'adobe-for-creativity',
  nvidia: 'nvidia-skills',
  'atlassian-rovo': 'atlassian',
}
const families = new Map()
for (const [name, paths] of Object.entries(counterparts)) {
  if (name !== 'qodo') families.set(name + '@openai/plugins/plugins/' + name, name)
  for (const path of paths) families.set((alternateNames[name] || name) + '@' + path, name)
}

// Multiple scoped packages may share a root. In particular an explicitly
// empty list never means the same thing as allowing the default directories.
function scope(item) {
  const { skills, commands, agents, mcpServers, lspServers, interface: ui } = item.manifest || {}
  return JSON.stringify([skills, commands, agents, mcpServers, lspServers, ui])
}

function identity({ view, item, market }) {
  if (!item.locator) return view.id
  const repo = view.repo.toLowerCase()
  const root = view.remote ? view.location : item.locator.path
  const target = repo + (root ? '/' + root : '')
  const family = market.builtin && families.get(view.name + '@' + target)
  if (family) return JSON.stringify(['service', family, scope(item)])
  const origin = market.builtin ? 'bundled' : market.repo?.toLowerCase() || market.root
  return JSON.stringify(['package', origin, repo, root, view.name, scope(item)])
}

function groupListings(items) {
  const groups = new Map()
  const aliases = new Map()
  for (const row of items.values()) {
    let key = identity(row)
    const { view, market, item } = row
    // A single bundled index can publish one pinned package under multiple
    // names. Group these only when the complete source and scope agree.
    if (market.builtin && item.locator?.kind === 'github' && view.revision) {
      const payload = JSON.stringify([
        market.id,
        view.repo.toLowerCase(),
        view.location,
        view.revision,
        scope(item),
      ])
      if (!groups.has(key) && aliases.has(payload)) key = aliases.get(payload)
      else aliases.set(payload, key)
    }
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const rows = []
  for (const group of groups.values()) {
    if (group.length === 1) {
      rows.push(group[0].view)
      continue
    }
    // Current sources precede archives. Preserve the publisher's order for ties.
    group.sort((a, b) => Number(a.view.legacy) - Number(b.view.legacy))
    for (const row of group) row.group = group
    const variants = group.map((row) => row.view)
    rows.push({
      ...variants[0],
      variants,
      aliases: variants.map((v) => v.id),
      marketIds: [...new Set(variants.flatMap((v) => v.marketIds))],
    })
  }
  return rows
}

// An empty preview can try a second manifest at exactly the same approved
// location. A change of publisher, revision, scope or repository always needs
// an explicit source choice, even for products with the same display name.
function alternate(row) {
  if (!row.group || (row.view.remote && !row.view.revision)) return
  return row.group.find(
    (other) =>
      other.view.host !== row.view.host &&
      other.view.name === row.view.name &&
      other.market.repo?.toLowerCase() === row.market.repo?.toLowerCase() &&
      other.market.root === row.market.root &&
      other.view.repo.toLowerCase() === row.view.repo.toLowerCase() &&
      other.view.location === row.view.location &&
      other.view.revision === row.view.revision &&
      scope(other.item) === scope(row.item) &&
      !other.view.reason
  )
}

module.exports = { compatible, groupListings, alternate, scope }
