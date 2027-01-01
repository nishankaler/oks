const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { EditorImports, safeArgs } = require('./editor-import.cjs')
const { agentTranscript } = require('./session-import.cjs')
const { restore } = require('./archive.cjs')
const { validateServer } = require('./integrations.cjs')
const { parseJSONC } = require('./vscode-import.cjs')
const { redact } = require('./stream.cjs')

const sensitive =
  /\$\{|openkey_p1|ok_live_p1|\b(?:sk|ghp|gho|github_pat|xox[abp])[-_]|key|token|secret|password|bearer/i

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

function skillName(value) {
  const name = String(value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
  return name && name !== '..' ? name : 'imported-skill'
}

function readJSON(file) {
  if (!fs.existsSync(file)) return null
  const stat = fs.statSync(file)
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null
  try {
    return parseJSONC(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function tomlValue(value) {
  const text = value.trim().replace(/,\s*$/, '')
  if (text.startsWith('"') || text.startsWith('[')) {
    try {
      return JSON.parse(text)
    } catch {}
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1)
  return text.replace(/\s+#.*$/, '')
}

function codexServers(file) {
  if (!fs.existsSync(file) || fs.statSync(file).size > 1024 * 1024) return {}
  const result = {}
  let current
  let scope
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const section =
      /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([^\].]+))(?:\.(env|headers))?\]\s*(?:#.*)?$/.exec(
        line
      )
    if (section) {
      current = section[1] || section[2] || section[3]
      result[current] ||= {}
      scope = section[4]
      if (scope) result[current][scope] ||= { configured: true }
      continue
    }
    if (/^\s*\[/.test(line)) {
      current = undefined
      scope = undefined
      continue
    }
    if (!current) continue
    if (scope) {
      if (/^\s*[\w-]+\s*=/.test(line)) result[current][scope] ||= { configured: true }
      continue
    }
    const field = /^\s*(command|args|url)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line)
    if (field) result[current][field[1]] = tomlValue(field[2])
    else if (/^\s*env\s*=/.test(line)) result[current].env = { configured: true }
    else if (/^\s*headers\s*=/.test(line)) result[current].headers = { configured: true }
    else if (/^\s*env_file\s*=/.test(line)) result[current].envFile = true
  }
  return result
}

function normalizeServer(name, row) {
  const url =
    typeof row?.url === 'string' ? row.url : typeof row?.serverUrl === 'string' ? row.serverUrl : ''
  const args = Array.isArray(row?.args) ? row.args.filter((value) => typeof value === 'string') : []
  const detail = url || [row?.command || '', ...args].join(' ')
  let manual =
    !!(row?.env && Object.keys(row.env).length) ||
    !!(row?.headers && Object.keys(row.headers).length) ||
    !!row?.envFile
  if (sensitive.test(detail)) manual = true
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
      return { name, manual: 'Add its key in Studio' }
    }
  }
  try {
    const config = validateServer({
      name: String(name)
        .replace(/[^\w-]+/g, '-')
        .slice(0, 64),
      type: url ? 'http' : 'stdio',
      url: safeUrl,
      command: typeof row?.command === 'string' ? row.command : '',
      args: JSON.stringify(safeArgs(args)),
    })
    return {
      name,
      config,
      detail: redact(detail).slice(0, 200),
      ...(manual && { manual: 'Add its key in Studio' }),
    }
  } catch {
    return { name, manual: 'Add its key in Studio' }
  }
}

function serverItems(rows, source, saved) {
  const used = saved
  return Object.entries(rows || {})
    .slice(0, 100)
    .flatMap(([name, row]) => {
      const parsed = normalizeServer(name, row)
      if (!parsed.config) return []
      const existing = used.has(parsed.config.name.toLowerCase())
      used.add(parsed.config.name.toLowerCase())
      return [
        {
          id: source + ':connection:' + digest(parsed.config.name.toLowerCase()),
          kind: 'connection',
          label: parsed.name,
          existing,
          ...(parsed.manual && { manual: parsed.manual }),
          config: parsed.config,
        },
      ]
    })
}

function nestedFiles(root, max = 5000) {
  const files = []
  function walk(dir, depth) {
    if (depth > 12 || files.length >= max) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), depth + 1)
      else if (entry.isFile() && /\.jsonl$/i.test(entry.name)) files.push(path.join(dir, entry.name))
    }
  }
  walk(root, 0)
  return files
}

function sessionCwd(raw) {
  for (const line of raw.split('\n').slice(0, 200)) {
    try {
      const row = JSON.parse(line)
      const cwd = row.cwd || row.payload?.cwd || row.payload?.meta?.cwd
      if (typeof cwd === 'string' && path.isAbsolute(cwd)) return cwd
    } catch {}
  }
}

class Migrate {
  constructor({
    home = os.homedir(),
    support = path.join(home, process.platform === 'darwin' ? 'Library/Application Support' : '.config'),
    dir = support,
    library,
    connections,
    agent,
    packs,
    claudeStatus,
  } = {}) {
    Object.assign(this, { home, support, dir, library, connections, agent, packs, claudeStatus })
    this.stateFile = path.join(dir, 'migrate-state.json')
    this.autoSkillMarker = path.join(dir, 'auto-skills-imported')
    try {
      this.state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))
    } catch {
      this.state = { sessions: [], instructions: [], signIns: [], permissions: [], skills: [] }
    }
    for (const key of ['sessions', 'instructions', 'signIns', 'permissions', 'skills'])
      if (!Array.isArray(this.state[key])) this.state[key] = []
    this.editorImports = new EditorImports({ home, support, library, connections })
    this.pending = null
    this.autoSkillUndo = null
    this.autoSkillImport = null
  }
  save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.stateFile + '.tmp', JSON.stringify(this.state), { mode: 0o600 })
    fs.renameSync(this.stateFile + '.tmp', this.stateFile)
  }
  setSignIn(provider, enabled) {
    this.state.signIns = this.state.signIns.filter((value) => value !== provider)
    if (enabled) this.state.signIns.push(provider)
    this.save()
  }
  async scan() {
    this._skillTargets = new Set()
    this._pluginRows = await this.packs.scan()
    const editor = this.editorImports.scan()
    const sources = []
    const items = new Map()
    const savedNames = new Set(this.connections.list().map((row) => row.name.toLowerCase()))
    function source(id, name, groups) {
      const normalized = groups
        .filter((group) => group.items.length)
        .map((group) => ({ label: group.label, items: group.items }))
      if (!normalized.length) return
      const row = {
        id,
        name,
        groups: normalized.map(({ label, items }) => ({
          label,
          items: items.map(({ id, kind, label, existing, manual, provider }) => ({
            id,
            kind,
            label,
            existing,
            ...(manual && { manual }),
            ...(provider && { provider }),
          })),
        })),
      }
      sources.push(row)
      for (const group of normalized)
        for (const item of group.items) items.set(item.id, { ...item, source: name })
    }
    for (const editorRow of editor.editors) {
      const groups = []
      for (const [key, label, kind] of [
        ['projects', 'Projects', 'project'],
        ['servers', 'Connections', 'connection'],
      ]) {
        const rows = editorRow[key].map((row) => ({
          id: row.id,
          kind,
          label: row.name || row.root,
          existing: !!row.existing,
          ...(row.manual && { manual: 'Add its key in Studio' }),
          ...(!row.manual && row.config && { config: row.config }),
          ...(kind === 'project' && { root: row.root }),
        }))
        if (rows.length) groups.push({ label, items: rows })
      }
      source('editor:' + editorRow.id, editorRow.name, groups)
    }
    const codexConfig = path.join(this.home, '.codex/config.toml')
    const codexData = codexServers(codexConfig)
    const codexRoot = path.join(this.home, '.codex')
    const codexSessions = this.sessions(path.join(codexRoot, 'sessions'), 'codex')
    source('codex', 'Codex', [
      { label: 'Connections', items: serverItems(codexData.mcp_servers || codexData, 'codex', savedNames) },
      ...this.instructionGroup(path.join(codexRoot, 'AGENTS.md'), 'Codex'),
      { label: 'Chats', items: codexSessions },
      { label: 'Skills', items: this.skillItems('Codex') },
      { label: 'Plugins', items: await this.plugins('Codex') },
      { label: 'Sign-in', items: this.marker(path.join(codexRoot, 'auth.json'), 'codex', 'Codex sign-in') },
    ])
    const claudeConfigFile = path.join(this.home, '.claude.json')
    const claudeConfig = readJSON(claudeConfigFile) || {}
    const claudeProjects = Object.keys(claudeConfig.projects || {})
      .filter((root) => path.isAbsolute(root) && fs.existsSync(root) && fs.statSync(root).isDirectory())
      .map((root) => ({
        id: 'claude:project:' + digest(root),
        kind: 'project',
        root,
        label: path.basename(root) || root,
        existing: this.library.data.projects.some((row) => row.root === root),
      }))
    const claudeSessions = this.sessions(path.join(this.home, '.claude/projects'), 'claude')
    const claudeStatus =
      this.claudeStatus ||
      (async () => {
        const row = (await require('./cli-provider.cjs').localAgents()).find(
          (entry) => entry.id === 'claude'
        )
        return row?.connected === true
      })
    const connected = await claudeStatus()
    const claudeItems = [
      { label: 'Projects', items: claudeProjects },
      { label: 'Connections', items: serverItems(claudeConfig.mcpServers, 'claude', savedNames) },
      ...this.instructionGroup(path.join(this.home, '.claude/CLAUDE.md'), 'Claude Code'),
      ...this.instructionGroup(path.join(this.home, '.claude/settings.json'), 'Claude Code', true),
      { label: 'Chats', items: claudeSessions },
      { label: 'Skills', items: this.skillItems('Claude Code') },
      { label: 'Plugins', items: await this.plugins('Claude Code') },
      { label: 'Sign-in', items: connected ? this.signIn('claude', 'Claude Code sign-in') : [] },
    ]
    source('claude', 'Claude Code', claudeItems)
    const desktopFile = path.join(this.support, 'Claude/claude_desktop_config.json')
    const desktop = readJSON(desktopFile)
    source('claude-desktop', 'Claude Desktop', [
      { label: 'Connections', items: serverItems(desktop?.mcpServers, 'claude-desktop', savedNames) },
    ])
    const geminiRoot = path.join(this.home, '.gemini')
    const gemini = readJSON(path.join(geminiRoot, 'settings.json'))
    source('gemini', 'Gemini CLI', [
      { label: 'Connections', items: serverItems(gemini?.mcpServers, 'gemini', savedNames) },
      ...this.instructionGroup(path.join(geminiRoot, 'GEMINI.md'), 'Gemini'),
      { label: 'Skills', items: this.skillItems('Gemini CLI') },
      { label: 'Plugins', items: await this.plugins('Gemini CLI') },
      {
        label: 'Sign-in',
        items: this.marker(path.join(geminiRoot, 'oauth_creds.json'), 'gemini', 'Gemini sign-in'),
      },
    ])
    const openCodeFile = path.join(this.home, '.config/opencode/opencode.json')
    const openCode = readJSON(openCodeFile)
    source('opencode', 'OpenCode', [
      { label: 'Connections', items: serverItems(openCode?.mcp, 'opencode', savedNames) },
      { label: 'Skills', items: this.skillItems('OpenCode') },
      { label: 'Plugins', items: await this.plugins('OpenCode') },
    ])
    this.pending = { token: randomUUID(), items, editorToken: editor.token }
    return { token: this.pending.token, sources }
  }
  skillItems(source) {
    const sources = new Set([source])
    if (source === 'Codex') sources.add('Codex system')
    if (source === 'Gemini CLI') sources.add('Gemini')
    const skills = []
    for (const row of this._pluginRows) {
      if (!sources.has(row.source)) continue
      const root = this.packs.sources?.get(row.id)?.file
      if (!root || !['skills', '.system'].includes(path.basename(root))) continue
      let entries
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const file = path.join(root, entry.name, 'SKILL.md')
        try {
          const stat = fs.lstatSync(file)
          if (!stat.isFile() || fs.realpathSync(file) !== file) continue
        } catch {
          continue
        }
        const id = 'skill:' + digest(path.resolve(file))
        const saved = this.state.skills.find((item) => item.id === id)
        const name = saved?.name || this.skillTargetName(source, id, entry.name)
        this._skillTargets.add(name)
        const existing = !!saved && fs.existsSync(path.join(this.dir, 'skills', name, 'SKILL.md'))
        skills.push({ id, kind: 'skill', label: entry.name, existing, skillFile: file, targetName: name })
      }
    }
    return skills
  }
  skillTargetName(source, id, name) {
    const base = skillName(name)
    const prefix = skillName(source.toLowerCase())
    const candidates = [base, prefix + '-' + base, prefix + '-' + base + '-' + digest(id).slice(0, 8)]
    return (
      candidates.find(
        (candidate) =>
          !this._skillTargets.has(candidate) &&
          !fs.existsSync(path.join(this.dir, 'skills', candidate))
      ) ||
      candidates.at(-1)
    )
  }
  sessions(root, source) {
    const known = new Set(this.state.sessions || [])
    return nestedFiles(root)
      .map((file) => {
        let info
        try {
          const stat = fs.statSync(file)
          if (stat.size > 32 * 1024 * 1024) return null
          const raw = fs.readFileSync(file, 'utf8')
          const hash = digest(raw)
          info = { file, hash, cwd: sessionCwd(raw) }
          return {
            id: source + ':session:' + hash,
            kind: 'session',
            label: path.basename(file, '.jsonl'),
            existing: known.has(hash),
            session: info,
          }
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((a, b) => fs.statSync(b.session.file).mtimeMs - fs.statSync(a.session.file).mtimeMs)
      .slice(0, 50)
  }
  instructionGroup(file, source, settings = false) {
    let value
    try {
      if (!fs.existsSync(file) || fs.statSync(file).size > 512 * 1024) return []
      if (settings) {
        const data = readJSON(file)
        const rows = ['allow', 'deny'].flatMap((rule) =>
          (data?.permissions?.[rule] || [])
            .map((entry) => /^Bash\((.+)\)$/.exec(entry)?.[1])
            .filter(Boolean)
            .map((command) => ({
              id: source + ':permission:' + rule + ':' + digest(command),
              kind: 'permission',
              rule,
              prefix: command.replace(/:\*$/, ''),
              label: rule + ' · ' + command,
              existing: (this.state.permissions || []).includes(rule + ':' + command),
            }))
        )
        return [{ label: 'Command rules', items: rows }]
      }
      value = fs.readFileSync(file, 'utf8').trim()
    } catch {
      return []
    }
    if (!value) return []
    const hash = digest(source + ':' + value)
    const existing =
      (this.agent.instructions || '').includes(value) || (this.state.instructions || []).includes(hash)
    return [
      {
        label: 'Instructions',
        items: [
          {
            id: source + ':instructions:' + hash,
            kind: 'instruction',
            label: path.basename(file),
            source,
            text: redact(value).slice(0, 12000),
            existing,
          },
        ],
      },
    ]
  }
  plugins(source) {
    return this._pluginRows
      .filter((row) => row.source === source || (source === 'Gemini CLI' && row.source === 'Gemini'))
      .filter((row) => {
        const file = this.packs.sources?.get(row.id)?.file
        return !file || !['skills', '.system'].includes(path.basename(file))
      })
      .map((row) => ({
        id: 'plugin:' + row.id,
        kind: 'plugin',
        label: row.name,
        existing: this.packs.rows.some((pack) => pack.id === row.id),
        pluginId: row.id,
      }))
  }
  marker(file, provider, label) {
    return fs.existsSync(file) ? this.signIn(provider, label) : []
  }
  signIn(provider, label) {
    return [
      {
        id: 'signin:' + provider,
        kind: 'sign-in',
        provider,
        label,
        existing: (this.state.signIns || []).includes(provider),
      },
    ]
  }
  async apply(token, ids) {
    if (!this.pending || token !== this.pending.token) throw Error('Scan your apps again.')
    if (!Array.isArray(ids) || ids.length > 1000) throw Error('Choose what to transfer.')
    const chosen = [...new Set(ids)].map((id) => this.pending.items.get(id)).filter(Boolean)
    const result = {
      projects: 0,
      connections: 0,
      instructions: 0,
      skills: 0,
      sessions: 0,
      plugins: 0,
      signIns: 0,
      permissions: 0,
    }
    const editorIds = new Set(
      this.editorImports.pending.found.flatMap((row) =>
        [...row.projects, ...row.servers].map((item) => item.id)
      )
    )
    const selectedEditors = chosen.filter((item) => editorIds.has(item.id)).map((item) => item.id)
    if (selectedEditors.length) {
      const imported = this.editorImports.apply(this.pending.editorToken, selectedEditors)
      result.projects += imported.projects
      result.connections += imported.servers
    }
    const roots = chosen
      .filter((item) => item.kind === 'project' && !item.existing)
      .map((item) => item.root)
    for (const root of roots) {
      try {
        const before = this.library.data.projects.some((row) => row.root === root)
        this.library.open(root, { select: false })
        if (!before) result.projects++
      } catch {}
    }
    const configs = chosen
      .filter((item) => item.kind === 'connection' && item.config && !item.existing)
      .map((item) => ({ ...item.config, source: item.source }))
    result.connections += this.connections.importDisabled(configs)
    for (const item of chosen.filter((row) => row.kind === 'skill' && !row.existing)) {
      try {
        const pack = await this.packs.inspect(undefined, item.skillFile)
        const skill = pack.instructions.find((row) => row.name === item.label) || pack.instructions[0]
        if (!skill?.instructions.trim()) continue
        const directory = path.join(this.dir, 'skills', item.targetName)
        const file = path.join(directory, 'SKILL.md')
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
        if (!fs.existsSync(file)) {
          fs.writeFileSync(file + '.tmp', skill.instructions.trim() + '\n', {
            flag: 'wx',
            mode: 0o600,
          })
          fs.renameSync(file + '.tmp', file)
        }
        this.state.skills.push({ id: item.id, name: item.targetName })
        result.skills++
      } catch {}
    }
    for (const item of chosen.filter((row) => row.kind === 'instruction' && !row.existing)) {
      const text = item.text.trim()
      const heading = '## From ' + item.source
      const current = this.agent.instructions || ''
      if (current.includes(text)) continue
      const next = [current.trim(), heading + '\n\n' + text].filter(Boolean).join('\n\n').slice(0, 12000)
      if (redact(next) !== next) continue
      fs.mkdirSync(path.dirname(this.agent.instructionFile), { recursive: true })
      fs.writeFileSync(this.agent.instructionFile + '.tmp', next, { mode: 0o600 })
      fs.renameSync(this.agent.instructionFile + '.tmp', this.agent.instructionFile)
      this.agent.instructions = next
      this.state.instructions.push(digest(item.source + ':' + text))
      result.instructions++
    }
    for (const item of chosen.filter((row) => row.kind === 'session' && !row.existing)) {
      try {
        const raw = fs.readFileSync(item.session.file, 'utf8')
        const hash = digest(raw)
        if ((this.state.sessions || []).includes(hash)) continue
        const data = agentTranscript(raw)
        const root = item.session.cwd
        const project = root && this.library.data.projects.find((row) => row.root === root)
        restore(this.agent, project?.id || this.library.openChat().id, data)
        this.state.sessions.push(hash)
        result.sessions++
      } catch {}
    }
    const pluginIds = chosen
      .filter((row) => row.kind === 'plugin' && !row.existing)
      .map((row) => row.pluginId)
    if (pluginIds.length) {
      const batch = await this.packs.reviewBatch(pluginIds)
      if (batch.token) {
        await this.packs.importBatch(
          { token: batch.token, ids: batch.rows.map((row) => row.id) },
          async () => true
        )
        result.plugins = batch.rows.length
      }
    }
    for (const item of chosen.filter((row) => row.kind === 'sign-in' && !row.existing)) {
      if (!(this.state.signIns || []).includes(item.provider)) {
        this.state.signIns.push(item.provider)
        result.signIns++
      }
    }
    const rules = chosen.filter((row) => row.kind === 'permission' && !row.existing)
    for (const item of rules) {
      const value = item.rule + ':' + item.label.split(' · ').slice(1).join(' · ')
      if (!this.state.permissions.includes(value)) {
        this.state.permissions.push(value)
        result.permissions++
      }
    }
    this.save()
    this.pending = null
    return {
      ...result,
      commandAllow: rules.filter((row) => row.rule === 'allow').map((row) => row.prefix),
      commandDeny: rules.filter((row) => row.rule === 'deny').map((row) => row.prefix),
      signInProviders: chosen.filter((row) => row.kind === 'sign-in').map((row) => row.provider),
    }
  }
  autoImportSkills() {
    if (this.autoSkillImport) return this.autoSkillImport
    this.autoSkillImport = this.importSkillsOnce().finally(() => {
      this.autoSkillImport = null
    })
    return this.autoSkillImport
  }
  async importSkillsOnce() {
    if (fs.existsSync(this.autoSkillMarker)) return null
    const scan = await this.scan()
    const chosen = [...this.pending.items.entries()].filter(
      ([, item]) =>
        ['Codex', 'Claude Code'].includes(item.source) &&
        ['skill', 'instruction'].includes(item.kind) &&
        !item.existing
    )
    const beforeSkillState = new Set(this.state.skills.map((item) => item.id + '\0' + item.name))
    const beforeInstructionState = new Set(this.state.instructions)
    const beforeInstructionFile = fs.existsSync(this.agent.instructionFile)
      ? fs.readFileSync(this.agent.instructionFile, 'utf8')
      : null
    const skillFiles = chosen
      .filter(([, item]) => item.kind === 'skill')
      .map(([, item]) => path.join(this.dir, 'skills', item.targetName))
      .filter((directory) => !fs.existsSync(path.join(directory, 'SKILL.md')))
    const result = await this.apply(
      scan.token,
      chosen.map(([id]) => id)
    )
    const addedSkills = this.state.skills.filter(
      (item) => !beforeSkillState.has(item.id + '\0' + item.name)
    )
    const addedInstructions = this.state.instructions.filter((item) => !beforeInstructionState.has(item))
    const createdFiles = skillFiles.flatMap((directory) => {
      const file = path.join(directory, 'SKILL.md')
      if (!fs.existsSync(file)) return []
      return [{ file, hash: digest(fs.readFileSync(file, 'utf8')) }]
    })
    const afterInstructionFile = fs.existsSync(this.agent.instructionFile)
      ? fs.readFileSync(this.agent.instructionFile, 'utf8')
      : null
    this.autoSkillUndo = {
      skills: addedSkills,
      instructions: addedInstructions,
      files: createdFiles,
      beforeInstructionFile,
      afterInstructionHash: digest(afterInstructionFile || ''),
      instructionFile: this.agent.instructionFile,
    }
    fs.mkdirSync(path.dirname(this.autoSkillMarker), { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.autoSkillMarker, 'imported\n', { mode: 0o600 })
    return { skills: result.skills, instructions: result.instructions }
  }
  undoAutoImportSkills() {
    const undo = this.autoSkillUndo
    if (!undo) return false
    for (const { file, hash } of undo.files) {
      if (!fs.existsSync(file) || digest(fs.readFileSync(file, 'utf8')) !== hash) continue
      fs.rmSync(file)
      try {
        fs.rmdirSync(path.dirname(file))
      } catch {}
    }
    if (digest(fs.existsSync(undo.instructionFile) ? fs.readFileSync(undo.instructionFile, 'utf8') : '') === undo.afterInstructionHash) {
      if (undo.beforeInstructionFile === null) fs.rmSync(undo.instructionFile, { force: true })
      else {
        fs.mkdirSync(path.dirname(undo.instructionFile), { recursive: true, mode: 0o700 })
        fs.writeFileSync(undo.instructionFile + '.tmp', undo.beforeInstructionFile, { mode: 0o600 })
        fs.renameSync(undo.instructionFile + '.tmp', undo.instructionFile)
      }
      this.agent.instructions = undo.beforeInstructionFile || ''
    }
    const skillKeys = new Set(undo.skills.map((item) => item.id + '\0' + item.name))
    const instructionKeys = new Set(undo.instructions)
    this.state.skills = this.state.skills.filter((item) => !skillKeys.has(item.id + '\0' + item.name))
    this.state.instructions = this.state.instructions.filter((item) => !instructionKeys.has(item))
    this.save()
    this.autoSkillUndo = null
    return true
  }
  async pluginsForScan() {
    this._pluginRows = await this.packs.scan()
  }
}

module.exports = { Migrate, codexServers, normalizeServer, sessionCwd }
