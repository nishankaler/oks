const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

function snapshot(root) {
  const result = []
  function visit(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, item.name)
      const relative = path.relative(root, file)
      if (item.isDirectory()) visit(file)
      else result.push([relative, fs.readFileSync(file, 'utf8')])
    }
  }
  visit(root)
  return result.sort(([left], [right]) => left.localeCompare(right))
}

test('transfer scan is plain Node, read-only and prints item names without config values', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-transfer-scan-test-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  const support = path.join(home, 'Library/Application Support')
  const put = (relative, content) => {
    const file = path.join(home, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  put(
    '.codex/config.toml',
    [
      '[mcp_servers.node_repl]',
      'command = "node"',
      'args = ["server.js", "--api-key=never-print-this"]',
      'env = { API_KEY = "fixture-secret-never-print-this" }',
    ].join('\n')
  )
  put('.codex/skills/review-code/SKILL.md', 'Review code carefully.')
  put(
    '.codex/plugins/pencil-northtms-chatgpt/.codex-plugin/plugin.json',
    JSON.stringify({ name: 'pencil-northtms-chatgpt' })
  )
  put(
    '.claude/settings.json',
    JSON.stringify({ permissions: { allow: ['Bash(git:*)'] } })
  )
  put(
    'Library/Application Support/Cursor/User/mcp.json',
    JSON.stringify({ mcpServers: { cursor: { command: 'node', args: ['cursor-server'] } } })
  )
  put(
    '.codeium/windsurf/mcp_config.json',
    JSON.stringify({ mcpServers: { windsurf: { command: 'node', args: ['windsurf-server'] } } })
  )
  const script = path.join(__dirname, '../scripts/transfer-scan.cjs')
  const before = snapshot(home)
  const json = spawnSync(process.execPath, [script, '--home', home, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  assert.equal(json.status, 0, json.stderr)
  const report = JSON.parse(json.stdout)
  const serialized = JSON.stringify(report)
  for (const value of ['node_repl', 'review-code', 'pencil-northtms-chatgpt', 'Cursor', 'Windsurf'])
  assert.ok(serialized.includes(value), value)
  for (const value of ['never-print-this', 'fixture-secret', 'server.js', 'cursor-server'])
    assert.ok(!serialized.includes(value), value)
  assert.deepEqual(snapshot(home), before)

  const text = spawnSync(process.execPath, [script, '--home', home], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
  })
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /Codex/)
  assert.match(text.stdout, /node_repl/)
  assert.ok(!text.stdout.includes('fixture-secret'))
  assert.deepEqual(snapshot(home), before)
})
