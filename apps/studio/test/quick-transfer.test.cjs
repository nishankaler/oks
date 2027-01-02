const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Migrate } = require('../main/migrate.cjs')
const { Library } = require('../main/library.cjs')
const { Connections } = require('../main/connections.cjs')
const { PluginPacks } = require('../main/plugin-packs.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'quick-transfer-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home')
  const dir = path.join(root, 'studio')
  const support = path.join(home, 'Library/Application Support')
  fs.mkdirSync(dir)
  fs.mkdirSync(home)
  const library = new Library(dir)
  const project = library.open(root)
  const connections = new Connections(dir, null, null, {})
  const packs = new PluginPacks(dir, home)
  const agent = {
    library,
    instructionFile: path.join(dir, 'instructions.md'),
    instructions: 'Existing preference',
    saveHistory(id, turns) {
      fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(turns))
    },
  }
  function write(name, value) {
    const file = path.join(home, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  const instance = () =>
    new Migrate({ library, agent, connections, packs, home, support, dir, claudeStatus: async () => true })
  return { write, instance, library, agent, project, connections, packs, dir }
}

test('one click transfers active and archived history, server definitions and plugin data without account grants', async (t) => {
  const { write, instance, library, agent, project, connections, packs, dir } = fixture(t)
  write('.codex/config.toml', '[mcp_servers.docs]\nurl = "https://docs.example.org/mcp"\n')
  write('.codex/auth.json', { token: 'must-not-transfer' })
  write('.codex/AGENTS.md', 'Prefer concise updates.')
  write('.claude/settings.json', { permissions: { allow: ['Bash(git:*)'] } })
  write('.claude.json', {
    mcpServers: { restricted: { command: 'node', args: ['--token', 'must-not-transfer'] } },
  })
  write('Library/Application Support/Code/User/mcp.json', {
    mcpServers: { editor: { command: 'node', args: ['editor.mjs'] } },
  })
  write('.codex/plugins/demo/.codex-plugin/plugin.json', {
    name: 'Demo',
    hooks: { command: 'do-not-execute' },
  })
  write('.codex/plugins/demo/commands/ask.md', 'Ask for a short summary.')
  write('.claude/skills/plan/SKILL.md', 'Plan a change.')
  for (let i = 0; i < 52; i++)
    write('.codex/sessions/' + i + '.jsonl', {
      type: 'event_msg',
      payload: { type: 'user_message', message: 'Question ' + i },
    })
  write('.codex/archived_sessions/older.jsonl', {
    type: 'event_msg',
    payload: { type: 'user_message', message: 'An older question' },
  })
  write('.claude/projects/test/one.jsonl', {
    type: 'user',
    message: { role: 'user', content: 'token=must-not-transfer' },
  })
  write('.claude/projects/test/bad.jsonl', 'incomplete')
  const result = await instance().all()
  assert.equal(result.sessions, 54)
  assert.equal(result.connections, 2)
  assert.equal(result.plugins, 1)
  assert.equal(result.skills, 1)
  assert.equal(result.manual, 1)
  assert.equal(result.skipped, 1)
  assert.equal(result.signIns, 0)
  assert.equal(result.permissions, 0)
  assert.deepEqual(result.signInProviders, [])
  assert.deepEqual(result.commandAllow, [])
  assert.match(agent.instructions, /Existing preference[\s\S]*Prefer concise updates/)
  assert.equal(
    connections.list().every((row) => row.disabled),
    true
  )
  assert.equal(library.data.current, project.id)
  assert.equal(library.data.chats.length, 54)
  assert.ok(library.data.chats.every((chat) => chat.mode === 'read'))
  assert.doesNotMatch(JSON.stringify(packs.rows), /do-not-execute/)
  for (const file of fs.readdirSync(dir).filter((file) => file.endsWith('.json')))
    assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /must-not-transfer/)
  const next = await instance().all()
  assert.equal(next.sessions + next.plugins + next.connections + next.skills + next.instructions, 0)
  assert.equal(library.data.chats.length, 54)
})

test('multi-file imports keep selected ChatGPT branches, visible Claude text and inert context only', async (t) => {
  const { write, instance, library, agent, project, dir } = fixture(t)
  const node = (parent, role, text, extra = {}) => ({
    parent,
    message: {
      author: { role },
      create_time: 1720000000,
      content: { content_type: 'text', parts: [text] },
      ...extra,
    },
  })
  const chat = {
    title: 'ChatGPT sample',
    current_node: 'answer',
    mapping: {
      root: node(null, 'system', 'private prompt'),
      question: node('root', 'user', 'Hello'),
      hidden: node('question', 'assistant', 'private answer', { channel: 'analysis' }),
      tool: node('hidden', 'assistant', 'private tool', { recipient: 'python' }),
      alternate: node('question', 'assistant', 'other branch'),
      answer: node('tool', 'assistant', 'Visible answer'),
    },
  }
  const claude = {
    name: 'Claude sample',
    chat_messages: [
      { sender: 'human', created_at: '2026-02-02T10:20:00Z', text: 'Weather?' },
      {
        sender: 'assistant',
        content: [
          { type: 'thinking', text: 'private reasoning' },
          { type: 'text', text: 'Snow today.' },
        ],
      },
      { sender: 'assistant', text: 'API_KEY=must-not-transfer' },
    ],
  }
  const files = [
    write('conversations-001.json', [chat, { current_node: 'x', mapping: { x: { parent: 'x' } } }]),
    write('conversations.json', [claude, chat]),
    write('memories.json', [
      {
        conversations_memory: 'Likes summaries.',
        project_memories: { x: 'Collect feedback.' },
        memory_files: [{ path: 'private path', content: 'Use small examples.' }],
      },
    ]),
    write('projects.json', [{ name: 'Research', prompt_template: 'Use sources.' }]),
    write('custom_instructions.json', { user_instructions: 'Use short paragraphs.' }),
    write('invalid.json', '{private'),
  ]
  const migrate = instance()
  const run = migrate.exports(files)
  await assert.rejects(migrate.all(), /finish/)
  const result = await run
  assert.deepEqual(result, { sessions: 2, context: 3, skipped: 2 })
  assert.equal(library.data.current, project.id)
  assert.equal(agent.instructions, 'Existing preference')
  const histories = library.data.chats.map((chat) =>
    JSON.parse(fs.readFileSync(path.join(dir, chat.id + '.json'), 'utf8'))
  )
  assert.equal(histories.at(-1)[0].started, 1720000000000)
  const text = JSON.stringify(histories)
  assert.doesNotMatch(text, /private|must-not-transfer|other branch/)
  assert.match(text, /Visible answer/)
  assert.match(text, /Snow today/)
  assert.match(text, /Likes summaries/)
  assert.match(text, /Collect feedback/)
  assert.match(text, /Use small examples/)
  assert.match(text, /Use sources/)
  assert.match(text, /Use short paragraphs/)
  assert.deepEqual(await instance().exports(files), { sessions: 0, context: 0, skipped: 2 })
  assert.equal(library.data.chats.length, 5)
})

test('local memory summaries stay in read-only chats and exclude links, raw data and credentials', async (t) => {
  const { write, instance, library, agent, dir } = fixture(t)
  write('.codex/memories/memory_summary.md', 'Use metric units.')
  write('.codex/memories/raw_memories.md', 'Private diagnostic')
  write('.claude/projects/website/memory/MEMORY.md', 'Use rounded cards.')
  write('.claude/projects/secret/memory/MEMORY.md', 'token=never-copy-this')
  const file = write('.codex/memories/MEMORY.md', 'Remove this fixture')
  fs.unlinkSync(file)
  fs.symlinkSync(write('unrelated.md', 'Unrelated text'), file)
  const result = await instance().all()
  assert.equal(result.context, 2)
  assert.equal(result.skipped, 2)
  assert.equal(library.data.chats.length, 2)
  assert.equal(agent.instructions, 'Existing preference')
  const text = library.data.chats
    .map((chat) => {
      assert.equal(chat.mode, 'read')
      return fs.readFileSync(path.join(dir, chat.id + '.json'), 'utf8')
    })
    .join(' ')
  assert.match(text, /metric units/)
  assert.match(text, /rounded cards/)
  assert.doesNotMatch(text, /never-copy|diagnostic|Unrelated/)
  assert.equal((await instance().all()).context, 0)
})
