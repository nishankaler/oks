const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Migrate } = require('../main/migrate.cjs')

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
