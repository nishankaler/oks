// node scripts/check-private-apps.cjs --live      Existing Studio sign-in only.
// node scripts/check-private-apps.cjs --fixture   No account or provider access.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { ChatGPTAccount } = require('../main/chatgpt-account.cjs')
const { ChatGPTApps } = require('../main/chatgpt-apps.cjs')
const { Connections } = require('../main/connections.cjs')
const { Toolkit } = require('../main/toolkit.cjs')
const { Phone } = require('../main/phone.cjs')

// No searches through private content. Require a unique app and exact tool,
// no required parameters, and a recognizable response before reporting a read.
// Stripe requires independent confirmation of sandbox scope before any call.
const probes = [
  ['Gmail', 'gmail', 'get_profile', ['emailAddress', 'email']],
  ['Outlook Email|Microsoft Outlook Email', 'microsoft_outlook_email', 'get_profile', ['email', 'mail', 'userPrincipalName']],
  ['Slack', 'slack', 'auth_test', ['team_id', 'user_id']],
  ['GitHub', 'github', 'get_profile', ['nickname', 'login']],
  ['Linear', 'linear', 'getCurrentUser', ['id', 'email']],
  ['Notion', 'notion', 'notion-get-self', ['id', 'object']],
  ['Atlassian|Jira', 'atlassian', 'getAccessibleAtlassianResources', ['scopes']],
  ['Google Drive', 'google_drive', 'get_profile', ['emailAddress', 'email']],
  ['Dropbox', 'dropbox', 'get_current_account', ['account_id']],
  ['Figma', 'figma', 'whoami', ['handle', 'email']],
  ['OpenUI', 'openui', 'get_status', ['status']],
  ['Home Assistant', 'home_assistant', 'get_api_status', ['status']],
  ['Stripe'],
]

function hasEvidence(data, fields) {
  if (Array.isArray(data)) return data.some((item) => hasEvidence(item, fields))
  if (!data || typeof data !== 'object' || data.error || data.isError || data.ok === false) return false
  if (data.type === 'text' && typeof data.text === 'string') {
    try {
      return hasEvidence(JSON.parse(data.text), fields)
    } catch {
      return false
    }
  }
  return fields.some((key) => typeof data[key] === 'string' ? !!data[key].trim() :
    Array.isArray(data[key]) && data[key].length > 0)
}

function fixture() {
  const app = { name: 'GitHub', id: 'fixture-github', isAccessible: true, isEnabled: true }
  const tool = { name: 'github_get_profile', inputSchema: { type: 'object', properties: {} },
    _meta: { connector_id: app.id } }
  return {
    calls: 0,
    openThread: async () => 'fixture',
    async request(method, params) {
      assert.equal(params.threadId, 'fixture')
      if (method === 'app/list') return { data: [app] }
      if (method === 'app/installed') return { apps: [{ id: app.id, enabled: true, callable: true }] }
      if (method === 'mcpServerStatus/list') {
        assert.equal(params.connectorId, app.id)
        return { data: [{ name: 'codex_apps', runtimeStatus: 'connected', tools: { [tool.name]: tool } }] }
      }
      assert.equal(method, 'mcpServer/tool/call')
      assert.equal(params.server, 'codex_apps')
      assert.equal(params.tool, tool.name)
      assert.deepEqual(params.arguments, {})
      this.calls++
      return { content: [], structuredContent: { nickname: 'fixture' } }
    },
  }
}

async function probe({ apps, phone, kit, directory }, [names, prefix, method, fields]) {
  const matches = directory.filter((row) => names.split('|').includes(row.name))
  if (matches.length !== 1) return matches.length ? 'ambiguous app' : 'not listed'
  const [app] = matches
  if (!app.available) return 'listed, not enabled and callable'
  if (!method) return 'listed, skipped until sandbox scope is verified'
  const signal = AbortSignal.timeout(35000)
  const row = await apps.link(app.id, signal, false)
  try {
    const plugin = phone.catalog().plugins.find((item) => item.name === row.name)
    assert.ok(plugin?.selectable && plugin.kind === 'connection')
    const select = () => phone.turnOptions(
      { text: 'Check connection', pluginIds: [plugin.id] }, { noFolder: true }, 'default'
    )
    const { tags, mode } = await select()
    assert.equal(tags[0].id, row.id)
    phone.queuedCheck(phone.devices[0], phone.opening, [plugin.id], tags)()
    const allowed = [method, prefix + '.' + method, prefix + '_' + method, prefix + '__' + method]
    const tools = row.tools.filter((tool) => allowed.includes(tool))
    if (tools.length !== 1) return 'phone selected, no unique approved health tool'
    const [tool] = tools
    const rows = JSON.parse(await kit.list(tool, tags, mode, signal, assert.fail, { server: row.id }))
    const schema = rows.find((item) => item.server === row.id && item.tool === tool)?.arguments
    if (schema?.type !== 'object') return 'phone selected, incompatible schema'
    const args = {}
    if (prefix === 'gmail' && schema.required?.length === 1 && schema.required[0] === 'link_id') {
      // Use only the named Gmail link from this account's current tool schema.
      // No link identifiers are logged or transferred between profiles.
      const description = schema.properties?.link_id?.description || ''
      const start = description.indexOf('[')
      const end = description.lastIndexOf(']')
      if (start < 0 || end < start) return 'phone selected, account choice needed'
      const links = JSON.parse(description.slice(start, end + 1)).filter(item => item.link_name === 'Gmail')
      if (links.length !== 1 || typeof links[0].link_id !== 'string') return 'phone selected, account choice needed'
      args.link_id = links[0].link_id
    } else if (schema.required?.length) return 'phone selected, incompatible schema'
    const op = { studio: 'mcp', server: row.id, tool, arguments: args }
    const invoke = (approve) => kit.direct('check', op, tags, mode, signal, approve)
    await assert.rejects(invoke(() => { throw Error('Declined') }), /Declined/)
    let approvals = 0
    const result = await invoke((details, _edit, _command, mandatory) => {
      assert.equal(mandatory, true)
      assert.deepEqual(JSON.parse(details), {
        connection: row.name, target: apps.target(row.id), tool, arguments: args,
      })
      assert.equal(++approvals, 1)
    })
    assert.equal(approvals, 1)
    apps.remove(row.id)
    await assert.rejects(select(), { status: 422 })
    await assert.rejects(invoke(assert.fail), /Phone plugins changed/)
    return hasEvidence(JSON.parse(result), fields) ? 'read verified' : 'read returned unverified data'
  } finally {
    apps.remove(row.id)
  }
}

async function check(live) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-apps-check-'))
  const connections = new Connections(dir, null, assert.fail, require('../main/mcp-sdk.cjs'))
  connections.unattended = () => true
  const kit = new Toolkit(dir, connections)
  const phone = new Phone({
    dir, platform: 'test', library: { data: { projects: [], chats: [] } },
    agent: { active: new Map(), tools: kit }, models: () => [], crew: { list: () => [] },
    queue: { rows: new Map() }, plugins: () => [], phoneConnections: () => connections.list(),
  })
  phone.opening = {}
  phone.devices = [{ id: 'fixture-phone' }]
  const account = live && new ChatGPTAccount({
    dir: path.join(os.homedir(), 'Library/Application Support/OpenKey Studio (OpenCode)'),
    openExternal: assert.fail,
  })
  const rpc = !live && fixture()
  const apps = new ChatGPTApps({
    server: () => live ? account.appServer() : rpc,
    openExternal: assert.fail,
  })
  connections.chatgptApps = apps
  try {
    if (live) {
      const status = await account.refresh(false)
      if (!status.enabled || !status.connected) {
        console.error('BLOCKED: no saved Studio ChatGPT sign-in. No hosted app reads attempted.')
        process.exitCode = 2
        return
      }
    }
    const directory = await apps.refresh()
    for (const spec of probes) {
      const label = spec[0].split('|')[0]
      if (!live && label !== 'GitHub') continue
      const outcome = await probe({ apps, phone, kit, directory }, spec).catch(() => 'check failed')
      console.log(live ? 'LIVE' : 'FIXTURE', label, outcome)
      if (outcome !== 'read verified') process.exitCode = 1
    }
    if (!live) assert.equal(rpc.calls, 1)
  } finally {
    if (live) account.shutdown()
    await phone.dispose()
    connections.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv.length !== 3 || !['--live', '--fixture'].includes(process.argv[2])) {
  console.error('Choose --live or --fixture.')
  process.exitCode = 2
} else {
  check(process.argv[2] === '--live').catch(() => {
    console.error('Private app check failed. No account or provider diagnostics logged.')
    process.exitCode = 1
  })
}
