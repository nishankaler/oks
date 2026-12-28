const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { parseCatalog, parseRepo } = require('./plugin-catalog-schema.cjs')
const { PublicPlugins } = require('./plugin-catalog-github.cjs')
const { localCatalogs, localPlugin } = require('./plugin-catalog-local.cjs')
const { discover, describe } = require('./plugin-sources.cjs')
const { enrichLocal, localArtwork } = require('./plugin-catalog-art.cjs')
const { compatible, groupListings, alternate, scope } = require('./plugin-listings.cjs')

const paths = {
  claude: ['.claude-plugin/marketplace.json'],
  codex: ['.agents/plugins/marketplace.json', '.agents/plugins/api_marketplace.json'],
}
const standalone = { claude: '.claude-plugin/plugin.json', codex: '.codex-plugin/plugin.json' }
const hosts = { claude: 'Claude Code', codex: 'Codex' }
const key = (...args) => createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 32)
const publicKey = (repo, file) => key('public', repo.toLowerCase(), file)
const builtins = () => require('./plugin-catalogs.json')
const badge = (repo, file) =>
  repo +
  (file.endsWith('api_marketplace.json') ? ' · API' : file.endsWith('/plugin.json') ? ' · Plugin' : '')
const limit = 16 * 1024 * 1024
const unlisted = 'This marketplace has no usable listings.'
function checkedCatalog(source) {
  const { host, repo, path: file, sha, doc } = source || {}
  if (
    !Object.hasOwn(paths, host) ||
    (!paths[host].includes(file) && file !== standalone[host]) ||
    !repo ||
    parseRepo(repo) !== repo ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !Array.isArray(doc?.plugins)
  )
    throw Error('Invalid marketplace metadata.')
  const entries = parseCatalog(doc, host)
  if (!entries.length) throw Error(unlisted)
  return { ...source, id: publicKey(repo, file), label: badge(repo, file), entries }
}

// Keep only validated public fields. Raw manifests can include hooks or server configuration.
function snapshot(source) {
  const { repo, host, path: file, sha, entries } = source
  const plugins = entries.map(
    ({ manifest, locator, name, title, description, version, category, unavailable }) => {
      const source = !locator
        ? { source: unavailable === 'command' ? 'command' : 'unavailable' }
        : locator.kind === 'relative'
          ? { source: 'local', path: './' + locator.path }
          : {
              source: locator.path ? 'git-subdir' : 'url',
              url: 'https://github.com/' + locator.repo,
              ...(locator.path && { path: locator.path }),
              ...(locator.ref && { ref: locator.ref }),
              ...(locator.sha && { sha: locator.sha }),
            }
      return {
        ...manifest,
        ...(unavailable === 'disabled' && { disabled: true }),
        name,
        displayName: title,
        description,
        version,
        category,
        source: host === 'claude' && locator?.kind === 'relative' ? source.path : source,
      }
    }
  )
  return { repo, host, path: file, sha, doc: { name: 'studio', plugins } }
}

function publicEntry(market, item) {
  const { name, title, description, category, version, reason, locator } = item
  const { host, id: marketId } = market
  const relative = locator?.kind === 'relative'
  const repo = (relative ? market.repo : locator?.repo) || ''
  const root = (locator?.path || '').replace(/(?:^|\/)\.(?:claude|codex)-plugin\/plugin\.json$/i, '')
  const revision = (relative ? market.sha : locator?.sha) || ''
  const origin = market.repo?.toLowerCase() || market.root
  // Separate publishers cannot silently replace each other's plugins. Within a
  // publisher the same folder can appear in both the default and API lists.
  const id = key('catalog', host, origin, name, repo.toLowerCase(), root)
  return {
    id,
    name,
    title,
    description,
    category,
    version,
    reason,
    host,
    marketIds: [marketId],
    repo,
    location: repo ? root : '',
    revision,
    ref: locator?.ref || '',
    legacy: !!market.legacy,
    remote: !!repo,
    local: !repo && !!locator,
  }
}
class PluginCatalog {
  constructor(dir, home, { github = new PublicPlugins(), bundled = builtins() } = {}) {
    this.file = path.join(dir, 'plugin-marketplaces.json')
    this.home = home
    this.github = github
    this.defaults = new Map(
      bundled.map((s) => {
        const row = { ...checkedCatalog(s), label: s.label, legacy: !!s.legacy, builtin: true }
        return [row.id, row]
      })
    )
    this.remote = new Map(this.defaults)
    this.local = new Map()
    this.issues = []
    this.readCache()
    this.rebuild()
  }

  readCache() {
    try {
      const stat = fs.lstatSync(this.file)
      if (!stat.isFile() || stat.size > limit) throw Error()
      const list = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(list) || list.length > 64) throw Error()
      const cached = new Map(this.remote)
      for (const item of list) {
        const row = checkedCatalog(item)
        const original = this.defaults.get(row.id)
        const data = {
          id: row.id,
          repo: row.repo,
          host: row.host,
          path: row.path,
          sha: row.sha,
          entries: row.entries,
          builtin: !!original,
          legacy: !!original?.legacy,
          label: original?.label || row.label,
          updated: true,
        }
        cached.set(row.id, data)
      }
      this.remote = cached
    } catch (e) {
      if (e.code !== 'ENOENT') {
        this.cacheError = 'Saved marketplace data is unreadable. Using the bundled index.'
        this.issues.push(this.cacheError)
      }
    }
  }
  save(remote) {
    if (this.cacheError) throw Error(this.cacheError)
    if (remote.size > 64) throw Error('Remove a custom marketplace before adding another.')
    const json = JSON.stringify([...remote.values()].filter((s) => s.updated).map(snapshot))
    if (Buffer.byteLength(json) > limit) throw Error('Saved marketplace data exceeds 16 MB.')
    const tmp = this.file + '.' + randomUUID()
    try {
      fs.writeFileSync(tmp, json, { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, this.file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
    this.remote = remote
  }

  rebuild() {
    const items = new Map(),
      markets = []
    for (const source of [...this.remote.values(), ...this.local.values()]) {
      const { id, host, label, sha, repo, builtin, legacy, updated } = source
      const where = {
        id,
        host,
        label,
        repo: repo || '',
        sha: sha || '',
        builtin: !!builtin,
        legacy: !!legacy,
        updated: !!updated,
        local: !repo,
        count: source.entries.length,
      }
      markets.push(where)
      for (const item of source.entries) {
        const view = publicEntry(source, item)
        if (item.cached) {
          view.id = item.cached.id
          view.local = true
        }
        const prior = items.get(view.id)
        if (prior) {
          if (
            prior.view.revision === view.revision &&
            prior.view.ref === view.ref &&
            prior.view.reason === view.reason &&
            prior.view.version === view.version &&
            scope(prior.item) === scope(item)
          ) {
            if (!prior.view.marketIds.includes(id)) prior.view.marketIds.push(id)
            if (prior.view.title === view.name) prior.view.title = view.title
            prior.view.description ||= view.description
            prior.view.category ||= view.category
            continue
          }
          // Two indexes from one publisher can pin different revisions or
          // select different skills. Keep both previews independently reachable.
          view.id = key('catalog-variant', view.id, id)
          if (items.has(view.id)) continue
        }
        items.set(view.id, { view, market: source, item })
      }
    }
    this.items = items
    this.rows = groupListings(items)
    this.markets = markets
  }
  list() {
    return {
      rows: this.rows,
      markets: this.markets,
      issues: this.issues,
    }
  }
  lookup(id) {
    const row = this.items.get(id)
    if (!row) throw Error('The marketplace listing changed. Choose the plugin again.')
    return row
  }
  async change(fn) {
    if (this.busy) throw Error('Another marketplace update is running.')
    this.busy = true
    try {
      const issues = []
      await fn(issues)
      this.issues = [...new Set([...(this.cacheError ? [this.cacheError] : []), ...issues])]
      this.rebuild()
      return this.list()
    } finally {
      this.busy = false
    }
  }

  scan(selected = []) {
    return this.change(async (issues) => {
      const result = await localCatalogs(this.home, selected)
      issues.push(...result.issues)
      const local = new Map([...this.local].filter(([, source]) => selected.length || source.picked))
      for (const source of result.catalogs) {
        try {
          const entries = parseCatalog(source.doc, source.host)
          if (!entries.length) throw Error()
          const id = key('local', source.file)
          local.set(id, { ...source, id, entries, picked: !!selected.length || !!local.get(id)?.picked })
        } catch {
          issues.push('A local marketplace could not be read. Check its plugin list.')
        }
      }
      if (!selected.length) {
        const cached = await discover(this.home)
        if (cached.length) {
          const id = key('cache', 'local')
          const entries = cached.map((cached) => ({
            cached,
            name: cached.name,
            title: cached.name,
            category: '',
            version: '',
            description: '',
            reason: '',
          }))
          local.set(id, { id, host: 'local', label: 'Plugins and tools on this Mac', entries })
        }
      }
      if (!local.size && !issues.length) issues.push('No plugins or marketplaces found on this Mac.')
      if (local.size > 128 || [...local.values()].reduce((n, s) => n + s.entries.length, 0) > 20000)
        throw Error('Too many local listings. Remove a source before adding another.')
      // Keep all discoverable files in one local source. Only cached plugins
      // with known manifest layouts need an extra artwork lookup.
      const artwork = []
      for (const market of local.values()) {
        if (market.host !== 'local') artwork.push(market)
        else {
          for (const [host, name] of Object.entries(hosts)) {
            const entries = market.entries.filter(({ cached }) => cached.source === name)
            artwork.push({ host, entries })
          }
        }
      }
      await enrichLocal(artwork)
      this.local = local
    })
  }

  async artwork(ids) {
    if (!Array.isArray(ids) || ids.length > 12) throw Error('Choose one page of marketplace artwork.')
    return localArtwork(ids.map((id) => this.lookup(id)))
  }
  async getRemote(repo, host, file, sha) {
    const data = await this.github.manifest(repo, sha, file)
    // A standalone repository contributes its own root. Repository-level skills and
    // server paths belong to describe(), never to the marketplace index.
    let doc = data
    if (file === standalone[host]) {
      const {
        name,
        displayName,
        description,
        version,
        category,
        policy,
        hidden,
        disabled,
        enabled,
        installation,
        visibility,
      } = data || {}
      doc = {
        plugins: [
          {
            name,
            displayName: data?.interface?.displayName || displayName,
            description: description || data?.interface?.shortDescription,
            version,
            category,
            policy,
            hidden,
            disabled,
            enabled,
            installation,
            visibility,
            source: './',
          },
        ],
      }
    }
    const row = checkedCatalog({ repo, path: file, host, sha, doc })
    const original = this.defaults.get(row.id)
    return {
      id: row.id,
      host,
      repo,
      path: file,
      sha,
      entries: row.entries,
      updated: true,
      label: original?.label || row.label,
      builtin: !!original,
      legacy: !!original?.legacy,
    }
  }

  add({ host, repo: input } = {}) {
    return this.change(async () => {
      const repo = parseRepo(input)
      const formats = host === undefined ? Object.keys(paths) : [host]
      if (!repo || formats.some((format) => typeof format !== 'string' || !Object.hasOwn(paths, format)))
        throw Error('Choose a public GitHub repository in owner/name format.')
      const next = new Map(this.remote)
      const sha = await this.github.revision(repo)
      let found = false
      const probe = async (format, file) => {
        try {
          const source = await this.getRemote(repo, format, file, sha)
          next.set(source.id, source)
          found = true
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }
      for (const format of formats) for (const file of paths[format]) await probe(format, file)
      if (!found) for (const format of formats) await probe(format, standalone[format])
      if (!found) throw Error('No marketplace or root plugin was found in this repository.')
      this.save(next)
    })
  }

  refresh(id) {
    return this.change(async (issues) => {
      const sources = [...this.remote.values()].filter((s) => !id || s.id === id)
      if (!sources.length) throw Error('Choose a public marketplace to refresh.')
      const next = new Map(this.remote),
        revisions = new Map()
      let updates = 0
      for (const source of sources) {
        const { repo, host, path: file, label } = source
        try {
          if (!revisions.has(repo)) revisions.set(repo, this.github.revision(repo))
          const sha = await revisions.get(repo)
          if (sha === source.sha && source.updated) continue
          const update = await this.getRemote(repo, host, file, sha)
          next.set(source.id, update)
          updates++
        } catch (error) {
          issues.push(label + ' · Kept the previous index. ' + error.message)
          if (error.code === 'RATE_LIMIT' || error.code === 'ETIMEDOUT' || error.code === 'GITHUB') break
        }
      }
      if (updates) this.save(next)
    })
  }

  remove(id) {
    return this.change(async () => {
      if (this.local.has(id)) this.local.delete(id)
      else {
        const selected = this.remote.get(id)
        if (!selected || selected.builtin) throw Error('Only added marketplaces can be removed.')
        const next = new Map(this.remote)
        next.delete(id)
        this.save(next)
      }
    })
  }

  async inspect(id) {
    const snapshot = this.lookup(id)
    const check = () => {
      if (this.items.get(id) !== snapshot) throw Error('Marketplace updated. Review the plugin again.')
    }
    const pack = await this.readPack(snapshot, id)
    check()
    const fallback = !compatible(pack) && alternate(snapshot)
    if (fallback) {
      const other = await this.readPack(fallback, id)
      check()
      if (compatible(other)) {
        other.unsupported = [...new Set([...pack.unsupported, ...other.unsupported])]
        return other
      }
    }
    return pack
  }

  async readPack({ item, market, view }, id) {
    if (view.reason) throw Error(view.reason)
    const source = view.repo || market.label
    const options = { entry: item.manifest, host: view.host }
    let file,
      revision = ''
    if (item.cached) {
      return describe(item.cached.file, item.cached.source, id)
    } else if (view.remote) {
      revision = view.revision || (await this.github.revision(view.repo, view.ref || 'HEAD'))
      options.reader = await this.github.open({ repo: view.repo, sha: revision, path: view.location })
      // Only used for relative path math with the virtual reader.
      file = path.resolve('/catalog', view.location || view.name)
    } else {
      const relative = item.locator.path.replace(/(?:^|\/)\.(?:claude|codex)-plugin\/plugin\.json$/i, '')
      file = await localPlugin(market.root, relative)
    }
    const pack = await describe(file, source, id, options)
    pack.catalog = {
      repo: view.repo,
      location: view.location,
      marketId: market.id,
      revision,
      market: market.label,
      host: view.host,
      name: view.name,
      version: view.version,
    }
    return pack
  }
}
module.exports = { PluginCatalog }
