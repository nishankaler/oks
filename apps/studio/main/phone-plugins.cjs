const { createHash } = require('node:crypto')
const { suggestConnections } = require('./automatic-connections.cjs')

// Device authority belongs only to the original in-memory turn. A copied
// tag, model input or serialized chat must never carry a validation function.
const phones = new WeakMap()
const automatic = new WeakSet()
const checks = new WeakMap()
function bindPhoneTurn(tags, validate) {
  phones.set(tags, validate)
  bindSelection(tags, validate)
}
function bindSelection(tags, validate) {
  for (const tag of tags) checks.set(tag, validate)
}
function selectionCheck(tags) {
  for (const tag of tags) {
    const validate = checks.get(tag)
    if (validate) return validate
  }
}

function connectionDigest(row, fingerprint) {
  return createHash('sha256')
    .update(JSON.stringify([
      fingerprint, row.id, row.name, row.app, row.provider, row.account,
      // A fresh hosted inventory can reorder identical tools. Keep duplicate
      // names in the digest so ambiguity and actual inventory changes still invalidate it.
      row.connectorId, row.phoneRevision, row.tools.toSorted(),
    ])).digest('hex')
}

// Match only the rows this host already advertises. Pass opaque selectors
// through the same queuedCheck as a manual pick, including for direct sends.
function suggestPhone(phone, clean, body, project, mode, tags, chat) {
  if (body.mode || body.delivery === 'steer' || !phone.phoneConnections) return
  const rows = suggestConnections(
    { ...body, mode, tags },
    chat || { memoryOff: phone.agent.defaultMemoryOff },
    phone.crew?.of?.(project.id),
    () => phone.phoneConnections()
  )
  if (!rows.length) return
  const catalog = phonePlugins(phone, clean)
  const selectors = rows.map(row => 'app-' + connectionDigest(row, phone.fingerprint))
  if (selectors.some(id => !catalog.get(id)?.tag)) return
  tags.push(...selectors.map(id => catalog.get(id).tag))
  for (const tag of tags) automatic.add(tag)
  return selectors
}

function withConnections(agent, options) {
  const connections = agent.tools?.connections
  if (!connections?.phoneRows) return options
  const rows = suggestConnections(
    options,
    options.id ? agent.library.chat(options.id) : { memoryOff: agent.defaultMemoryOff },
    agent.crew?.of?.(options.project),
    () => connections.phoneRows()
  )
  if (!rows.length) return options
  const tags = rows.map(row => ({ kind: 'connection', id: row.id, name: row.name }))
  for (const tag of tags) automatic.add(tag)
  const expected = rows.map(row => connectionDigest(row))
  bindSelection(tags, () => {
    const current = connections.phoneRows()
    for (const [index, digest] of expected.entries()) {
      if (!current.some(row => row.id === tags[index].id && row.connected && !row.disabled && connectionDigest(row) === digest))
        throw Error('Connection changed. Check Plugins and try again.')
    }
  })
  return { ...options, tags }
}

// Advertise a selector, never a server target, connected identity, URL,
// environment variable, tool schema, local path or plugin instructions.
// A changed connection/tool list gets a new selector. Resolve again on Send.
function phonePlugins(phone, clean) {
  const choices = new Map()
  const ambiguous = new Set()
  function add(item, tag) {
    const id = item.id
    if (typeof id !== 'string' || !id || id.length > 256 || !item.name || ambiguous.has(id)) return
    if (choices.has(id)) {
      choices.delete(id)
      ambiguous.add(id)
      return
    }
    choices.set(id, { item, tag: item.selectable ? tag : null })
  }

  if (phone.platform === 'darwin') {
    const { id, name, kind, description } = require('./shared/calendar-plugin.cjs')
    add({
      id: 'builtin-' + id, name, kind, enabled: true, selectable: true,
      summary: description, category: 'Built into Studio',
    }, { kind, id, name })
  }
  for (const plugin of phone.plugins()) {
    const { id, icon } = plugin
    const enabled = plugin.installed !== false && plugin.disabled !== true
    const name = clean(plugin.name, 100)
    add({
      id, name, enabled, selectable: enabled,
      icon: typeof icon === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(icon) && Buffer.byteLength(icon) <= 8192 ? icon : null,
      ...(plugin.source === 'OpenKey Studio' && plugin.summary && { summary: clean(plugin.summary, 220) }),
      ...(plugin.category && { category: clean(plugin.category, 80) }),
    }, { kind: 'plugin', id, name: plugin.name })
  }
  // Only guides included in this Studio build can be installed from a phone.
  // Never offer to load a file, a marketplace pack, or a new MCP server.
  if (phone.installGuide) {
    for (const guide of phone.bundledGuides?.() || []) {
      if (guide.installed !== false || choices.has(guide.id)) continue
      add({
        id: guide.id, name: clean(guide.name, 100), enabled: false, selectable: false, installable: true,
        summary: clean(guide.summary, 220), category: clean(guide.category, 80),
      })
    }
  }

  for (const row of phone.phoneConnections?.() || []) {
    if (!row?.id || !row.name || typeof row.id !== 'string' || !Array.isArray(row.tools)) continue
    const selector = connectionDigest(row, phone.fingerprint)
    const enabled = !row.disabled && (!row.chatgpt || row.tools.length > 0)
    const icon = require('./phone-art.cjs').phoneIcon(row)
    add({
      id: 'app-' + selector, name: clean(row.name, 100), enabled, selectable: enabled, kind: 'connection',
      ...(icon && { icon }), toolCount: row.tools.length, category: row.chatgpt ? 'ChatGPT apps' : 'Connections',
    }, { id: row.id, name: row.name, kind: 'connection' })
  }
  return choices
}

module.exports = {
  phonePlugins, bindPhoneTurn, selectionCheck, suggestPhone, withConnections,
  phoneCheck: tags => phones.get(tags),
  explicitTags: tags => tags.filter(tag => !automatic.has(tag)),
  inferred: (tags, id) => tags.some(tag => tag.id === id && automatic.has(tag)),
}
