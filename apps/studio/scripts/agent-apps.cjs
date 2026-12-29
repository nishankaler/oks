// Run after updating the pinned Agents bundle. Only these reviewed connection
// fields travel to chat. Never load code or commands from the user's plugins.
const fs = require('node:fs')
const path = require('node:path')
const { bundle } = require('./openbot.cjs')
const { providers } = require('../main/shared/apps.cjs')
const { validateServer } = require('../main/integrations.cjs')
const root = path.join(bundle, 'Contents/Resources/plugin-catalog')
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const output = new Map()
for (const { slug, version } of read('catalog.json').plugins) {
  if (!/^[\w-]+$/.test(slug) || !/^[\w.-]+$/.test(version)) throw Error('Invalid bundled plugin path')
  const plugin = read(slug + '/' + version + '.json')
  for (const app of plugin.apps || []) {
    const { transport: type, url, command, args, auth = [], env } = app.server
    const existing = providers[app.name]
    if (existing && existing.replace(/\/$/, '') === url?.replace(/\/$/, '')) continue
    const name = existing ? app.name + (type === 'stdio' ? ' Local' : ' MCP') : app.name
    if (!name || Object.hasOwn(Object.prototype, name) || output.has(name))
      throw Error('Duplicate app ' + name)
    validateServer({ name: 'app', type, url, command, args: JSON.stringify(args) })
    const fields = auth
      .find((value) => value.kind === 'key')
      ?.fields.map((field) => ({
        label: field.label,
        header: field.header,
        prefix: field.prefix,
        env: field.env,
      }))
    const link = auth.some((value) => value.kind === 'link')
    output.set(name, {
      detail: plugin.tagline,
      type,
      url,
      command,
      args,
      env,
      link: link || undefined,
      fields,
    })
  }
}
const records = [...output].sort(([a], [b]) => a.localeCompare(b, 'en'))
fs.writeFileSync(
  path.join(__dirname, '../main/shared/agent-apps.json'),
  '{\n' +
    records
      .map(([name, record]) => '  ' + JSON.stringify(name) + ': ' + JSON.stringify(record))
      .join(',\n') +
    '\n}\n'
)
