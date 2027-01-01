// Exercise the packaged runtime with disposable projects and a loopback-only provider.
const { app, dialog } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-engine-')))
const root = path.join(dir, 'Workspace')
fs.mkdirSync(root)
fs.writeFileSync(path.join(root, 'main.js'), '// fixture\nconst answer = 42\n')
fs.mkdirSync(path.join(root, '.openkey/commands'), { recursive: true })
fs.writeFileSync(path.join(root, '.openkey/commands/check.md'), 'Check $1 for $2')
process.env.STUDIO_DATA_DIR = dir
process.env.SHELL = '/bin/sh'
process.env.HOME = dir
process.argv.push('--project=' + root)
const git = (...args) =>
  require('node:child_process').execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root }
  )
git('init', '-q', '-b', 'main')
git('add', '.')
git('commit', '-qm', 'test')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
Vault.prototype.list = () => [{ id: 'key-test', model: 'studio-test', label: 'Test' }]
Vault.prototype.read = () => ({ model: 'studio-test', key: 'openkey_p1.' + 'x'.repeat(80) })
Vault.prototype.verify = async function () {
  return this.read()
}
const replies = [
  { studio: 'replace', path: 'main.js', before: '42', after: '43' },
  'Updated the answer.',
  { studio: 'question', question: 'Pick a test', options: ['Unit', 'Integration'] },
  { studio: 'tasks', entries: [{ content: 'Run unit tests', status: 'completed' }] },
  'Queue complete.',
  { studio: 'artifact', title: 'Summary', files: { 'index.html': '<b>Sample</b>' } },
  'Bundle ready.',
]
const realFetch = global.fetch
const { Models } = require(path.join(source, 'main/models.cjs'))
let simulateLock = false,
  silentReads = 0,
  unlocks = 0,
  directStore
const originalAdd = Models.prototype.add
Models.prototype.add = function (...args) {
  directStore = this
  this.storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => {
      silentReads++
      if (simulateLock) throw Error('macOS requires user consent')
      return b.toString()
    },
    decryptStringAsync: async (b) => {
      unlocks++
      return { result: b.toString() }
    },
  }
  return originalAdd.apply(this, args)
}
require(path.join(source, 'main/engine/runtime.cjs'))
global.fetch = async (url, opts) => {
  if (url === 'https://api.github.com/repos/nishankaler/oks/releases/latest')
    return Response.json({ tag_name: 'v9.0.0', assets: [] })
  if (url === 'http://127.0.0.1:' + provider.address().port + '/v1/images/generations') {
    assert.deepEqual(JSON.parse(opts.body), { model: 'media-fixture', prompt: 'draw sample', n: 1 })
    return Response.json({
      data: [
        {
          b64_json:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==',
        },
      ],
    })
  }
  if (url === 'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions') {
    assert.equal(opts.headers.Authorization, undefined)
    const body = JSON.parse(opts.body)
    assert.equal(body.model, 'native-test')
    assert.equal(body.reasoning_effort, 'high')
    assert.match(body.messages[0].content, /Read only/)
    assert.doesNotMatch(body.messages[0].content, /You are (Pico|Atlas|Scout|Iris|Quill)\b/)
    assert.doesNotMatch(opts.body, /"studio_(delegate|orchestrate|research)"/)
    return realFetch(url, opts)
  }
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  assert.doesNotMatch(JSON.parse(opts.body).messages[0].content, /You are (Pico|Atlas|Scout|Iris|Quill)\b/)
  const message = replies.shift()
  return Response.json({
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 700 },
      total_tokens: 1100,
    },
    choices: [{ message: require('./chat-fixture.cjs').messageFor(message) }],
  })
}
let requests = 0
const provider = http.createServer((req, res) => {
  req.resume()
  if (req.method !== 'POST') {
    res.writeHead(404).end()
    return
  }
  requests++
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const value of [
    {
      choices: [
        { delta: { role: 'assistant', content: 'Hello from the local provider.' }, finish_reason: null },
      ],
    },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
  ])
    res.write('data: ' + JSON.stringify(value) + '\n\n')
  res.end('data: [DONE]\n\n')
})
let win
const ready = Promise.withResolvers(),
  errors = []
app.on('browser-window-created', (_e, w) => {
  if (win) {
    w.show = () => {}
    return
  }
  win = w
  w.show = () => {}
  w.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message)
  })
  w.webContents.once('did-finish-load', ready.resolve)
})
dialog.showMessageBox = async () => ({ response: 1 })
dialog.showMessageBoxSync = () => 1
dialog.showErrorBox = (title, msg) => {
  console.error(title, msg)
  app.exit(1)
}
dialog.showSaveDialog = async () => ({ filePath: path.join(dir, 'chat.md') })
const run = (code) => win.webContents.executeJavaScript(code)
const el = (sel) => 'document.querySelector(' + JSON.stringify(sel) + ')'
async function wait(expr) {
  for (let i = 0; i < 480; i++) {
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
  await delay(300)
  const shot = await win.webContents.capturePage()
  fs.writeFileSync(
    path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
    shot.resize({ width: 1120 }).toPNG()
  )
}
const has = (s) => 'document.body.innerText.includes(' + JSON.stringify(s) + ')'
async function command(name) {
  await set('/' + name)
  await wait(el('.palette [aria-selected="true"] strong') + '?.innerText==="/' + name + '"')
  await click('.palette [aria-selected="true"]')
}
async function test() {
  await ready.promise
  // The resting slider only shows the model icon. Check the selected
  // name in the open picker, then return to the composer.
  const effort = '.effortInline[role=slider]'
  const selected = '.modelPanel[data-open] .modelRow[aria-pressed=true] .modelRowName'
  await wait(el(effort + '[data-value="studio:auto"]'))
  await click(effort)
  await wait(el('.modelModeSwitch button[aria-pressed=true]') + '?.innerText === "Auto"')
  await click('.modelPanel[data-open] .modelRow[data-model="key-test"]')
  await wait(el(effort + '[data-value=key-test]'))
  await click(effort)
  await wait(el(selected) + '?.innerText==="Studio Test"')
  await click(effort)
  await wait('!' + el('.modelPanel[data-open]'))
  await screenshot('home')
  const [wide, height] = win.getSize()
  win.setSize(530, 700)
  await wait(el('.slimTabs'))
  await screenshot('small')
  await click('.slimTabs .changesTab')
  await wait(el('.inspector'))
  await click('.slimTabs button:first-child')
  win.setSize(wide, height)
  await wait('!' + el('.slimTabs'))
  const studio = (name, ...args) => run('window.studio.call(...' + JSON.stringify([name, ...args]) + ')')
  assert.equal((await studio('checkUpdates')).newer, true)
  const currentProject = (await studio('library')).current
  await studio('previewMarkup', '<h1>Sample</h1><script>document.title="unexpected"</script>')
  const visual = require('electron')
    .BrowserWindow.getAllWindows()
    .find((w) => w !== win && w.webContents.getURL().startsWith('data:text/html'))
  assert.ok(visual)
  assert.equal(visual.webContents.getLastWebPreferences().javascript, false)
  assert.equal(visual.webContents.getLastWebPreferences().sandbox, true)
  assert.notEqual(visual.webContents.getTitle(), 'unexpected')
  visual.destroy()
  for (const [shortcut, selector] of [
    ['acp', 'input[name="args"]'],
    ['preview', 'input[type=url]'],
    ['compare', 'textarea[aria-label="Comparison prompt"]'],
    ['workflows', 'button.primary'],
  ]) {
    await command(shortcut)
    await wait(el('.modal ' + selector))
    if (shortcut === 'workflows') {
      await click('.modal button.primary')
      await wait(el('.modal input[name=name]'))
      await screenshot('workflow')
    } else await screenshot(shortcut)
    await click('.modal [title="Close"]')
  }
  const manifest = path.join(root, 't3.json')
  fs.writeFileSync(
    manifest,
    JSON.stringify({ scripts: [{ name: 'Hello', command: 'printf "action-%d" 123' }] })
  )
  await command('actions')
  await wait(has('Hello'))
  await screenshot('actions')
  await click('.modal .entry')
  await wait(has('action-123'))
  await wait(has('Process exited'))
  await click('[title="Close terminal"]')
  fs.unlinkSync(manifest)
  await command('diff')
  await wait(el('optgroup[label="Recent commits"] option'))
  await set('commit:' + git('rev-parse', 'HEAD').toString().trim(), '.reviewSource select')
  await wait(el('.inspector .changeFile'))
  await screenshot('commit')
  await click('[title="Close panel"]')
  console.log('Passed workspace command dialogs, reviewed terminal launch and commit history.')

  assert.ok((await studio('grep', currentProject, 'ans.er = 42', true)).results.length)
  assert.equal(await studio('execute', 'return 6*input', 7), 42)
  await set('See #23')
  await wait(has('Find on GitHub'))
  await set('@studio')
  await wait(has('Switch model ·'))
  await set('')
  await command('scripts')
  await wait(has('Function body'))
  await set('return input+1', '.modal .scriptSource')
  await set('41', '.modal label:last-of-type textarea')
  await click('.modal .primary')
  await wait(el('.extraOutput') + '?.innerText==="42"')
  await screenshot('scripts')
  await click('.modal [title="Close"]')
  await command('shortcuts')
  await wait(el('.leaderList'))
  await screenshot('leader')
  await run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"]"}))')
  await wait(has('Paste Summary'))
  await click('.modal [title="Close"]')
  await command('fast')
  await click('.modal .primary')
  await wait(el('.effortSpeedButton[aria-label="Speed: Fast"][aria-pressed=true]'))
  await command('speed')
  await wait(el('.effortSpeedButton[aria-label="Speed: Normal"][aria-pressed=false]'))
  await command('text')
  await wait(el('[data-render="precision"]'))
  await command('reload')
  await wait(has('Workspace refreshed.'))
  await command('window')
  const second = async () => {
    for (let i = 0; i < 60; i++) {
      const w = require('electron')
        .BrowserWindow.getAllWindows()
        .find((w) => w !== win)
      if (w && !w.webContents.isLoading() && w.webContents.getURL().includes('view=')) return w
      await delay(50)
    }
    throw Error('New window unavailable')
  }
  const other = await second()
  const url = other.webContents.getURL()
  assert.notEqual(url, win.webContents.getURL())
  other.close()
  await delay(200)
  await command('reopen-window')
  const restored = await second()
  assert.equal(restored.webContents.getURL(), url)
  restored.close()
  for (const [name, title] of Object.entries({
    extensions: 'Install extension',
    machines: 'Pair Mac',
    console: 'Export logs',
    location: 'Paired Macs',
    apps: 'interactive app',
    gallery: 'Generated media',
    guide: 'Studio guide',
  })) {
    await command(name)
    await wait(has(title))
    await click('.modal [title="Close"]')
  }
  const { showApp } = require(path.join(source, 'main/mcp-view.cjs'))
  const uri = 'ui://fixture/demo'
  const html =
    '<script>const send=(method,id)=>parent.postMessage({method,id,jsonrpc:"2.0",params:{protocolVersion:"2026-01-26",name:"sample",arguments:{}}},"*");onmessage=({data})=>{if(data.id===1)send("ui/notifications/initialized");if(data.method==="ui/notifications/tool-input")send("tools/call",2)};send("ui/initialize",1)</script>'
  let called = false
  const entry = {
    tools: [{ name: 'sample', ui: uri }],
    client: {
      readResource: async () => ({ contents: [{ uri, mimeType: 'text/html', text: html }] }),
      callTool: async () => {
        called = true
        return { content: [] }
      },
    },
  }
  const connections = {
    target: () => 'fixture',
    active: new Map([['fixture', entry]]),
    get: async () => entry,
  }
  await showApp({ server: 'fixture', tool: 'sample', connections, ask: async () => true })
  const embedded = require('electron')
    .BrowserWindow.getAllWindows()
    .find((w) => w !== win)
  for (let i = 0; i < 60 && !called; i++) await delay(50)
  assert.equal(await embedded.webContents.executeJavaScript('typeof window.studio'), 'undefined')
  assert.equal(called, true, 'interactive MCP tool call')
  embedded.close()
  console.log('Passed isolated scripts, leader, priority, rendering, reload, windows and toolbox checks.')
  await command('preferences')
  await wait(has('Workspace preferences'))
  await screenshot('preferences')
  await click('.modal [title="Close"]')
  await command('settings-window')
  for (let attempt = 0; attempt < 100 && !win.getChildWindows().length; attempt++) await delay(50)
  const [settings] = win.getChildWindows()
  assert.ok(settings)
  if (settings.webContents.isLoading())
    await new Promise((resolve) => settings.webContents.once('did-finish-load', resolve))
  await delay(150)
  assert.match(
    await settings.webContents.executeJavaScript('document.body.innerText'),
    /Workspace preferences/
  )
  assert.equal(
    await settings.webContents.executeJavaScript("window.studio.call('keys').then(()=>true,()=>false)"),
    false
  )
  async function selectTheme(mode) {
    await click('.bottomnav button')
    await click('[data-section="appearance"]')
    await click('.appearance [aria-label="' + mode + '"]')
    await wait('document.documentElement.dataset.theme === ' + JSON.stringify(mode.toLowerCase()))
    await click('.settingsBack')
    await wait('!' + el('.settingsView'))
  }
  async function childBackground(value) {
    const read = () =>
      settings.webContents.executeJavaScript(
        "getComputedStyle(document.querySelector('.detachedPreferences .modal')).backgroundColor"
      )
    for (let i = 0; i < 60; i++) {
      if ((await read()) === value) return
      await delay(50)
    }
    assert.equal(await read(), value)
  }
  await selectTheme('Light')
  await childBackground('rgb(255, 255, 255)')
  await selectTheme('Dark')
  await childBackground('rgb(0, 0, 0)')
  const toggleMonitor = () =>
    settings.webContents.executeJavaScript(
      `document.querySelector('[role=switch][aria-label="Performance monitor"]').click()`
    )
  await toggleMonitor()
  await wait(el('.perfStats'))
  await toggleMonitor()
  await wait('!' + el('.perfStats'))
  settings.close()
  await command('play')
  await wait('document.querySelectorAll(".pairs button").length===12')
  await click('.pairs button')
  await click('.modal [title="Close"]')
  await command('compose')
  await set('Draft fixture', '.promptEditor')
  await click('.modal .primary')
  await wait(el('textarea') + '.value==="Draft fixture"')
  await command('worktrees')
  await wait(has('Generate name'))
  await click('.modal [title="Close"]')
  await command('diagnostics')
  await wait(has('Recent events'))
  await screenshot('diagnostics')
  await click('.modal [title="Close"]')
  await command('presets')
  await click('.modal .entry .button')
  await wait(has('Replace'))
  await screenshot('presets')
  await click('.modal [title="Close"]')
  await command('help')
  await wait(has('Studio shortcuts'))
  await click('.modal [title="Close"]')
  await command('automations')
  await wait(has('Project automations'))
  await click('.modal .primary')
  await wait(el('input[name=when]'))
  await screenshot('schedule')
  await click('.modal [title="Close"]')
  await command('branch')
  await set('review-check', '.modal .filter input')
  await click('.jumpList button')
  await wait(has('review-check'))
  await wait('!' + el('.modal'))
  assert.equal(git('branch', '--show-current').toString().trim(), 'review-check')
  await run(
    'window.dispatchEvent(new KeyboardEvent("keydown",{key:"P",code:"KeyP",shiftKey:true,metaKey:true,bubbles:true}))'
  )
  await wait(has('Type to filter commands'))
  await screenshot('palette')
  await run(
    "document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
  )
  await command('find')
  await set('answer', '.tree .filter input')
  await click('.match')
  await wait(has('Line 2'))
  await screenshot('search')
  await click('[title="Insert text in chat"]')
  await wait(el('textarea') + '.value.includes("42")')
  await click('[title="Close panel"]')
  await command('check')
  await set('main.js "test coverage"', 'input[name=args]')
  await click('.modal .primary')
  await wait(el('textarea') + '.value==="Check main.js for test coverage"')
  await click('[title="Send message"]')
  await wait(has('Allow once'))
  await set('Please test it next.')
  await click('[title="Queue message"]')
  await wait(has('Queued'))
  await screenshot('queue')
  await click('.approval .primary')
  await wait(has('Pick a test'))
  await set('Unit', '.approval select')
  await click('.approval .primary')
  await wait(has('Queue complete.'))
  await click('[title="Quote reply or selection"]')
  await wait(el('textarea[aria-label="Message"]') + '.value.startsWith("> ")')
  await set('')
  await wait('!document.querySelector("[title=\\"Read aloud\\"]")')
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /43/)
  await command('usage')
  await wait(has('reported tokens'))
  await click('.usageModel summary')
  await set('1.25', '[aria-label="input rate"]')
  await set('8', '[aria-label="output rate"]')
  await wait(has('estimate at your rates'))
  await wait(has('70% of input'))
  await click('.usageBars button')
  await screenshot('usage')
  await click('.modal [title="Close"]')
  await command('share')
  await click('.modal .primary')
  await wait(has('Stop sharing'))
  await click('.modal .danger')
  await wait(has('Create link'))
  await click('.modal [title="Close"]')
  await command('cd')
  await wait(has('Reset to project'))
  await click('.modal .primary')
  await wait(has('Working in the project root'))
  await command('undo')
  await wait('!' + has('Queue complete.'))
  await command('undo')
  await wait('!' + has('Updated the answer.'))
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /42/)
  await command('redo')
  await wait(has('Updated the answer.'))
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /43/)
  await command('export')
  await wait(has('Conversation saved.'))
  assert.equal(
    await run('getComputedStyle(' + el('.toast[role="status"]') + ').backgroundColor'),
    'rgb(22, 22, 22)'
  )
  assert.match(fs.readFileSync(path.join(dir, 'chat.md'), 'utf8'), /Updated the answer/)
  console.log('Passed line references, project commands, edits, queued questions, undo, redo and export.')
  await set('Create a text bundle')
  await click('[title="Send message"]')
  await wait(has('Bundle ready.'))
  // The final text streams before the engine commits the completed turn.
  await wait(el('[title="Send message"]'))
  await command('artifacts')
  await wait(has('Source preview'))
  await screenshot('artifacts')
  const savedChat = (await studio('library')).chats[0]
  assert.equal(
    await studio('chatExcerpt', savedChat.project, savedChat.id),
    'Create a text bundle\n\nBundle ready.'
  )
  await assert.rejects(studio('chatExcerpt', 'another-project', savedChat.id), /this project/)
  const savedItem = (await studio('history', savedChat.id)).at(-1).items.find((i) => i.artifact)
  const sourceUrl = await studio('bundleLink', savedChat.id, savedItem.id, 'start')
  assert.match(await (await realFetch(sourceUrl)).text(), /&lt;b&gt;Sample&lt;\/b&gt;/)
  await click('[title="Remove this version"]')
  await wait(has('Ask for a report'))
  assert.equal(await studio('bundleLink', savedChat.id, savedItem.id), undefined)
  await click('.modal [title="Close"]')
  await click('button[title^=Terminal]')
  await wait(el('.xterm-rows'))
  await delay(250)
  await run(el('.xterm-helper-textarea') + '.focus()')
  await win.webContents.insertText('printf "studio-%d" 789')
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  await wait(has('studio-789'))
  const terminalBackground =
    'getComputedStyle(' + el('.xterm .xterm-scrollable-element') + ').backgroundColor'
  await selectTheme('Light')
  await wait(terminalBackground + '==="rgb(255, 255, 255)"')
  await selectTheme('Dark')
  await wait(terminalBackground + '==="rgb(0, 0, 0)"')
  assert.ok(await run(has('studio-789')))
  console.log('Passed theme changes across preferences and a live terminal without losing its contents.')
  await screenshot('terminal')
  await run(
    'window.shellExited=false; window.studio.terminal(e => {if ("exitCode" in e) window.shellExited=true}); true'
  )
  await click('[title="Close terminal"]')
  await wait('window.shellExited')
  await command('diff')
  await wait(el('optgroup[label="This chat"] option'))
  const turnSource = await run(el('optgroup[label="This chat"] option') + '.value')
  await set(turnSource, '.reviewSource select')
  await wait(el('.inspector .changeFile'))
  await click('[title="Expand patch"]')
  await wait(el('.inlineReview .source'))
  await screenshot('turn')
  await set('all', '.reviewSource select')
  await click('.inspector .reviewSource button')
  await wait(el('.inlineReview [title="Next change"]'))
  await click('.inspector .reviewSource button')
  await click('.inspector .tree .file')
  await click('[title="Next change"]')
  await click('[title="Split diff"]')
  await click('.diffTools button')
  await wait(has('Reviewed'))
  await click('[title="Expand panel"]')
  await screenshot('review')
  await click('[title="Close panel"]')
  await command('quick')
  await set('main.js:2', '.modal .filter input')
  await click('.jumpList button')
  await wait(has('Line 2'))
  await click('[title="Edit in Studio"]')
  const original = fs.readFileSync(path.join(root, 'main.js'), 'utf8')
  await set(original + '// via editor', '.fileEdit textarea')
  assert.equal(
    await run('getComputedStyle(' + el('.fileEdit .editSurface') + ').backgroundColor'),
    'rgb(0, 0, 0)'
  )
  assert.equal(
    await run('getComputedStyle(' + el('.modal:has(.fileEdit)') + ').backgroundColor'),
    'rgb(11, 11, 11)'
  )
  await screenshot('edit-file')
  await click('.fileEdit button.primary')
  await wait('!' + el('.fileEdit'))
  assert.equal(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), original + '// via editor')
  fs.writeFileSync(path.join(root, 'main.js'), original)
  await click('[title="Close panel"]')
  await command('web')
  await wait(has('Exa · web_search_exa'))
  await wait(has('Firecrawl · firecrawl_search'))
  await wait(has('Parallel · web_search'))
  await click('.modal [title="Close"]')
  await command('model')
  await click('[title="Favorite model"]')
  await click('[title="Remove favorite"]')
  await click('.modal [title="Close"]')
  assert.equal(await run(el('.agentChoice') + ' != null'), false)
  await set('@')
  await wait(el('.palette [role=option]'))
  assert.doesNotMatch(await run(el('.palette') + '.innerText'), /\b(Pico|Atlas|Scout|Iris|Quill)\b/)
  await command('plan')
  await wait(has('Plan only'))
  await run(el(effort) + '.focus()')
  for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'End' })
  await wait(el(effort) + '.getAttribute("aria-valuetext")==="High"')
  await command('provider')
  await set('http://127.0.0.1:' + provider.address().port + '/v1', 'input[name=base]')
  await set('native-test', 'input[name=model]')
  await click('.modal .primary')
  await wait(el(effort + '[data-value^=provider-]'))
  if (!(await run('!!' + el('.modelPanel[data-open]')))) await click(effort)
  await wait('document.querySelectorAll(".modelPanel[data-open] .modelRow").length>=4')
  await wait(el(selected) + '?.innerText==="Native Test"')
  await click(effort)
  await wait('!' + el('.modelPanel[data-open]'))
  await command('generate')
  await wait(has('Model ID'))
  await set('media-fixture', '.modal input')
  await set('draw sample', '.modal textarea')
  await screenshot('generate')
  await click('.modal .footer .primary')
  await wait(el('img.generated') + '?.naturalWidth===1')
  await click('.modal [title="Close"]')
  await command('dictate')
  await wait(has('Record up to three minutes'))
  await click('.modal [title="Close"]')
  await wait(has('Plan only'))
  directStore.credentials.clear()
  simulateLock = true
  const readsBefore = silentReads
  const oldCount = (await studio('library')).chats.length
  await set('Verify the native integration')
  await click('[title="Send message"]')
  await wait(has('Unlock model'))
  await click('[title="Send message"]')
  await wait('!' + el('[title="Stop"]'))
  assert.equal(await run(el('textarea[aria-label=Message]') + '.value'), 'Verify the native integration')
  assert.equal((await studio('library')).chats.length, oldCount)
  assert.equal(silentReads, readsBefore + 1)
  assert.equal(unlocks, 0)
  assert.equal(requests, 0)
  await screenshot('locked')
  await run("[...document.querySelectorAll('button')].find(b=>b.innerText==='Unlock model').click()")
  await wait(has('Model unlocked.'))
  assert.equal(unlocks, 1)
  assert.equal(requests, 0)
  await click('[title="Send message"]')
  await wait(has('Hello from the local provider.'))
  assert.equal(silentReads, readsBefore + 1)
  console.log('Passed silent denial, draft retention, explicit unlock and credential reuse.')
  await wait('!' + el('[title="Stop"]'))
  assert.equal(requests, 1)
  await screenshot('chat')
  await command('jump')
  await set('local provider', '.modal .filter input')
  await click('.jumpList button')
  await command('fork')
  await wait(has('Fork · Check main.js'))
  assert.equal(await run('document.querySelector(".studioWordmark")?.innerText'), 'OpenKey')
  await wait(has('Hello from the local provider.'))
  await screenshot('fork')
  await command('back')
  await wait('!' + el('header b') + '.innerText.includes("Fork")')
  await command('forward')
  await wait(el('header b') + '.innerText.includes("Fork")')
  await command('close')
  await command('closed')
  await wait(el('.modal .entry'))
  await click('.modal .entry')
  await wait(el('header b') + '.innerText.includes("Fork")')
  await command('build')
  await command('shell')
  await set('printf studio-shell > snapshot.txt')
  await click('[title="Send message"]')
  await wait(has('Run this command'))
  await click('.approval .primary')
  await wait('!' + el('[title="Stop"]'))
  await wait(el('.commandActivity:not(.running)'))
  assert.equal(await run("document.querySelector('.commandActivity').open"), false)
  await click('.commandActivity summary')
  await wait(el('.commandActivity[open] pre') + '?.innerText.includes("Exit 0")')
  assert.equal(requests, 1)
  const snap = path.join(root, 'snapshot.txt')
  assert.equal(fs.readFileSync(snap, 'utf8'), 'studio-shell')
  await command('undo')
  for (let i = 0; i < 80 && fs.existsSync(snap); i++) await delay(50)
  assert.equal(fs.existsSync(snap), false)
  await command('redo')
  for (let i = 0; i < 80 && !fs.existsSync(snap); i++) await delay(50)
  assert.equal(fs.readFileSync(snap, 'utf8'), 'studio-shell')
  const chat = (await studio('library')).chats.find((c) => c.title.startsWith('Fork'))
  const beforeMove = await studio('history', chat.id)
  const alternate = path.join(dir, 'alternate')
  git('worktree', 'add', '--detach', alternate, 'HEAD')
  await command('move')
  await wait(has(alternate))
  await screenshot('move')
  await click('.modal [title="Move with history"]')
  await wait('!' + el('.modal'))
  const moved = await studio('library')
  assert.equal(
    moved.chats.find((c) => c.id === chat.id).project,
    moved.projects.find((p) => p.root === alternate).id
  )
  await command('move')
  await wait(has(root))
  await click('.modal [title="Move with history"]')
  await wait('!' + el('.modal'))
  assert.equal((await studio('library')).chats.find((c) => c.id === chat.id).project, currentProject)
  assert.deepEqual(await studio('history', chat.id), beforeMove)
  await command('delete')
  const transcript = path.join(dir, 'sessions', chat.id + '.json')
  for (let i = 0; i < 80 && fs.existsSync(transcript); i++) await delay(50)
  if (fs.existsSync(transcript))
    throw Error(
      'Transcript still present. ' +
        (await run('document.body.innerText')) +
        ' ' +
        JSON.stringify(await studio('logs'))
    )

  console.log('Passed preferences, diagnostics, preset, local link, usage, folder and chat history checks.')
  // The transcript is removed before the renderer switches to the new chat.
  await wait(el('.home textarea[aria-label=Message]'))
  await command('new-terminal')
  await wait(el('.xterm-rows'))
  await delay(350)
  await command('new-terminal')
  await wait('document.querySelectorAll(".xterm-rows").length===2')
  await screenshot('tabs')
  assert.ok(!(await run(has('Process exited'))))
  // Verify both choices of the quit dialog with two live PTYs.
  let prompted = false
  dialog.showMessageBoxSync = () => {
    prompted = true
    return 0
  }
  win.close()
  assert.ok(prompted && !win.isDestroyed())
  dialog.showMessageBoxSync = () => 1
  assert.deepEqual(errors, [])
  console.log(
    'Passed plain chat, planning, provider streaming, effort, chat tabs, shell commands, fork and two PTYs.'
  )
}
const timeout = setTimeout(() => {
  console.error('Timed out')
  app.exit(1)
}, 180000)
provider.listen(0, '127.0.0.1', () => {
  require(path.join(source, 'main/index.cjs'))
  test()
    .then(
      () => 0,
      (e) => {
        console.error(e, errors)
        return 1
      }
    )
    .then((code) => {
      provider.close()
      if (code) app.exit(code)
      else app.quit()
    })
})
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
