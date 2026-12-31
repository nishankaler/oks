// Run with Electron, using only a temporary Studio profile and loopback fixtures.
const { app, BrowserWindow, dialog } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const http = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { Browsers } = require(path.join(source, 'main/control.cjs'))
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
const { providers, Connections } = require(path.join(source, 'main/connections.cjs'))
const { publicTools } = require(path.join(source, 'main/shared/apps.cjs'))
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
// Let the fixture delete its temporary profile without racing Chromium's shader cache.
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-desktop-'))
process.env.STUDIO_DATA_DIR = data
fs.writeFileSync(
  path.join(data, 'studio-connections.json'),
  JSON.stringify([{ id: 'studio-team', name: 'Team', url: providers.Slack, tools: [] }])
)
const project = path.join(data, 'fixture')
fs.mkdirSync(project)
process.argv.push('--project=' + project)
const fakeModel = { id: 'key-test', model: 'gpt-6.3-astra', label: 'Fixture' }
const modelIds = ['claude-sonnet-4', 'google/gemini-2.5-pro', 'deepseek-r1', 'ollama/llama3.2', 'custom']
Vault.prototype.list = () => [
  fakeModel,
  ...modelIds.map((model, i) => ({ id: 'model-' + i, model, label: 'Fixture' })),
]
Vault.prototype.read = () => ({ model: fakeModel.model, key: 'ok_live_p1.' + 'z'.repeat(80) })
Vault.prototype.verify = async function () {
  return this.read()
}
require(path.join(source, 'main/library.cjs')).gh = async () => 'fixture'
const answers = [{ studio: 'computer', action: 'apps' }]
require(path.join(source, 'main/engine/runtime.cjs'))
global.fetch = async (url, options) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  assert.equal(JSON.parse(options.body).model, fakeModel.model)
  return Response.json({
    choices: [{ message: require('./chat-fixture.cjs').messageFor(answers.shift()) }],
  })
}
const errors = []
let main
const ready = Promise.withResolvers()
app.on('browser-window-created', (_event, win) => {
  win.show = win.showInactive = () => {}
  if (main) return
  main = win
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.once('did-finish-load', ready.resolve)
})
const timeout = setTimeout(() => {
  console.error('Desktop check timed out')
  app.exit(1)
}, 50000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 })
})
const browsers = new Browsers()
let hits = 0
const other = http.createServer((_req, res) => {
  hits++
  res.end('cross-origin')
})
const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<title>Preview test</title><meta name="viewport" content="width=device-width,initial-scale=1">
   <input id="field" onkeydown="document.querySelector('p').innerText=event.key"><input type="password" id="secret"><button id="submit" onclick="document.querySelector('p').innerText=document.querySelector('#field').value">Update</button><p>Ready</p>
   <script>console.log("fixture",typeof window.studio,typeof require)</script>
   <img src="http://127.0.0.1:${other.address().port}/blocked">`)
})
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
async function test() {
  await ready.promise
  main.webContents.setBackgroundThrottling(false)
  const evaluate = (code) => main.webContents.executeJavaScript(code)
  const wait = async (code) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate(code)) return
      await delay(50)
    }
    throw Error(
      'Timed out on ' + code + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n')
    )
  }
  const click = async (selector) => {
    const el = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await wait(el + ' && !' + el + '.disabled')
    await evaluate(el + '.click()')
  }
  const has = (label) => 'document.body.innerText.includes(' + JSON.stringify(label) + ')'
  await wait(has('GPT 6.3 Astra'))
  assert.equal(await evaluate('document.querySelector(".modelName").textContent'), 'GPT 6.3 Astra')
  // One menu holds the effort slider and the model list.
  const effort = 'document.querySelector(\'input[aria-label="Effort"]\')'
  const key = (keyCode) => {
    for (const type of ['keyDown', 'keyUp']) main.webContents.sendInputEvent({ type, keyCode })
  }
  const control = 'document.querySelector(".modelControl")'
  const rows = 'Array.from(document.querySelectorAll(".modelRow[data-model]"))'
  const openModels = async () => {
    await main.webContents.executeJavaScript(control + '.click()', true)
    await wait('document.activeElement === ' + effort)
  }
  assert.equal(await evaluate('document.querySelector(".agentsToggle")?.getAttribute("aria-expanded")'), 'false')
  assert.ok(await evaluate('!!document.querySelector(".agentSection + .sideTitle .grow")'))
  assert.equal(await evaluate('!!document.querySelector(".agentList, .openBotWorkspace")'), false)
  await openModels()
  await wait(rows + '.every(row => !row.querySelector("img") || row.querySelector("img").naturalWidth)')
  const signIn = 'document.querySelector(".modelRow[data-action=add]")'
  assert.equal(await evaluate(signIn + '.textContent.trim()'), 'Sign in with OpenKey…')
  assert.match(
    await evaluate('getComputedStyle(' + signIn + '.querySelector(".openKeyMark")).maskImage'),
    /data:image\/svg/
  )
  assert.ok(
    !(await evaluate(
      '!!document.querySelector(".modelRow[data-action=connections],.modelRow[data-action=chatgpt]")'
    ))
  )
  const modelLogos = await evaluate(rows + '.flatMap(row => row.querySelector("img")?.src || [])')
  assert.equal(new Set(modelLogos).size, 5)
  assert.ok(modelLogos.every((src) => src.startsWith('data:image/svg+xml')))
  assert.match(
    await evaluate(rows + '[0].textContent'),
    /GPT 6.3 Astra.*Fixture.*1.05M context · 128K output/
  )
  assert.match(await evaluate(rows + '[5].textContent'), /Custom.*Specs unavailable/)
  const level = 'document.querySelector(".effortName").textContent'
  key('Right')
  await wait(level + ' === "Low"')
  key('End')
  await wait(level + ' === "High"')
  key('Home')
  await wait(level + ' === "Default"')
  for (const index of [1, 0]) {
    if (!(await evaluate('!!document.querySelector(".modelPanel:popover-open")'))) await openModels()
    await evaluate(rows + '[' + index + '].click()')
    await wait(control + '.dataset.value === "' + ['key-test', 'model-0'][index] + '"')
    assert.equal(await evaluate(control + '.querySelector("img").src'), modelLogos[index])
  }
  await wait('!document.querySelector(".modelPanel:popover-open")')
  console.log('Passed the model menu, logos, fallback label and effort slider.')
  assert.equal(await evaluate('!!document.querySelector(".composer .pluginButton, .controlStrip")'), false)
  assert.ok(await evaluate(control + '.previousElementSibling.matches("select[data-permissions]")'))
  assert.equal(await evaluate('document.querySelectorAll("[data-permissions] > button svg").length'), 1)
  await wait('document.querySelector(".side .sidebarBrand .studioWordmark")?.innerText === "OpenKey"')
  assert.equal(await evaluate('document.querySelectorAll(".studioWordmark").length'), 1)
  assert.equal(await evaluate('document.querySelector(".studioWordmark").childElementCount'), 0)
  assert.ok(
    await evaluate(`(() => {
    const word = document.querySelector('.studioWordmark')
    const style = getComputedStyle(word)
    const rect = word.getBoundingClientRect()
    return style.fontWeight === '700' && style.fontSize === '24px' &&
      Math.abs(parseFloat(style.letterSpacing) + 1.8) < 0.01 &&
      rect.top >= document.querySelector('.traffic').getBoundingClientRect().bottom &&
      rect.bottom < document.querySelector('.side nav').getBoundingClientRect().top &&
      rect.left < 20
  })()`)
  )
  await click('.sidebarBrand [title^="Search chats"]')
  await wait('!!document.querySelector(\'.modal[aria-label="Search chats"]\')')
  await click('.modal [title="Close"]')
  assert.equal(
    await evaluate('document.querySelector("header").innerText.includes("OpenKey Studio")'),
    false
  )
  await click('.traffic .icon')
  await wait('document.querySelector("header.noSide .studioWordmark")?.innerText === "OpenKey"')
  await click('header.noSide .icon')
  await wait(
    'document.querySelector(".side .studioWordmark")?.getBoundingClientRect().bottom < document.querySelector(".side nav").getBoundingClientRect().top'
  )
  const heading = 'document.querySelector(".welcome h1").innerText'
  const initial = await evaluate(heading)
  assert.match(initial, /\?$/)
  await click('aside nav button:first-child')
  await wait(heading + ' !== ' + JSON.stringify(initial))
  const next = await evaluate(heading)
  assert.match(next, /\?$/)
  const mark = 'document.querySelector(".welcome .brandMark")'
  assert.equal(await evaluate(mark + '.children.length'), 72)
  assert.ok(await evaluate(mark + '.getBoundingClientRect().width >= 140'))
  const moving = 'document.querySelector(".brandMark circle").r.baseVal.value'
  const reduced = await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches')
  if (!reduced) await wait(moving + ' > 0 && ' + moving + ' !== 24')
  const draft = (text) =>
    evaluate(`{
      const el = document.querySelector('textarea[aria-label="Message"]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)})
      el.dispatchEvent(new Event('input', {bubbles: true}))
    }`)
  await draft('Review this @review')
  const plugin = `Array.from(document.querySelectorAll('.paletteRows button'))
    .find(row => row.querySelector('strong').textContent === 'Code review')`
  await wait(plugin + '?.querySelector("img")?.naturalWidth')
  await evaluate(plugin + '.click()')
  await wait('document.querySelector(".chips")?.innerText.includes("Code review")')
  assert.equal(await evaluate('document.querySelector("textarea[aria-label=Message]").value'), 'Review this ')
  await click('.chips button')
  await wait('!document.querySelector(".chips")')
  console.log('Passed attaching and removing a plugin using @ without losing the draft.')
  await draft('x')
  assert.equal(await evaluate(heading), next)
  await wait(`Array.from(${mark}.children).every((d,i) =>
    d.r.baseVal.value === (i < 16 ? 24 : i < 40 ? 13 : 8) && d.style.opacity === '1')`)
  const still = await evaluate(mark + '.innerHTML')
  await delay(300)
  assert.equal(await evaluate(mark + '.innerHTML'), still)
  await draft('')
  if (!reduced) await wait(moving + ' !== 24')
  const originalLink = Connections.prototype.link
  const authorization = Promise.withResolvers()
  let attempts = 0
  Connections.prototype.link = async (name) => {
    assert.equal(name, 'Vercel')
    attempts++
    await authorization.promise
    return { id: 'fixture-vercel', name, provider: name, account: 'studio-test', connected: true }
  }
  await draft('Connect Vercel')
  await click('button[title="Send message"]')
  await wait('!!document.querySelector(".appLink .primary")')
  assert.ok(
    await evaluate(
      'document.querySelector(".appLink small").scrollWidth <= document.querySelector(".appLink small").clientWidth'
    )
  )
  assert.equal(attempts, 0)
  await click('.appLink button:not(.primary)')
  await wait('!document.querySelector(".appLink")')
  assert.equal(
    await evaluate('document.querySelector("textarea[aria-label=Message]").value'),
    'Connect Vercel'
  )
  await draft('List deployments @Vercel')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.textContent === "Vercel"')
  await click('.palette [aria-selected=true]')
  await click('.appLink .primary')
  await wait(has('Finish signing in through Safari'))
  await draft('List the newest deployment')
  authorization.resolve()
  await wait('!!document.querySelector(".chips .appIcon img")')
  assert.equal(attempts, 1)
  assert.equal(
    await evaluate('document.querySelector("textarea[aria-label=Message]").value'),
    'List the newest deployment'
  )
  await click('.chips .appIcon')
  await draft('')
  Connections.prototype.link = originalLink
  console.log('Passed direct app request, cancel, @ sign-in, draft preservation and chat attachment.')
  await click('header [aria-label="Dark"]')
  await wait('document.documentElement.dataset.theme==="dark"')
  await click('header [aria-label="Light"]')
  await wait('document.documentElement.dataset.theme==="light"')
  await click('header [aria-label="System"]')
  await wait('document.documentElement.dataset.theme==="system"')
  const permissions = 'document.querySelector(\'select[aria-label="File permissions"]\')'
  const mode = permissions + '.value'
  const openPermissions = async (move) => {
    await wait('!' + permissions + '.disabled')
    await main.webContents.executeJavaScript(permissions + '.showPicker()', true)
    await wait(
      permissions + '.matches(":open") && ' + permissions + '.options[0].getBoundingClientRect().height > 0'
    )
    key(move)
  }
  const option = permissions + '.options[2]'
  const holding = option + '.hasAttribute("data-holding")'
  const holdKey = (type) => main.webContents.sendInputEvent({ type, keyCode: 'Enter' })
  assert.deepEqual(
    await evaluate(
      'Array.from(' + permissions + '.options, o => o.querySelector("span").firstChild.textContent)'
    ),
    ['Read Only', 'Default Permissions', 'Full Access']
  )
  assert.equal(await evaluate(option + '.querySelector(".accessHint").textContent'), 'Hold')
  const warnings = []
  dialog.showMessageBox = async (_window, options) => {
    warnings.push(options)
    return { response: 0 }
  }
  assert.equal(await evaluate(mode), 'edit')
  await openPermissions('End')
  await wait('document.activeElement === ' + option)
  holdKey('keyDown')
  await wait(holding)
  assert.equal(await evaluate('getComputedStyle(' + option + ', "::after").animationDuration'), '0.75s')
  await delay(250)
  holdKey('keyUp')
  await wait('!' + holding)
  holdKey('keyDown')
  await wait(holding)
  await evaluate('window.dispatchEvent(new Event("blur"))')
  await wait('!' + holding)
  holdKey('keyUp')
  const pos = await evaluate(`(() => {
    const b = ${option}.getBoundingClientRect()
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  })()`)
  const mouse = (type, point = pos) =>
    main.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...point })
  mouse('mouseMove')
  mouse('mouseDown')
  await wait(holding)
  mouse('mouseUp')
  await wait('!' + holding)
  mouse('mouseDown')
  await wait(holding)
  mouse('mouseMove', { x: 10, y: 10 })
  await wait('!' + holding)
  mouse('mouseUp', { x: 10, y: 10 })
  assert.equal(warnings.length, 0)
  assert.equal(await evaluate(mode), 'edit')
  if (!(await evaluate(permissions + '.matches(":open")'))) await openPermissions('End')
  await evaluate(option + '.focus()')
  const start = Date.now()
  holdKey('keyDown')
  await wait(holding)
  await delay(350)
  assert.equal(warnings.length, 0)
  if (process.env.STUDIO_TEST_PREVIEWS) {
    const shot = await main.webContents.capturePage()
    fs.writeFileSync(
      path.join(process.env.STUDIO_TEST_PREVIEWS, 'Hold.png'),
      shot.resize({ width: 1100 }).toPNG()
    )
  }
  await wait(mode + ' === "full"')
  holdKey('keyUp')
  assert.ok(Date.now() - start >= 750)
  assert.equal(await evaluate('window.studio.call("enableFullAccess", {})'), false)
  await openPermissions('Up')
  key('Enter')
  await wait(mode + ' === "edit"')
  await openPermissions('End')
  mouse('mouseMove')
  const mouseStart = Date.now()
  mouse('mouseDown')
  await wait(holding)
  await wait(mode + ' === "full"')
  mouse('mouseUp')
  assert.ok(Date.now() - mouseStart >= 750)
  assert.equal(warnings.length, 0)
  assert.match(await evaluate(permissions + '.title'), /Full Access/)
  if (!reduced) {
    const red =
      'Array.from(' + mark + '.children).filter(d => d.style.fill === "var(--warning-red)").length'
    await wait(red + ' > 0 && ' + red + ' < 72')
    await wait(red + ' === 72')
    await wait(
      'Array.from(' + mark + '.children).filter(d => Math.abs(d.cx.baseVal.value) < 0.35).length >= 8'
    )
    await wait('Array.from(' + mark + '.children).every(d => !d.style.fill)')
    await wait(moving + ' !== 24')
  }
  await listen(other)
  await listen(site)
  const url = 'http://127.0.0.1:' + site.address().port
  answers.unshift(
    { studio: 'browser', action: 'open', url, device: 'tablet' },
    { studio: 'run', argv: ['/usr/bin/touch', path.join(data, 'outside-project')] },
    'Full access test complete.'
  )
  await draft('Test the isolated page and create a temporary file.')
  // The first reply starts the coding engine, loads a browser and runs a command.
  const completion = await evaluate(`new Promise(resolve => {
    const stop = window.studio.listen(event => {
      if (event.method !== 'turn/completed') return
      stop()
      resolve(event.params.turn.status)
    })
    document.querySelector('button[title="Send message"]').click()
  })`)
  assert.equal(completion, 'completed')
  await wait(
    '!!document.querySelector(\'.conversation button[title="Send message"]\') && !!document.querySelector(".agentMsg")'
  )
  assert.ok(fs.existsSync(path.join(data, 'outside-project')))
  assert.ok(hits > 0, 'The browser should be able to contact the second origin.')
  await wait('document.querySelector(".liveState")?.textContent === "Live"')
  const local = main.contentView.children.find((v) => v.webContents?.getURL() === url + '/')
  assert.ok(local?.getVisible(), 'A local preview should remain beside the completed answer')
  assert.deepEqual(await local.webContents.executeJavaScript('[innerWidth, innerHeight]'), [768, 1024])
  hits = 0
  await local.webContents.executeJavaScript(
    `fetch("http://127.0.0.1:${other.address().port}/after").catch(() => {})`
  )
  assert.equal(hits, 0, 'Completion must discard Full Access browser permissions')
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  await click('[title="Close website preview"]')
  assert.equal(await evaluate(mode), 'full')
  await wait('!!document.querySelector(".chatRow .accessMark")')
  // A new chat keeps the saved choice.
  await click('button[title="New chat in fixture"]')
  await wait(mode + ' === "full"')
  await click('.chatRow button.grow')
  await wait(mode + ' === "full"')
  await openPermissions('Up')
  key('Enter')
  await wait(mode + ' === "edit"')
  assert.equal(warnings.length, 0)
  assert.match(await evaluate(permissions + '.title'), /Default Permissions/)
  const command = async (name) => {
    await draft('/' + name)
    await wait(
      'document.querySelector(\'.palette [aria-selected="true"] strong\')?.innerText === "/' + name + '"'
    )
    await click('.palette [aria-selected="true"]')
  }
  await command('effort')
  await wait(has('Reasoning Effort'))
  assert.deepEqual(
    await evaluate(
      'Array.from(document.querySelectorAll(".modal button.entry"), b => b.textContent.trim())'
    ),
    ['Default', 'Low', 'Medium', 'High']
  )
  await click('.modal button.entry')
  await wait('!document.querySelector(".modal")')
  await command('auto-accept')
  await wait(permissions + '.matches(":open") && document.activeElement === ' + option)
  assert.equal(await evaluate(mode), 'edit')
  key('Enter')
  await delay(150)
  assert.equal(await evaluate(mode), 'edit')
  holdKey('keyDown')
  await wait(holding)
  await wait(mode + ' === "full"')
  assert.equal(
    await evaluate(
      'document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, cancelable: true, bubbles: true }))'
    ),
    false
  )
  holdKey('keyUp')
  if (!reduced) await wait('!!document.querySelector(".accessAnimation")')
  await command('plan')
  await wait(permissions + '.disabled && !document.querySelector(".accessMark")')
  await command('build')
  await wait(mode + ' === "full"')
  await command('permissions')
  await wait(mode + ' === "edit"')
  assert.ok(!fs.existsSync(path.join(data, 'full-access-saved')))
  assert.equal(warnings.length, 0)
  console.log(
    'Passed Full Access holds, cancellation, no second prompt, browser isolation, command and revocation.'
  )
  await click('button[title="Add context"]')
  await wait(has('Computer use'))
  await evaluate(
    "[...document.querySelectorAll('.menu button')].find(b=>b.innerText.includes('Computer use')).click()"
  )
  await wait(has('Computer use'))
  await draft('Test the approval flow')
  await click('button[title="Send message"]')
  await wait(has('Allow once'))
  await click('.approval .button')
  await wait(has('Action declined'))
  await draft('@Team')
  await wait('!!document.querySelector(".paletteRows .appIcon img")?.naturalWidth')
  const teamLogo = await evaluate('document.querySelector(".paletteRows .appIcon img").src')
  await click('.paletteRows .appIcon')
  await wait('!!document.querySelector(".chips .appIcon img")')
  assert.equal(await evaluate('document.querySelector(".chips .appIcon img").src'), teamLogo)
  await click('.chips .appIcon')
  await evaluate(
    '[...document.querySelectorAll(".side nav button")].find(b => b.innerText.trim() === "Plugins").click()'
  )
  await wait(has('Web browser'))
  await wait('!!document.querySelector(".pluginControls .filter input")')
  assert.equal(
    await evaluate('document.querySelectorAll(".pluginMarkets .tabs:not(.pluginViews)").length'),
    0
  )
  const searchPlugins = async (text) => {
    await evaluate(`{
      const input = document.querySelector('.pluginControls .filter input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
  }
  // Renamed manual servers and Studio app sign-in remain separate choices.
  const teamIcon = 'document.querySelector(\'.marketRow[data-connection="studio-team"] .appIcon img\')'
  await wait(teamIcon + '?.naturalWidth > 0')
  assert.equal(await evaluate(teamIcon + '.src'), teamLogo)
  const sources = [teamLogo]
  for (const name of Object.keys(providers)) {
    await searchPlugins(name)
    const card =
      'document.querySelector(' + JSON.stringify('.marketRow[data-provider="' + name + '"]') + ')'
    await wait(card + '?.querySelector(".appIcon img")?.naturalWidth > 0')
    sources.push(await evaluate(card + '.querySelector(".appIcon img").src'))
    if (Object.hasOwn(publicTools, name)) {
      assert.equal(await evaluate(card + '.querySelector(".quickAction").innerText'), 'Use in chat')
      assert.equal(
        await evaluate(card + '.querySelector(".connectorMeta").innerText'),
        'Installed · ' + publicTools[name].length + ' tools'
      )
      assert.ok(await evaluate('!' + card + '.querySelector(".appConnect")'))
      continue
    }
    const button = card + '.querySelector(".appConnect")'
    assert.ok(await evaluate(button + '.getClientRects().length'))
    await evaluate(card + '.querySelector(".pluginIdentity").click()')
    await wait(card + '.classList.contains("isOpen")')
    assert.ok(
      await evaluate(
        button +
          '.innerText==="Connect" && ' +
          button +
          '.previousElementSibling.innerText==="MCP" && getComputedStyle(' +
          button +
          ').backgroundColor==="rgb(255, 255, 255)"'
      )
    )
  }
  assert.equal(sources.length, Object.keys(providers).length + 1)
  assert.equal(new Set(sources).size, Object.keys(providers).length)
  await searchPlugins('Airtable')
  await wait('!!document.querySelector(\'.marketRow[data-provider="Airtable"] .appConnect\')')
  await evaluate(
    `document.querySelector('.marketRow[data-provider="Airtable"] .pluginIdentity[aria-expanded="false"]')?.click()`
  )
  await wait(
    `document.querySelector('.marketRow[data-provider="Airtable"].isOpen .appConnect')?.previousElementSibling.getClientRects().length`
  )
  await evaluate(
    'document.querySelector(\'.marketRow[data-provider="Airtable"] .appConnect\').previousElementSibling.click()'
  )
  await wait(has('Provider MCP URL'))
  await click('button[title="Close"]')
  const clicked = []
  Connections.prototype.link = async function (name, signal) {
    clicked.push(name)
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    throw Error('Cancelled')
  }
  await click('.marketRow[data-provider="Airtable"] .appConnect')
  await wait(has('Finish signing in through Safari'))
  await delay(100)
  assert.deepEqual(clicked, ['Airtable'])
  await click('.appLink button:not(.primary)')
  await wait('!document.querySelector(".appLink")')
  Connections.prototype.link = originalLink
  assert.ok(sources.every((src) => src.startsWith('data:image/svg+xml')))
  console.log('Passed offline logos for the app catalog, renamed connection, picker and chat chip.')
  await searchPlugins('Code review')
  await wait(has('Code review'))
  await click('.marketRow[data-instruction="review"] .instructionDetail')
  await wait(has('Review the changed code'))
  await wait(has('Uninstall'))
  await click('button[title="Close"]')
  await searchPlugins('')
  await click('.pluginViews button:last-child')
  const pluginImages = 'Array.from(document.querySelectorAll(".marketRow .pluginLogo img"))'
  await wait(pluginImages + '.length > 0 && ' + pluginImages + '.every(i => i.naturalWidth > 0)')
  await click('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')
  await wait(has('dependency-report'))
  const shell = require('electron').shell
  const originalExternal = shell.openExternal
  const opened = []
  shell.openExternal = async (url) => {
    opened.push(url)
  }
  try {
    await click('.pluginSite')
    await delay(100)
    assert.deepEqual(opened, ['https://t3.codes/'])
  } finally {
    shell.openExternal = originalExternal
  }
  await wait(has('Uninstall'))
  dialog.showMessageBox = async (_window, options) => {
    assert.match(options.message, /^(Uninstall|Install) T3 workflows\?$/)
    return { response: 1 }
  }
  await click('.modal .footer .danger')
  await wait('!document.querySelector(".modal")')
  // Uninstalled guides sort behind installed ones and can move off the first page.
  await searchPlugins('T3 workflows')
  await wait(
    `document.querySelector('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')?.innerText === 'View'`
  )
  await click('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')
  await click('.modal .footer .primary')
  await wait('!document.querySelector(".modal")')
  await wait(
    `document.querySelector('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')?.innerText === 'Manage'`
  )
  console.log('Passed preinstalled apps and guides, source filter, publisher link and reinstallation.')
  await click('.bottomnav button')
  await wait(has('Computer use'))
  await wait(has('Personalization'))
  const settingsLogos = 'document.querySelectorAll(".accountModels .appIcon img")'
  await wait(settingsLogos + '.length === ' + modelLogos.length)
  assert.deepEqual(await evaluate('Array.from(' + settingsLogos + ', img => img.src)'), modelLogos)
  await click('[data-section="computer"]')
  await wait(has('Screen Recording'))
  await wait(has('Accessibility'))
  await click('[data-section="appearance"]')
  await click('.swatches button[title=Sky]')
  await wait('document.documentElement.dataset.custom==="true"')
  await click('button[title="Reset background"]')
  await wait('!document.documentElement.dataset.custom')
  await click('[data-section="connections"]')
  await wait(has('MCP servers'))
  await evaluate(
    "[...document.querySelectorAll('button')].find(b=>b.innerText.includes('MCP servers')).click()"
  )
  await wait(has('Add server'))
  await click('.pageHead .primary')
  await wait(has('Provider MCP URL'))
  await click('.modal input[type=checkbox]')
  await wait(has('1Password Field'))
  await wait(
    'document.querySelector("input[name=opRef]").required && !document.querySelector("input[name=token]")'
  )
  await click('.modal input[type=checkbox]')
  await wait('!!document.querySelector("input[name=token]")')
  assert.deepEqual(errors, [])
  console.log('Passed Studio startup, composer, decline, plugins, settings and MCP form.')
  const signal = new AbortController().signal
  const run = (action, op = {}) => browsers.run('test', { action, ...op }, signal).then(JSON.parse)
  const page = await run('open', { url, device: 'phone' })
  assert.equal(page.viewport[0], 390)
  assert.ok(page.console.includes('fixture undefined undefined'))
  assert.equal(page.controls.length, 2)
  await assert.rejects(run('fill', { selector: '#secret', text: 'blocked' }))
  await assert.rejects(run('key', { selector: '#secret', key: 'Enter' }))
  await run('fill', { selector: '#field', text: 'Edited' })
  assert.match((await run('key', { selector: '#field', key: 'Enter' })).text, /Enter/)
  assert.match((await run('click', { selector: '#submit' })).text, /Edited/)
  assert.equal((await run('resize', { device: 'desktop' })).viewport[0], 1280)
  await assert.rejects(browsers.run('other', { action: 'inspect' }, signal), /Open a local/)
  await browsers.run('test', { action: 'close' }, signal)
  assert.equal(hits, 0)
  assert.equal(browsers.windows.size, 0)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  console.log('Passed local browser isolation, phone and desktop sizes, fill, click and close.')
}
require(path.join(source, 'main/index.cjs'))
test()
  .then(
    () => 0,
    (e) => {
      console.error(e)
      return 1
    }
  )
  .then((code) => {
    browsers.closeAll()
    site.close()
    other.close()
    app.exit(code)
  })
