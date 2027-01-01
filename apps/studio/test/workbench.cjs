// Run with Electron, using only a temporary Studio profile and loopback fixtures.
const { app, BrowserWindow, dialog } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const root = process.env.STUDIO_TEST_ASAR || path.join(__dirname, '..')
const { setTimeout: delay } = require('node:timers/promises')
const { Vault } = require(root + '/main/openkey.cjs')
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
// Let the fixture delete its temporary profile without racing Chromium's shader cache.
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-desktop-'))
process.env.STUDIO_DATA_DIR = data
process.env.HOME = data
process.env.STUDIO_TEST_MIGRATE_HOME = data
process.env.STUDIO_TEST_MIGRATE_SUPPORT = data
const project = path.join(data, 'fixture')
fs.mkdirSync(project)
require('node:child_process').execFileSync('git', ['init', '-b', 'main'], { cwd: project })
require('node:child_process').execFileSync(
  'git',
  ['remote', 'add', 'origin', 'https://github.com/demo/app.git'],
  { cwd: project }
)
fs.writeFileSync(path.join(project, 'sample.txt'), 'Sample contents')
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
require(root + '/main/library.cjs').gh = async (args) => {
  if (args[0] === 'pr') {
    const row = {
      number: 41,
      url: 'https://github.com/demo/app/pull/41',
      title: 'Polish the project switcher',
      headRefName: 'feature',
      baseRefName: 'main',
      author: { login: 'studio' },
      headRefOid: 'f'.repeat(40),
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      statusCheckRollup: [{ name: 'Build', conclusion: 'SUCCESS' }],
    }
    if (args[1] === 'list') return JSON.stringify([row])
    if (args[1] === 'view') return JSON.stringify(row)
    throw Error('Unexpected GitHub action')
  }
  return 'fixture'
}
// Exercise the real markup and attachment path with a fixture instead of recording the desktop.
require(root + '/main/screen-clip.cjs').selectClip = async () => ({
  mimeType: 'image/png',
  data: fs.readFileSync(root + '/build/icon.png').toString('base64'),
})
let requests = 0
const answers = ['The first project has an audit trail.', 'The second project has a shorter configuration.']
require(path.join(root, 'main/engine/runtime.cjs'))
global.fetch = async (url, options) => {
  requests++
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  assert.equal(JSON.parse(options.body).model, fakeModel.model)
  return Response.json({ choices: [{ message: { content: answers.shift() } }] })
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
}, 65000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 })
})
async function test() {
  await ready.promise
  main.webContents.setBackgroundThrottling(false)
  const evaluate = (code) => main.webContents.executeJavaScript(code)
  const wait = async (code) => {
    for (let attempt = 0; attempt < 180; attempt++) {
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
  await click('.effortInline[data-value="studio:auto"]')
  await wait(has('GPT 6.3 Astra'))
  await click('.modelPanel[data-open] .modelRow[data-model="key-test"]')
  await wait(`!!document.querySelector('.effortInline[data-value="key-test"]')`)
  const btn = (name) =>
    "Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()===" +
    JSON.stringify(name) +
    ')'
  const press = async (name) => {
    await wait('!!' + btn(name))
    await evaluate(btn(name) + '.click()')
  }
  async function field(sel, value) {
    await wait('!!document.querySelector(' + JSON.stringify(sel) + ')')
    await evaluate(
      '(()=>{ const el=document.querySelector(' +
        JSON.stringify(sel) +
        ');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,' +
        JSON.stringify(value) +
        ');el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}))})()'
    )
  }
  const shot = async (name) => {
    if (!process.env.STUDIO_SHOTS) return
    await delay(780)
    if (process.env.STUDIO_SHOTS)
      fs.writeFileSync(
        path.join(process.env.STUDIO_SHOTS, name + '.png'),
        (await main.webContents.capturePage()).resize({ width: 1060 }).toPNG()
      )
  }
  const close = () => click('.modal [title="Close"]')
  dialog.showMessageBox = async (_win, opts) => ({
    response: ['Run Comparison', 'Create Link'].includes(opts.buttons[1]) ? 1 : 0,
  })
  await click('[title="Add context"]')
  await press('Screenshot')
  await wait('!!document.querySelector(".markup .primary:enabled")')
  async function mark() {
    await evaluate(`(()=>{
       const el=document.querySelector('.markup canvas'),r=el.getBoundingClientRect()
       const send=(name,x,y)=>el.dispatchEvent(new PointerEvent('pointer'+name,{bubbles:true,pointerId:1,clientX:r.x+r.width*x,clientY:r.y+r.height*y}))
       el.setPointerCapture=()=>{}
       send('down',.1,.1)
       send('move',.75,.68)
       send('up',.75,.68)
     })()`)
  }
  const width = await evaluate('document.querySelector(".markup canvas").width')
  await mark()
  await click('[title="Undo Markup"]')
  await click('[title="Redo Markup"]')
  await shot('markup')
  await press('Crop')
  await mark()
  await wait('document.querySelector(".markup canvas").width < ' + width)
  await press('Add to Draft')
  await click('[title="Edit image"]')
  await wait('!!document.querySelector(".markup .primary:enabled")')
  await press('Cover')
  await mark()
  await click('[title="Undo Markup"]')
  await click('[title="Redo Markup"]')
  await press('Apply Changes')
  await wait('document.querySelector(".editablePhoto img")?.naturalWidth > 0')
  assert.equal(
    await evaluate(`(()=>{
      const img=document.querySelector('.editablePhoto img'), canvas=document.createElement('canvas')
      const ctx=canvas.getContext('2d')
      ctx.drawImage(img,0,0,100,100)
      return ctx.getImageData(35,35,1,1).data.join(',')
    })()`),
    '23,23,23,255'
  )
  await click('[title="Remove image"]')
  const composer = 'textarea[aria-label=Message]'
  await click('[title="Add context"]')
  assert.equal(await evaluate(has('Choose agent')), false)
  assert.equal(await evaluate(has('External Agents')), false)
  await click('[title="Add context"]')
  await field(composer, '/acp')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/acp"')
  await click('.palette [aria-selected=true]')
  await wait('document.querySelector(".modal select")?.disabled===false')
  await field('[aria-label="ACP template"]', 'kiro-cli')
  await wait('document.querySelector("input[name=args]").value.includes("--auth-method=cli")')
  assert.equal(await evaluate('document.querySelector(".modal").innerText.includes("Codex")'), false)
  await press('Claude Code')
  await wait(has('Glob and Grep'))
  const chooseFolder = dialog.showOpenDialog
  dialog.showOpenDialog = async () => ({ filePaths: [project] })
  await press('Add Sign-in Folder…')
  await wait(
    'document.querySelector(\'[aria-label="Sign-in Profile"]\').value===' + JSON.stringify(project)
  )
  await press('Forget Profile')
  dialog.showOpenDialog = chooseFolder
  await close()
  await field(composer, '/triage')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/triage"')
  await click('.palette [aria-selected=true]')
  await field('[aria-label="Problem description"]', 'Example issue')
  await click('.modal input[type=checkbox]')
  await press('Add to Draft')
  await wait('document.querySelector("textarea[aria-label=Message]").value.includes("Example issue")')
  await field(composer, '')
  assert.equal(requests, 0)
  await click('[title="Sidebar Views"]')
  await field('[aria-label="View name"]', 'My Saved View')
  await shot('views')
  await press('Save and Apply')
  await wait(has('My Saved View'))
  await click('[title="Clear view"]')
  await click('[title="Source Control"]')
  await wait(has('sample.txt'))
  await click('.scFile button.grow')
  await wait(has('Sample contents'))
  await shot('git')
  await press('Pull Requests')
  await click('[title="Watch #41"]')
  await wait(has('Checks passed'))
  await shot('watch')
  await click('[title="Stop watching #41"]')
  await wait(`!!document.querySelector('[title="Watch #41"]')`)
  await close()
  const swapOrigin = (value) =>
    require('node:child_process').execFileSync('git', ['remote', 'set-url', 'origin', value], {
      cwd: project,
    })
  const lab = require(root + '/main/gitlab.cjs')
  const original = lab.client
  lab.client = (repo) =>
    original(repo, async (path) => {
      assert.ok(path.startsWith('projects/demo%2Fapp/'))
      const item = {
        iid: 52,
        title: 'Tidy the activity panel',
        author: { username: 'studio' },
        source_branch: 'detail',
        target_branch: 'main',
        state: 'opened',
        sha: '1'.repeat(40),
        head_pipeline: { status: 'passed' },
      }
      return path.includes('/notes?') ? [] : path.includes('?') ? [item] : item
    })
  swapOrigin('https://gitlab.com/demo/app.git')
  await click('[title="Source Control"]')
  await press('Merge Requests')
  await wait(has('Tidy the activity panel'))
  await press('Checks')
  await wait(has('GitLab Pipeline'))
  await wait('!document.querySelector(\'[title="Watch #52"]\')')
  await shot('gitlab')
  await close()
  swapOrigin('https://github.com/demo/app.git')
  lab.client = original
  await click('[title="Add context"]')
  await press('Compare Models')
  await field('[aria-label="Comparison prompt"]', 'How do these projects differ?')
  await click('.compareChoices button:nth-child(2)')
  await shot('compare')
  await click('.modal .footer .primary')
  await wait('!!document.querySelector(".companion .besideReply") && !!document.querySelector(".agentMsg")')
  await shot('beside')
  assert.equal(await evaluate('document.querySelectorAll(".chatRow").length'), 2)
  await press('Quote in Draft')
  await wait('document.querySelector("textarea[aria-label=Message]").value.includes("> How do")')
  await click('[title="Swap chats"]')
  await wait('document.querySelector("header b").innerText.includes("Claude")')
  await click('[title="Close side chat"]')
  await click('header [title="Chat options"]')
  await press('Organize Chat')
  await field('.modal input[placeholder="New group name"]', 'Review Group')
  await shot('organize')
  await press('Save Group')
  await wait(has('Review Group'))
  await click('header [title="Chat options"]')
  await press('Organize Chat')
  await press('Snooze')
  await wait('!!document.querySelector(\'.folderToggle[aria-label="Collapse Snoozed"]\')')
  await wait('document.querySelector(".toast")?.innerText.includes("Chats snoozed")')
  await press('Undo')
  await wait(has('Review Group'))
  await click('header [title="Chat options"]')
  await press('Guest Links')
  await press('Create Local Guest Link')
  await wait('!!document.querySelector(".modal input[readonly]")')
  const guest = new BrowserWindow({
    show: false,
    width: 390,
    height: 750,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'guest-fixture',
    },
  })
  await guest.loadURL(await evaluate('document.querySelector(".modal input[readonly]").value'))
  guest.webContents.setBackgroundThrottling(false)
  for (let i = 0; i < 150; i++) {
    if (await guest.webContents.executeJavaScript('!!document.querySelector("article")')) break
    await delay(40)
  }
  assert.ok(
    await guest.webContents.executeJavaScript(
      'document.body.innerText.includes("How do these projects differ?") && !window.studio && !location.hash'
    )
  )
  await guest.webContents.executeJavaScript(
    'document.querySelector("textarea").value="Review this alternative";document.querySelector("button").click()'
  )
  await wait(has('Review this alternative'))
  await press('Add to Draft')
  await wait(
    'document.querySelector("textarea[aria-label=Message]").value.includes("Review this alternative")'
  )
  await click('[title="Manage guest link"]')
  await press('Stop Sharing')
  await wait(has('Create Local Guest Link'))
  guest.close()
  await close()
  app.emit(
    'open-url',
    { preventDefault() {} },
    'openkey-studio://compose?prompt=Linked%20test&autoSend=true'
  )
  await wait(has('Review Linked Prompt'))
  await press('Add to Draft')
  await wait('document.querySelector("textarea[aria-label=Message]").value.includes("Linked test")')
  assert.equal(requests, 2)
  await field(composer, '/companion')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/companion"')
  await click('.palette [aria-selected=true]')
  await press('Create Pairing Link')
  await wait('!!document.querySelector(".pairInvite input")')
  const paired = new BrowserWindow({
    show: false,
    width: 390,
    height: 740,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      partition: 'browser-companion',
    },
  })
  paired.webContents.setBackgroundThrottling(false)
  await paired.loadURL(await evaluate('document.querySelector(".pairInvite input").value'))
  const mobile = (code) => paired.webContents.executeJavaScript(code)
  const onPhone = async (code) => {
    for (let i = 0; i < 150; i++) {
      if (await mobile(code)) return
      await delay(60)
    }
    throw Error('Companion failed ' + code + ' ' + (await mobile('document.body.innerText')))
  }
  await mobile('document.getElementById("pair").click()')
  await wait('!!document.querySelector(".deviceCard code")')
  await onPhone('document.getElementById("pin").innerText.length===6')
  assert.equal(
    await evaluate('document.querySelector(".deviceCard code").innerText'),
    await mobile('document.getElementById("pin").innerText')
  )
  await press('Approve Browser')
  await onPhone('!!document.querySelector("#list button")')
  await mobile('document.querySelector("#list button").click()')
  await onPhone('document.querySelector("#messages").textContent.includes("How do these projects differ?")')
  assert.ok(await mobile('!window.studio && !location.hash && document.getElementById("ask").hidden'))
  if (process.env.STUDIO_SHOTS)
    fs.writeFileSync(
      path.join(process.env.STUDIO_SHOTS, 'phone.png'),
      (await paired.webContents.capturePage()).toPNG()
    )
  await press('Revoke')
  await onPhone('document.body.innerText.includes("Disconnected")')
  await press('Stop Sharing')
  await wait(has('Create Pairing Link'))
  paired.close()
  await close()
  assert.equal(requests, 2)
  await click('header [title="Chat options"]')
  await press('Open in New Window')
  for (let i = 0; i < 100; i++) {
    if (BrowserWindow.getAllWindows().length === 2) break
    await delay(40)
  }
  const side = BrowserWindow.getAllWindows().find((w) => w !== main)
  assert.ok(side)
  for (let i = 0; i < 140; i++) {
    if (
      await side.webContents.executeJavaScript(
        'document.querySelector("header b")?.textContent.includes("Claude")'
      )
    )
      break
    await delay(50)
  }
  assert.ok(
    await side.webContents.executeJavaScript(
      'document.querySelector("header b")?.textContent.includes("Claude")'
    )
  )
  side.close()
  const png = path.join(data, 'year.png')
  dialog.showSaveDialog = async () => ({ filePath: png })
  await field(composer, '/wrapped')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/wrapped"')
  await click('.palette [aria-selected=true]')
  await wait('!!document.querySelector(".yearCard")')
  await shot('recap')
  await press('Save Card')
  await wait(has('Saved your recap.'))
  assert.equal(fs.readFileSync(png).readUInt32BE(16), 1500)
  await close()
  await field(composer, '/repositories')
  await wait(
    'document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/repositories"'
  )
  await click('.palette [aria-selected=true]')
  await wait('!!document.querySelector(".modal input[type=checkbox]")')
  await close()
  const sampleDb = path.join(data, 'state.sqlite')
  const db = new (require('node:sqlite').DatabaseSync)(sampleDb)
  db.exec(`CREATE TABLE projection_threads(thread_id TEXT,title TEXT,updated_at TEXT,deleted_at TEXT);
  CREATE TABLE projection_thread_messages(thread_id TEXT,role TEXT,text TEXT,is_streaming INTEGER,created_at TEXT);
  INSERT INTO projection_threads VALUES('t','Fixture archive','2026-01-01',null);
  INSERT INTO projection_thread_messages VALUES('t','user','Restored fixture question',0,'2026-01-01');`)
  db.close()
  dialog.showOpenDialog = async () => ({ filePaths: [sampleDb] })
  dialog.showMessageBox = async (_window, opts) => ({
    response: opts.buttons[1] === 'Import Selected' ? 1 : 0,
  })
  await field(composer, '/import-t3')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.innerText === "/import-t3"')
  await click('.palette [aria-selected=true]')
  await press('Choose Database')
  await wait(has('Fixture archive'))
  await press('Select First 1')
  await click('.modal .footer .primary')
  await wait(has('Restored fixture question'))
  await wait(
    "document.querySelector('.contextRingButton')?.getAttribute('aria-label') === 'Permissions: Read Only'"
  )
  assert.equal(requests, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Passed screenshot markup, agent setup, triage, sidebar filters, Git diff, PR watching, GitLab review, sign-in folders, year card export, model comparison, split view, quoting, swapping, snooze, undo, guest review, device pairing, T3 import, repository list, prompt links and pop-out.'
  )
}
require(root + '/main/index.cjs')
test()
  .then(
    () => 0,
    (e) => {
      console.error(e)
      return 1
    }
  )
  .then((code) => {
    app.exit(code)
  })
