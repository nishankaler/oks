const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { randomUUID } = require('node:crypto')
const { parseJSONC } = require('./vscode-import.cjs')
const { validateServer } = require('./integrations.cjs')

const editors = [
  { id: 'vscode', name: 'VS Code', folder: 'Code' },
  { id: 'insiders', name: 'VS Code Insiders', folder: 'Code - Insiders' },
  { id: 'cursor', name: 'Cursor', folder: 'Cursor', servers: ['.cursor/mcp.json'] },
  { id: 'windsurf', name: 'Windsurf', folder: 'Windsurf', servers: ['.codeium/windsurf/mcp_config.json'] },
  {
    id: 'antigravity',
    name: 'Antigravity',
    folder: 'Antigravity',
    servers: ['.gemini/antigravity/mcp_config.json'],
  },
  { id: 'vscodium', name: 'VSCodium', folder: 'VSCodium' },
]

const sensitive =
  /\$\{|openkey_p1|ok_live_p1|\b(?:sk|ghp|gho|github_pat|xox[abp])[-_]|key|token|secret|password|bearer/i

function safeArgs(values) {
  const result = []
  for (let index = 0; index < values.length; index++) {
    const value = values[index]
    if (typeof value !== 'string') continue
    const flag = value.split('=', 1)[0]
    if (
      /^--?(?:[a-z0-9]+[-_])*(?:api[-_]?key|key|token|secret|password|bearer|credential)(?:[-_][a-z0-9]+)*(?:=.*)?$/i.test(
        flag
      )
    ) {
      if (!value.includes('=')) index++
      continue
    }
    if (sensitive.test(value)) continue
    result.push(value)
  }
  return result
}

function recent(file) {
  if (!fs.existsSync(file)) return []
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1000')
    const row = db
      .prepare(
        "SELECT value FROM ItemTable WHERE key='history.recentlyOpenedPathsList' AND length(value)<4000000"
      )
      .get()
    const entries = row ? JSON.parse(String(row.value)).entries : []
    return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
      try {
        // Workspace files and remote folders have no single local root to open.
        const root = fs.realpathSync(fileURLToPath(entry.folderUri))
        return fs.statSync(root).isDirectory() ? [root] : []
      } catch {
        return []
      }
    })
  } finally {
    db.close()
  }
}

function servers(file) {
  if (!fs.existsSync(file)) return []
  if (fs.statSync(file).size > 1024 * 1024) throw Error('The connection file is too large.')
  const text = fs.readFileSync(file, 'utf8')
  if (!text.trim()) return []
  const data = parseJSONC(text)
  return Object.entries(data.servers || data.mcpServers || {}).map(([name, row]) => {
    const url = row?.url || row?.serverUrl
    const has = (value) => value && Object.keys(value).length > 0
    let manual = !!(has(row.env) || has(row.headers) || row.envFile)
    let safeUrl = url
    if (url) {
      try {
        const parsed = new URL(url)
        if (parsed.username || parsed.password || parsed.search || parsed.hash) manual = true
        parsed.username = ''
        parsed.password = ''
        parsed.search = ''
        parsed.hash = ''
        safeUrl = parsed.href
      } catch {
        return { name, manual: true }
      }
    }
    const args = (row.args || []).filter((value) => typeof value === 'string')
    try {
      const config = validateServer({
        name: name.replace(/[^\w-]+/g, '-').slice(0, 64),
        type: url ? 'http' : 'stdio',
        url: safeUrl,
        command: row.command,
        args: JSON.stringify(safeArgs(args)),
      })
      const detail = url || [row.command || '', ...args].join(' ')
      if (sensitive.test(detail)) manual = true
      return { name, config, ...(!manual && { detail }), ...(manual && { manual: true }) }
    } catch {
      return { name, manual: true }
    }
  })
}

class EditorImports {
  constructor({ library, connections, home = os.homedir(), support } = {}) {
    Object.assign(this, { library, connections, home })
    this.support =
      support || path.join(home, process.platform === 'darwin' ? 'Library/Application Support' : '.config')
    this.pending = null
  }
  scan() {
    const open = new Set(this.library.data.projects.map((p) => p.root))
    const saved = new Set(this.connections.list().map((r) => r.name.toLowerCase()))
    const found = editors.flatMap((editor) => {
      const user = path.join(this.support, editor.folder, 'User')
      const files = [
        path.join(user, 'mcp.json'),
        ...(editor.servers || []).map((f) => path.join(this.home, f)),
      ]
      if (!fs.existsSync(user) && !files.some((f) => fs.existsSync(f))) return []
      const problems = []
      const attempt = (label, read) => {
        try {
          return read()
        } catch {
          problems.push(label)
          return []
        }
      }
      const roots = attempt('recent projects', () => recent(path.join(user, 'globalStorage/state.vscdb')))
      const rows = files.flatMap((file) => attempt('connections', () => servers(file)))
      return [
        {
          id: editor.id,
          name: editor.name,
          problems: [...new Set(problems)],
          projects: [...new Set(roots)].slice(0, 100).map((root) => ({
            id: randomUUID(),
            root,
            name: path.basename(root) || root,
            existing: open.has(root),
          })),
          servers: rows.slice(0, 100).map((row) => ({
            id: randomUUID(),
            ...row,
            existing: saved.has((row.config?.name || row.name).toLowerCase()),
          })),
        },
      ]
    })
    this.pending = { token: randomUUID(), found }
    return {
      token: this.pending.token,
      editors: found.map((row) => ({
        ...row,
        servers: row.servers.map(({ config, ...server }) => server),
      })),
    }
  }
  apply(token, ids) {
    if (!this.pending || token !== this.pending.token) throw Error('Scan your editors again.')
    if (!Array.isArray(ids) || !ids.length || ids.length > 400) throw Error('Choose what to import.')
    const chosen = new Set(ids)
    const pick = (key) => this.pending.found.flatMap((row) => row[key]).filter((row) => chosen.has(row.id))
    const projects = [...new Set(pick('projects').map((row) => row.root))].filter((root) =>
      fs.existsSync(root)
    )
    const configs = this.pending.found.flatMap((editor) =>
      editor.servers
        .filter((row) => chosen.has(row.id) && row.config)
        .map((row) => ({ ...row.config, source: editor.name }))
    )
    this.pending = null
    for (const root of projects.toReversed()) this.library.open(root, { select: false })
    return { projects: projects.length, servers: this.connections.importDisabled(configs) }
  }
}
module.exports = { EditorImports, safeArgs }
