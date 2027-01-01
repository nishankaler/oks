// Opt in with node scripts/check-private-github.cjs --live owner/repo. The disposable
// adapter can only read visibility and default branch for that single private repository.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const sdk = require('../main/mcp-sdk.cjs')
const name = 'github_private_status'
const inputSchema = { type: 'object', properties: {}, additionalProperties: false }
const repo = process.argv[3]
const childArgs = [__filename, '--live', repo, '--stdio']

async function serve() {
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
  const execFile = require('node:util').promisify(require('node:child_process').execFile)
  const server = new sdk.Server(
    { name: 'studio-github-check', version: '1.0.0' },
    { capabilities: { tools: {} } }
  )
  const description = 'Read the private status and default branch of the specified repository.'
  server.setRequestHandler(sdk.ListToolsRequestSchema, () => ({
    tools: [{ name, description, inputSchema, annotations: { readOnlyHint: true } }],
  }))
  let calls = 0
  server.setRequestHandler(sdk.CallToolRequestSchema, async ({ params }, { signal }) => {
    if (params.name !== name || Object.keys(params.arguments || {}).length || calls)
      throw Error('Only one fixed read is supported.')
    calls++
    try {
      // gh resolves its existing account locally. Never read its credentials,
      // copy its configuration or pass through arbitrary tool arguments.
      const { stdout } = await execFile('gh', [
        'api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repo,
        '--jq', '{full_name, private, default_branch}',
      ], { signal, timeout: 15000, env: {
        HOME: os.homedir(), PATH: process.env.PATH, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
      } })
      const result = JSON.parse(stdout)
      assert.equal(result.full_name.toLowerCase(), repo.toLowerCase())
      assert.equal(result.private, true)
      assert.ok(result.default_branch)
      return { content: [], structuredContent: { private: true, hasDefaultBranch: true, calls } }
    } catch {
      throw Error('Private repository read failed or repository state changed.')
    }
  })
  await server.connect(new StdioServerTransport())
}

async function check() {
  const { Connections } = require('../main/connections.cjs')
  const { Phone } = require('../main/phone.cjs')
  const { Toolkit } = require('../main/toolkit.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-github-check-'))
  const connections = new Connections(dir, null, assert.fail, sdk)
  const tools = new Toolkit(dir, connections)
  const phone = new Phone({
    dir, platform: 'test', library: { data: { projects: [], chats: [] } },
    agent: { active: new Map(), tools }, models: () => [], crew: { list: () => [] },
    queue: { rows: new Map() }, plugins: () => [], phoneConnections: () => connections.list(),
  })
  try {
    const signal = AbortSignal.timeout(25000)
    const row = await connections.add({
      type: 'stdio', name: 'GitHub check', command: process.execPath, args: JSON.stringify(childArgs),
    }, signal)
    assert.deepEqual(row.tools, [name])
    const [plugin] = phone.catalog().plugins
    assert.ok(plugin.selectable && plugin.kind === 'connection' && plugin.toolCount === 1)
    assert.ok(![row.id, name, __filename, process.execPath].some((s) => JSON.stringify(plugin).includes(s)))
    const select = () => phone.turnOptions(
      { text: 'Check GitHub repository status', pluginIds: [plugin.id] }, { noFolder: true }, 'default'
    )
    const { tags, mode } = await select()
    assert.equal(tags[0].id, row.id)
    const [tool] = JSON.parse(await tools.list(name, tags, mode, signal, assert.fail))
    assert.equal(tool.server, row.id)
    assert.equal(tool.tool, name)
    assert.deepEqual(tool.arguments, inputSchema)
    const op = { studio: 'mcp', server: row.id, tool: name, arguments: {} }
    const invoke = (approve) => tools.direct('check', op, tags, mode, signal, approve)
    await assert.rejects(invoke(() => { throw Error('Declined') }), /Declined/)
    let approvals = 0
    const result = await invoke((details) => {
      assert.deepEqual(JSON.parse(details), {
        connection: row.name, target: JSON.stringify([process.execPath, ...childArgs]), tool: name, arguments: {},
      })
      assert.equal(++approvals, 1)
    })
    assert.equal(approvals, 1)
    assert.deepEqual(JSON.parse(result), { private: true, hasDefaultBranch: true, calls: 1 })
    await connections.toggle(row.id)
    await assert.rejects(select(), { status: 422 })
    await assert.rejects(invoke(assert.fail), /Enable/)
    assert.equal(connections.active.size, 0)
    console.log('PASS GitHub private repository • 1 approved read • denial and revocation passed')
  } finally {
    await phone.dispose()
    connections.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[2] !== '--live' || !/^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(repo) ||
    !(process.argv.length === 4 || (process.argv.length === 5 && process.argv[4] === '--stdio'))) {
  console.error('Usage: node scripts/check-private-github.cjs --live owner/repo')
  process.exitCode = 2
} else {
  const run = process.argv[4] ? serve : check
  run().catch((error) => {
    // Avoid echoing any CLI output, home paths, review details or RPC diagnostics.
    console.error('GitHub private check failed.', error.code === 'ERR_ASSERTION' ? 'Assertion failed.' : 'Check the connection and repository access.')
    process.exitCode = 1
  })
}
