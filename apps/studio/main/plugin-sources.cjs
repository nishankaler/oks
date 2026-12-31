// Local imports produce data only. Never run plugin entrypoints or evaluate a
// command, environment variable or credential placeholder while inspecting it.
const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const { createHash } = require('node:crypto')
const { validateServer } = require('./integrations.cjs')
const { links } = require('./shared/apps.cjs')
const { readExtension, readContributions, parseStandalone, parseJSONC } = require('./vscode-import.cjs')
const { packageReader } = require('./plugin-archive.cjs')
const { languageSuggestions } = require('./plugin-lsp.cjs')

const digest = (s) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const {
  plain,
  asList,
  sensitive,
  label,
  portablePrompt,
  components,
  manualPrompts,
  references,
  appSuggestions,
} = require('./plugin-declarations.cjs')
const textKeys = [
  'skills',
  'commands',
  'agents',
  'rules',
  'prompts',
  'instructions',
  'output-styles',
  'outputStyles',
]
const markdownFile = /\.(md|mdc|markdown)$/i
const reserved =
  /^(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.netrc|\.npmrc|(?:credentials?|secrets?)(?:\..*)?|node_modules|.*\.asar)$/i
const manifests = [
  'plugin.json',
  '.codex-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  'gemini-extension.json',
]
async function isFile(file) {
  try {
    return (await fsp.lstat(file)).isFile() && (await fsp.realpath(file)) === file
  } catch {
    return false
  }
}
async function entries(dir) {
  const result = []
  try {
    if ((await fsp.realpath(dir)) !== dir) return []
    const stream = await fsp.opendir(dir)
    for await (const item of stream) {
      if (result.length === 1024) break
      if (item.isDirectory() || item.isFile()) result.push(item)
    }
  } catch (e) {
    if (!['ENOTDIR', 'ENOENT', 'EACCES', 'EPERM'].includes(e.code)) throw e
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
}

const cacheRoots = [
  ['.codex/plugins/cache', 'Codex'],
  ['.claude/plugins/cache', 'Claude Code'],
  ['.cursor/plugins/cache', 'Cursor'],
]
const extensionRoots = [
  ['.vscode/extensions', 'VS Code'],
  ['.vscode-insiders/extensions', 'VS Code Insiders'],
  ['.cursor/extensions', 'Cursor'],
  ['.windsurf/extensions', 'Windsurf'],
  ['.gemini/extensions', 'Gemini'],
]
const extensionKey = (name) => name.replace(/-\d+\.\d+\.\d+.*$/, '')

// Scans and file pickers must identify the same installed pack, even across cache upgrades.
async function pickedSource(home, file) {
  const base = await fsp.realpath(home)
  let folder = file
  if (!(await fsp.lstat(file)).isDirectory()) {
    if (!['plugin.json', 'gemini-extension.json', 'package.json'].includes(path.basename(file)))
      return { file, source: 'Local' }
    folder = path.dirname(file)
    if (
      path.basename(file) === 'plugin.json' &&
      /^\.(codex|claude|cursor)-plugin$/.test(path.basename(folder))
    )
      folder = path.dirname(folder)
  }
  for (const [dir, source] of cacheRoots) {
    const rel = path.relative(path.join(base, dir), folder)
    const parts = rel.split(path.sep)
    if (parts.length === 3 && !parts.includes('..'))
      return { file, source, id: digest(path.dirname(folder)) }
  }
  for (const [dir, source] of extensionRoots) {
    const root = path.join(base, dir)
    if (path.dirname(folder) === root)
      return { file, source, id: digest(path.join(root, extensionKey(path.basename(folder)))) }
  }
  return { file, source: 'Local', id: digest(folder) }
}

async function discover(home) {
  const base = await fsp.realpath(home)
  const rows = new Map()
  function add(file, source, name, key = file) {
    if (rows.size < 1024) rows.set(file, { file, source, name: label(name), id: digest(key) })
  }
  // Inspect directory names only until the user opens an item.
  for (const [folder, source] of [
    ['.codex/skills', 'Codex'],
    ['.codex/skills/.system', 'Codex system'],
    ['.claude/skills', 'Claude Code'],
    ['.agents/skills', 'Agent Skills'],
    ['.config/opencode/skills', 'OpenCode'],
    ['.cursor/skills', 'Cursor'],
    ['.gemini/skills', 'Gemini'],
    ['.codeium/windsurf/skills', 'Windsurf'],
    ['.codex/prompts', 'Codex'],
    ['.claude/commands', 'Claude Code'],
    ['.cursor/commands', 'Cursor'],
    ['.config/opencode/commands', 'OpenCode'],
    ['.config/opencode/agents', 'OpenCode'],
    ['.claude/agents', 'Claude Code'],
    ['.claude/output-styles', 'Claude Code'],
    ['.cursor/rules', 'Cursor'],
    ['.windsurf/rules', 'Windsurf'],
  ]) {
    const file = path.join(base, folder)
    if (
      (await entries(file)).some(
        (f) => (f.isDirectory() && !f.name.startsWith('.')) || /\.(mdc?|markdown)$/i.test(f.name)
      )
    )
      add(file, source, source + ' ' + path.basename(file))
  }
  for (const [folder, source] of cacheRoots) {
    const dir = path.join(base, folder)
    for (const market of (await entries(dir)).filter((d) => d.isDirectory()).slice(0, 64)) {
      const cache = path.join(dir, market.name)
      for (const item of await entries(cache)) {
        if (!item.isDirectory() || rows.size >= 1024) continue
        const plugin = path.join(cache, item.name)
        const latest = (await entries(plugin))
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .at(-1)
        if (latest) add(path.join(plugin, latest.name), source, item.name + ' · ' + latest.name, plugin)
      }
    }
  }
  const codexPlugins = path.join(base, '.codex/plugins')
  for (const item of await entries(codexPlugins)) {
    if (!item.isDirectory() || ['cache', 'data', 'marketplaces'].includes(item.name)) continue
    const plugin = path.join(codexPlugins, item.name)
    const found = await Promise.all(
      ['.codex-plugin/plugin.json', 'plugin.json'].map((file) => isFile(path.join(plugin, file)))
    )
    if (found.some(Boolean)) add(plugin, 'Codex', item.name)
  }
  for (const [folder, source] of extensionRoots) {
    const dir = path.join(base, folder)
    const newest = new Map()
    for (const item of await entries(dir)) {
      if (item.isDirectory() && !item.name.startsWith('.')) newest.set(extensionKey(item.name), item.name)
    }
    for (const [key, name] of newest) add(path.join(dir, name), source, name, path.join(dir, key))
  }
  for (const [product, source] of [
    ['Code', 'VS Code'],
    ['Code - Insiders', 'VS Code Insiders'],
    ['Cursor', 'Cursor'],
    ['Windsurf', 'Windsurf'],
  ]) {
    const dir = path.join(base, 'Library/Application Support', product, 'User/snippets')
    for (const item of await entries(dir)) {
      if (item.isFile() && !item.name.startsWith('.') && /\.(code-snippets|jsonc?)$/i.test(item.name))
        add(path.join(dir, item.name), source, item.name)
    }
  }
  return [...rows.values()]
}

async function describe(file, source = 'Local', id = digest(file), options = {}) {
  // Public packs use an in-memory reader with the same boundaries as ZIP imports.
  const { reader, entry, host } = options
  const stat = reader ? null : await fsp.lstat(file)
  if (!reader && (stat.isSymbolicLink() || (await fsp.realpath(file)) !== file))
    throw Error('Choose an original plugin, not a link.')
  const archive = reader || (stat.isFile() && /\.zip$/i.test(file) ? await packageReader(file) : null)
  let base = archive || stat.isDirectory() ? file : path.dirname(file)
  const picked = !archive && stat.isFile() ? path.basename(file) : ''
  const children = (target) => (archive ? archive.entries(path.relative(base, target)) : entries(target))
  if (picked === 'plugin.json' && /^\.(codex|claude|cursor)-plugin$/.test(path.basename(base)))
    base = path.dirname(base)
  let budget = 4 * 1024 * 1024
  let reads = 0
  function resolve(rel) {
    if (
      typeof rel !== 'string' ||
      !rel ||
      rel.length > 1024 ||
      /[\x00-\x1f\\:]/.test(rel) ||
      path.isAbsolute(rel) ||
      rel.split('/').some((part) => part === '..' || reserved.test(part))
    )
      throw Error('Plugin files must be inside their folder.')
    const target = path.resolve(base, rel)
    if (!target.startsWith(base + path.sep)) throw Error('Invalid plugin path.')
    return target
  }
  async function content(rel, optional = false) {
    if (++reads > 640) throw Error('Too many plugin files. Select a smaller folder.')
    const target = resolve(rel)
    try {
      if (archive) {
        const bytes = await archive.read(path.relative(base, target), Math.min(budget, 512 * 1024))
        budget -= bytes.length
        const text = new TextDecoder('utf8', { fatal: true }).decode(bytes)
        if (text.includes('\0')) throw Error('Choose a text plugin.')
        return text
      }
      if ((await fsp.realpath(target)) !== target) throw Error('Linked plugin files are unavailable.')
      const handle = await fsp.open(
        target,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
      )
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > 512 * 1024 || info.size > budget)
          throw Error('Choose text files up to 512 KB and a bundle under 4 MB.')
        const buffer = Buffer.alloc(info.size + 1)
        const { bytesRead } = await handle.read(buffer)
        if (bytesRead !== info.size) throw Error('Plugin changed. Inspect it again.')
        budget -= info.size
        const text = new TextDecoder('utf8', { fatal: true }).decode(buffer.subarray(0, info.size))
        if (text.includes('\0')) throw Error('Choose a text plugin.')
        return text
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (optional && e.code === 'ENOENT') return null
      throw e
    }
  }
  async function json(rel, optional = false) {
    const text = await content(rel, optional)
    if (text === null) return null
    try {
      return parseJSONC(text)
    } catch {}
    throw Error('Expected a JSON object in ' + path.basename(rel) + '.')
  }

  const skipped = new Set(),
    servers = [],
    languageServers = [],
    apps = [],
    instructions = []
  const seen = new Set()
  const linkedDocs = []
  async function markdown(rel, referenceName = '') {
    if (!markdownFile.test(rel) || seen.has(resolve(rel))) return
    seen.add(resolve(rel))
    const text = await content(rel, true)
    if (text === null) {
      if (referenceName) skipped.add('Unavailable skill references')
      return
    }
    const body = text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim()
    if (!body || body.length > 150000 || sensitive(body)) {
      skipped.add('Empty, oversized or sensitive Markdown')
      return
    }
    const skill = /^skill\.md$/i.test(path.basename(rel))
    const name = referenceName || (skill ? path.basename(path.dirname(resolve(rel))) : path.parse(rel).name)
    if (!label(name)) {
      skipped.add('Sensitive Markdown name')
      return
    }
    instructions.push({ name: label(name), instructions: body })
    if (skill && !referenceName) {
      const docs = references(body)
      for (const doc of docs.slice(0, 8)) {
        if (linkedDocs.length >= 24) {
          skipped.add('Additional skill references')
          break
        }
        linkedDocs.push({
          rel: path.join(path.dirname(rel), doc),
          name: name + ' · ' + path.parse(doc).name,
        })
      }
      if (docs.length > 8) skipped.add('Additional skill references')
    }
    return true
  }

  const inspected = new Set()
  async function collect(rel, skills = false, depth = 0) {
    if (markdownFile.test(rel)) return markdown(rel)
    if (depth > 3 || rel === '.' || rel === './') return
    const dir = resolve(rel)
    if (inspected.has(dir)) return
    if (inspected.size >= 200) throw Error('Too many plugin folders. Choose a smaller bundle.')
    inspected.add(dir)
    const items = await children(dir)
    const skillFile = skills && items.find((item) => /^skill\.md$/i.test(item.name))
    if (skillFile) {
      await markdown(path.join(rel, skillFile.name))
      return
    }
    for (const entry of items) {
      if (
        entry.name.startsWith('.') ||
        reserved.test(entry.name) ||
        /^(?:hooks|scripts|references)$/i.test(entry.name)
      )
        continue
      const next = path.join(rel, entry.name)
      if (entry.isFile()) {
        if (!skills || depth === 0) await markdown(next)
      } else if (entry.isDirectory()) {
        if (skills && depth === 0 && (await markdown(path.join(next, 'SKILL.md')))) continue
        await collect(next, skills, depth + 1)
      }
    }
  }

  function suggest(app) {
    if (apps.length >= 50) skipped.add('Additional app references')
    else if (!apps.some((item) => item.name === app.name)) apps.push(app)
  }
  function mcp(data) {
    if (!data) return
    let rows = data.mcpServers || data.servers || data.mcp || data
    if (Array.isArray(rows))
      rows = Object.fromEntries(rows.filter((o) => plain(o) && label(o.name)).map((o) => [o.name, o]))
    if (!plain(rows)) return
    for (const [key, row] of Object.entries(rows).slice(0, 100)) {
      if (!plain(row)) continue
      const name = label(key)
        .replace(/[^a-z0-9_-]/gi, '-')
        .slice(0, 64)
      if (servers.some((s) => s.name === name)) continue
      if (servers.length >= 100) {
        skipped.add('Additional MCP servers')
        return
      }
      const config = row.extensions?.['com.openai']
      if (
        config?.urlTemplates ||
        config?.urlTemplate ||
        row.urlTemplates ||
        row.urlTemplate ||
        (row.httpUrl && row.url) ||
        (['local', 'stdio'].includes(row.type) && (row.url || row.httpUrl)) ||
        (row.type && !['local', 'stdio'].includes(row.type) && row.command) ||
        (row.type &&
          !['local', 'remote', 'stdio', 'sse', 'http', 'streamableHttp', 'streamable-http'].includes(
            row.type
          ))
      ) {
        skipped.add('Templated or unsupported MCP transport')
        continue
      }
      if (
        row.headers ||
        row.env ||
        row.environment ||
        row.env_vars ||
        row.envVars ||
        row.http_headers ||
        row.env_http_headers ||
        row.bearer_token_env_var ||
        row.oauth ||
        row.auth ||
        config?.auth ||
        row.token ||
        row.bearerTokenEnvVar
      )
        skipped.add('Credentials, headers and environment settings')
      try {
        const endpoint = row.httpUrl ?? row.url
        if (typeof endpoint === 'string' && endpoint) {
          if (endpoint.length > 2048 || sensitive(endpoint) || /[{}$]|%7[bd]/i.test(endpoint)) throw Error()
          const type = row.type === 'sse' ? 'sse' : 'http'
          const { url } = validateServer({ name, type, url: endpoint })
          servers.push({ name, type, url })
          if (type === 'sse') continue
          const provider = Object.keys(links).find((p) => new URL(links[p]).href === url)
          if (provider) suggest({ name: provider, provider })
        } else {
          // Never import argv or env. Many local configurations put tokens there.
          const argv = row.type === 'local' && Array.isArray(row.command) ? row.command : null
          const command = argv ? argv[0] : row.command
          if (typeof command !== 'string' || !/^[a-z0-9_./+-]{1,256}$/i.test(command) || sensitive(command))
            throw Error()
          validateServer({ name, type: 'stdio', command })
          servers.push({ name, type: 'stdio', command })
          if (row.args?.length || argv?.length > 1)
            skipped.add('Local arguments · enter trusted arguments manually')
        }
      } catch {
        skipped.add('Unsupported or private MCP endpoint')
      }
    }
  }

  let name = label(path.basename(file)) || 'Plugin'
  let description = ''
  const starters = []
  function addStarters(value) {
    const prompts = asList(value)
    for (const item of prompts.slice(0, 20)) {
      if (plain(item) && ['command', 'script', 'env', 'args'].some((key) => Object.hasOwn(item, key))) {
        skipped.add('Executable prompt declaration')
        continue
      }
      const text = plain(item) ? (item.prompt ?? item.text) : item
      if (typeof text !== 'string' || !text.trim()) continue
      const prompt = portablePrompt(text)
      if (!prompt) skipped.add('Sensitive, oversized or dynamic prompt')
      else if (starters.length >= 20) skipped.add('Additional prompts')
      else if (!starters.includes(prompt)) starters.push(prompt)
    }
    if (prompts.length > 20) skipped.add('Additional prompts')
  }

  function appReferences(data) {
    const fallback = picked === '.app.json' ? '' : name
    for (const app of appSuggestions(data?.apps ?? data, fallback, skipped)) suggest(app)
  }

  async function hookPrompts(sources) {
    const files = new Set()
    for (let spec of sources) {
      if (!spec) continue
      if (typeof spec === 'string') {
        if (!/\.jsonc?$/i.test(spec)) {
          skipped.add('hooks')
          continue
        }
        const target = resolve(spec)
        if (files.has(target)) continue
        files.add(target)
        const raw = await content(spec, true)
        if (raw === null) continue
        try {
          spec = parseJSONC(raw)
        } catch {
          skipped.add('Unreadable hook declaration')
          continue
        }
      }
      skipped.add('hooks')
      instructions.push(...manualPrompts(spec, skipped))
    }
  }
  let extra = { snippets: [], themes: [] }
  const standalone =
    !entry &&
    !picked &&
    [
      'skills',
      'commands',
      '.system',
      'agents',
      'rules',
      'prompts',
      'instructions',
      'output-styles',
    ].includes(path.basename(base))
  if (standalone) {
    name = source + ' ' + (path.basename(base) === '.system' ? 'skills' : path.basename(base))
    for (const item of await children(base)) {
      if (item.name.startsWith('.')) continue
      if (reserved.test(item.name)) continue
      if (item.isDirectory() && ['skills', '.system'].includes(path.basename(base))) {
        if (!(await markdown(path.join(item.name, 'SKILL.md')))) await collect(item.name, true, 1)
      } else await collect(item.name)
    }
  } else if (/\.(mdc?|markdown)$/i.test(picked)) {
    await markdown(picked)
  } else if (/\.vsix$/i.test(picked) || picked === 'package.json') {
    extra = await readExtension(/\.vsix$/i.test(picked) ? file : base)
  } else if (picked === 'hooks.json') {
    await hookPrompts([picked])
  } else if (picked === '.app.json') {
    appReferences((await json(picked))?.apps)
    if (apps.length === 1) name = apps[0].name
  } else if (picked && !manifests.includes(picked)) {
    if (!/\.(jsonc?|code-snippets|tmtheme)$/i.test(picked))
      throw Error('Choose a Markdown file, plugin manifest, snippet file, theme or VSIX.')
    const text = await content(picked)
    const contribution = parseStandalone(picked, text)
    if (contribution) extra = contribution
    else {
      const data = await json(picked)
      if (!data.mcpServers && !data.servers && !data.mcp && !/^\.?mcp\.json$/i.test(picked))
        throw Error('Choose an MCP configuration, supported plugin manifest or editor snippet file.')
      mcp(data)
    }
  } else {
    // Explicit marketplace selections can share a root with unrelated plugins.
    // Even an empty selection must never fall back to that root's defaults.
    const scoped = textKeys.some((key) => Array.isArray(entry?.[key]))
    let manifest
    const preferred =
      host === 'claude' ? '.claude-plugin/plugin.json' : host === 'codex' ? '.codex-plugin/plugin.json' : ''
    for (const rel of preferred ? [preferred, ...manifests.filter((s) => s !== preferred)] : manifests) {
      if (scoped) break
      if (picked && rel !== path.relative(base, file)) continue
      manifest = await json(rel, true)
      if (manifest) break
    }
    if (!manifest && !entry && (await json('package.json', true))?.contributes)
      extra = archive ? await readContributions(archive.read) : await readExtension(base)
    else {
      manifest ||= {}
      const settings = manifest.extensions?.['com.openai']
      const overlay = plain(settings)
        ? settings
        : typeof manifest.$schema === 'string' && manifest.$schema.includes('agent-plugins.org')
          ? (await json('.codex-plugin/plugin.json', true)) || manifest
          : manifest
      const details = overlay.interface || manifest.interface
      name =
        label(
          details?.displayName || manifest.displayName || manifest.name || entry?.displayName || entry?.name
        ) || name
      description = label(details?.shortDescription || manifest.description || entry?.description)
      for (const data of new Set([details, manifest.interface, overlay, manifest, entry?.interface])) {
        if (!plain(data)) continue
        addStarters(data.defaultPrompt)
        addStarters(data.promptStarters)
        addStarters(data.conversationStarters)
      }
      const appFile = overlay.apps ?? manifest.apps
      if (!scoped) {
        if (typeof appFile === 'string') {
          const config = await json(appFile, true)
          if (config?.apps) appReferences(config.apps)
        } else if (plain(appFile) || Array.isArray(appFile)) appReferences(appFile)
        else appReferences((await json('.app.json', true))?.apps)
        if (appFile && !apps.length) skipped.add('Unsupported app declaration')
        for (const key of ['hooks', 'scripts', 'entrypoint'])
          if (manifest[key] || overlay[key]) skipped.add(key)
        const onboarding = overlay.onboardingSkill ?? manifest.onboardingSkill
        if (typeof onboarding === 'string' && !['.', './'].includes(onboarding)) {
          resolve(onboarding)
          await markdown(markdownFile.test(onboarding) ? onboarding : path.join(onboarding, 'SKILL.md'))
        }
        for (const doc of ['SKILL.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'copilot-instructions.md'])
          await markdown(doc)
        if (entry && path.basename(base) === 'skills') {
          for (const item of await children(base))
            if (item.isDirectory() && !item.name.startsWith('.'))
              await markdown(path.join(item.name, 'SKILL.md'))
        }
      }
      for (const key of textKeys) {
        const explicit = entry?.[key]
        if (Array.isArray(explicit)) {
          for (const rel of explicit) {
            resolve(rel)
            if (key === 'skills' && !markdownFile.test(rel)) await markdown(path.join(rel, 'SKILL.md'))
            else await collect(rel)
          }
        } else if (!scoped) {
          await collect(key, key === 'skills')
          for (const declaration of new Set([manifest[key], overlay[key]])) {
            if (declaration == null) continue
            for (const item of components(key, declaration, skipped)) {
              if (item.path !== undefined) {
                if (!item.path || /\.(?:[cm]?[jt]s|sh|command|bat|exe|ps1|py|rb|wasm)$/i.test(item.path))
                  skipped.add('Unsupported ' + key + ' path')
                else await collect(item.path, key === 'skills')
              } else if (item.prompt !== undefined) addStarters(item.prompt)
              else instructions.push(item)
            }
          }
        }
      }
      const standard = scoped ? [] : ['mcp.json', '.mcp.json', manifest.mcpServers, overlay.mcpServers]
      for (const spec of new Set([...standard, entry?.mcpServers])) {
        for (const item of asList(spec)) {
          if (typeof item === 'string') mcp(await json(item, true))
          else if (plain(item) && item.name && (item.url || item.httpUrl || item.command)) mcp([item])
          else mcp(item)
        }
      }
      const configs = scoped ? [] : ['.lsp.json', manifest.lspServers, overlay.lspServers]
      for (const rel of new Set([entry?.lspServers, ...configs].flat())) {
        const spec = typeof rel === 'string' ? await json(rel, true) : rel
        if (!spec) continue
        const suggestions = languageSuggestions(spec)
        if (!suggestions.length) skipped.add('Unsupported language server')
        for (const item of suggestions)
          if (!languageServers.some((s) => s.name === item.name)) languageServers.push(item)
      }
      if (!scoped) await hookPrompts(new Set(['hooks/hooks.json', manifest.hooks, overlay.hooks].flat()))
    }
  }
  // Optional supporting material uses the same file and byte budgets and is
  // read last. A missing or unusable guide cannot displace the actual skill.
  for (const doc of linkedDocs) {
    try {
      await markdown(doc.rel, doc.name)
    } catch (error) {
      if (['RATE_LIMIT', 'ETIMEDOUT'].includes(error.code)) throw error
      skipped.add('Unavailable skill references')
    }
  }
  for (const item of extra.unsupported || []) skipped.add(item)
  for (const item of extra.instructions || []) {
    if (!sensitive(item.instructions)) instructions.push(item)
    else skipped.add('Sensitive Markdown')
  }
  const snippets = extra.snippets.filter((s) => !sensitive(s.body))
  if (snippets.length !== extra.snippets.length) skipped.add('Sensitive snippet content')
  const rows = instructions.map((row) => ({
    ...row,
    id: 'pack-' + id + '-' + digest(row.name + '\n' + row.instructions),
    summary: row.instructions.replace(/\s+/g, ' ').slice(0, 160),
  }))
  const pack = {
    id,
    name: extra.name || name,
    description,
    source,
    starters,
    instructions: [...new Map(rows.map((r) => [r.id, r])).values()],
    snippets,
    themes: extra.themes,
    languages: extra.languages || [],
    servers,
    languageServers,
    apps,
    unsupported: [...skipped],
  }
  if (Buffer.byteLength(JSON.stringify(pack)) > 6 * 1024 * 1024) throw Error('Plugin data exceeds 6 MB.')
  return pack
}
module.exports = { discover, describe, pickedSource }
