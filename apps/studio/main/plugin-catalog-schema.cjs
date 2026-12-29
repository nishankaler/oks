// Catalogs are untrusted data. Copy individual display fields and declarations,
// never raw sources, executable instructions, arbitrary settings or credentials.
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const sensitive =
  /(?:openkey_p1|ok_live_p1)\.|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?|sk_live_|xox[baprs]-)[\w-]{6,}|\bbearer\s+\S|(?:token|password|secret|api[_ -]?key|authorization)\s*[:=]/i
const privateText =
  /(?:^|[\s("'=\x60])(?:\/(?:[\w.-]+\/|(?:users|home|var|root|tmp|private|etc|opt|mnt|volumes)\b)|~\/|\.{1,2}\/|[a-z]:[\\/]|\\\\)|(?:\b[a-z][\w+.-]*:\/\/|www\.|github\.com[/:])|<[/!]?[a-z][^>]*>/i
const reserved =
  /^(?:\.{1,2}|\.git|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|secrets?|credentials?|node_modules|.*\.(?:pem|key|pfx|p12|asar))$/i

function display(value, limit) {
  if (typeof value !== 'string' || value.length > 8192) return ''
  const text = value
    .replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sensitive.test(text) || privateText.test(text) ? '' : text.slice(0, limit).trimEnd()
}

// Syntactic check only. Callers still need unauthenticated public repository access.
function parseRepo(input) {
  if (typeof input !== 'string' || input.length > 180 || input !== input.trim()) return null
  const repo = input.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/i, '')
  const parts = repo.split('/')
  if (parts.length !== 2 || sensitive.test(repo)) return null
  const [owner, name] = parts
  if (
    owner.length > 39 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(owner) ||
    !/^[\w.-]{1,100}$/.test(name) ||
    name.includes('..') ||
    name.endsWith('.') ||
    /^\.git$/i.test(name)
  )
    return null
  return repo
}

function relative(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || sensitive.test(value)) return null
  if (value === './' || value === '.') return ''
  const path = value.replace(/^\.\//, '').replace(/\/$/, '')
  const parts = path.split('/')
  if (parts.some((part) => !/^@?[\w.+-]{1,128}$/.test(part) || reserved.test(part))) return null
  return path
}

function validRef(ref) {
  return (
    typeof ref === 'string' &&
    ref.length <= 160 &&
    !sensitive.test(ref) &&
    !ref.includes('..') &&
    ref
      .split('/')
      .every((part) => /^[\w][\w.+-]*$/.test(part) && !part.endsWith('.') && !part.endsWith('.lock'))
  )
}

function locate(source, host, root) {
  const type = object(source) ? source.source : ''
  if (typeof source === 'string' || (host === 'codex' && type === 'local')) {
    const path =
      typeof source === 'string'
        ? source.startsWith('./')
          ? relative(source)
          : null
        : relative(source.path)
    if (root === null || path === null || root.length + path.length > 511) return null
    return { kind: 'relative', path: [root, path].filter(Boolean).join('/') }
  }
  if (!['url', 'git-subdir', 'github'].includes(type)) return null
  const target = type === 'github' ? source.repo : source.url
  const repo = parseRepo(target)
  // The archived Claude community catalog also uses owner/name in git-subdir.url.
  if (
    !repo ||
    !(
      type === 'github' ||
      (host === 'claude' && type === 'git-subdir') ||
      target.startsWith('https://github.com/')
    )
  )
    return null
  const path = source.path === undefined && type !== 'git-subdir' ? '' : relative(source.path)
  if (path === null) return null
  if (source.ref !== undefined && !validRef(source.ref)) return null
  if (source.sha !== undefined && (typeof source.sha !== 'string' || !/^[a-f0-9]{40}$/i.test(source.sha)))
    return null
  return { kind: 'github', repo, path, ref: source.ref || '', sha: (source.sha || '').toLowerCase() }
}

function publicEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1024 || sensitive.test(value)) return false
  const match = /^https:\/\/([a-zA-Z0-9.-]+)(\/[\w./-]*)?$/.exec(value)
  if (!match || match[1].length > 253) return false
  const parts = match[1].toLowerCase().split('.')
  const domain = parts.at(-1)
  if (
    parts.length < 2 ||
    !/^[a-z]{2,63}$/.test(domain) ||
    /^(?:localhost|local|internal|private|home|lan|test|invalid|example|onion|corp)$/.test(domain)
  )
    return false
  if (parts.some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return false
  const path = (match[2] || '').slice(1)
  return (
    !path ||
    (relative(path) !== null &&
      !path
        .split('/')
        .some((s) => s.startsWith('.') || /^(?:users|home|private|tmp|var|token|auth)$/i.test(s)))
  )
}

// This is metadata only. Match the fixed server IDs to their executable names,
// and never propagate argument lists, environment variables or startup options.
const commands = {
  clangd: 'clangd',
  'csharp-ls': 'csharp-ls',
  gopls: 'gopls',
  jdtls: 'jdtls',
  'kotlin-lsp': 'kotlin-lsp',
  lua: 'lua-language-server',
  intelephense: 'intelephense',
  pyright: 'pyright-langserver',
  'ruby-lsp': 'ruby-lsp',
  'rust-analyzer': 'rust-analyzer',
  'sourcekit-lsp': 'sourcekit-lsp',
  typescript: 'typescript-language-server',
}

function contributions(row, manifest) {
  for (const key of ['skills', 'commands', 'agents']) {
    const values = Array.isArray(row[key]) ? row[key] : [row[key]]
    const paths = [
      ...new Set(
        values
          .slice(0, 256)
          .map(relative)
          .filter(
            (path) =>
              path &&
              !/(?:^|\/)hooks(?:\/|$)|\.(?:[cm]?[jt]s|sh|command|bat|exe|ps1|py|rb|wasm)$/i.test(path)
          )
      ),
    ]
    // Preserve explicit scope even when every path was rejected. An empty
    // selection must never expand to the default directories on a later read.
    if (paths.length || Object.hasOwn(row, key)) manifest[key] = paths
  }
  const prompts = row.interface?.defaultPrompt
  const starters = (Array.isArray(prompts) ? prompts : [prompts])
    .slice(0, 8)
    .map((value) => display(value, 1000))
    .filter((text) => text && !/`|\$[({\w]|^\/|^[\w.-]+\/[\w.-]+$/.test(text))
  if (starters.length) manifest.interface = { defaultPrompt: starters }

  if (object(row.lspServers)) {
    const servers = {}
    for (const [id, command] of Object.entries(commands)) {
      const data = row.lspServers[id]
      if (data?.command !== command || !object(data.extensionToLanguage)) continue
      const pairs = Object.entries(data.extensionToLanguage)
        .slice(0, 64)
        .filter(
          ([ext, lang]) =>
            /^\.[\w+#-]{1,24}$/.test(ext) &&
            typeof lang === 'string' &&
            /^[a-z0-9][\w+#.-]{0,39}$/i.test(lang) &&
            !sensitive.test(ext + ' ' + lang)
        )
      if (pairs.length) servers[id] = { command, extensionToLanguage: Object.fromEntries(pairs) }
    }
    if (Object.keys(servers).length) manifest.lspServers = servers
  }

  if (object(row.mcpServers)) {
    const servers = {}
    for (const [key, value] of Object.entries(row.mcpServers).slice(0, 64)) {
      if (
        !/^[\w][\w .-]{0,63}$/.test(key) ||
        Object.hasOwn(Object.prototype, key) ||
        sensitive.test(key) ||
        !object(value) ||
        Object.keys(value).length !== 2 ||
        !['http', 'sse'].includes(value.type) ||
        !publicEndpoint(value.url)
      )
        continue
      servers[key] = { type: value.type, url: value.url }
    }
    if (Object.keys(servers).length) manifest.mcpServers = servers
  }
}

function parseCatalog(doc, host) {
  if (host !== 'codex' && host !== 'claude') throw Error('Choose a Codex or Claude catalog.')
  if (!object(doc) || !Array.isArray(doc.plugins) || doc.plugins.length > 5000)
    throw Error('Expected a catalog with up to 5,000 plugins.')
  const root = doc.metadata?.pluginRoot === undefined ? '' : relative(doc.metadata.pluginRoot)
  const entries = []
  for (const row of doc.plugins) {
    if (
      !object(row) ||
      typeof row.name !== 'string' ||
      !/^[a-z0-9][\w. -]{0,127}$/i.test(row.name) ||
      sensitive.test(row.name)
    )
      continue
    const states = [row.policy?.installation, row.installation, row.visibility, row.policy?.visibility]
      .filter((s) => typeof s === 'string')
      .map((s) => s.toUpperCase())
    if (states.includes('HIDDEN') || row.hidden === true) continue
    const titleName = row.name.trim()
    const name = titleName.replace(/ +/g, '-')
    const title = display(row.interface?.displayName, 160) || display(row.displayName, 160) || titleName
    const description = display(row.description, 1600) || display(row.interface?.shortDescription, 1600)
    const category = display(row.category, 80)
    const version =
      typeof row.version === 'string' && /^[\w][\w.+-]{0,63}$/.test(row.version)
        ? display(row.version, 64)
        : ''
    const disabled =
      states.some((s) => s === 'NOT_AVAILABLE' || s === 'DISABLED') ||
      row.enabled === false ||
      row.disabled === true
    const manifest = { name, displayName: title, description }
    const locator = disabled ? null : locate(row.source, host, root)
    if (locator) contributions(row, manifest)
    const reason = locator
      ? ''
      : disabled
        ? 'Installation disabled by the catalog.'
        : row.source?.source === 'command'
          ? 'Command sources are not supported.'
          : 'Unsupported or unsafe plugin source.'
    const unavailable = disabled ? 'disabled' : row.source?.source === 'command' ? 'command' : ''
    entries.push({
      name,
      title,
      description,
      category,
      version,
      locator,
      manifest,
      reason,
      ...(unavailable && { unavailable }),
    })
  }
  return entries
}

module.exports = { parseCatalog, parseRepo }
