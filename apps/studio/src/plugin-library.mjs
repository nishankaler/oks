import { pluginLabel } from './plugin-label.mjs'
import { publicApp } from '../main/shared/apps.cjs'

// A card can offer several ways to use one plugin. A name match only groups
// display choices. Actions always use their original connection, provider or
// listing ID, including when two publishers use the same name.
const key = (name) =>
  (name || '')
    .trim()
    .toLowerCase()
    .replace(/[._ -]+/g, '-')
const searchable = (fields) => fields.flat().filter(Boolean).join(' ').toLowerCase()
const knownNames = new Map([['atlassian-rovo', 'atlassian']])

export function pluginLibrary({ data, installed, plugins, services, builtins }, displayName) {
  const { rows = [], providers = {}, accountApps = [] } = services
  const markets = new Map(data.markets.map((m) => [m.id, m]))
  const packs = new Map(installed.map((p) => [p.id, p]))
  const instructions = new Map()
  const used = new Set()
  const cards = []
  const named = new Map()
  function add(id, name, extra, group = false) {
    const card = { id, name, ...extra }
    cards.push(card)
    if (group) named.set(key(name), card)
    return card
  }
  for (const tool of builtins) add('tool:' + tool.id, tool.name, { tool })
  for (const plugin of plugins) {
    if (plugin.pack) {
      if (!instructions.has(plugin.pack)) instructions.set(plugin.pack, [])
      instructions.get(plugin.pack).push(plugin.name, plugin.summary)
    } else {
      add('instruction:' + plugin.id, plugin.name, { plugin }, plugin.source === 'OpenKey Studio')
    }
  }
  for (const [name, url] of Object.entries(providers)) {
    const connection = rows.find((r) => r.app === name)
    if (connection) used.add(connection.id)
    add('app:' + name, name, { provider: { name, url }, connection }, true)
  }
  for (const [name, preset] of Object.entries(services.presets || {})) {
    const connection = rows.find((r) => r.app === name)
    if (connection) used.add(connection.id)
    add('app:' + name, name, { provider: { name, url: preset.url, preset }, connection }, true)
  }
  for (const account of accountApps) {
    const connection = account.connected && rows.find((r) => r.id === (account.connectionId || account.id))
    const existing = named.get(key(account.name))
    const card =
      existing && !existing.account ? existing : add('account:' + account.id, account.name, {}, !existing)
    card.account = account
    if (connection) {
      card.accountConnection = connection
      used.add(connection.id)
    }
  }
  for (const connection of rows) {
    if (!used.has(connection.id)) add('connection:' + connection.id, connection.name, { connection })
  }

  for (const row of data.rows) {
    const variants = row.variants || [row]
    const names = [key(row.name), key(displayName(row))]
    // Only bundled listings share a card with a Studio sign-in. A local or
    // user-added repository can use the same title without gaining that UI.
    const official = row.marketIds.some((id) => markets.get(id)?.builtin)
    const existing = official && names.map((name) => named.get(knownNames.get(name) || name)).find(Boolean)
    const card = existing && !existing.variants ? existing : add('listing:' + row.id, displayName(row), {})
    card.variants = variants
    card.saved = new Map()
    for (const v of variants) {
      if (packs.has(v.id)) card.saved.set(v.id, packs.get(v.id))
      packs.delete(v.id)
    }
    card.projectTools = official && row.name === 'xcode' && !!row.reason
  }
  for (const pack of packs.values()) add('pack:' + pack.id, pack.name, { pack })

  for (const card of cards) {
    const { name, tool, plugin, connection, accountConnection, account, variants = [] } = card
    const saved = card.saved ? [...card.saved.values()] : card.pack ? [card.pack] : []
    card.installed = !!(saved.length || plugin?.installed || connection || accountConnection || tool)
    // Shorten only after matching. A listing like "Hunter for Claude" must
    // never join the Hunter sign-in just because its visible title is Hunter.
    card.label = plugin || card.pack || card.id.startsWith('listing:') ? pluginLabel(name) : name
    card.title = key(card.label)
    card.text = searchable([
      name,
      card.label,
      card.provider?.preset?.detail,
      tool?.description,
      plugin?.summary,
      plugin?.category,
      plugin?.source,
      plugin?.requires,
      account?.description,
      ...[connection, accountConnection]
        .filter(Boolean)
        .flatMap((r) => [r.name, r.provider, ...(r.tools || [])]),
      ...saved.flatMap((p) => [p.name, pluginLabel(p.name), p.description, ...(instructions.get(p.id) || [])]),
      ...variants.flatMap((v) => [v.name, v.title, v.description, v.category, v.repo]),
    ])
    // Imports and user connections should stay ahead of preinstalled apps.
    if (tool || saved.length || accountConnection || (connection && !publicApp(connection)))
      card.priority = -1
    else if (card.installed) card.priority = plugin?.category && !plugin.provider ? 1 : 0
    else card.priority = plugin || card.provider || account?.available ? 2 : 3
  }
  return cards.sort((a, b) => a.priority - b.priority)
}

export function filterLibrary(cards, { query, status, source, choices }) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const result = []
  for (const card of cards) {
    if (words.some((word) => !card.text.includes(word))) continue
    if (status === 'apps' && !card.provider && !card.account && !card.connection) continue
    if (status === 'installed' && !card.installed) continue
    if (status === 'available' && card.installed) continue
    if (status === 'guides' && !/^(T3 Code|OpenCode)/.test(card.plugin?.source || '')) continue
    const changed = (v) => {
      const saved = card.saved?.get(v.id)
      return !!(v.revision && saved?.catalog?.revision && saved.catalog.revision !== v.revision)
    }
    const variants = (card.variants || []).filter(
      (v) =>
        (!source || v.marketIds.includes(source)) &&
        (status !== 'local' || v.local) &&
        (status !== 'updates' || changed(v))
    )
    if (!variants.length && (source || status === 'local' || status === 'updates')) continue
    const listing =
      variants.find((v) => choices.get(card.id) === v.id) ||
      variants.find((v) => card.saved.has(v.id)) ||
      variants.find((v) => !v.reason) ||
      variants[0]
    const pack = card.saved?.get(listing?.id) || card.pack
    result.push({ ...card, listing, variants, pack, changed: listing && changed(listing) })
  }
  if (words.length) {
    const term = key(query)
    const rank = (card) =>
      card.title === term ? 0 : card.title.startsWith(term) ? 1 : card.title.includes(term) ? 2 : 3
    result.sort((a, b) => rank(a) - rank(b))
  } else if (status === 'apps') {
    // Keep personal connections handy, then browse the whole app directory alphabetically.
    result.sort((a, b) => Number(b.priority < 0) - Number(a.priority < 0) || a.name.localeCompare(b.name))
  }
  return result
}
