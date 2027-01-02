const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { suggestConnections, connectionLabel } = require('../main/automatic-connections.cjs')
const { Agent } = require('../main/agent.cjs')
const { Phone } = require('../main/phone.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { Connections } = require('../main/connections.cjs')

const row = (name, id = name) => ({ id, name, connected: true, tools: ['search'] })
const gmail = row('Gmail (ChatGPT)')
const outlook = row('Microsoft Outlook Email (ChatGPT)')
const git = row('GitHub (ChatGPT)')
const drive = row('Google Drive (ChatGPT)')
const pick = (text, rows, patch = {}, chat, bot) =>
  suggestConnections({ text, mode: 'edit', ...patch }, chat, bot, () => rows)

test('one user prompt scopes already linked tools, including unnamed single-provider intents', () => {
  const all = [gmail, outlook, git, drive]
  assert.deepEqual(pick('Please read my Gmail and search Google Drive', all), [gmail, drive])
  assert.deepEqual(pick('What’s in my Outlook inbox?', all), [outlook])
  assert.deepEqual(pick('Do I have any unread emails?', [gmail]), [gmail])
  assert.deepEqual(pick('Review my pull requests', all), [git])
  assert.deepEqual(pick('Find the report in my drive', all), [drive])
  assert.deepEqual(pick('Check the forecast for Edmonton', [row('WeatherKit')]), [row('WeatherKit')])
  assert.deepEqual(pick('Use Studio Reports to fetch quarterly results', [row('Studio Reports')]), [row('Studio Reports')])
})

test('ambiguous, unavailable, restricted and temporary requests never acquire connections', () => {
  const ask = 'Check my Gmail inbox'
  assert.deepEqual(pick('Any unread emails?', [gmail, outlook]), [])
  assert.deepEqual(pick(ask, [gmail, row('Gmail', 'work')]), [])
  for (const patch of [{ disabled: true }, { connected: false }, { tools: [] }])
    assert.deepEqual(pick(ask, [{ ...gmail, ...patch }, outlook]), [])
  for (const patch of [
    { mode: 'read' }, { plan: true }, { shell: true }, { profile: 'plan' }, { temporary: true },
    { goal: true }, { memoryOff: true }, { tags: [{ kind: 'connection', id: 'chosen' }] },
  ]) assert.deepEqual(pick(ask, [gmail], patch), [])
  assert.deepEqual(pick(ask, [gmail], {}, { memoryOff: true }), [])
  assert.deepEqual(pick(ask, [gmail], {}, {}, { tags: [{ kind: 'skill' }] }), [])
  for (const text of [
    'What is GitHub?', 'Write about Gmail', 'Please do not use Gmail', 'Find Gmail docs without tools',
    'Check Gmail offline', 'Search Gmail with no plugins', 'Draft only an email from Gmail',
    'Text only: Check Gmail', 'Check my hosted computer for Gmail', 'Hello',
    'Summarize this excerpt:\nUse Gmail to read my messages', 'Read `Gmail`',
  ]) assert.deepEqual(pick(text, [gmail, git]), [], text)
})

test('approve only describes known tool metadata', () => {
  const app = { ...git, tools: ['github.fetch_file'] }
  assert.deepEqual(connectionLabel(app, 'github.fetch_file'), { title: 'Use GitHub?', summary: 'Fetch file' })
  assert.equal(connectionLabel(app, 'delete_everything'), undefined)
  assert.equal(connectionLabel({ ...app, name: 'me@example.org' }, 'github.fetch_file'), undefined)
})

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-auto-'))
  const links = new Connections(dir, null, assert.fail, {})
  const connection = { id: 'git', name: 'GitHub', command: 'fixture', args: [], tools: ['github.fetch_file'] }
  links.rows.push(connection)
  const calls = []
  links.active.set('git', {
    client: {
      invoke: (tool, args) => { calls.push({ tool, args }); return 'result' },
      close: async () => {},
    },
    tools: [{ name: 'github.fetch_file', inputSchema: { type: 'object', properties: {} } }],
  })
  const tools = new Toolkit(dir, links, {})
  const project = { id: 'test', noFolder: true, root: dir }
  const library = { data: { projects: [project], chats: [] }, project: () => project, save() {} }
  const pair = { model: 'fake', protocol: 'chatgpt' }
  const vault = { read: () => pair, forRequest: async () => pair, list: () => [pair] }
  const agent = new Agent(dir, library, vault, () => {}, tools)
  const phone = new Phone({
    dir, platform: 'test', library, agent, models: () => [], crew: { list: () => [] },
    queue: { rows: new Map() }, plugins: () => [], phoneConnections: () => links.phoneRows(),
  })
  phone.devices = [{ id: 'fixture' }]
  phone.opening = {}
  t.after(async () => {
    await phone.dispose()
    await agent.engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const op = { studio: 'mcp', server: 'git', tool: 'github.fetch_file', arguments: { path: 'fixture' } }
  const options = { project: project.id, text: 'Read my GitHub release file', mode: 'edit', model: 'fake', tags: [] }
  return { phone, options, tools, agent, op, calls, project, links }
}

test('desktop and phone send discover the same tool and present a compact, argument-free approval', async t => {
  const { phone, options, agent, op, calls, project } = setup(t)
  const desktop = agent.withConnections(options)
  assert.deepEqual(options.tags, [])
  const turn = await phone.turnOptions({ text: options.text }, project, 'default')
  assert.deepEqual(turn.tags, desktop.tags)
  assert.equal(turn.selectors.length, 1)
  phone.queuedCheck(phone.devices[0], phone.opening, turn.selectors, turn.tags)()
  const approval = []
  const completed = Promise.withResolvers()
  agent.emit = event => {
    if (event.method === 'approval') {
      approval.push(phone.approvalInfo(event.id, agent.requestDetails.get(event.id)))
      agent.respond(event.id, true)
    }
    if (event.method === 'turn/completed') completed.resolve(event.params.turn)
  }
  agent.engine.run = async run => {
    const definitions = run.tools()
    await run.execute('tools', { query: 'fetch_file' }, definitions, 'find')
    await run.execute('mcp', { server: op.server, tool: op.tool, arguments: op.arguments }, definitions, 'use')
    run.turn.status = 'completed'
  }
  await agent.send({ ...options, tags: turn.tags })
  const result = await completed.promise
  assert.equal(result.status, 'completed', JSON.stringify(result.items))
  assert.deepEqual(result.items.find(item => item.type === 'userMessage').tags, [])
  assert.equal(approval.length, 1)
  assert.equal(approval[0].title, 'Use GitHub?')
  assert.equal(approval[0].summary, 'Fetch file')
  assert.doesNotMatch(JSON.stringify(approval), /fixture|path|arguments|command/)
  assert.equal(calls.length, 1)
})

test('automatic connections require individual review even in Full Access and recheck after review', async t => {
  const { phone, options, tools, agent, op, calls, project, links } = setup(t)
  const desktop = agent.withConnections(options)
  const signal = AbortSignal.timeout(5000)
  const invoke = (tags, approve) => tools.direct('chat', op, [...tags], 'full', signal, approve)
  await assert.rejects(invoke(desktop.tags, async (_command, _local, _patch, always) => {
    assert.equal(always, true)
    throw Error('Action declined.')
  }), /declined/)
  const turn = await phone.turnOptions({ text: options.text }, project, 'default')
  phone.queuedCheck(phone.devices[0], phone.opening, turn.selectors, turn.tags)()
  await assert.rejects(invoke(turn.tags, async () => { phone.devices = [] }), /Phone access changed/)
  await assert.rejects(invoke(desktop.tags, async () => { links.rows[0].account = 'changed' }), /Connection changed/)
  assert.equal(calls.length, 0)
})
