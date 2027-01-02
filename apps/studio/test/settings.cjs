// Exercise real renderer navigation without accessing personal accounts or macOS permissions.
const { app, dialog, nativeTheme, shell } = require('./fixtures/electron.cjs')
const powerSaveBlocker = require('electron').powerSaveBlocker
const nativeStartBlocker = powerSaveBlocker.start.bind(powerSaveBlocker)
const nativeStopBlocker = powerSaveBlocker.stop.bind(powerSaveBlocker)
const activeBlockers = new Set()
const blockerModes = []
powerSaveBlocker.start = (mode) => {
  const id = nativeStartBlocker(mode)
  blockerModes.push(mode)
  activeBlockers.add(id)
  return id
}
powerSaveBlocker.stop = (id) => {
  activeBlockers.delete(id)
  return nativeStopBlocker(id)
}
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const root = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-settings-'))
process.env.STUDIO_DATA_DIR = data
process.env.STUDIO_TEST_SETUP = 'fixture-install'
process.env.HOME = data
fs.writeFileSync(
  path.join(data, 'computer-apps.json'),
  JSON.stringify([{ app: 'com.example.FixtureNotes', name: 'Fixture Notes' }])
)
fs.writeFileSync(path.join(data, 'web-sites.json'), JSON.stringify(['example.test']))
const migrationHome = path.join(data, 'transfer-home')
const migrationSupport = path.join(data, 'transfer-support')
process.env.STUDIO_TEST_MIGRATE_HOME = migrationHome
process.env.STUDIO_TEST_MIGRATE_SUPPORT = migrationSupport
fs.mkdirSync(path.join(migrationSupport, 'Code/User'), { recursive: true })
fs.mkdirSync(path.join(migrationHome, '.claude'), { recursive: true })
fs.writeFileSync(
  path.join(migrationHome, '.claude/settings.json'),
  JSON.stringify({ permissions: { allow: ['Bash(echo:*)'] } })
)
fs.writeFileSync(
  path.join(migrationSupport, 'Code/User/mcp.json'),
  JSON.stringify({ mcpServers: { fixture: { command: 'node', args: ['fixture-mcp'] } } })
)
const project = path.join(data, 'Design')
fs.mkdirSync(project)
process.argv.push('--project=' + project)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.once('quit', () => fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 }))
const { SessionStore } = require(root + '/main/account-sync.cjs')
let signedIn = false
SessionStore.prototype.exists = () => signedIn
let blocked = false
let signIns = 0
SessionStore.prototype.read = () => {
  if (blocked) throw Error('Keychain item belongs to an older build')
  return 'oks1.' + 'x'.repeat(144)
}
SessionStore.prototype.save = (_token, replace) => {
  assert.equal(replace, true)
  signedIn = true
  blocked = false
}
const privacy = []
shell.openExternal = async (url) => {
  if (url.startsWith('x-apple.systempreferences:')) {
    privacy.push(url.split('?')[1])
    return
  }
  const link = new URL(url)
  assert.equal(link.origin + link.pathname, 'https://openkey.site/studio-login')
  const params = new URLSearchParams(link.hash.slice(1))
  assert.equal(params.get('switch'), signedIn ? '1' : null)
  assert.equal(params.has('wallet'), false)
  signIns++
  app.emit(
    'open-url',
    { preventDefault() {} },
    'openkey-studio://signin#state=' + params.get('state') + '&grant=' + 'g'.repeat(130)
  )
}
const { Vault } = require(root + '/main/openkey.cjs')
Vault.prototype.list = () => [
  ...['gpt-6.3-astra', 'claude-sonnet-4'].map((model, i) => ({ id: 'key-' + i, model, label: 'Prepaid' })),
  { id: 'provider-test', label: 'Local provider', model: 'example', base: 'http://localhost:8080/v1' },
]
global.fetch = async (url) => {
  assert.equal(url, 'https://openkey.site/api/openkey/studio/models')
  return Response.json({
    walletCents: 3425,
    autoReload: {
      activePlan: {
        id: 'lite',
        status: 'active',
        billingInterval: 'month',
        monthlyCreditCents: 1500,
        renewalAt: new Date(Date.now() + 86400000 * 30).toISOString(),
      },
    },
    payments: [],
    proxyKeys: [],
    hasMaxAccess: false,
  })
}
require(root + '/main/library.cjs').gh = async () => 'fixture'
require(root + '/main/control.cjs').computer = async ({ action }) => {
  assert.ok(['status', 'authorize', 'authorizeScreen'].includes(action))
  return { trusted: false, screen: false }
}
const errors = []
dialog.showErrorBox = (title, message) => {
  throw Error(title + ' ' + message)
}
const ready = Promise.withResolvers()
app.once('browser-window-created', (_e, win) => {
  win.show = win.showInactive = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.once('did-finish-load', () => ready.resolve(win))
})
async function run() {
  const win = await ready.promise
  const evaluate = (code) => win.webContents.executeJavaScript(code)
  const wait = async (code) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(code)) return
      await delay(50)
    }
    throw Error(code + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n'))
  }
  const find = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const click = async (selector) => {
    await wait(find(selector) + '?.getClientRects().length')
    await evaluate(find(selector) + '.click()')
  }
  const input = async (selector, value) => {
    await evaluate(`(() => {
      const element = ${find(selector)}
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)})
      element.dispatchEvent(new Event(element.matches('select')?'change':'input',{bubbles:true}))
    })()`)
  }
  const key = (key, metaKey = false, code = '') =>
    evaluate(
      'document.activeElement.dispatchEvent(new KeyboardEvent("keydown",' +
        JSON.stringify({ key, metaKey, code, bubbles: true, cancelable: true }) +
        '))'
    )
  const shot = async (name) => {
    if (!process.env.STUDIO_SHOTS) return
    await evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'
    )
    win.webContents.invalidate()
    await delay(250)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(
      path.join(process.env.STUDIO_SHOTS, name + '.png'),
      image.resize({ width: win.getSize()[0] }).toPNG()
    )
  }
  const section = async (id) => {
    await click('[data-section="' + id + '"]')
    await wait(find('[aria-current="page"]') + '.dataset.section===' + JSON.stringify(id))
  }
  const search = '[aria-label="Search settings"]'
  const draft = 'textarea[aria-label="Message"]'
  const drawer = '#settings-sidebar'
  const detail = find('.settingsDetail')
  const selected = () => evaluate(find('[aria-current="page"]') + '.dataset.section')
  const reload = async (setup = false) => {
    const ready = new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload()
    await ready
    await wait('!!' + find('.modelRow[data-action=add]'))
    if (setup) return wait('!!' + find('.studioSetup .transferSource'))
    assert.equal(await evaluate('!!' + find('.studioSetup')), false)
  }
  nativeTheme.themeSource = 'dark'
  win.setSize(1120, 850)
  await wait('!!' + find(draft))
  await wait('!!' + find('.studioSetup .transferSource'))
  assert.equal(await evaluate('!!' + find('.studioSetup .accountConnections')), false)
  await shot('OpenKey-setup')
  // Leaving the app mid-setup and replacing an older bundle must not prompt again.
  await reload()
  await evaluate('localStorage.setItem("studio.setup", "previous-install")')
  await reload()
  assert.equal(signIns, 0)
  await evaluate('localStorage.removeItem("studio.setup")')
  await reload(true)
  await click('.studioSetup .transferFooter .primary')
  await wait('document.querySelector(".studioSetup .transferSummary")?.innerText.includes("Moved")')
  const transferred = JSON.parse(fs.readFileSync(path.join(data, 'migrate-state.json'), 'utf8'))
  assert.deepEqual(transferred.permissions, [])
  assert.deepEqual(transferred.signIns, [])
  const definitions = JSON.parse(fs.readFileSync(path.join(data, 'studio-connections.json'), 'utf8'))
  assert.ok(definitions.some((row) => row.name === 'fixture' && row.disabled))
  await shot('s7-transfer')
  await click('.studioSetup .transferSummary .primary')
  await wait('!!' + find('.studioSetup .openKeySignIn'))
  await click('.studioSetup .openKeySignIn')
  await wait('!!' + find('.studioSetup .claudeConnect'))
  await wait('!!' + find('.studioSetup .gptSignIn'))
  assert.equal(signIns, 1)
  await shot('OpenKey-setup-connected')
  await click('.studioSetup footer .primary')
  await wait('!!' + find('.studioSetup [aria-label="Request Accessibility"]'))
  assert.deepEqual(privacy, [])
  await click('.studioSetup footer .primary')
  await wait('!' + find('.studioSetup'))
  const background = (selector) => 'getComputedStyle(' + find(selector) + ').backgroundColor'
  const black = '"rgb(0, 0, 0)"'
  const white = '"rgb(255, 255, 255)"'
  // A previous version saved the old default even after a reset. Simulate that
  // profile on disk, keeping the light-mode preset across the migration.
  await evaluate(
    'localStorage.removeItem("studio.blackDefault");localStorage.setItem("background-dark","#212121");localStorage.setItem("background-light","#edf5ff")'
  )
  // A returning account also skips setup if only its saved session remains.
  await evaluate('localStorage.removeItem("studio.setup")')
  await reload()
  await wait('!!' + find('.modelRow[data-action=add]'))
  assert.equal(await evaluate('!!' + find('.studioSetup')), false)
  assert.equal(signIns, 1)
  console.log('Passed one-time setup, update, saved session, optional permissions and reload.')
  await wait('!!' + find(draft))
  await wait(background('html') + '===' + black + ' && document.documentElement.dataset.theme==="system"')
  assert.equal(await evaluate(background('.side')), 'rgb(0, 0, 0)')
  assert.equal(await evaluate(background('.composer')), 'rgb(11, 11, 11)')
  assert.equal(await evaluate('localStorage.getItem("background-dark")'), null)
  nativeTheme.themeSource = 'light'
  await wait(background('html') + '==="rgb(237, 245, 255)"')
  nativeTheme.themeSource = 'dark'
  await wait(background('html') + '===' + black)
  await shot('Dark-chat')
  await input(draft, 'Keep this draft')
  await click('.brandButton')
  await wait('!!document.querySelector("#account-links:popover-open")')
  assert.ok(
    await evaluate(`(() => {
    const menu = document.querySelector('#account-links').getBoundingClientRect()
    const trigger = document.querySelector('.brandButton').getBoundingClientRect()
    return menu.top >= trigger.bottom && menu.left === trigger.left && menu.right <= innerWidth
  })()`)
  )
  await shot('OpenKey-menu')
  await click('#account-links button:first-child')
  await wait('!!document.querySelector(".settingsView")')
  assert.equal(await selected(), 'account')
  await click('.settingsBack')
  await wait(find(draft) + '?.value==="Keep this draft"')
  await click('.bottomnav button')
  await wait('document.body.innerText.includes("$34.25")')
  assert.equal(await selected(), 'account')
  await wait('!!' + find('.settingsDetail .gptSignIn'))
  await wait('!!' + find('.settingsDetail .claudeConnect'))
  assert.equal(await evaluate('document.querySelectorAll(".settingsDetail .accountProvider").length'), 5)
  assert.equal(await evaluate('!!document.querySelector(".settingsDetail .accountProviderDetails")'), false)
  assert.equal(signIns, 1)
  assert.equal(await evaluate('!!document.querySelector(".side")'), false)
  assert.equal(await evaluate(find(drawer) + '.getBoundingClientRect().left'), 0)
  assert.equal(
    await evaluate('document.querySelector("#settings-sidebar .studioWordmark")?.innerText'),
    'OpenKey'
  )
  assert.ok(
    await evaluate(`document.querySelector('#settings-sidebar .studioWordmark').getBoundingClientRect().top >=
    document.querySelector('#settings-sidebar .traffic').getBoundingClientRect().bottom`)
  )
  await shot('s4-account')
  await click('[aria-label="Expand ChatGPT details"]')
  await wait('!!' + find('.settingsDetail .accountProviderDetails .gptPanel'))
  const alignment = await evaluate(`(() => {
    const row = document.querySelector('.accountProvider[aria-label="ChatGPT account"] .accountProviderRow')
    const icon = row.querySelector('.appIcon, svg')
    const name = row.querySelector('.accountIdentity strong')
    const details = row.parentElement.querySelector('.accountProviderDetails')
    return {
      iconWidth: icon.getBoundingClientRect().width,
      nameGap: name.getBoundingClientRect().left - icon.getBoundingClientRect().right,
      detailsGap:
        details.getBoundingClientRect().left +
        parseFloat(getComputedStyle(details).paddingLeft) -
        name.getBoundingClientRect().left,
    }
  })()`)
  assert.equal(alignment.iconWidth, 24)
  assert.equal(Math.round(alignment.nameGap), 12)
  assert.equal(Math.round(alignment.detailsGap), 0)
  await shot('s4-account-open')
  await click('[aria-label="Collapse ChatGPT details"]')
  assert.equal(await evaluate('!!document.querySelector(".settingsDetail .accountProviderDetails")'), false)
  await click('[aria-label="Expand Gemini details"]')
  await wait('!!' + find('.settingsDetail .geminiKeyPanel'))
  assert.equal(
    await evaluate(
      'document.querySelector(".settingsDetail .accountProvider[aria-label=\\"Gemini account\\"] .accountProviderRow .button")?.textContent.trim()'
    ),
    'Sign in with Google'
  )
  assert.equal(
    await evaluate(
      'Array.from(document.querySelectorAll(".settingsDetail .accountProvider[aria-label=\\"Gemini account\\"] button")).filter((button) => button.textContent.trim() === "Sign in with Google").length'
    ),
    1
  )
  assert.equal(await evaluate('!!document.querySelector(".settingsDetail .geminiKeyPanel button")'), true)
  await shot('s6-gemini')
  await click('[aria-label="Collapse Gemini details"]')
  await section('connections')
  await wait('!!' + find('.settingsDetail .claudeConnect'))
  await wait('!!' + find('.settingsDetail .gptSignIn'))
  await shot('Connections')
  await section('account')
  assert.equal(signIns, 1)
  blocked = true
  await evaluate("window.studio.call('refreshAccount').catch(() => {})")
  await wait('document.querySelector(".syncRow button")?.innerText.includes("Reconnect OpenKey")')
  assert.equal(signIns, 1)
  assert.equal(await evaluate('!!' + find('.settingsDetail .accountConnections')), true)
  await click('.syncRow button')
  await wait('document.querySelector(".modal")?.innerText.includes("No available models")')
  assert.equal(signIns, 2)
  assert.equal(blocked, false)
  await click('.modal .footer button:last-child')
  await wait('document.querySelector(".syncRow button")?.innerText.includes("Sync models")')
  await wait('document.body.innerText.includes("$34.25")')
  await key('b', true, 'KeyB')
  await wait(find(drawer) + '.hidden')
  await wait('document.querySelector(".settingsBar .studioWordmark")?.innerText === "OpenKey"')
  await key('f', true, 'KeyF')
  await wait('document.activeElement===' + find(search))
  await input(search, 'screen recording')
  await wait('document.querySelectorAll("[data-section]").length===1')
  await wait('document.querySelector("[data-section] small")?.innerText==="Screen Recording"')
  await shot('Search')
  await key('Enter')
  await wait('document.body.innerText.includes("Accessibility")')
  assert.equal(await selected(), 'computer')
  await evaluate(
    '[...document.querySelectorAll(".settingsDetail button")].find(b=>b.innerText==="Run setup again").click()'
  )
  await click('.studioSetup .transferFooter button:first-child')
  await click('.studioSetup footer button:first-child')
  await wait('!' + find('.studioSetup'))
  const testBrowser =
    '[...document.querySelectorAll(".settingsDetail button")].find(b=>b.innerText==="Test browser")'
  await wait('!!' + testBrowser)
  await evaluate(testBrowser + '.click()')
  await wait('document.body.innerText.includes("Browser check passed")')
  assert.deepEqual(privacy, [])
  const ax = '[aria-label="Request Accessibility"]'
  const screen = '[aria-label="Request Screen Recording"]'
  await click(ax)
  await wait(find(ax) + '?.disabled === false')
  assert.deepEqual(privacy, ['Privacy_Accessibility'])
  if (await evaluate('!!' + find(screen))) {
    await click(screen)
    await wait(find(screen) + '?.disabled === false')
    assert.deepEqual(privacy, ['Privacy_Accessibility', 'Privacy_ScreenCapture'])
  }
  await shot('Computer')
  assert.equal(
    await evaluate(
      'document.body.innerText.includes("Full Access and Limitless need to be turned on by holding the ring once first.")'
    ),
    true
  )
  assert.equal(
    await evaluate(
      'Array.from(document.querySelector("[aria-label=\\"Default permission for new chats\\"]").options).some(option => option.value === "full")'
    ),
    true
  )
  await input('[aria-label="Default permission for new chats"]', 'full')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).permissions==="full"')
  await input('[aria-label="Default permission for new chats"]', 'read')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).permissions==="read"')
  await input('[aria-label="Default permission for new chats"]', 'edit')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).permissions==="edit"')
  await reload()
  await click('.bottomnav button')
  await wait('!!document.querySelector(".settingsView")')
  await section('computer')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).permissions==="edit"')
  await click('.settingsBack')
  await wait('!!' + find(draft))
  await input(draft, 'Keep this draft')
  await click('.bottomnav button')
  await wait('!!document.querySelector(".settingsView")')
  await section('computer')
  await key('f', true, 'KeyF')
  await wait('document.activeElement===' + find(search))
  await input(search, 'unknownsetting')
  await wait('document.body.innerText.includes("No matching settings")')
  await key('Escape')
  await wait(find(search) + '.value===""')
  await input(search, 'notifications')
  await key('ArrowDown')
  assert.equal(await evaluate('document.activeElement.dataset.section'), 'notifications')
  await section('notifications')
  assert.ok(await evaluate(find('[aria-label="Replies"]') + '.disabled'))
  await click('[aria-label="Mac notifications"]')
  await click('[aria-label="Replies"]')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).alerts.replies === false')
  await click('[aria-label="Mac notifications"]')
  await section('chat')
  await input('[aria-label="Reasoning summary"]', 'detailed')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).reasoningSummary==="detailed"')
  await input('.dictationModel', 'local-transcription')
  await wait(
    'JSON.parse(localStorage["studio.mediaModels"])["provider-testdictation"]==="local-transcription"'
  )
  await input('[aria-label="Tool activity"]', 'detailed')
  await click('[aria-label="Group inspections"]')
  await click('[aria-label="Progress updates"]')
  await wait('localStorage["studio.progressUpdates"]==="false"')
  await click('[aria-label="Show thinking"]')
  await wait(
    'localStorage.showSummaries==="false" && localStorage["studio.grouped"]==="true" && JSON.parse(localStorage["studio.verbosity"])==="detailed"'
  )
  await shot('Chat')
  await shot('s4-settings')
  await section('projects')
  await click('[title="Project settings · Design"]')
  await wait('document.querySelector(".modal")?.innerText.includes("Default Model")')
  await key('Escape')
  await wait('!document.querySelector(".modal")')
  assert.equal(await selected(), 'projects')
  await section('computer')
  await wait('document.body.innerText.includes("Always allowed apps")')
  assert.equal(await evaluate('document.body.innerText.includes("Fixture Notes")'), true)
  await click('[aria-label="Remove Fixture Notes"]')
  await wait('document.body.innerText.includes("No apps yet.")')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'computer-apps.json'), 'utf8')), [])
  await wait('document.body.innerText.includes("example.test")')
  await click('[aria-label="Remove example.test"]')
  await wait('document.body.innerText.includes("No websites yet.")')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'web-sites.json'), 'utf8')), [])
  await section('general')
  await click('[aria-label="Collapse long pastes"]')
  await input('[aria-label="Shell for new terminals"]', '/bin/bash')
  await wait(
    'JSON.parse(localStorage.getItem("studio.prefs")).collapsePaste === true && localStorage.terminalShell==="/bin/bash"'
  )
  await shot('General')
  await section('appearance')
  assert.equal(await evaluate(background('.settingsView')), 'rgb(0, 0, 0)')
  assert.equal(await evaluate(background('#settings-sidebar')), 'rgb(0, 0, 0)')
  assert.equal(await evaluate(find('[aria-label="Custom background"]') + '.value'), '#000000')
  await shot('Appearance')
  await shot('s23-settings-appearance-dark')
  await click('.appearance [aria-label="Light"]')
  await wait('document.documentElement.dataset.theme==="light"')
  await wait(background('html') + '==="rgb(237, 245, 255)"')
  await click('[title="Reset background"]')
  await wait(background('html') + '===' + white)
  await input('[aria-label="Chat text"]', 'serif')
  await shot('Light')
  await shot('s23-settings-appearance-light')
  await click('.swatches [title="Iris"]')
  await wait('document.documentElement.dataset.custom==="true"')
  await shot('Iris')
  await click('[title="Reset background"]')
  await click('.appearance [aria-label="Dark"]')
  nativeTheme.themeSource = 'light'
  await wait(background('html') + '===' + black)
  await wait('document.documentElement.dataset.theme==="dark"')
  await click('.swatches [title="Sky"]')
  await wait(background('html') + '==="rgb(25, 36, 53)"')
  await input('[aria-label="Custom background"]', '#212121')
  await wait(background('html') + '==="rgb(33, 33, 33)"')
  await click('[title="Grey"]')
  await wait(background('html') + '==="rgb(19, 19, 19)"')
  assert.equal(await evaluate(background('#settings-sidebar')), 'rgb(26, 26, 26)')
  await input('[aria-label="Custom background"]', '#211f1d')
  await wait(background('html') + '==="rgb(33, 31, 29)"')
  assert.equal(await evaluate('document.documentElement.hasAttribute("data-grey")'), false)
  assert.notEqual(await evaluate(background('#settings-sidebar')), 'rgb(26, 26, 26)')
  await click('.swatches [title="Default"]')
  await wait(background('html') + '===' + black + ' && !document.documentElement.dataset.custom')
  assert.equal(await evaluate('localStorage.getItem("background-dark")'), null)
  await shot('Dark-settings')
  await shot('s23-settings-appearance-dark')
  nativeTheme.themeSource = 'dark'
  await section('phone')
  // The installed app can already be serving the user's iPhone on 7443.
  const server = require('node:net').createServer()
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
  await input('[aria-label="Phone HTTPS port"]', String(port))
  await click('.phoneSettings .row button')
  await wait('document.querySelector(".phoneSettings")?.innerText.includes("Pair iPhone")')
  await wait('document.querySelector(".phoneNotifications")?.innerText.includes("Notifications")')
  await click('.phoneNotifications summary')
  await wait('document.querySelector(".phoneNotifications")?.open === true')
  assert.equal(await evaluate('document.querySelector(".phoneNotifications input[aria-label=\\"Apple Key ID\\"]") !== null'), true)
  assert.equal(await evaluate('document.querySelector(".phoneNotifications")?.innerText.includes("Choose key file…")'), true)
  await wait('document.querySelector(".phoneSettings")?.innerText.includes("Connection details")')
  await click('.phoneSettings > button')
  await wait('!!document.querySelector(".phonePair img")')
  await evaluate('document.querySelector(".phonePair img").scrollIntoView({ block: "center" })')
  await shot('s8-phone')
  assert.equal(await evaluate('document.querySelector(".phonePair img")?.alt'), 'OpenKey iPhone pairing QR code')
  console.log('Passed black chat, sidebar and settings, legacy reset, System, Light, custom and Dark.')
  await section('general')
  await wait(
    'document.body.innerText.includes("OpenCode ' + require('../package.json').openCodeVersion + '")'
  )
  if (process.env.STUDIO_TEST_ASAR) await wait('document.body.innerText.includes("Bundled")')
  for (const [label, name, value] of [
    ['Follow-up messages', 'followUp', 'steer'],
    ['Send messages with', 'sendKey', 'command'],
  ]) {
    await input('select[aria-label="' + label + '"]', value)
    await wait('JSON.parse(localStorage.getItem("studio.prefs")).' + name + '===' + JSON.stringify(value))
  }
  await section('instructions')
  const personal = 'textarea[aria-label="Personal instructions"]'
  await wait('!' + find(personal) + '?.disabled')
  await input(personal, 'Explain the tests you ran.')
  await click('.studioInstructions + .row .primary')
  await wait(
    'window.studio.call("personalInstructions").then(value => value === "Explain the tests you ran.")'
  )
  await section('browser')
  await input('textarea[aria-label="Blocked browser sites"]', 'Example.ORG example.org')
  await click('.studioInstructions + .row .primary')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).blockedSites === "example.org"')
  console.log(
    'Passed engine status, permission defaults, follow-ups, send keys, instructions and browser preferences.'
  )
  await section('shortcuts')
  await evaluate('document.querySelector(\'.toast[role="alert"] button\')?.click()')
  await shot('s4-shortcuts')
  await wait('document.querySelector(".settingsDetail").innerText.toLowerCase().includes("toggle sidebar")')
  const shortcutsRow =
    '[...document.querySelectorAll(".shortcut")].find(button => button.innerText.toLowerCase().startsWith("shortcuts"))'
  await evaluate(shortcutsRow + '?.focus()')
  await evaluate(shortcutsRow + '?.click()')
  await wait(shortcutsRow + '?.innerText.includes("Press ⌘")')
  await key('Escape')
  await wait('!document.body.innerText.includes("Press ⌘")')
  await evaluate(shortcutsRow + '?.click()')
  await key('r', true, 'KeyR')
  await wait('JSON.parse(localStorage.getItem("studio.prefs")).keys?.shortcuts==="Meta+KeyR"')
  await click('.settingsContent .footer .button')
  await wait('!JSON.parse(localStorage.getItem("studio.prefs")).keys.shortcuts')
  await section('data')
  await click('.settingsContent .entry')
  await wait('!!document.querySelector(".modal")')
  await key('Escape')
  await wait('!document.querySelector(".modal")')
  assert.equal(await selected(), 'data')
  await section('connections')
  await click('.settingsContent .entry:nth-of-type(3)')
  await wait('document.body.innerText.includes("Add server")')
  await click('[title="Back"]')
  await wait('!!document.querySelector(".settingsView")')
  assert.equal(await selected(), 'connections')
  await click('.settingsBack')
  await wait(find(draft) + '?.value==="Keep this draft"')
  assert.ok(await evaluate('!!document.querySelector(".side")'))
  await key(',', true, 'Comma')
  await wait('!!document.querySelector(".settingsView")')
  await section('general')
  await wait('!!document.querySelector(".settingsDetail select[aria-label=\\"Keep Mac awake\\"]")')
  assert.deepEqual(
    await evaluate(
      'Array.from(document.querySelector(".settingsDetail select[aria-label=\\"Keep Mac awake\\"]").options, option => option.textContent)'
    ),
    ['Off', 'While bots work', 'Always while Studio is open']
  )
  await evaluate(`(() => {
    const prefs = JSON.parse(localStorage.getItem('studio.prefs') || '{}')
    prefs.awake = true
    delete prefs.keepAwake
    localStorage.setItem('studio.prefs', JSON.stringify(prefs))
    window.dispatchEvent(new StorageEvent('storage', { key: 'studio.prefs' }))
  })()`)
  await wait('document.querySelector(".settingsDetail select[aria-label=\\"Keep Mac awake\\"]").value === "agents"')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("studio.prefs")).awake'), undefined)
  await evaluate(`(() => {
    const select = document.querySelector('.settingsDetail select[aria-label="Keep Mac awake"]')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'always')
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await wait('document.querySelector(".settingsDetail select[aria-label=\\"Keep Mac awake\\"]").value === "always"')
  for (let attempt = 0; attempt < 40 && !activeBlockers.size; attempt++)
    await delay(50)
  assert.ok(activeBlockers.size > 0)
  assert.equal(blockerModes.at(-1), 'prevent-app-suspension')
  await evaluate(`(() => {
    const select = document.querySelector('.settingsDetail select[aria-label="Keep Mac awake"]')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'off')
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await wait('document.querySelector(".settingsDetail select[aria-label=\\"Keep Mac awake\\"]").value === "off"')
  for (let attempt = 0; attempt < 40 && activeBlockers.size; attempt++)
    await delay(50)
  assert.equal(activeBlockers.size, 0)
  assert.equal(
    await evaluate(
      'Array.from(document.querySelectorAll(".settingsDetail [role=\\"switch\\"]")).some(row => row.getAttribute("aria-label") === "Keep running with the lid closed")'
    ),
    true
  )
  assert.equal(
    await evaluate(find('[aria-label="Collapse long pastes"]') + '.getAttribute("aria-checked")'),
    'true'
  )
  win.setSize(720, 850)
  await wait('innerWidth===720')
  const ids = await evaluate(
    'Array.from(document.querySelectorAll("[data-section]"),el=>el.dataset.section)'
  )
  for (const id of ids) {
    await section(id)
    await wait('!!' + detail + '.querySelector(".entry, .usageScope")')
    assert.ok(
      await evaluate(detail + '.scrollWidth <= ' + detail + '.clientWidth'),
      id + ' horizontal overflow'
    )
    if (['account', 'appearance', 'usage', 'shortcuts'].includes(id)) await shot('Compact-' + id)
  }
  win.setSize(520, 680)
  await wait(find(drawer) + '.hidden')
  await click('[aria-label="Toggle settings sidebar"]')
  await shot('Drawer')
  await section('appearance')
  await wait(find(drawer) + '.hidden')
  await shot('Narrow')
  assert.equal(await evaluate(find('[aria-label="Chat text"]') + '.value'), 'serif')
  await key('Escape')
  await wait(find(draft) + '?.value==="Keep this draft"')
  assert.deepEqual(errors, [])
  console.log(
    'Passed ' +
      ids.length +
      ' settings sections, search, shortcuts, desktop and drawer navigation, preferences and draft restoration.'
  )
}
const timer = setTimeout(() => app.exit(1), 45000)
require(root + '/main/index.cjs')
run().then(
  () => {
    clearTimeout(timer)
    app.exit(0)
  },
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
