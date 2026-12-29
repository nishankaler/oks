const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { links, publicTools } = require('./shared/apps.cjs')

// Remember each default once, including existing installs. A missing item after
// that is a user removal. Only bundled instructions and known public apps qualify.
function installDefaults(dir, integrations, connections) {
  const file = path.join(dir, 'studio-plugin-defaults.json')
  const seen = new Set(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [])
  const previous = seen.size
  const plugins = []
  for (const plugin of integrations.plugins(true)) {
    const key = 'plugin:' + plugin.id
    if (plugin.provider || seen.has(key)) continue
    seen.add(key)
    if (!plugin.installed) plugins.push(integrations.details(plugin.id))
  }
  if (plugins.length) integrations.save([...integrations.installed, ...plugins])

  const rows = [...connections.rows]
  const names = new Set(rows.map((r) => r.name.toLowerCase()))
  for (const [app, tools] of Object.entries(publicTools)) {
    const key = 'app:' + app
    if (seen.has(key)) continue
    seen.add(key)
    const url = new URL(links[app]).href
    if (rows.some((r) => r.app === app || r.url === url)) continue
    let name = app
    for (let i = 2; names.has(name.toLowerCase()); i++) name = app + ' (' + i + ')'
    names.add(name.toLowerCase())
    rows.push({ id: 'studio-' + randomUUID(), name, app, url, tools: [...tools] })
  }
  if (rows.length !== connections.rows.length) connections.save(rows)
  if (seen.size === previous) return
  fs.writeFileSync(file + '.tmp', JSON.stringify([...seen]), { mode: 0o600 })
  fs.renameSync(file + '.tmp', file)
}

module.exports = { installDefaults }
