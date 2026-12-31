// Test the real app, native guest and renderer together using a disposable profile.
const { app, BrowserWindow, WebContentsView, dialog, shell } = require('./fixtures/electron.cjs')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-side-')))
const root = path.join(dir, 'Field notes')
fs.mkdirSync(root)
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
process.argv.push('--project=' + root)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP studio-public.test 127.0.0.1')
const external = []
shell.openExternal = async (url) => external.push(url)

let visits = 0
const site = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') {
    res.writeHead(200, { 'content-type': 'image/svg+xml' })
    res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">' +
        '<rect width="16" height="16" rx="4" fill="#2563eb"/>' +
        '<path d="M4 3h8v2H6v2h5v2H6v4H4z" fill="white"/></svg>'
    )
    return
  }
  visits++
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<link rel="icon" href="http://127.0.0.1:' +
      site.address().port +
      '/favicon.ico"><title>Field notes</title><h1>Field notes</h1><input placeholder="Note"><a href="/notes">All notes</a>'
  )
})
const ready = Promise.withResolvers()
const errors = []
let main
app.on('browser-window-created', (_, win) => {
  win.show = win.showInactive = () => {}
  if (main) return
  main = win
  win.webContents.once('did-finish-load', ready.resolve)
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
})
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
const run = (script) => main.webContents.executeJavaScript(script)
const element = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
const guest = () => main.contentView.children.find((view) => view.webContents?.getURL().startsWith('http'))
async function wait(check, message) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return
    await delay(40)
  }
  throw Error(message + '\n' + (await run('document.body.innerText')) + '\n' + errors.join('\n'))
}
async function click(selector) {
  const el = element(selector)
  await wait(() => run(el + ' && !' + el + '.disabled'), 'Missing ' + selector)
  await run(el + '.click()')
}
async function address(url) {
  await run(`{
    const input = document.querySelector('.previewSource input[type=url]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(url)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.form.requestSubmit()
  }`)
}
async function fits() {
  if (!guest()?.getVisible()) return false
  const actual = guest().getBounds()
  const box = await run(`(() => {
    const canvas = document.querySelector('.liveCanvas')
    const rows = document.querySelectorAll('.liveBar,.liveSizes,.liveTools')
    const { x, y, width, height } = canvas.getBoundingClientRect()
    return {x,y,width,height, overflow: Array.from(rows).some(row => row.scrollWidth > row.clientWidth + 1)}
  })()`)
  assert.equal(box.overflow, false, 'Toolbar extends outside the preview')
  return Object.keys(actual).every((k) => Math.abs(actual[k] - box[k]) < 2)
}
async function test() {
  await ready.promise
  main.webContents.setBackgroundThrottling(false)
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  const host = 'studio-public.test:' + site.address().port
  const remembered = 'http://' + host + '/remembered?private=value#fragment'
  await run(`(() => {
    const prefs = JSON.parse(localStorage.getItem('studio.prefs') || '{}')
    prefs.lastBrowserUrl = ${JSON.stringify(remembered)}
    localStorage.setItem('studio.prefs', JSON.stringify(prefs))
    window.dispatchEvent(new StorageEvent('storage', { key: 'studio.prefs' }))
  })()`)
  assert.equal(await run('!!' + element('.livePane')), false)
  await click('[title="Show side browser"]')
  await wait(fits, 'Browser button opens the remembered page')
  const browserPage = guest().webContents
  assert.equal(browserPage.getURL(), 'http://' + host + '/remembered')
  await wait(
    () => run('document.querySelector(".liveAddress img")?.src.startsWith("data:image/")'),
    'Show the site favicon beside its address'
  )
  if (process.env.STUDIO_TEST_FAVICON) {
    delete main.show
    delete main.showInactive
    main.show()
    await delay(200)
    fs.writeFileSync(process.env.STUDIO_TEST_FAVICON, (await main.webContents.capturePage()).toPNG())
  }
  assert.equal(await run('!!' + element('.modal, .previewSource')), false)
  const browserVisits = visits
  await click('[title="Hide side browser"]')
  await wait(() => !guest().getVisible(), 'Hide the side browser')
  await click('[title="Show side browser"]')
  await wait(fits, 'Show the same side browser page again')
  assert.equal(guest().webContents, browserPage)
  assert.equal(browserPage.getURL(), 'http://' + host + '/remembered')
  assert.equal(visits, browserVisits, 'Reopening the side browser must not reload its page')
  await click('[title="Close website preview"]')
  await wait(() => browserPage.isDestroyed() && !guest(), 'Close the remembered browser page')
  visits = 0
  await run(
    'window.dispatchEvent(new KeyboardEvent("keydown",{key:"P",code:"KeyP",shiftKey:true,metaKey:true,bubbles:true}))'
  )
  await wait(() => run('!!' + element('.palette')), 'Open the command palette')
  await run(`{
    const input = document.querySelector('textarea[aria-label="Message"]')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '/preview')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  await wait(
    () => run('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/preview"'),
    'Keep Website previews in the command palette'
  )
  await click('.palette [aria-selected=true]')
  await wait(() => run('!!' + element('.previewSource input[type=url]')), 'Address box')
  await address('javascript:alert(1)')
  await wait(() => run('!!' + element('.previewSource [role=alert]')), 'Reject non-HTTP URLs')
  assert.equal(guest(), undefined)
  await address('http://' + host + '/draft')
  await wait(fits, 'Default form submission must dock the local site')
  assert.ok(guest() instanceof WebContentsView)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  const page = guest().webContents
  assert.equal(page.getURL(), 'http://' + host + '/draft')
  await page.executeJavaScript('document.querySelector("input").value="First idea"')
  const fillsPane = async () => {
    if (!(await fits())) return false
    const bounds = guest().getBounds()
    const [width, height] = await page.executeJavaScript('[innerWidth, innerHeight]')
    return (
      (await run(`(() => {
        const stage = document.querySelector('.liveStage')
        return getComputedStyle(stage).backgroundImage === 'none' &&
          stage.clientHeight - ${bounds.height} < 4 &&
          stage.parentElement.clientWidth - ${bounds.width} <= 16
      })()`)) &&
      width >= 1280 &&
      Math.abs((height * bounds.width) / width - bounds.height) < 2
    )
  }
  await wait(fillsPane, 'Desktop should fill the plain preview pane')
  assert.equal(await run(element('header .browserTab') + '.innerText.trim()'), 'Browser')
  await click('header .browserTab')
  await wait(() => !guest().getVisible(), 'Hide the browser without closing the site')
  await click('header .browserTab')
  await wait(fillsPane, 'Restore the live browser tab')
  await click('[title="Expand preview"]')
  await wait(fillsPane, 'Expanded desktop fills the workspace')
  await click('[title="Restore preview"]')
  await wait(fillsPane, 'Docked desktop fills the pane again')
  await run(`{
    const select = document.querySelector('[aria-label="Desktop viewport"]')
    select.value = 'fixed'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }`)
  for (const [device, w, h] of [
    ['Desktop', 1280, 800],
    ['Tablet', 768, 1024],
    ['Phone', 390, 844],
  ]) {
    await click('.liveSizes [aria-label="' + device + '"]')
    await wait(
      async () =>
        (await fits()) && (await page.executeJavaScript('innerWidth===' + w + ' && innerHeight===' + h)),
      device
    )
    assert.equal(await page.executeJavaScript('document.querySelector("input").value'), 'First idea')
  }
  await click('[title="Rotate viewport"]')
  await wait(
    async () => (await fits()) && (await page.executeJavaScript('innerWidth===844 && innerHeight===390')),
    'Landscape'
  )
  await click('[title="Rotate viewport"]')
  await click('[title="Expand preview"]')
  await wait(fits, 'Expanded guest')
  await click('[title="Restore preview"]')
  await wait(fits, 'Restored guest')
  const splitter = element('.liveSplitter')
  await run(splitter + '.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))')
  await wait(() => run(splitter + '.ariaValueNow==="54"'), 'Resize by keyboard')
  await delay(100)
  await wait(fits, 'Track resized bounds')
  await run(splitter + '.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))')
  await wait(() => run(splitter + '.ariaValueNow==="50"'), 'Reset divider')
  for (const width of [1440, 1140, 1056, 971, 920, 760, 520, 1310]) {
    main.setContentSize(width, width <= 920 ? 680 : 852)
    await wait(() => run('innerWidth === ' + width), 'Resize to ' + width)
    await delay(100)
    await wait(fits, 'Fit width ' + width)
    if (width === 520) {
      await click('.slimTabs button:first-child')
      await wait(() => !guest().getVisible(), 'Show chat on small screens')
      await click('.slimTabs .browserTab')
      await wait(fits, 'Restore the compact preview')
      await click('.slimTabs .browserTab')
      await wait(() => !guest().getVisible(), 'Toggle the compact side browser closed')
      await click('.slimTabs .browserTab')
      await wait(fits, 'Toggle the compact side browser open')
    }
  }
  if (process.env.STUDIO_TEST_PREVIEWS) {
    delete main.show
    delete main.showInactive
    main.show()
    const ui = await main.webContents.capturePage()
    const pageImage = await guest().webContents.capturePage()
    const { width, height } = ui.getSize()
    const scale = width / 1310
    const x = Math.round(630 * scale)
    const y = Math.round(182 * scale)
    const pageWidth = Math.round(292 * scale)
    const pageHeight = Math.round(627 * scale)
    const uiPath = path.join(process.env.STUDIO_TEST_PREVIEWS, 's3-browser-ui.png')
    const pagePath = path.join(process.env.STUDIO_TEST_PREVIEWS, 's3-browser-page.png')
    fs.writeFileSync(uiPath, ui.toPNG())
    fs.writeFileSync(pagePath, pageImage.resize({ width: pageWidth, height: pageHeight }).toPNG())
    execFileSync('composite', [
      '-geometry',
      `+${x}+${y}`,
      pagePath,
      uiPath,
      path.join(process.env.STUDIO_TEST_PREVIEWS, 's3-browser.png'),
    ])
  }
  assert.equal(visits, 1, 'Resizing must not reload the site')
  await page.executeJavaScript('window.open("/opened", "_blank")')
  await wait(() => page.getURL().endsWith('/opened'), 'Popup navigation must stay in the side pane')
  assert.equal(guest().webContents, page)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  await page.executeJavaScript('history.pushState({}, "", "/notes?hidden=value#private")')
  await wait(() => run(element('.liveAddress') + '.innerText.endsWith("/notes")'), 'Current path only')
  await click('.liveBar [title=Back]')
  await wait(() => page.getURL().endsWith('/opened'), 'Back')
  await click('.liveBar [title=Forward]')
  await wait(() => page.getURL().includes('/notes?'), 'Forward')
  await click('[title="Open in default browser"]')
  assert.deepEqual(external, [page.getURL()])
  await click('[title="Choose preview source"]')
  await wait(() => !guest().getVisible(), 'Hide native view below modal')
  assert.ok(await run('!!' + element('.deviceChoices [aria-label=Phone][aria-pressed=true]')))
  await click('.modal [title=Close]')
  await wait(fits, 'Restore when dialog closes')
  await click('[title="Close website preview"]')
  await wait(() => page.isDestroyed() && !guest(), 'Release manual preview')
  assert.deepEqual(errors, [])
  console.log(
    'Passed local-only submit, single load, form retention, sizing, orientation, history, privacy, modal occlusion and cleanup.'
  )
}
require(path.join(source, 'main/index.cjs'))
const timeout = setTimeout(() => {
  console.error('Side preview timed out')
  app.exit(1)
}, 40000)
app.on('quit', () => {
  clearTimeout(timeout)
  site.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
test().then(
  () => app.exit(0),
  (error) => {
    console.error(error)
    app.exit(1)
  }
)
