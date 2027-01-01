const { createHash } = require('node:crypto')

// Device authority belongs only to the original in-memory turn. A copied
// tag, model input or serialized chat must never carry a validation function.
const checks = new WeakMap()
function bindPhoneTurn(tags, validate) {
  for (const tag of tags) checks.set(tag, validate)
}
function phoneCheck(tags) {
  for (const tag of tags) {
    const validate = checks.get(tag)
    if (validate) return validate
  }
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
    const selector = createHash('sha256')
      .update(JSON.stringify([
        phone.fingerprint, row.id, row.name, row.app, row.provider, row.account,
        // A fresh hosted inventory can reorder identical tools. Keep duplicate
        // names in the digest so ambiguity and actual inventory changes still invalidate it.
        row.connectorId, row.phoneRevision, row.tools.toSorted(),
      ])).digest('hex')
    const enabled = !row.disabled && (!row.chatgpt || row.tools.length > 0)
    add({
      id: 'app-' + selector, name: clean(row.name, 100), enabled, selectable: enabled, kind: 'connection',
      toolCount: row.tools.length, category: row.chatgpt ? 'ChatGPT apps' : 'Connections',
    }, { id: row.id, name: row.name, kind: 'connection' })
  }
  return choices
}

module.exports = { phonePlugins, bindPhoneTurn, phoneCheck }
