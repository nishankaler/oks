const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Library } = require('../main/library.cjs')
const { Connections, providers } = require('../main/connections.cjs')
const { Integrations } = require('../main/integrations.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { localURL, Computer } = require('../main/control.cjs')
const sdk = require('../main/mcp-sdk.cjs')

function temp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scope-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('app logos follow the service origin, independent of a connection’s display name', (t) => {
  const connections = new Connections(temp(t), null, null, {})
  connections.rows = Object.entries(providers).map(([id, url]) => ({
    id,
    name: 'Company ' + id,
    url: new URL(url).href,
  }))
  assert.deepEqual(
    connections.list().map((r) => r.provider),
    Object.keys(providers)
  )
  connections.rows = [
    { name: 'Slack', url: 'https://mcp.slack.com.example.org/mcp' },
    { name: 'GitHub', command: 'local-server' },
  ]
  assert.ok(connections.list().every((r) => !r.provider))
})
test('upgrades retain local sessions and external pointers and never launch saved servers', (t) => {
  const dir = temp(t)
  const local = { id: 'local-abc', title: 'Keep me' },
    older = { id: 'external', title: 'Reference only' }
  const file = path.join(dir, 'workspace.json')
  fs.writeFileSync(
    file,
    JSON.stringify({
      projects: [],
      chats: [local, older],
      servers: [
        { name: 'test', command: 'example', args: ['one value'] },
        { name: 'service', url: 'https://example.invalid/mcp', tokenEnv: 'DEMO_TOKEN' },
      ],
    })
  )
  const library = new Library(dir)
  const connections = new Connections(dir, null, null, {})
  connections.migrate(library)
  assert.deepEqual(new Library(dir).data.chats, [local])
  assert.deepEqual(new Library(dir).data.externalChats, [older])
  assert.throws(() => library.chat(older.id), /unavailable/)
  const next = new Connections(dir, null, null, {})
  next.migrate(new Library(dir))
  assert.equal(next.list().length, 2)
  assert.ok(next.list().every((r) => !r.connected))
  assert.equal(next.target(next.list()[0].id), '["example","one value"]')
  assert.ok(!JSON.stringify(next.list()).includes('DEMO_TOKEN'))
})
test('Markdown plugins install, load offline across launches and uninstall independently', async (t) => {
  const dir = temp(t)
  const plugins = new Integrations(dir)
  const [plugin] = plugins.plugins(true)
  assert.equal(plugins.plugins().length, 0)
  assert.throws(() => plugins.instructions(plugin.id), /Install/)
  plugins.change(plugin.id, true)
  const file = path.join(dir, 'notes.md')
  fs.writeFileSync(file, 'A local note.')
  plugins.importFile(file)
  const reopened = new Integrations(dir)
  const tags = reopened.plugins()
  const tools = new Toolkit(dir, null, reopened)
  const context = await tools.context(tags, dir)
  assert.match(context, /A local note/)
  assert.ok(context.includes(plugins.details(plugin.id).instructions))
  for (const tag of tags) reopened.change(tag.id, false)
  await assert.rejects(tools.context(tags, dir), /Install/)
  assert.ok(fs.existsSync(file))
  assert.deepEqual(new Integrations(dir).plugins(), [])
})
test('only explicitly selected Studio or project skill files and saved prompts are loaded', async (t) => {
  const dir = temp(t),
    root = temp(t)
  const kit = new Toolkit(dir)
  fs.mkdirSync(path.join(root, '.openkey/skills/local'), { recursive: true })
  fs.writeFileSync(path.join(root, '.openkey/skills/local/SKILL.md'), 'Project instruction')
  fs.writeFileSync(path.join(dir, 'skills/studio.md'), 'Studio instruction')
  fs.symlinkSync(dir, path.join(root, '.openkey/skills/escape'))
  fs.writeFileSync(path.join(dir, 'prompts/example.md'), '---\ntitle: Example\n---\nSaved prompt')
  assert.equal(await kit.prompt('example'), 'Saved prompt')
  await assert.rejects(kit.prompt('../skills/studio'), /unavailable/)
  const tags = await kit.skills(root)
  assert.deepEqual(
    tags.map((s) => s.name),
    ['studio', 'local']
  )
  assert.match(await kit.context([tags[1]], root), /Project instruction/)
  assert.doesNotMatch(await kit.context([tags[1]], root), /Studio instruction/)
  await assert.rejects(kit.skill(root, 'Project/.openkey/skills/escape/SKILL.md'), /unavailable/)
  fs.rmSync(path.join(root, '.openkey/skills/local/SKILL.md'))
  await assert.rejects(kit.skill(root, tags[1].id), /unavailable/)
  await assert.rejects(kit.context([{ kind: 'skill', id: 'Project/../../private' }], root), /unavailable/)
})
test(
  'local stdio MCP works across restart, only connects on approval, and keeps arguments intact',
  { timeout: 12000 },
  async (t) => {
    const dir = temp(t)
    const file = path.join(dir, 'example server.cjs')
    fs.writeFileSync(
      file,
      `
 const input=require('node:readline').createInterface({input:process.stdin})
 input.on('line',s=>{
   const {method,params,id}=JSON.parse(s)
   if(id===undefined)return
   const result={
    initialize:{protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{},prompts:{}},serverInfo:{name:'test',version:'1'}},
    'resources/list':{resources:[{uri:'file:///docs/test',name:'Notes'}]},
    'resources/read':{contents:[{uri:params?.uri,text:'Read a resource'}]},
    'prompts/list':{prompts:[{name:'review'}]},
    'prompts/get':{messages:[{role:'user',content:{type:'text',text:'Review the stored example.'}}]},
    'tools/list':{tools:[{name:'echo',description:'echo a string',inputSchema:{type:'object'}}]},
    'tools/call':{content:[{type:'text',text:process.argv[2]+' '+params.arguments?.value}]}
   }[method]
   console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
 })
 `
    )
    const first = new Connections(dir, null, null, sdk)
    t.after(() => first.close())
    const row = await first.add({
      type: 'stdio',
      name: 'My local service',
      command: process.execPath,
      args: JSON.stringify([file, 'test value']),
    })
    first.close()
    const connections = new Connections(dir, null, null, sdk)
    t.after(() => connections.close())
    const kit = new Toolkit(dir, connections)
    const tag = { kind: 'connection', id: row.id }
    const approvals = []
    const allow = async (item) => approvals.push(item)
    const signal = new AbortController().signal
    assert.equal(await kit.list('', [tag], 'read', signal, allow), '[]')
    assert.equal(await kit.list('', [], 'edit', signal, allow), '[]')
    assert.equal(approvals.length, 0)
    assert.equal(connections.active.size, 0)
    assert.match(await kit.list('echo', [tag], 'edit', signal, allow), /echo a string/)
    const op = { studio: 'mcp', server: row.id, tool: 'echo', arguments: { value: 'works' } }
    assert.match(await kit.direct('id', op, [tag], 'edit', signal, allow), /test value works/)
    assert.equal(approvals.length, 2)
    for (const [method, args, pattern] of [
      ['listResources', {}, /Notes/],
      ['readResource', { uri: 'file:///docs/test' }, /Read a resource/],
      ['listPrompts', {}, /review/],
      ['getPrompt', { name: 'review' }, /stored example/],
    ]) {
      const operation = { ...op, tool: 'studio.' + method, arguments: args }
      await assert.rejects(kit.direct('id', operation, [tag], 'read', signal, allow), /Read only/)
      assert.match(await kit.direct('id', operation, [tag], 'edit', signal, allow), pattern)
    }
    assert.equal(approvals.length, 6)
    await connections.remove(row.id)
    assert.equal(connections.active.size, 0)
  }
)
test('computer controls reject changed labels, other turns and model permission requests', async () => {
  const control = new Computer(async () => ({ pid: 1, controls: [{ path: '0', label: 'Test' }] }))
  const signal = new AbortController().signal
  const approve = async () => {}
  const op = { action: 'raise', app: 'test.fixture', path: '0', label: 'Test' }
  await control.run({ ...op, action: 'inspect' }, signal, approve)
  await assert.rejects(control.run({ ...op, label: 'Stale' }, signal, approve), /Inspect/)
  await assert.rejects(control.run(op, new AbortController().signal, approve), /Inspect/)
  await assert.rejects(control.run({ action: 'authorize' }, signal, approve), /Unsupported/)
})
test('local browser accepts only loopback HTTP origins without embedded credentials', () => {
  for (const url of [
    'https://example.com',
    'file:///etc/hosts',
    'http://localhost.example.com',
    'http://user@127.0.0.1',
    'javascript:alert(1)',
  ])
    assert.throws(() => localURL(url))
  for (const url of ['http://localhost:3000', 'http://127.0.0.1', 'https://[::1]:9000'])
    assert.equal(localURL(url).origin, url)
})
