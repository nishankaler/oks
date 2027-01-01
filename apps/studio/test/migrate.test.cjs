const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Migrate } = require('../main/migrate.cjs')
const { Connections } = require('../main/connections.cjs')
const { PluginPacks } = require('../main/plugin-packs.cjs')

test('transfer detects sources, never reads auth markers, and imports idempotently', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-transfer-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  const support = path.join(base, 'support')
  const projectRoot = path.join(base, 'project')
  fs.mkdirSync(projectRoot, { recursive: true })
  const files = new Map([
    ['.codex/config.toml', '[mcp_servers.demo]\ncommand = "node"\nargs = ["mcp", "--api-key=hidden"]\n'],
    ['.codex/AGENTS.md', 'Use the Codex instructions.'],
    ['.codex/auth.json', ''],
    [
      '.codex/sessions/a.jsonl',
      JSON.stringify({ type: 'session_meta', payload: { cwd: projectRoot } }) +
        '\n' +
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Codex question' },
        }) +
        '\n' +
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Codex answer' }],
          },
        }),
    ],
    [
      '.claude.json',
      JSON.stringify({
        mcpServers: { claude: { command: 'node', args: ['claude-mcp'] } },
        projects: { [projectRoot]: {} },
      }),
    ],
    ['.claude/CLAUDE.md', 'Use the Claude instructions.'],
    [
      '.claude/settings.json',
      JSON.stringify({ permissions: { allow: ['Bash(git:*)'], deny: ['Bash(rm -rf:*)'] } }),
    ],
    [
      '.claude/projects/demo/a.jsonl',
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Claude question' }] },
      }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Claude answer' }] },
        }),
    ],
    [
      '.gemini/settings.json',
      JSON.stringify({
        mcpServers: { gemini: { command: 'node', args: ['gemini-mcp'], env: { KEY: 'hidden' } } },
      }),
    ],
    ['.gemini/GEMINI.md', 'Use the Gemini instructions.'],
    ['.gemini/oauth_creds.json', ''],
    [
      '.config/opencode/opencode.json',
      JSON.stringify({ mcp: { opencode: { command: 'node', args: ['opencode-mcp'] } } }),
    ],
  ])
  for (const [relative, content] of files) {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  const desktop = path.join(support, 'Claude/claude_desktop_config.json')
  fs.mkdirSync(path.dirname(desktop), { recursive: true })
  fs.writeFileSync(
    desktop,
    JSON.stringify({ mcpServers: { desktop: { command: 'node', args: ['desktop-mcp'] } } })
  )
  const cursor = path.join(support, 'Cursor/User/mcp.json')
  fs.mkdirSync(path.dirname(cursor), { recursive: true })
  fs.writeFileSync(
    cursor,
    JSON.stringify({ mcpServers: { cursor: { command: 'node', args: ['cursor-mcp'] } } })
  )
  const library = {
    data: { projects: [], chats: [] },
    open(root) {
      let project = this.data.projects.find((row) => row.root === root)
      if (!project) this.data.projects.push((project = { id: root, root }))
      return project
    },
    openChat() {
      return this.open(path.join(base, 'No folder'))
    },
    project(id) {
      const project = this.data.projects.find((row) => row.id === id)
      if (!project) throw Error('missing project')
      return project
    },
    save() {},
  }
  const saved = []
  const connections = {
    list: () => saved,
    importDisabled(rows) {
      const added = rows.filter((row) => !saved.some((current) => current.name === row.name))
      saved.push(...added.map((row) => ({ ...row, disabled: true })))
      return added.length
    },
  }
  const agent = {
    library,
    instructions: '',
    instructionFile: path.join(base, 'Personal/AGENTS.md'),
    saveHistory() {},
  }
  const packs = {
    rows: [],
    async scan() {
      return [{ id: 'pack-1', source: 'Codex', name: 'Codex skills' }]
    },
    async reviewBatch(ids) {
      return { token: 'batch', rows: ids.map((id) => ({ id })) }
    },
    async importBatch({ ids }) {
      this.rows.push(...ids.map((id) => ({ id })))
    },
  }
  const originalRead = fs.readFileSync
  const forbidden = [path.join(home, '.codex/auth.json'), path.join(home, '.gemini/oauth_creds.json')]
  fs.readFileSync = function (file, ...args) {
    assert.ok(!forbidden.includes(String(file)), 'authentication marker must not be read')
    return originalRead.call(this, file, ...args)
  }
  t.after(() => {
    fs.readFileSync = originalRead
  })
  const migrate = new Migrate({
    home,
    support,
    dir: path.join(base, 'studio'),
    library,
    connections,
    agent,
    packs,
    claudeStatus: async () => true,
  })
  const scan = await migrate.scan()
  const names = scan.sources.map((row) => row.name)
  for (const name of ['Cursor', 'Codex', 'Claude Code', 'Claude Desktop', 'Gemini CLI', 'OpenCode'])
    assert.ok(names.includes(name), name)
  const items = scan.sources.flatMap((source) => source.groups.flatMap((group) => group.items))
  assert.ok(items.some((item) => item.manual === 'Add its key in Studio'))
  assert.ok(items.some((item) => item.kind === 'sign-in' && item.provider === 'codex'))
  const selected = items.filter((item) => !item.existing).map((item) => item.id)
  const result = await migrate.apply(scan.token, selected)
  assert.equal(result.sessions, 2)
  assert.equal(result.instructions, 3)
  assert.deepEqual(result.signInProviders.sort(), ['claude', 'codex', 'gemini'])
  assert.deepEqual(result.commandAllow, ['git'])
  assert.deepEqual(result.commandDeny, ['rm -rf'])
  assert.match(agent.instructions, /## From Codex/)
  assert.match(agent.instructions, /## From Claude Code/)
  assert.match(agent.instructions, /## From Gemini/)
  assert.ok(saved.every((row) => row.disabled))
  const again = await migrate.scan()
  const second = await migrate.apply(
    again.token,
    again.sources.flatMap((source) =>
      source.groups.flatMap((group) => group.items.filter((item) => !item.existing).map((item) => item.id))
    )
  )
  assert.equal(
    second.sessions +
      second.instructions +
      second.connections +
      second.plugins +
      second.projects +
      second.signIns +
      second.permissions,
    0
  )
  migrate.setSignIn('gemini', false)
  const restarted = new Migrate({
    home,
    support,
    dir: path.join(base, 'studio'),
    library,
    connections,
    agent,
    packs,
    claudeStatus: async () => true,
  })
  assert.deepEqual(restarted.state.signIns.sort(), ['claude', 'codex'])
})

test('one-click transfer imports the realistic Mac skills, plugins, MCPs and Claude rules', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mac-transfer-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  const support = path.join(home, 'Library/Application Support')
  const studio = path.join(base, 'studio')
  fs.mkdirSync(studio, { recursive: true })
  function put(relative, content = '') {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return file
  }
  const skills = Array.from({ length: 11 }, (_, index) => `codex-skill-${index + 1}`)
  for (const name of skills)
    put(
      `.codex/skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: Fixture skill\n---\n\nUse ${name} for a focused task.`
    )
  put(
    '.codex/config.toml',
    [
      '[mcp_servers.node_repl]',
      'command = "node"',
      'args = ["server.js", "node-repl"]',
      '',
      '[mcp_servers.monid-free]',
      'command = "node"',
      'args = ["server.js", "monid"]',
      'env = { API_KEY = "fixture-secret-must-not-transfer" }',
      '',
      '[mcp_servers.openui]',
      'url = "https://mcp.openui.example/mcp"',
    ].join('\n')
  )
  put('.codex/AGENTS.md', 'Prefer local, focused validation.')
  fs.mkdirSync(path.join(home, '.codex/sessions'), { recursive: true })

  const direct = '.codex/plugins/pencil-northtms-chatgpt/'
  put(
    direct + '.codex-plugin/plugin.json',
    JSON.stringify({ name: 'pencil-northtms-chatgpt', version: '1.0.0', skills: ['skills/pencil'] })
  )
  put(direct + 'skills/pencil/SKILL.md', 'Use Pencil for a reviewed design.')
  const cached = '.codex/plugins/cache/openai/cached-helper/1.0.0/'
  put(cached + '.codex-plugin/plugin.json', JSON.stringify({ name: 'cached-helper', version: '1.0.0' }))
  put(cached + 'skills/helper/SKILL.md', 'Use the cached helper carefully.')
  put('.codex/plugins/data/session.json', 'codex-plugin-data-must-not-transfer')

  put(
    '.claude/settings.json',
    JSON.stringify({
      permissions: { allow: ['Bash(git:*)'], deny: ['Bash(rm -rf:*)'] },
    })
  )
  fs.mkdirSync(path.join(home, '.claude/projects/first'), { recursive: true })
  fs.mkdirSync(path.join(home, '.claude/projects/second'), { recursive: true })
  put('.claude.json', JSON.stringify({ projects: {} }))
  const desktop = path.join(support, 'Claude/claude_desktop_config.json')
  fs.mkdirSync(path.dirname(desktop), { recursive: true })
  fs.writeFileSync(desktop, JSON.stringify({ mcpServers: {} }))

  const cursor = path.join(support, 'Cursor')
  const cursorConfig = path.join(cursor, 'User/mcp.json')
  fs.mkdirSync(path.dirname(cursorConfig), { recursive: true })
  fs.writeFileSync(
    cursorConfig,
    JSON.stringify({ mcpServers: { cursor: { command: 'node', args: ['cursor-server'] } } })
  )
  for (let index = 0; index < 88; index++)
    put(`Library/Application Support/Cursor/cursor-${index}.json`, '{}')

  const windsurf = path.join(home, '.codeium/windsurf')
  fs.mkdirSync(windsurf, { recursive: true })
  fs.writeFileSync(
    path.join(windsurf, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { windsurf: { command: 'node', args: ['windsurf-server'] } } })
  )
  for (let index = 0; index < 6; index++) put(`.codeium/windsurf/windsurf-${index}.json`, '{}')

  put('.gemini/settings.json', JSON.stringify({ mcpServers: {} }))
  put('.gemini/oauth_creds.json')
  put('.gemini/GEMINI.md', 'Use Gemini only where needed.')
  for (let index = 0; index < 608; index++) put(`.gemini/fixture-${index}.json`, '{}')
  put('.config/opencode/opencode.json', '{}')
  const countFiles = (folder) =>
    fs.readdirSync(folder, { withFileTypes: true }).reduce(
      (count, entry) =>
        count + (entry.isDirectory() ? countFiles(path.join(folder, entry.name)) : 1),
      0
    )
  assert.equal(countFiles(cursor), 89)
  assert.equal(countFiles(windsurf), 7)
  assert.equal(countFiles(path.join(home, '.gemini')), 611)

  const library = {
    data: { projects: [], chats: [] },
    open(root) {
      const existing = this.data.projects.find((row) => row.root === root)
      if (existing) return existing
      const project = { id: root, root }
      this.data.projects.push(project)
      return project
    },
    openChat() {
      return this.open(path.join(base, 'No folder'))
    },
    save() {},
  }
  const connections = new Connections(studio, {}, () => {}, {})
  const agent = { instructions: '', instructionFile: path.join(studio, 'AGENTS.md'), saveHistory() {} }
  const packs = new PluginPacks(studio, home)
  const migrate = new Migrate({
    home,
    support,
    dir: studio,
    library,
    connections,
    agent,
    packs,
    claudeStatus: async () => false,
  })

  const scan = await migrate.scan()
  const codex = scan.sources.find((source) => source.name === 'Codex')
  assert.ok(codex)
  assert.deepEqual(
    codex.groups.find((group) => group.label === 'Skills').items.map((item) => item.label).sort(),
    skills.slice().sort()
  )
  assert.ok(codex.groups.find((group) => group.label === 'Plugins').items.some((item) =>
    item.label.includes('pencil-northtms-chatgpt')
  ))
  const connectionItems = scan.sources.flatMap((source) =>
    source.groups.filter((group) => group.label === 'Connections').flatMap((group) => group.items)
  )
  assert.equal(connectionItems.length, 5)
  assert.equal(connectionItems.filter((item) => item.manual).length, 1)
  assert.ok(!JSON.stringify(scan.sources).includes('fixture-secret-must-not-transfer'))

  const selected = scan.sources.flatMap((source) =>
    source.groups.flatMap((group) => group.items.filter((item) => !item.existing).map((item) => item.id))
  )
  const result = await migrate.apply(scan.token, selected)
  assert.equal(result.skills, 11)
  assert.equal(result.plugins, 2)
  assert.equal(result.connections, 5)
  assert.equal(result.instructions, 2)
  assert.deepEqual(result.commandAllow, ['git'])
  assert.deepEqual(result.commandDeny, ['rm -rf'])
  assert.match(agent.instructions, /## From Codex/)
  assert.match(agent.instructions, /## From Gemini/)
  assert.equal(connections.list().length, 5)
  assert.ok(connections.list().every((row) => row.disabled && row.source))
  assert.deepEqual(
    fs.readdirSync(path.join(studio, 'skills')).sort(),
    skills.slice().sort()
  )
  const imported = fs.readFileSync(path.join(studio, 'skills', skills[0], 'SKILL.md'), 'utf8')
  assert.match(imported, /Use codex-skill-1 for a focused task/)
  assert.ok(!fs.readFileSync(path.join(studio, 'studio-connections.json'), 'utf8').includes('fixture-secret'))
  assert.ok(!fs.readFileSync(path.join(studio, 'plugin-packs.json'), 'utf8').includes('codex-plugin-data'))

  const again = await migrate.scan()
  const next = again.sources.flatMap((source) =>
    source.groups.flatMap((group) => group.items.filter((item) => !item.existing).map((item) => item.id))
  )
  assert.deepEqual(next, [])
  const second = await migrate.apply(again.token, next)
  assert.equal(
    second.sessions +
      second.instructions +
      second.connections +
      second.skills +
      second.plugins +
      second.projects +
      second.signIns +
      second.permissions,
    0
  )
})
test('automatic Codex and Claude skill import is idempotent, reversible and never transfers credentials', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-auto-skills-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  const support = path.join(base, 'support')
  const dir = path.join(base, 'studio')
  fs.mkdirSync(dir, { recursive: true })
  function put(relative, content) {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return file
  }
  put('.codex/skills/one/SKILL.md', 'Use the Codex skill.')
  put('.codex/AGENTS.md', 'Follow Codex guidance.')
  put('.codex/auth.json', 'private-codex-credential')
  put('.claude/skills/two/SKILL.md', 'Use the Claude skill.')
  put('.claude/CLAUDE.md', 'Follow Claude guidance.')
  const library = { data: { projects: [], chats: [] }, save() {} }
  const connections = { list: () => [], importDisabled: () => 0 }
  const agent = {
    instructions: '',
    instructionFile: path.join(dir, 'Personal/AGENTS.md'),
  }
  const packs = new PluginPacks(dir, home)
  const create = () =>
    new Migrate({ home, support, dir, library, connections, agent, packs, claudeStatus: async () => false })
  const migrate = create()
  const result = await migrate.autoImportSkills()
  assert.equal(result.skills, 2)
  assert.equal(result.instructions, 2)
  assert.match(agent.instructions, /Follow Codex guidance/)
  assert.match(agent.instructions, /Follow Claude guidance/)
  assert.equal(fs.statSync(migrate.autoSkillMarker).mode & 0o777, 0o600)
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'migrate-state.json'), 'utf8'), /private-codex-credential/)
  assert.deepEqual(await create().autoImportSkills(), null)
  assert.equal(migrate.undoAutoImportSkills(), true)
  assert.equal(fs.existsSync(path.join(dir, 'skills/one/SKILL.md')), false)
  assert.equal(fs.existsSync(path.join(dir, 'skills/two/SKILL.md')), false)
  assert.equal(agent.instructions, '')
  assert.deepEqual(migrate.state.skills, [])
  assert.deepEqual(migrate.state.instructions, [])
  assert.equal(fs.existsSync(migrate.autoSkillMarker), true)
})
