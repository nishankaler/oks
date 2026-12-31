// Local artwork is read only after a scan, only for requested visible rows. A plugin
// cannot make the renderer request a remote URL or give it a filesystem path.
const fs = require('node:fs/promises')
const path = require('node:path')
const { readBytes } = require('./plugin-archive.cjs')
const { localPlugin } = require('./plugin-catalog-local.cjs')
const { parseCatalog } = require('./plugin-catalog-schema.cjs')
const maxFile = 384 * 1024
async function read(root, relative, limit) {
  const file = path.join(root, relative)
  if ((await fs.realpath(file)) !== file) return
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return
  return readBytes(file, limit)
}
const imagePath =
  /^(?:\.\/)?(?:\.(?:codex|claude)-plugin\/)?(?:assets|icons)\/[a-z0-9][a-z0-9._-]{0,100}\.(?:png|svg)$/i
async function enrichLocal(sources) {
  let remaining = 12 * 1024 * 1024,
    count = 0
  for (const market of sources) {
    for (const item of market.entries) {
      if (item.artwork || item.reason || item.locator?.kind === 'github') continue
      if (++count > 1024 || remaining <= 0) return
      const { host } = market
      try {
        const root = item.cached?.file || (await localPlugin(market.root, item.locator.path))
        if (!root || (await fs.realpath(root)) !== root) continue
        const locations =
          host === 'claude'
            ? ['.claude-plugin/plugin.json', 'plugin.json']
            : ['.codex-plugin/plugin.json', 'plugin.json']
        for (const rel of locations) {
          let bytes
          try {
            bytes = await read(root, rel, Math.min(remaining, 128 * 1024))
          } catch {
            continue
          }
          if (!bytes) continue
          remaining -= bytes.length
          const doc = JSON.parse(bytes.toString('utf8'))
          const ui = doc.interface || doc.extensions?.['com.openai']?.interface || {}
          // Re-use the marketplace display rules, including secret and private path filtering.
          const [safe] = parseCatalog(
            {
              plugins: [
                {
                  name: 'listing',
                  displayName: ui.displayName || doc.displayName || doc.name,
                  description: ui.shortDescription || doc.description,
                  source: './',
                },
              ],
            },
            host
          )
          if (safe.title !== 'listing' && item.title === item.name) item.title = safe.title
          if (!item.description) item.description = safe.description.slice(0, 320)
          const images = [ui.logo, ui.composerIcon, doc.logo].filter(
            (v) => typeof v === 'string' && imagePath.test(v)
          )
          if (images.length) item.artwork = { root, images: [...new Set(images)] }
          break
        }
      } catch {
        // Unreadable metadata should not hide a listing from the index.
      }
    }
  }
}
function type(bytes, filename) {
  if (!bytes) return ''
  if (/\.png$/i.test(filename)) {
    if (
      bytes.length < 33 ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.toString('ascii', 12, 16) !== 'IHDR'
    )
      return ''
    if (![bytes.readUInt32BE(16), bytes.readUInt32BE(20)].every((n) => n > 0 && n <= 2048)) return ''
    return 'png'
  }
  // Use a narrow subset of vector artwork and only load it in image elements.
  if (bytes.length > 64 * 1024) return ''
  const text = new TextDecoder('utf8', { fatal: true }).decode(bytes)
  if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg\b/i.test(text) || !/<\/svg>\s*$/i.test(text)) return ''
  if (
    /<!|<\?|\\|&|@|[\x00-\x08\x0b-\x1f]|\bon[a-z]+\s*=|\b(?:href|src|style|url)\s*[=(]/i.test(
      text.replace(/^\s*<\?xml[^?]*\?>/, '')
    )
  )
    return ''
  if (
    /<(?!\/?(?:svg|g|defs|path|rect|circle|line|polygon|polyline|ellipse|desc|title)(?:\s|\/?>))/i.test(
      text.replace(/^\s*<\?xml[^?]*\?>/, '')
    )
  )
    return ''
  return 'svg+xml'
}
async function localArtwork(items) {
  if (!Array.isArray(items) || items.length > 12) throw Error('Choose up to 12 marketplace artwork items.')
  const out = {}
  for (const { view, item } of items) {
    if (!view.local || !item.artwork) continue
    const { root, images } = item.artwork
    for (const image of images) {
      if (!imagePath.test(image)) continue
      try {
        const bytes = await read(root, image, maxFile)
        const mime = type(bytes, image)
        if (!mime) continue
        out[view.id] = 'data:image/' + mime + ';base64,' + bytes.toString('base64')
        break
      } catch {}
    }
  }
  return out
}
module.exports = { enrichLocal, localArtwork }
