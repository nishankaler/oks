const { presets } = require('./shared/apps.cjs')
const { validateServer } = require('./integrations.cjs')

// Bind every credential to the destination and field declared by the bundled
// catalog. The renderer can supply values, never header or environment names.
function appSetup(row, values = []) {
  const preset = Object.hasOwn(presets, row.app) && presets[row.app]
  if (!preset || (preset.link && !preset.fields) || row.tokenEnv || row.type === 'sse')
    throw Error('Choose an app in Plugins.')
  const { type, url, command, args } = preset
  const target = validateServer({ name: 'app', type, url, command, args: JSON.stringify(args) })
  if (
    target.url !== row.url ||
    target.command !== row.command ||
    JSON.stringify(target.args) !== JSON.stringify(row.args)
  )
    throw Error('The provider has changed. Set up this app again in Plugins.')
  const env = { ...preset.env }
  const headers = {}
  for (const [index, field] of (preset.fields || []).entries()) {
    const value = values[index]?.trim()
    if (!value || value.length > 8192 || /[\x00-\x1f\x7f]|(?:openkey_p1|ok_live_p1)\./.test(value))
      throw Error('Enter a valid ' + field.label + ' for ' + row.app + '.')
    if (field.env && command) env[field.env] = value
    else if (field.header && url?.startsWith('https://'))
      headers[field.header] = (field.prefix || '') + value
    else throw Error('Unsupported provider field.')
  }
  return { env, headers }
}

module.exports = { appSetup }
