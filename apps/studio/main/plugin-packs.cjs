const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { discover, describe, pickedSource } = require('./plugin-sources.cjs')
const { snippetsForFile, languageForFile } = require('./vscode-import.cjs')
const { compatible } = require('./plugin-listings.cjs')

function summary({
  id,
  name,
  source,
  description,
  starters = [],
  languages = [],
  languageServers = [],
  catalog,
  instructions,
  snippets,
  themes,
  servers,
  apps = [],
  unsupported,
}) {
  return {
    id,
    name,
    source,
    description,
    starters: starters.length,
    languages: languages.length,
    languageServers: languageServers.length,
    ...(catalog && { catalog }),
    instructions: instructions.length,
    snippets: snippets.length,
    themes: themes.length,
    servers: servers.length,
    apps: apps.length,
    unsupported,
  }
}
class PluginPacks {
  constructor(dir, home = os.homedir()) {
    this.home = home
    this.dir = dir
    this.file = path.join(dir, 'plugin-packs.json')
    this.sources = new Map()
    this.pending = new Map()
    this.rows = []
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (
        !Array.isArray(data) ||
        data.some(
          (row) =>
            !row?.id ||
            (row.languages !== undefined && !Array.isArray(row.languages)) ||
            (row.languageServers !== undefined && !Array.isArray(row.languageServers)) ||
            (row.starters !== undefined && !Array.isArray(row.starters)) ||
            (row.apps !== undefined && !Array.isArray(row.apps)) ||
            !['instructions', 'snippets', 'themes', 'servers', 'unsupported'].every((k) =>
              Array.isArray(row[k])
            )
        )
      )
        throw Error()
      this.rows = data
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.error = 'Could not read plugin-packs.json. Restore the file before importing.'
    }
  }
  save(rows) {
    if (this.error) throw Error(this.error)
    const data = JSON.stringify(rows)
    if (Buffer.byteLength(data) > 32 * 1024 * 1024)
      throw Error('Remove a plugin first. Library limit is 32 MB.')
    const temp = this.file + '.' + randomUUID()
    try {
      fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 })
      fs.renameSync(temp, this.file)
      this.rows = rows
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  list() {
    if (this.error) throw Error(this.error)
    return this.rows.map(summary)
  }
  get catalog() {
    if (!this._catalog) {
      const { PluginCatalog } = require('./plugin-catalog.cjs')
      this._catalog = new PluginCatalog(this.dir, this.home)
    }
    return this._catalog
  }
  languageServers() {
    return this.rows.flatMap((pack) =>
      (pack.languageServers || []).map((row) => ({ ...row, packName: pack.name }))
    )
  }
  async scan() {
    const rows = await discover(this.home)
    this.sources = new Map(rows.map((row) => [row.id, row]))
    return rows.map(({ id, name, source }) => ({ id, name, source }))
  }
  async inspect(id, picked) {
    const item = picked ? await pickedSource(this.home, picked) : this.sources.get(id)
    if (!item) throw Error('Scan this Mac again.')
    return this.preview(await describe(item.file, item.source, item.id))
  }
  async inspectCatalog(id) {
    return this.preview(await this.catalog.inspect(id))
  }
  preview(pack) {
    const token = randomUUID()
    if (this.pending.size >= 4) this.pending.delete(this.pending.keys().next().value)
    this.pending.set(token, pack)
    return { ...pack, token }
  }
  // A batch is a single, short-lived snapshot. The renderer can select from
  // reviewed IDs but cannot provide paths or replace the reviewed content.
  async reviewBatch(ids, fromCatalog = false) {
    const limit = fromCatalog ? 1024 : 150
    if (!Array.isArray(ids) || !ids.length || ids.length > limit || new Set(ids).size !== ids.length)
      throw Error('Filter the scan to review between 1 and ' + limit + ' plugins at a time.')
    const sources = ids.map((id) => (fromCatalog ? this.catalog.lookup(id).view : this.sources.get(id)))
    if (fromCatalog && sources.filter((row) => row.remote).length > 12)
      throw Error('Review up to 12 GitHub plugins at once. Choose fewer to limit downloads.')
    if (sources.some((item) => !item)) throw Error('Scan this Mac again.')
    const token = randomUUID()
    this.currentReview = token
    const original = this.rows
    const snapshot = fromCatalog ? this.catalog.items : this.sources
    this.batch = null
    const available = [],
      skipped = []
    let size = 0
    for (const item of sources) {
      if (this.currentReview !== token) throw Error('Another plugin review started.')
      try {
        const pack = fromCatalog
          ? await this.catalog.inspect(item.id)
          : await describe(item.file, item.source, item.id)
        const bytes = Buffer.byteLength(JSON.stringify(pack))
        if (size + bytes > 32 * 1024 * 1024) {
          skipped.push({ name: item.name, reason: 'Exceeds batch size' })
        } else if (compatible(pack)) {
          available.push(pack)
          size += bytes
        } else skipped.push({ name: item.name, reason: 'No supported data' })
      } catch (e) {
        if (fromCatalog && e.code === 'RATE_LIMIT') throw e
        skipped.push({ name: item.name, reason: item.reason || 'Inspect individually for details' })
      }
    }
    if (
      this.currentReview !== token ||
      original !== this.rows ||
      snapshot !== (fromCatalog ? this.catalog.items : this.sources)
    )
      throw Error('Plugin sources changed. Review your selection again.')
    this.batch = { token, available, original }
    return { token, rows: available.map(summary), skipped }
  }
  batchPreview({ token, id } = {}) {
    const batch = this.batch
    const item =
      batch &&
      batch.token === token &&
      batch.original === this.rows &&
      batch.available.find((p) => p.id === id)
    if (!item) throw Error('Preview expired. Review these plugins again.')
    return item
  }
  async importBatch({ token, ids }, ask) {
    const batch = this.batch
    if (!batch || token !== batch.token || batch.original !== this.rows)
      throw Error('The plugin list changed. Review these plugins again.')
    if (!Array.isArray(ids) || !ids.length || ids.length > batch.available.length)
      throw Error('Select compatible plugins to import.')
    const selected = batch.available.filter((p) => ids.includes(p.id))
    if (selected.length !== ids.length) throw Error('Choose plugins from this preview.')
    const others = this.rows.filter((p) => !ids.includes(p.id))
    if (
      !(await ask(
        'Import ' + selected.length + ' plugins?',
        'This copies supported data into Studio and updates ' +
          (this.rows.length - others.length) +
          ' existing packs. No servers will connect. Select instructions explicitly before sending them to a model.\n\n' +
          selected
            .slice(0, 12)
            .map((p) => p.name)
            .join(', ') +
          (selected.length > 12 ? '…' : ''),
        'Import'
      ))
    )
      return false
    if (this.batch !== batch || batch.original !== this.rows)
      throw Error('Plugins changed during review. Check the list again.')
    this.save([...selected, ...others])
    this.batch = null
    return true
  }
  installed(id) {
    const pack = this.rows.find((row) => row.id === id)
    if (!pack) throw Error('Plugin removed. Refresh Plugins.')
    return pack
  }
  async install(token, ask) {
    const pack = this.pending.get(token)
    if (!pack) throw Error('Preview expired. Inspect this plugin again.')
    if (!compatible(pack)) throw Error('No compatible contributions found.')
    const previous = this.rows.find((r) => r.id === pack.id)
    const action = previous ? 'Update' : 'Import'
    const detail = [
      (pack.languageServers?.length || 0) +
        ' language server suggestions, ' +
        pack.languages.length +
        ' language associations, ' +
        pack.starters.length +
        ' prompts, ' +
        pack.instructions.length +
        ' instruction files, ' +
        pack.snippets.length +
        ' snippets, ' +
        pack.themes.length +
        ' themes, ' +
        pack.servers.length +
        ' server suggestions and ' +
        pack.apps.length +
        ' app references.',
      pack.catalog?.repo && 'Source · ' + pack.catalog.repo + ' at ' + pack.catalog.revision,
      'Review content before using it. Selected instructions go to your model. Servers connect separately.',
      previous ? 'This replaces the previous local copy in Studio.' : '',
    ]
      .filter(Boolean)
      .join('\n')
    if (!(await ask(action + ' ' + pack.name + '?', detail, action))) return false
    if (this.pending.get(token) !== pack || this.rows.find((r) => r.id === pack.id) !== previous)
      throw Error('Plugin changed. Inspect it again.')
    this.save([pack, ...this.rows.filter((r) => r.id !== pack.id)])
    this.pending.delete(token)
    return true
  }
  async remove(id, ask) {
    const pack = this.installed(id)
    if (
      !(await ask(
        'Remove ' + pack.name + '?',
        'This removes the copy in Studio. Original files and separately approved connections stay in place.',
        'Remove'
      ))
    )
      return false
    if (this.installed(id) !== pack) throw Error('Plugin changed. Refresh Plugins.')
    this.save(this.rows.filter((r) => r.id !== id))
    return true
  }
  plugins() {
    return this.rows.flatMap((p) =>
      p.instructions.map(({ id, name, summary }) => ({
        id,
        name,
        summary,
        kind: 'plugin',
        installed: true,
        pack: p.id,
        source: p.name,
      }))
    )
  }
  detail(id) {
    for (const pack of this.rows) {
      const row = pack.instructions.find((r) => r.id === id)
      if (row) return row
    }
    throw Error('This plugin changed or was removed. Select it again.')
  }
  languages(file) {
    if (typeof file !== 'string' || file.length > 4096) throw Error('Invalid editor path.')
    return this.rows.flatMap((p) => p.languages || [])
  }
  language(file) {
    return languageForFile(this.languages(file), file)
  }
  snippets(file) {
    return snippetsForFile(
      this.rows.flatMap((p) => p.snippets),
      file,
      this.languages(file)
    )
  }
}
module.exports = { PluginPacks }
