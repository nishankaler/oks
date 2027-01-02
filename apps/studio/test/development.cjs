// Run through the real Electron bridge, PTY and chat loop with a disposable project.
const { app, BrowserWindow, dialog } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const source = process.env.STUDIO_TEST_ASAR || path.join(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-development-')))
const root = path.join(dir, 'Web app')
const other = path.join(dir, 'Other project')
fs.mkdirSync(root)
fs.mkdirSync(other)
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
process.argv.push('--project=' + other, '--project=' + root)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const write = (file, text) => fs.writeFileSync(path.join(root, file), text)
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const viewport = '<meta name="viewport" content="width=device-width,initial-scale=1">'
write('label.txt', 'First')
write('package.json', JSON.stringify({ scripts: { build: 'node make.cjs' } }))
write(
  'make.cjs',
  `
const fs=require('node:fs')
const label=fs.readFileSync('label.txt','utf8')
fs.appendFileSync('runs.txt',label+'\\n')
if(label==='Fail')process.exit(4)
if(label==='Slow'){
  const lock=new Int32Array(new SharedArrayBuffer(4))
  for(let i=0;i<200&&!fs.existsSync('continue.txt');i++)Atomics.wait(lock,0,0,50)
}
fs.mkdirSync('dist',{recursive:true})
fs.writeFileSync('dist/index.html','${viewport}<p>'+label+'</p><script type="module" src="/main.js"></script>')
fs.writeFileSync('dist/main.js','document.body.dataset.loaded = "yes"')
`
)
let requests = 0
const site = http.createServer((req, res) => {
  if (req.url !== '/favicon.ico') requests++
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'max-age=86400' })
  const label = read('label.txt')
  const body =
    req.url === '/assistant'
      ? `<button style="position:absolute;right:10%;bottom:10%" onclick="this.textContent='Pressed'">${label}</button>`
      : label
  res.end(viewport + '<p>' + body + '</p>')
})
const ready = Promise.withResolvers()
let main
const errors = []
app.on('browser-window-created', (_event, w) => {
  w.show = w.showInactive = () => {}
  if (main) return
  main = w
  w.webContents.once('did-finish-load', ready.resolve)
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
})
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
const model = 'key-test'
Vault.prototype.list = () => [{ id: model, model: 'fixture', label: 'Fixture' }]
Vault.prototype.read = () => ({ model: 'fixture', key: 'openkey_p1.' + 'x'.repeat(80) })
Vault.prototype.verify = async function () {
  return this.read()
}
const replies = []
require(path.join(source, 'main/engine/runtime.cjs'))
global.fetch = async (url) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  const response = replies.shift()
  assert.ok(response)
  return Response.json({
    choices: [{ message: require('./chat-fixture.cjs').messageFor(response) }],
  })
}
const reviews = []
dialog.showMessageBox = async (_, opts) => {
  reviews.push(opts)
  // Exercise cancellation without ever invoking a real Next.js install.
  return { response: opts.detail?.includes('next dev') ? 0 : 1 }
}
dialog.showMessageBoxSync = () => 1
dialog.showErrorBox = (title, msg) => {
  console.error(title, msg)
  app.exit(1)
}
const evaluate = (code) => main.webContents.executeJavaScript(code)
const studio = (...args) => evaluate('window.studio.call(...' + JSON.stringify(args) + ')')
async function wait(condition, label, limit = 200) {
  for (let i = 0; i < limit; i++) {
    if (await condition()) return
    await delay(50)
  }
  throw Error(
    'Timeout: ' + label + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n')
  )
}
async function click(selector) {
  const el = 'document.querySelector(' + JSON.stringify(selector) + ')'
  await wait(() => evaluate('!!' + el + ' && !' + el + '.disabled'), selector)
  await evaluate(el + '.click()')
}
async function websitePreviews() {
  if (await visible('[title="Website previews"]')) return click('[title="Website previews"]')
  // With no open page there is no disclosure button. Use the public /preview command.
  await evaluate(`{
    const input = document.querySelector('textarea[aria-label="Message"]')
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '/preview')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  await wait(() => evaluate('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/preview"'),
    'Website previews command')
  await click('.palette [aria-selected=true]')
}
const visible = (selector) => evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')')
const pane = () => main.contentView.children.find((v) => v.webContents?.getURL().startsWith('http://'))
const page = (prefix) =>
  BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(prefix))?.webContents
const text = async (wc) =>
  wc.isLoading() ? null : wc.executeJavaScript('document.querySelector("p")?.textContent').catch(() => null)
async function shot(name) {
  if (!process.env.STUDIO_TEST_PREVIEWS) return
  await delay(250)
  const img = await main.webContents.capturePage()
  fs.writeFileSync(
    path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
    img.resize({ width: 1120 }).toPNG()
  )
}
async function inspectPreview(live) {
  const draft = () => evaluate('document.querySelector("textarea[aria-label=Message]").value')
  const choose = async (keyboard = false) => {
    await click('[title="Inspect element"]')
    await wait(() => visible('.previewPicking'), 'Enable native picker')
    // Use the same webContents input path as the user. Protocol-injected
    // mouse input is marked as debugger input and may bypass its own overlay.
    const events = []
    const hear = (_, method) => {
      if (method.startsWith('Overlay.')) events.push(method)
    }
    const pointer = (_, mouse) => events.push(mouse.type + '/' + mouse.button)
    live.on('before-mouse-event', pointer)
    live.debugger.on('message', hear)
    try {
      live.sendInputEvent({ type: 'mouseMove', x: 24, y: 24 })
      await wait(() => events.includes('Overlay.nodeHighlightRequested'), 'Highlight selected node', 70)
      if (keyboard) {
        await evaluate(`document.querySelector('.previewPicking').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        )`)
      } else {
        for (const type of ['mouseDown', 'mouseUp'])
          live.sendInputEvent({ type, x: 24, y: 24, button: 'left', clickCount: 1 })
      }
      await wait(() => !live.debugger.isAttached(), 'Choose highlighted element', 70)
    } catch (error) {
      const state = await live.executeJavaScript(
        '[innerWidth, innerHeight, document.elementFromPoint(24,24)?.tagName, document.body.dataset.pressed]'
      )
      throw Error(
        'Overlay messages ' +
          JSON.stringify(events) +
          ' page ' +
          JSON.stringify(state) +
          '\n' +
          error.message
      )
    } finally {
      live.off('before-mouse-event', pointer)
      live.debugger.off('message', hear)
    }
  }
  await live.executeJavaScript(`{
    const el = document.querySelector('p')
    el.id = 'sample'
    el.style.cssText = 'position:fixed; inset:0; margin:0; font-size:19px'
    el.onclick = () => document.body.dataset.pressed = 'yes'
    void 0
  }`)
  const before = await draft()
  await choose()
  await wait(() => visible('.previewElement code'), 'Read selected element')
  assert.equal(await live.executeJavaScript('document.body.dataset.pressed'), undefined)
  assert.equal(await draft(), before)
  await click('.previewTools .primary')
  await wait(async () => (await draft()).includes('#sample'), 'Attach element to draft')
  assert.match(await draft(), /font-size: 19px/)
  assert.equal(live.debugger.isAttached(), false)
  await live.executeJavaScript(`{
    const field = document.createElement('input')
    field.type = 'password'
    field.value = 'protected test field'
    field.style.cssText = 'position:fixed;inset:0;height:100%;width:100%;z-index:1'
    document.body.append(field)
  }`)
  await choose(true)
  await wait(() => visible('.previewTools [role=alert]'), 'Decline form inspection')
  assert.equal(await visible('.previewElement'), false)
  await click('[title="Close element inspector"]')
  await live.executeJavaScript(`{
    document.querySelector('input').remove()
    const el = document.querySelector('p')
    el.removeAttribute('id')
    el.removeAttribute('style')
    el.onclick = null
  }`)
  await click('[title="Preview console"]')
  await wait(() => visible('.previewTools[data-listening=true]'), 'Open preview console')
  await live.executeJavaScript(
    "console.warn('leave behind'); console.error('Fixture failed token=private')"
  )
  await wait(() => visible('.previewLogs [data-level=error]'), 'Main frame console event')
  assert.doesNotMatch(await evaluate('document.querySelector(".previewLogs").innerText'), /private/)
  await click('.previewLogs [data-level=error] input')
  await click('.previewTools .primary')
  await wait(async () => (await draft()).includes('Fixture failed'), 'Attach selected log')
  assert.match(await draft(), /#sample/)
  assert.doesNotMatch(await draft(), /protected test field|leave behind|private/)
  await evaluate(`{
    const input = document.querySelector('textarea[aria-label=Message]')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'')
    input.dispatchEvent(new Event('input', {bubbles:true}))
  }`)
  console.log('Passed isolated preview inspection, protected input handling and selected console drafts.')
}

async function test() {
  await ready.promise
  main.webContents.setBackgroundThrottling(false)
  const { projects, current: project } = await studio('library')
  const otherId = projects.find((p) => p.id !== project).id
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + site.address().port
  await click('[title="Build and run project"]')
  await wait(() => visible('.actionRows button.button'), 'Build action')
  await shot('build')
  await click('.actionRows button.button')
  await wait(() => visible('.runStatus.passed'), 'npm build')
  await wait(
    async () => pane()?.getVisible() && (await text(pane().webContents)) === 'First',
    'Automatic localhost preview'
  )
  const live = pane().webContents
  const local = live.getURL()
  assert.match(local, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  await wait(() => live.executeJavaScript('innerWidth === 1280'), 'Embedded desktop')
  await evaluate(`{
    const select = document.querySelector('[aria-label="Desktop viewport"]')
    select.value = 'fixed'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }`)
  await wait(() => live.executeJavaScript('innerHeight === 800'), 'Fixed desktop viewport')
  assert.deepEqual(
    await live.executeJavaScript(
      '[innerWidth,innerHeight,typeof studio,typeof require,document.body.dataset.loaded]'
    ),
    [1280, 800, 'undefined', 'undefined', 'yes']
  )
  await click('[title="Hide terminal"]')
  await wait(() => pane()?.getVisible(), 'Visible after dock change')
  await shot('autobuild')
  await inspectPreview(live)
  await click('[title="Rotate viewport"]')
  await wait(() => live.executeJavaScript('innerWidth===800 && innerHeight===1280'), 'Rotate desktop')
  await click('[title="Rotate viewport"]')
  await wait(() => live.executeJavaScript('innerWidth===1280'), 'Reset rotation')
  await click('[title="Find in preview"]')
  await evaluate(`(()=>{const box=document.querySelector('.previewFind input')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,'First')
  box.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await wait(
    () => evaluate("document.querySelector('.previewFind small').textContent.includes('1 / 1')"),
    'Preview match'
  )
  await click('[title="Close find"]')
  const previousSave = dialog.showSaveDialog
  dialog.showSaveDialog = async (_, opts) => ({ filePath: path.join(dir, opts.defaultPath) })
  await click('[title="Save preview image"]')
  await wait(() => evaluate('document.body.innerText.includes("Saved preview image.")'), 'Save preview')
  assert.ok(fs.statSync(path.join(dir, 'Preview.png')).size > 0)
  await click('[title^="Record preview"]')
  await wait(() => visible('.stopCapture'), 'Start capture')
  await delay(1300)
  await click('.stopCapture')
  // The file can exist before writeFile has finished writing the recording.
  await wait(
    () => evaluate('document.body.innerText.includes("Saved preview recording.")'),
    'Save recording'
  )
  assert.ok(fs.statSync(path.join(dir, 'Preview.webm')).size > 500)
  const recording = fs.readFileSync(path.join(dir, 'Preview.webm'))
  assert.equal(
    await evaluate(`(async()=>{
      const video = document.createElement('video')
      video.muted = true
      video.src = 'data:video/webm;base64,${recording.toString('base64')}'
      await video.play()
      return video.videoWidth > 0 && video.videoHeight > 0
    })()`),
    true
  )
  dialog.showSaveDialog = previousSave
  for (const [device, width, height] of [
    ['Phone', 390, 844],
    ['Tablet', 768, 1024],
    ['Desktop', 1280, 800],
  ]) {
    await click('.liveSizes [aria-label="' + device + '"]')
    await wait(
      async () => await live.executeJavaScript('innerWidth === ' + width + ' && innerHeight === ' + height),
      'Changing embedded size to ' + device
    )
    assert.equal(live.getURL(), local)
    await shot('preview-' + device)
  }
  await click('[title="Terminal (⌃`)"]')
  assert.equal(read('runs.txt'), 'First\n')
  assert.match(reviews[0].detail, /without another prompt/)
  await websitePreviews()
  await wait(() => !pane().getVisible(), 'Hide under modal')
  await click('.siteFolders button:nth-child(2)')
  await click('.deviceChoices [aria-label="Phone"]')
  await shot('devices')
  await click('.modal [title="Open in separate window"]')
  await wait(
    () => !!page('studio-site:') && evaluate('!document.querySelector(".modal")'),
    'Static preview'
  )
  const output = page('studio-site:')
  assert.deepEqual(
    await output.executeJavaScript(
      '[innerWidth,document.body.dataset.loaded,typeof window.studio,typeof require]'
    ),
    [390, 'yes', 'undefined', 'undefined']
  )
  await studio('previewSite', url, 'tablet', project, true)
  const web = page(url)
  await output.executeJavaScript('history.pushState({}, "", "/dashboard/recent")')
  assert.equal(await web.executeJavaScript('innerWidth'), 768)
  await web.executeJavaScript(
    'sessionStorage.setItem("a","stored"); history.pushState({}, "", "/details?item=1#part")'
  )
  const options = await studio('previewOptions', project)
  const tab = options.open.find((t) => t.size === 'tablet')
  assert.equal(options.open.length, 2)
  await assert.rejects(studio('previewControl', otherId, tab.id, 'reload'), /closed/)
  await assert.rejects(studio('previewSite', 'https://example.test', 'phone', project, true), /local/)
  await studio('previewSite', url, 'tablet', project, true)
  assert.equal((await studio('previewOptions', project)).open.length, 2)
  await wait(() => requests >= 2, 'Reuse preview')
  await delay(200)
  console.log(
    'Passed reviewed npm build, interactive static modules, phone and tablet simulation, isolation and reuse.'
  )
  async function turn(ops, target = project) {
    replies.push(...ops, 'Done.')
    const chat = await studio('send', {
      project: target,
      model,
      mode: 'edit',
      autoEdit: true,
      text: 'Update the page.',
    })
    await wait(async () => (await studio('history', chat.id)).length, 'Chat completion')
    assert.equal((await studio('history', chat.id))[0].status, 'completed')
    return chat.id
  }
  const before = requests
  await turn([])
  await turn([{ studio: 'create', path: 'other.txt', content: 'Other' }], otherId)
  await delay(800)
  assert.equal(requests, before)
  assert.equal(read('runs.txt'), 'First\n')
  const edit = (before, after) => turn([{ studio: 'replace', path: 'label.txt', before, after }])
  const chat = await edit('First', 'Second')
  const updated = (label) =>
    wait(async () => (await text(output)) === label && (await text(web)) === label, 'Live update: ' + label)
  await updated('Second')
  await wait(async () => (await text(live)) === 'Second', 'Embedded pane refreshed')
  assert.equal(live.getURL(), local)
  await click('[title="Close website preview"]')
  await wait(() => live.isDestroyed(), 'Release local site')
  assert.equal(output.getURL(), 'studio-site://preview/dashboard/recent')
  assert.equal(web.getURL(), url + '/details?item=1#part')
  assert.equal(await web.executeJavaScript('sessionStorage.getItem("a")'), 'stored')
  assert.equal(read('runs.txt'), 'First\nSecond\n')
  assert.equal(reviews.length, 1)
  const port = site.address().port
  site.closeAllConnections()
  await new Promise((resolve) => site.close(resolve))
  const failed = new Promise((resolve) => web.once('did-fail-load', resolve))
  await studio('previewControl', project, tab.id, 'reload')
  await failed
  await new Promise((resolve) => site.listen(port, '127.0.0.1', resolve))
  await wait(async () => (await text(web)) === 'Second', 'Recover after a server restart')
  assert.equal(web.getURL(), url + '/details?item=1#part')
  await studio('command', 'undo', chat, project)
  await updated('First')
  await studio('command', 'redo', chat, project)
  await updated('Second')
  console.log('Passed project-scoped chat rebuilds, undo, redo, session and route retention.')
  await edit('Second', 'Fail')
  await wait(() => visible('.runStatus.failed'), 'Build failure')
  await delay(550)
  assert.equal(await text(output), 'Second')
  assert.equal(await text(web), 'Second')
  await studio('previewControl', project, tab.id, 'toggle')
  await edit('Fail', 'Recovered')
  await wait(async () => (await text(output)) === 'Recovered', 'Build recovery')
  assert.equal(await text(web), 'Second')
  await studio('previewControl', project, tab.id, 'reload')
  await updated('Recovered')
  await click('[title="Run again"]')
  await wait(() => read('runs.txt').endsWith('Recovered\nRecovered\n'), 'Retry')
  await wait(() => visible('.runStatus.passed'), 'Rebuild finished')
  await shot('rebuilt')
  const beforeBurst = requests
  await edit('Recovered', 'Slow')
  await wait(() => read('runs.txt').endsWith('Slow\n'), 'Build in progress')
  await edit('Slow', 'Intermediate')
  await edit('Intermediate', 'Recovered')
  write('continue.txt', 'ok')
  await wait(() => read('runs.txt').endsWith('Slow\nRecovered\n'), 'One coalesced rebuild')
  await wait(() => visible('.runStatus.passed'), 'Final build finished')
  await delay(550)
  assert.equal(requests, beforeBurst) // The server window is paused.
  await wait(async () => (await text(output)) === 'Recovered', 'Coalesced build preview')
  await studio(
    'saveText',
    project,
    'package.json',
    read('package.json'),
    JSON.stringify({ scripts: { build: 'exit 2' } })
  )
  await wait(() => visible('.runStatus.stopped'), 'Manifest change revoked auto-build')
  await click('[title="Close terminal"]')
  await studio('previewControl', project, tab.id, 'toggle')
  await studio('saveText', project, 'label.txt', 'Recovered', 'Saved')
  await wait(async () => (await text(web)) === 'Saved', 'Refresh without build on save')
  await wait(async () => (await text(output)) === 'Recovered', 'Previous build output retained')
  await evaluate(
    'window.reviews=[];window.studio.listen(e=>{if(e.method==="approval")window.reviews.push(e)});true'
  )
  let browserChat
  async function browse(op, action, expected, count) {
    replies.push(
      { studio: 'browser', ...op },
      count === 9 ? '[View site](' + url + '/report)' : 'Inspected.'
    )
    const result = await studio('send', {
      project,
      id: browserChat,
      model,
      mode: 'edit',
      tags: [{ kind: 'builtin', id: 'browser' }],
      text: 'Check the page.',
    })
    browserChat = result.id
    if (count === 1) {
      // Studio embeds only in a visible window watching the target chat. Order
      // the window on screen without taking focus or intercepting input.
      main.setOpacity(0)
      main.setIgnoreMouseEvents(true)
      BrowserWindow.prototype.showInactive.call(main)
      main.webContents.send('studio:event', { method: 'navigate', params: { threadId: browserChat } })
      await wait(
        () => evaluate('!!document.querySelector(\'.chatRow.chosen button[aria-label="Check the page."]\')'),
        'Activate browser chat'
      )
    }
    await wait(() => evaluate('window.reviews.length'), 'Browser review')
    const approval = await evaluate('window.reviews.shift()')
    assert.equal(JSON.parse(approval.params.command).browser.action, action)
    await studio('respond', approval.id, true)
    await wait(async () => (await studio('history', browserChat)).length === count, 'Browser reply')
    const history = await studio('history', browserChat)
    const snapshot = JSON.parse(
      history.at(-1).items.find((i) => i.operation === 'browser').aggregatedOutput
    )
    assert.equal(snapshot.text, expected)
    return snapshot
  }
  const first = await browse(
    { action: 'open', device: 'desktop', url: url + '/assistant' },
    'open',
    'Saved',
    1
  )
  assert.equal(page(url + '/assistant'), undefined)
  await wait(
    () => pane()?.getVisible() && pane().webContents.getURL() === url + '/assistant',
    'Embed in the active chat'
  )
  main.webContents.send('studio:event', { method: 'navigate', params: { threadId: chat } })
  await wait(() => pane()?.webContents.getURL() !== url + '/assistant', 'Switch to earlier conversation')
  assert.notEqual(
    pane()?.webContents.getURL(),
    url + '/assistant',
    'Keep background tasks out of the current chat'
  )
  main.webContents.send('studio:event', { method: 'navigate', params: { threadId: browserChat } })
  await wait(
    () => pane()?.getVisible() && pane().webContents.getURL() === url + '/assistant',
    'Follow this chat’s live browser'
  )
  const agentPage = pane().webContents
  await edit('Saved', 'Fresh')
  await wait(async () => (await text(web)) === 'Fresh', 'Live server after chat')
  assert.equal(await text(agentPage), 'Saved')
  await browse({ action: 'inspect' }, 'reload', 'Fresh', 2)
  await browse({ action: 'inspect' }, 'inspect', 'Fresh', 3)
  await agentPage.executeJavaScript(`window.presses = 0
    document.querySelector('button').addEventListener('click', () => window.presses++)
    true`)
  await click('[title="Inspect element"]')
  await wait(() => visible('.previewPicking'), 'Inspect a controlled browser')
  await click('[title="Close element inspector"]')
  await browse({ action: 'click', selector: 'button' }, 'click', 'Pressed', 4)
  assert.equal(await text(agentPage), 'Pressed')
  assert.equal(await agentPage.executeJavaScript('window.presses'), 1, 'One click after the reload')
  await browse({ action: 'resize', device: 'phone' }, 'resize', 'Pressed', 5)
  await wait(() => visible('.liveSizes [aria-label="Phone"][aria-pressed="true"]'), 'Follow chat resize')
  assert.equal(await agentPage.executeJavaScript('innerWidth'), 390)
  await click('.liveSizes [aria-label="Tablet"]')
  const userSize = await browse({ action: 'inspect' }, 'inspect', 'Pressed', 6)
  assert.deepEqual(userSize.viewport, [768, 1024])
  await browse({ action: 'open', url: url + '/second', newTab: true }, 'open', 'Fresh', 7)
  await wait(() => pane()?.webContents.getURL() === url + '/second', 'Follow new local tab')
  await browse({ action: 'switch', tab: first.tab }, 'switch', 'Pressed', 8)
  await wait(() => pane()?.webContents === agentPage && pane().getVisible(), 'Restore live browser tab')
  assert.equal(await agentPage.executeJavaScript('innerWidth'), 768)
  await click('[title="Close website preview"]')
  await browse({ action: 'inspect' }, 'inspect', 'Pressed', 9)
  assert.equal(pane(), undefined, 'A background inspection must respect dismissal')
  await click('[title="Preview beside chat"]')
  await wait(
    () => pane()?.getVisible() && pane().webContents.getURL() === url + '/report',
    'Open local link inline'
  )
  assert.equal(page(url + '/report'), undefined)
  await click('[title="Close website preview"]')
  console.log(
    'Passed reviewed local browser refresh, scaled clicks, tab switching, resizing and chat links.'
  )
  write('t3.json', JSON.stringify({ scripts: [{ name: 'Start server', command: 'node dev.cjs' }] }))
  write('dev.cjs', 'console.log("Local: ' + url + '/");setTimeout(()=>{},10000)')
  await click('[title="Build and run project"]')
  await click('.actionRows [title="node dev.cjs"]')
  await wait(() => evaluate('document.body.innerText.includes("Local: ")'), 'Dev server output')
  await websitePreviews()
  await wait(() => visible('.modal input[type=url]'), 'Detected server')
  assert.equal(await evaluate('document.querySelector(".modal input[type=url]").value'), url)
  await shot('open-previews')
  await click('.modal [title="Close"]')
  await click('[title="Preview local site"]')
  await wait(
    () => pane()?.getVisible() && pane().webContents.getURL() === url + '/',
    'Dock the terminal server'
  )
  await click('[title="Close website preview"]')
  await click('[title="Close terminal"]')
  console.log('Passed dev server discovery and build coalescing.')
  if (process.env.STUDIO_TEST_SWIFT) {
    write(
      'Package.swift',
      '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Demo", targets: [.executableTarget(name: "Demo")])\n'
    )
    fs.mkdirSync(path.join(root, 'Sources/Demo'), { recursive: true })
    write('Sources/Demo/main.swift', 'print("Hello")\n')
    await click('[title="Build and run project"]')
    await click('.actionRows [title="swift build"]')
    await wait(() => visible('.runStatus.passed'), 'Swift package build', 1000)
    assert.ok(fs.existsSync(path.join(root, '.build/debug/Demo')))
    await click('[title="Close terminal"]')
    await click('[title="Build and run project"]')
    await click('.actionRows [title="swift run"]')
    await wait(() => visible('.runStatus.passed'), 'Swift app run', 1000)
    await click('[title="Close terminal"]')
    console.log('Passed native Swift build and run in Studio.')
  }
  await studio('forget', project)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  console.log(
    'Passed failed builds, recovery, paused refresh, manual rerun, changed manifest and window cleanup.'
  )
  await liveApps()
}
async function liveApps() {
  // Moving to a Next.js project, chatting and saving must not offer to run scripts.
  const otherFile = (name) => path.join(other, name)
  const next = JSON.stringify({ scripts: { dev: 'next dev' }, dependencies: { next: '16.3.0' } })
  const manifest = JSON.stringify({
    scripts: { dev: 'node dev.cjs', app: 'node app.cjs' },
    devDependencies: { vite: '*' },
  })
  const launchReviews = () => reviews.filter((review) => review.detail?.includes('npm run dev'))
  fs.writeFileSync(otherFile('package.json'), next)
  fs.writeFileSync(
    otherFile('dev.cjs'),
    `
    const http = require('node:http')
    const fs = require('node:fs')
    if (process.env.BROWSER !== 'none') throw Error('Expected Studio to own the preview')
    const server = http.createServer((req,res) => {
      res.writeHead(200,{'content-type':'text/html'})
      res.end('<style>body{background:#fdf3dc}p{color:#302211;font-size:40px} @media(max-width:500px){p{color:green}}</style><p>Local dev app</p>')
    })
    server.listen(0,'127.0.0.1',()=>{
      fs.appendFileSync('starts.txt','1')
      console.log('Local: http://127.0.0.1:'+server.address().port+'/')
    })
  `
  )
  fs.writeFileSync(otherFile('app.cjs'), "require('node:fs').writeFileSync('started.txt','ok')")
  const restored = new Promise((resolve) => main.webContents.once('did-finish-load', resolve))
  main.webContents.reload()
  await restored
  await wait(
    () =>
      evaluate(
        'document.body.innerText.includes("Other project") && !document.body.innerText.includes("Web app")'
      ),
    'Next project'
  )
  async function draft(value) {
    await wait(() => visible('textarea[aria-label=Message]'), 'Composer')
    await evaluate(`{
      const el=document.querySelector('textarea[aria-label=Message]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)})
      el.dispatchEvent(new Event('input',{bubbles:true}))
    }`)
  }
  replies.push(
    '{"studio":"list","path":"."}{"studio":"tasks","entries":[]}Opening it.',
    { studio: 'list', path: '.' },
    'Ready for review.'
  )
  await evaluate(`{
    const dock = document.querySelector('.dock')
    window.dockFlashes = 0
    window.observeDock = new MutationObserver((events) => {
      for (const e of events) {
        if (e.target === dock || [...e.addedNodes].some(n => n.matches?.('.terminalTab'))) window.dockFlashes++
      }
    })
    window.observeDock.observe(dock, { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true })
  }`)
  await draft('Check my code.')
  await click('[title="Send message"]')
  await wait(() => evaluate('document.body.innerText.includes("as plain text")'), 'Unsafe reply rejected')
  await draft('Try that again.')
  await click('[title="Send message"]')
  await wait(
    () => evaluate('document.body.innerText.includes("Ready for review.")'),
    'Manual retry completed'
  )
  const id = (await studio('library')).current
  await studio('saveText', id, 'other.txt', 'Other', 'Edited')
  await delay(250)
  assert.equal(launchReviews().length, 0)
  assert.equal(await visible('.terminalHost'), false)
  assert.equal(await evaluate('window.dockFlashes'), 0)
  await shot('chat-no-auto-launch')
  await click('[title="Build and run project"]')
  await click('.actionRows [title="npm run dev"]')
  await wait(() => launchReviews().length === 1, 'Review manual Next.js launch')
  assert.match(launchReviews()[0].detail, /next dev/)
  await wait(async () => !(await visible('.terminalHost')), 'Release cancelled terminal')
  assert.equal(await evaluate('window.dockFlashes'), 0)
  await click('[title="Terminal (⌃`)"]')
  await wait(() => visible('.terminalTab.chosen'), 'Open a regular terminal')
  await evaluate(
    'window.previousTab = document.querySelector(".terminalTab.chosen"); window.dockFlashes = 0'
  )
  await websitePreviews()
  await click('.startPreview')
  await wait(() => launchReviews().length === 2, 'Decline a manual launch with a terminal open')
  await wait(
    () => evaluate('document.querySelectorAll(".terminalHost").length === 1'),
    'Keep original terminal'
  )
  assert.ok(await evaluate('window.previousTab === document.querySelector(".terminalTab.chosen")'))
  assert.equal(await evaluate('window.dockFlashes'), 0)
  await evaluate('window.observeDock.disconnect()')
  await click('[title="Close terminal"]')
  await studio('saveText', id, 'package.json', next, manifest)
  await delay(250)
  assert.equal(launchReviews().length, 2)
  assert.equal(fs.existsSync(otherFile('starts.txt')), false)
  console.log(
    'Passed chat, save and cancelled Next.js launch without automatic prompts or terminal flashes.'
  )
  await websitePreviews()
  await click('.startPreview')
  await wait(
    async () => pane()?.getVisible() && (await text(pane().webContents)) === 'Local dev app',
    'Start development server from Website previews'
  )
  assert.equal(launchReviews().length, 3)
  assert.ok(
    await evaluate(`{
    const dock = document.querySelector('.dock').getBoundingClientRect()
    const preview = document.querySelector('.livePane').getBoundingClientRect()
    dock.right <= preview.left + 1 && Math.abs(dock.bottom - preview.bottom) < 2
  }`),
    'Keep the device at full height alongside Terminal'
  )
  await click('[title="Hide terminal"]')
  assert.ok(!(await evaluate('document.body.innerText.includes(\'{"studio"\')')))
  const appView = pane().webContents
  await click('.liveSizes [aria-label="Phone"]')
  await wait(
    () =>
      appView.executeJavaScript(
        'innerWidth===390 && getComputedStyle(document.querySelector("p")).color==="rgb(0, 128, 0)"'
      ),
    'Phone media query without viewport tag'
  )
  assert.ok(await evaluate('document.querySelector(".dock").hidden'))
  await click('[title="Terminal (⌃`)"]')
  const server = appView.getURL()
  await click('[title="Build and run project"]')
  await click('.actionRows [title="npm run dev"]')
  await wait(() => pane()?.webContents.getURL() === server && pane().getVisible(), 'Reuse server')
  assert.equal(fs.readFileSync(otherFile('starts.txt'), 'utf8'), '1')
  await click('[title="Close terminal"]')
  await wait(() => !pane() && !main.contentView.children.length, 'Close stopped server view')
  await click('[title="Build and run project"]')
  await click('.actionRows [title="npm run app"]')
  await wait(() => visible('.runStatus.passed'), 'Run project app')
  assert.equal(fs.readFileSync(otherFile('started.txt'), 'utf8'), 'ok')
  await click('[title="Close terminal"]')
  console.log('Passed live project dev server, device CSS, app launch and malformed reply recovery.')

  if (process.env.STUDIO_TEST_VITE) {
    fs.symlinkSync(path.resolve(process.env.STUDIO_TEST_VITE, 'node_modules'), otherFile('node_modules'))
    fs.writeFileSync(otherFile('package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
    fs.writeFileSync(
      otherFile('index.html'),
      '<p>Vite demo</p><script type="module" src="/src.js"></script>'
    )
    fs.writeFileSync(otherFile('src.js'), 'document.body.dataset.message="loaded"')
    await click('[title="Build and run project"]')
    await click('.actionRows [title="npm run dev"]')
    await wait(
      async () => pane()?.getVisible() && (await text(pane().webContents)) === 'Vite demo',
      'Vite project server',
      400
    )
    const wc = pane().webContents
    assert.equal(await wc.executeJavaScript('document.body.dataset.message'), 'loaded')
    assert.match(wc.getURL(), /^http:\/\/127\.0\.0\.1:\d+\/$/)
    await click('[title="Close terminal"]')
    await wait(() => wc.isDestroyed(), 'Vite preview closed')
    console.log('Passed real Vite launch and ES module loading.')
  }

  const mcp = otherFile('fixture.cjs')
  fs.writeFileSync(
    mcp,
    `
    const input=require('node:readline').createInterface({input:process.stdin})
    let supported=false
    input.on('line',line=>{
      const {id,method,params}=JSON.parse(line)
      if(id===undefined)return
      if(method==='initialize') supported=params.capabilities.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes?.includes('text/html;profile=mcp-app')
      const uri='ui://fixture/test'
      const result={
        initialize:{protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:'fixture',version:'1'}},
        'tools/list':{tools:[{name:'display',inputSchema:{type:'object'},_meta:supported?{ui:{resourceUri:uri}}:{}}]},
        'resources/read':{contents:[{uri,mimeType:'text/html;profile=mcp-app',text:'<p>App connected</p>'}]},
      }[method]
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
    })
  `
  )
  const connected = await studio('connectService', {
    type: 'stdio',
    name: 'Test app',
    command: 'node',
    args: JSON.stringify([mcp]),
  })
  assert.deepEqual(connected.apps, ['display'])
  const { Connections } = require(path.join(source, 'main/connections.cjs'))
  const saved = new Connections(dir, null, null, {})
  assert.deepEqual(saved.list().find((r) => r.id === connected.id).apps, ['display'])
  assert.equal(saved.active.size, 0)
  await draft('/apps')
  await wait(
    () => evaluate('document.querySelector(".palette [aria-selected=true] strong")?.innerText==="/apps"'),
    'Apps command'
  )
  await click('.palette [aria-selected=true]')
  await click('.modal button.entry')
  const appFrame = () => page('data:text/html')?.mainFrame.frames[0]
  await wait(
    async () =>
      appFrame() &&
      (await appFrame()
        .executeJavaScript('document.body?.innerText==="App connected"')
        .catch(() => false)),
    'Interactive app from /apps'
  )
  BrowserWindow.fromWebContents(page('data:text/html')).destroy()
  await click('.modal [title="Close"]')
  await evaluate(
    '[...document.querySelectorAll("aside button")].find(b=>b.innerText.trim()==="Plugins").click()'
  )
  await click('.browsePlugins')
  await click('.marketRow[data-connection="' + connected.id + '"] .pluginIdentity')
  await click('.marketRow[data-connection="' + connected.id + '"] .connectionManage')
  await click('.appViews button')
  await wait(
    async () =>
      appFrame() &&
      (await appFrame()
        .executeJavaScript('document.body?.innerText==="App connected"')
        .catch(() => false)),
    'Interactive app from Plugins'
  )
  BrowserWindow.fromWebContents(page('data:text/html')).destroy()
  await studio('toggleService', connected.id)
  assert.deepEqual(await studio('apps'), [])
  await studio('disconnectService', connected.id)
  assert.deepEqual(errors, [])
  console.log('Passed connected app negotiation, cached discovery, Plugins, /apps and disabled state.')
}
require(path.join(source, 'main/index.cjs'))
const timeout = setTimeout(() => {
  console.error('Development test timed out')
  app.exit(1)
}, 90000)
app.on('quit', () => {
  clearTimeout(timeout)
  site.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
test().then(
  () => app.exit(0),
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
