// A fresh Electron profile and a local JSONL fixture exercise the actual composer,
// account, plugin directory and approval path without logging in or spending usage.
const { app, dialog, shell, nativeTheme, safeStorage } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const http = require('node:http')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-')))
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
process.env.OPENAI_API_KEY = 'fixture-only'
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
safeStorage.isEncryptionAvailable = () => true
safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
safeStorage.encryptString = (value) => Buffer.from(value)
safeStorage.decryptString = (value) => value.toString()
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const executable = path.join(dir, 'fixture-codex')
const node =
  process.env.npm_node_execpath ||
  require('node:child_process').execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim()
fs.writeFileSync(
  executable,
  '#!' + node + '\n(' + require('./fixtures/chatgpt-server.cjs').toString() + ')()\n',
  { mode: 0o700 }
)
require(path.join(source, 'main/chatgpt-rpc.cjs')).findCodex = () => executable
require(path.join(source, 'main/library.cjs')).gh = async () => null
const macActions = []
require(path.join(source, 'main/control.cjs')).computer = async (op) => {
  if (op.action === 'status') return { trusted: true, screen: false }
  assert.equal(op.app, 'site.openkey.fixture')
  macActions.push(op.action)
  if (op.action === 'inspect') return { pid: 42, controls: [{ label: 'OK', path: '0' }] }
  assert.equal(op.action, 'press')
  assert.equal(op.pid, 42)
  assert.deepEqual(op.lineage, ['OK'])
  return { completed: true }
}
const requests = [],
  opened = [],
  confirmations = []
const { SessionStore } = require(path.join(source, 'main/account-sync.cjs'))
let session
SessionStore.prototype.exists = () => !!session
SessionStore.prototype.read = () => session
SessionStore.prototype.save = (token) => {
  session = token
}
SessionStore.prototype.clear = () => {
  session = undefined
}
require(path.join(source, 'main/engine/runtime.cjs'))
const localFetch = global.fetch
const supabase = 'https://mcp.supabase.com/mcp'
const issuer = 'https://api.supabase.com'
const authorize = issuer + '/v1/oauth/authorize'
let opens = 0
const handoff = Promise.withResolvers()
const directoryOpened = Promise.withResolvers()
global.fetch = async (url, options) => {
  if (
    url === 'https://openkey.site/api/openkey/workspace/hello' &&
    (options.method ?? 'GET') === 'GET' &&
    !options.headers &&
    !options.body
  )
    return Response.json({ capabilities: [] })
  if (String(url) === 'https://mcp.supabase.com/.well-known/oauth-protected-resource/mcp')
    return Response.json({ resource: supabase, authorization_servers: [issuer] })
  if (String(url) === issuer + '/.well-known/oauth-authorization-server')
    return Response.json({
      issuer,
      authorization_endpoint: authorize,
      registration_endpoint: issuer + '/register',
      token_endpoint: issuer + '/token',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    })
  if (String(url) === issuer + '/register')
    return Response.json({ ...JSON.parse(options.body), client_id: 'fixture-supabase' }, { status: 201 })
  if (String(url) === issuer + '/token') {
    const fields = new URLSearchParams(options.body)
    assert.equal(fields.get('code'), 'fixture-code')
    assert.ok(fields.get('code_verifier'))
    return Response.json({ access_token: 'fixture-token', token_type: 'Bearer' })
  }
  if (String(url) === supabase) {
    if (options.method !== 'POST') return new Response(null, { status: 405 })
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fixture-token')
    const { id, method, params } = JSON.parse(options.body)
    if (id === undefined) return new Response(null, { status: 202 })
    assert.ok(['initialize', 'tools/list'].includes(method))
    const result =
      method === 'initialize'
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'Supabase', version: '1' },
          }
        : { tools: [{ name: 'list_projects', inputSchema: { type: 'object' } }] }
    return Response.json({ jsonrpc: '2.0', id, result })
  }
  if (url === 'https://openkey.site/api/openkey/studio/models') {
    assert.match(options.headers.Authorization, /^Bearer oks1\./)
    return Response.json({ payments: [], proxyKeys: [], walletCents: 0 })
  }
  if (url === 'https://api.anthropic.com/v1/models') {
    assert.equal(options.headers['x-api-key'], 'fixture-anthropic')
    return Response.json({ data: [{ id: 'claude-sonnet-4' }] })
  }
  requests.push(url)
  throw Error('Unplanned network request')
}
shell.openExternal = async (url) => {
  if (url.startsWith(authorize + '?')) {
    if (++opens === 1) throw Error('Browser failed to launch')
    handoff.resolve(new URL(url))
    return
  }
  if (url.startsWith('https://openkey.site/studio-login#')) {
    const state = new URLSearchParams(new URL(url).hash.slice(1)).get('state')
    app.emit(
      'open-url',
      { preventDefault() {} },
      'openkey-studio://signin#state=' + state + '&grant=' + 'g'.repeat(130)
    )
    return
  }
  opened.push(url)
  if (url.startsWith('https://chatgpt.com/apps/')) directoryOpened.resolve(url)
}
dialog.showMessageBox = async (_owner, options) => {
  confirmations.push(options.message)
  return { response: 1 }
}
dialog.showOpenDialog = async () => {
  throw Error('Unexpected folder selection')
}
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
const ready = Promise.withResolvers(),
  errors = []
let win
app.once('browser-window-created', (_e, w) => {
  win = w
  w.show = w.showInactive = () => {}
  w.webContents.setBackgroundThrottling(false)
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  w.webContents.once('did-finish-load', ready.resolve)
})
const run = (code) => win.webContents.executeJavaScript(code)
const el = (sel) => 'document.querySelector(' + JSON.stringify(sel) + ')'
async function wait(expr) {
  for (let i = 0; i < 220; i++) {
    if (await run('Boolean(' + expr + ')')) return
    await delay(50)
  }
  throw Error(
    'Timeout on ' + expr + '\n' + (await run('document.body.innerText')) + '\n' + errors.join('\n')
  )
}
async function click(sel) {
  await wait(el(sel) + ' && !' + el(sel) + '.disabled')
  await run(el(sel) + '.click()')
}
async function expandChatGPT() {
  if (!(await run('!!document.querySelector(".settingsDetail .accountProviderDetails .gptPanel")')))
    await click('[aria-label="Expand ChatGPT details"]')
}
async function set(value, sel = 'textarea[aria-label=Message]') {
  await wait(el(sel))
  await run(
    '{const e=' +
      el(sel) +
      ';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,' +
      JSON.stringify(value) +
      ');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));}'
  )
}
async function screenshot(name) {
  if (!process.env.STUDIO_TEST_PREVIEWS) return
  if (name.startsWith('plugin-catalog')) {
    win.webContents.invalidate()
    await delay(850)
  }
  await delay(300)
  const shot = await win.webContents.capturePage()
  fs.writeFileSync(
    path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
    shot.resize({ width: 1120 }).toPNG()
  )
}
const has = (s) => 'document.body.innerText.includes(' + JSON.stringify(s) + ')'

const studio = (name, ...args) => run('window.studio.call(...' + JSON.stringify([name, ...args]) + ')')
const input = 'textarea[aria-label=Message]'
const plan = '.gptPanel'
const model = '.modelLabel'
const send = async (text) => {
  await set(text)
  await click('[aria-label="Send message"]')
}
async function checkControls() {
  const choose = async (name) => {
    await click('[title="Add context"]')
    const button =
      '[...document.querySelectorAll(".toolbar .menu button")].find(b=>b.innerText.trim()===' +
      JSON.stringify(name) +
      ')'
    await wait(button)
    await run(button + '.click()')
    await wait(el('.selectedTags') + '?.innerText.includes(' + JSON.stringify(name) + ')')
  }
  const review = (action) => wait(el('.approval') + '?.innerText.includes(' + JSON.stringify(action) + ')')
  let visits = 0
  const site = http.createServer((_req, res) => {
    visits++
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<button onclick="this.textContent=\'The page changed\'">Confirm</button>')
  })
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  try {
    await choose('Web browser')
    await send('Check the fixture site http://127.0.0.1:' + site.address().port)
    await review('open')
    assert.equal(visits, 0)
    await click('.approval .primary')
    await review('click')
    assert.ok(visits > 0)
    await click('.approval .primary')
    await wait(has('Browser click verified.'))
    await choose('Computer use')
    await send('Check the fixture app')
    await review('inspect')
    assert.deepEqual(macActions, [])
    await click('.approval .primary')
    await review('press')
    assert.deepEqual(macActions, ['inspect'])
    await click('.approval .primary')
    await wait(has('Mac control verified.'))
    assert.deepEqual(macActions, ['inspect', 'press', 'inspect'])
    console.log(
      'Passed tool discovery, real Chromium clicks and simulated Mac controls through chat approvals.'
    )
  } finally {
    site.close()
  }
}
async function test() {
  await ready.promise
  nativeTheme.themeSource = 'dark'
  win.setContentSize(1150, 810)
  await wait(has('No folder'))
  await wait(el(input))
  const data = await studio('library')
  const folder = data.projects.find((p) => p.id === data.current)
  assert.ok(folder.noFolder)
  const localApps = (await studio('connections')).rows
  fs.writeFileSync(path.join(folder.root, 'AGENTS.md'), 'UNINTENDED_FILE')
  assert.deepEqual(await studio('keys'), [])
  assert.equal(fs.existsSync(path.join(dir, 'chatgpt-profile')), false)
  await set('What is a loop?')
  assert.equal(await run('!!document.querySelector(".gptOpen, .gptSignIn, .claudeConnect")'), false)
  if (!(await run('!!document.querySelector(".modelPanel[data-open]")'))) await click('.modelLabel')
  await wait(el('.modelPanel[data-open]'))
  await wait(el('.modelRow[data-action=add]'))
  assert.equal(await run(el('.modelRow[data-action=add]') + '.innerText.trim()'), 'Sign in')
  await screenshot('OpenKey-sign-in')
  await click('.modelRow[data-action=add]')
  await wait(el('.modal .gptSignIn'))
  await wait(el('.modal .claudeConnect'))
  assert.equal((await studio('accountStatus')).saved, true)
  assert.deepEqual(await studio('keys'), [])
  assert.deepEqual(opened, [])
  await screenshot('OpenKey-connections')
  assert.ok(await run(has('Settings → Account')))
  await click('.modal .footer button:last-child')
  await wait('!' + el('.modal'))
  if (!(await run('!!document.querySelector(".modelPanel[data-open]")'))) await click('.modelLabel')
  assert.equal(await run(el('.modelRow[data-action=provider]') + '.innerText.trim()'), 'Add model')
  await click('.modelRow[data-action=provider]')
  await wait(el('.modal[aria-label="Model providers"]'))
  await click('.modal [title="Close"]')
  await wait('!' + el('.modal'))
  await click('.bottomnav button')
  await click('[data-section=account]')
  await wait(el('.settingsDetail .gptSignIn'))
  await wait(el('.settingsDetail .claudeConnect'))
  assert.equal((await studio('chatGPTStatus')).installed, true)
  await click('.settingsDetail .gptSignIn')
  await wait(el('.settingsDetail .gptBusy'))
  await wait(has('Finish in your browser'))
  await wait(has('Verifying account'))
  await wait(el('.gptChoose') + ' && !' + el('.gptChoose') + '.disabled')
  assert.deepEqual(opened, ['https://auth.openai.com/oauth/authorize?state=fixture'])
  await wait(el('.planWindows progress'))
  assert.equal(await run('document.querySelectorAll(".planWindows progress").length'), 2)
  assert.equal(await run(el('.planWindows progress') + '.value'), 76)
  assert.match(await run(el(plan) + '.innerText'), /61% left/)
  assert.deepEqual(
    (await studio('keys')).map((r) => r.model),
    ['gpt-5.4', 'gpt-5.3-codex']
  )
  const account = await studio('chatGPTStatus')
  assert.equal(account.codexVersion, '0.180.0')
  assert.ok(
    await run(has('Studio ' + require(path.join(source, 'package.json')).version + ' · Codex 0.180.0'))
  )
  assert.doesNotMatch(
    JSON.stringify(account),
    /authUrl|fixture-login|demo-private|demo-user-id|fixture-private/
  )
  assert.equal(account.summary.lifetime, 1084200)
  await click('.gptChoose')
  await wait(el(model) + '.dataset.value.startsWith("chatgpt-")')
  assert.equal(await run(el(model) + '.getAttribute("role")'), 'slider')
  assert.ok(await run(el(model) + '.getAttribute("aria-valuetext")'))
  assert.equal(await run(el(input) + '.value'), 'What is a loop?')
  await click('[aria-label="Send message"]')
  await wait(has('A loop repeats an action.'))
  await send('One more example')
  await wait(has('Each iteration processes one item.'))
  await wait(el('.usageButton'))
  await run(
    el('.usageButton') + '.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }))'
  )
  await wait(el('#context-window:popover-open'))
  assert.match(await run(el('#context-window') + '.innerText'), /127,969 remaining/)
  assert.match(await run(el('#context-window .contextPercent') + '.innerText'), /<1% full/)
  await click('#context-window button')
  await wait(el('.modal .planWindows'))
  await wait(has('34 tokens reported'))
  await wait(has('31 of 128,000 tokens'))
  assert.equal(await run(el('.contextReport progress') + '.max'), 128000)
  assert.equal(await run(el('.contextReport progress') + '.value'), 31)
  assert.match(await run(el('.chatModelFacts') + '.innerText'), /127,969 remaining/)
  assert.match(await run(el('.usageButton') + '.title'), /31 of 128,000 context tokens used/)
  assert.match(await run(el('.chatModelFacts') + '.innerText'), /Not reported/)
  assert.equal((await studio('keys'))[0].specs.context, 128000)
  await screenshot('ChatGPT-status')
  await click('.modal [title=Close]')
  await wait('!' + el('.modal'))
  await screenshot('ChatGPT-chat')
  await checkControls()
  await send('Check my Supabase access')
  await wait(el('.appLink .appConnect'))
  assert.equal(opens, 0)
  await click('.appLink .appConnect')
  await wait(el('.appLink .appConnect') + '?.innerText === "Try again"')
  assert.ok(await run(has('opening the sign-in page')))
  await click('.appLink .appConnect')
  const signIn = await handoff.promise
  await wait(has('Finish sign-in in your browser'))
  assert.ok(signIn.searchParams.has('code_challenge'))
  const callback = new URL(signIn.searchParams.get('redirect_uri'))
  assert.equal(callback.hostname, '127.0.0.1')
  callback.searchParams.set('code', 'fixture-code')
  callback.searchParams.set('state', signIn.searchParams.get('state'))
  assert.equal((await localFetch(callback)).status, 200)
  await wait(has('Supabase access verified.'))
  const linked = (await studio('connections')).rows.find((r) => r.app === 'Supabase')
  assert.ok(linked.connected)
  assert.deepEqual(linked.tools, ['list_projects'])
  assert.doesNotMatch(JSON.stringify(linked), /fixture-token|fixture-code/)
  console.log(
    'Passed in-chat Supabase approval, browser return, verified tools and automatic continuation.'
  )
  console.log(
    'Passed browser sign-in fixture, model discovery, retained no-folder draft, streamed answer, follow-up and usage.'
  )
  await run(
    '[...document.querySelectorAll("aside button")].find(b=>b.innerText.trim()==="Plugins").click()'
  )
  await click('.browsePlugins')
  const filter = '.pluginControls .filter input'
  await wait(el(filter))
  await set('Studio Notes', filter)
  const target = '.marketRow[data-account-id="fixture-studio-notes"]'
  await wait(el(target + ' .accountLink') + '?.getClientRects().length')
  await click(target + ' .accountLink')
  await wait(el('.appLink [role=status]') + '?.innerText.includes("browser")')
  assert.equal(await directoryOpened.promise, 'https://chatgpt.com/apps/notes/fixture-studio-notes')
  assert.ok(!(await run(el(target + ' .accountUse'))))
  fs.writeFileSync(path.join(dir, 'chatgpt-profile', 'notes-connected'), 'fixture')
  await wait(el(target + ' .accountUse') + '?.getClientRects().length')
  assert.equal(confirmations.filter((s) => s === 'Use Studio Notes through ChatGPT?').length, 1)
  await click(target + ' .accountUse')
  await wait(el('.selectedTags button'))
  await send('Find my launch note')
  await wait(el('.approval .primary'))
  await wait(el('.progressUpdate') + '?.innerText.includes("I’ll look for the launch note")')
  const trace = () => fs.readFileSync(path.join(dir, 'chatgpt-profile', 'trace.log'), 'utf8')
  assert.doesNotMatch(trace(), /mcpServer\/tool\/call/)
  await click('.approval .primary')
  await wait(has('The launch note was found.'))
  assert.equal(trace().split('mcpServer/tool/call').length, 2)
  await run(
    '[...document.querySelectorAll("aside button")].find(b=>b.innerText.trim()==="Plugins").click()'
  )
  await click('.linkedApps button.link')
  await wait(el('.linkedApps button.link') + '?.disabled === false')
  const bulkFile = path.join(dir, 'linked-chatgpt-apps.json')
  assert.ok(JSON.parse(fs.readFileSync(bulkFile)).apps.some(([key]) => key === 'fixture-studio-notes'))
  assert.equal(trace().split('mcpServer/tool/call').length, 2)
  await click('.bottomnav button')
  await expandChatGPT()
  await wait(el('.settingsDetail .gptRefresh'))
  await click('.gptRefresh')
  await wait(el('.gptChoose') + ' && !' + el('.gptChoose') + '.disabled')
  const contrast = await run(`(()=>{
    const s = getComputedStyle(document.querySelector('.settingsDetail .gptChoose'))
    const luminance = c=>c.match(/\\d+(?:[.]\\d+)?/g).slice(0,3).map(i=>i/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0)
    const a=luminance(s.color),b=luminance(s.backgroundColor)
    return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)
  })()`)
  assert.ok(contrast >= 4.5, 'Use in chat text contrast ' + contrast)
  assert.match(await run(el('.gptPanel .gptPick option:checked') + '.innerText'), /128K context/)
  await click('.gptPanel .modelInfo summary')
  await wait(has('128,000 tokens'))
  await click('.gptPanel .modelInfo summary')
  await screenshot('ChatGPT-account')
  await click('[data-section=usage]')
  await wait(el('.gptPanel .planWindows progress'))
  await wait(has('Codex allowance'))
  assert.ok(!(await run('document.querySelector(".usageModel details")')))
  await click('[data-section=account]')
  await expandChatGPT()
  await wait(el('.settingsDetail .gptChoose'))
  win.setContentSize(550, 700)
  await wait('innerWidth===550')
  await wait(el(plan) + '.scrollWidth<=' + el(plan) + '.clientWidth+1')
  assert.equal(await run('getComputedStyle(' + el('.gptActions small') + ').whiteSpace'), 'normal')
  await wait(el('.gptActions small') + '.scrollWidth<=' + el('.gptActions small') + '.clientWidth+1')
  await screenshot('ChatGPT-small')
  win.setContentSize(1150, 810)
  await wait('innerWidth===1150')
  const option = account.models[1]
  await set(option.id, '.gptPick select')
  await click('.gptChoose')
  await wait(el(model) + '.dataset.value===' + JSON.stringify(option.id))
  await click('.bottomnav button')
  await expandChatGPT()
  await wait(el('.gptSignOut'))
  await click('.gptSignOut')
  await wait(el('.gptSignIn'))
  assert.equal((await studio('chatGPTStatus')).connected, false)
  assert.deepEqual(await studio('keys'), [])
  assert.deepEqual((await studio('connections')).rows, [...localApps, linked])
  assert.equal(fs.existsSync(bulkFile), false)
  assert.ok(!fs.existsSync(path.join(dir, 'chatgpt-enabled')))
  assert.ok(!fs.existsSync(path.join(dir, 'chatgpt-profile', 'fixture-login')))
  fs.writeFileSync(path.join(dir, 'chatgpt-profile', 'deny-save'), 'fixture')
  await click('.gptSignIn')
  await wait(el('.gptSession'))
  assert.match(await run(el('.gptAlert') + '.innerText'), /Keychain/)
  assert.ok(!(await run(has('fixture-private'))))
  await screenshot('ChatGPT-keychain')
  await click('.gptSession')
  await wait(el('.gptRefresh'))
  const temporary = await studio('chatGPTStatus')
  assert.equal(temporary.sessionOnly, true)
  assert.equal(temporary.connected, true)
  assert.equal(temporary.models.length, 2)
  assert.ok(!fs.existsSync(path.join(dir, 'chatgpt-enabled')))
  assert.ok(!fs.existsSync(path.join(dir, 'chatgpt-session', 'fixture-login')))
  await click('.settingsDetail .button[title="Sign out"]')
  await wait(el('.settingsDetail .openKeySignIn'))
  assert.equal(await run('!!document.querySelector(".accountConnections[aria-label=Accounts]")'), true)
  assert.equal(await run('!!document.querySelector(".accountConnections .gptSignIn")'), false)
  await wait(el('.settingsDetail .gptSignOut'))
  await click('.gptSignOut')
  await wait('!' + el('.gptSignOut'))
  assert.equal((await studio('chatGPTStatus')).sessionOnly, false)
  assert.deepEqual(await studio('keys'), [])
  await click('.settingsDetail .openKeySignIn')
  await wait(el('.settingsDetail .gptSignIn') + ' && !' + el('.modal'))
  nativeTheme.themeSource = 'light'
  win.setContentSize(550, 700)
  await wait('innerWidth === 550')
  await click('.settingsDetail .claudeConnect')
  await set('fixture-anthropic', '.claudePanel input[type=password]')
  await click('.claudePanel button[type=submit]')
  await wait(el('.claudePanel select option') + '?.value === "claude-sonnet-4"')
  await wait(el('.claudePanel') + '.scrollWidth <= ' + el('.claudePanel') + '.clientWidth + 1')
  await run(el('.claudePanel') + '.scrollIntoView({block: "center"})')
  await screenshot('Claude-connect')
  await click('.claudePanel button[type=submit]')
  await wait(el('.claudePanel .claudeChoose'))
  const [claude] = await studio('keys')
  assert.equal(claude.base, 'https://api.anthropic.com/v1')
  assert.equal(claude.protocol, 'messages')
  assert.equal(claude.model, 'claude-sonnet-4')
  assert.doesNotMatch(JSON.stringify(claude), /fixture-anthropic/)
  win.setContentSize(1150, 810)
  await wait('innerWidth === 1150')
  await click('.claudeChoose')
  await wait(el(model) + '.dataset.value===' + JSON.stringify(claude.id))
  await click('.bottomnav button')
  await click('.settingsDetail .button[title="Sign out"]')
  await wait(el('.settingsDetail .openKeySignIn'))
  // ChatGPT can connect independently after signing out of OpenKey.
  await wait(el('.settingsDetail .gptSignIn'))
  assert.equal(await run('!!document.querySelector(".accountConnections[aria-label=Accounts]")'), true)
  await click('.settingsBack')
  await click(model)
  await wait(el('.modelRow[data-action=provider]'))
  assert.equal(await run('!!document.querySelector(".modelRow[data-action=connections]")'), false)
  console.log('Passed OpenKey sign-in, optional provider connections and sign-out.')
  console.log('Passed delayed account verification, Keychain refusal and explicit session-only sign-in.')
  assert.equal((await studio('library')).chats.length, 1)
  assert.equal(requests.length, 0)
  assert.deepEqual(errors, [])
  console.log(
    'Passed ChatGPT app discovery, explicit link and tool approval, account limits, compact layout, switching models and sign-out.'
  )
}
const timeout = setTimeout(() => app.exit(1), 85000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
require(path.join(source, 'main/index.cjs'))
test().then(
  () => app.quit(),
  (error) => {
    console.error(error, errors)
    app.exit(1)
  }
)
