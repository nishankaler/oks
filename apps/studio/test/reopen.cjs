// Exercise the real renderer against a disposable workspace. No credentials or inference.
const { app, dialog } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const hover = require('./fixtures/hover.cjs')
const pictures = require('./fixtures/pictures.cjs')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reopen-')))
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const { Library } = require(path.join(source, 'main/library.cjs'))
const library = new Library(dir)
function folder(name) {
  const root = path.join(dir, name)
  fs.mkdirSync(root)
  return library.open(root)
}
const last = folder('Last project with a long name that needs to fit in the sidebar')
folder('Other project')
library.data.current = last.id
const chats = ['hi', 'Last conversation'].map((title) => ({
  id: 'local-' + randomUUID(),
  title,
  project: last.id,
  updated: Date.now(),
}))
library.data.chats = chats
library.save()
pictures.seed(dir, chats[0].id)
const ready = Promise.withResolvers()
let win, reveal
const errors = []
app.on('browser-window-created', (_, w) => {
  const show = w.show.bind(w)
  w.show = () => {}
  if (win) return
  reveal = show
  win = w
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  w.webContents.once('did-finish-load', ready.resolve)
})
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
const run = (code) => win.webContents.executeJavaScript(code)
async function wait(code) {
  for (let i = 0; i < 150; i++) {
    if (await run('Boolean(' + code + ')')) return
    await delay(40)
  }
  throw Error('Timed out on ' + code + '\n' + errors.join('\n'))
}
const workspace = "JSON.parse(localStorage.getItem('studio.workspace'))"
const home = "document.querySelector('.home .welcome h1')?.textContent"
const row = 'document.querySelector(\'.chatRow button[aria-label="Last conversation"]\')'
async function selectThread() {
  await wait(row)
  await run(row + '.click()')
  await wait(workspace + '?.id === ' + JSON.stringify(chats[1].id))
  assert.equal(await run("!!document.querySelector('.chat.conversation')"), true)
}
async function checkHome() {
  await wait(home)
  await wait(workspace + '?.id === null')
  const data = await run("window.studio.call('library')")
  assert.equal(data.current, last.id)
  assert.equal(data.chats.length, 2)
  assert.equal(await run("document.querySelectorAll('.welcome .brandMark circle').length"), 72)
  assert.equal(await run("document.querySelector('textarea[aria-label=Message]').value"), '')
  return run(home)
}
async function checkSidebar() {
  async function checkBrand(name) {
    assert.ok(
      await run(`(() => {
      const brand = document.querySelector('.sidebarBrand')
      const search = brand.querySelector('[title^="Search chats"]')
      return brand.scrollWidth <= brand.clientWidth &&
        search.getBoundingClientRect().right <= brand.getBoundingClientRect().right - 8
    })()`)
    )
    if (!process.env.STUDIO_SHOTS) return
    await delay(160)
    const width = await run('document.querySelector(".side").offsetWidth')
    const image = await win.webContents.capturePage({ x: 0, y: 0, width, height: 163 })
    fs.writeFileSync(path.join(process.env.STUDIO_SHOTS, name + '.png'), image.toPNG())
  }
  await checkBrand('OpenKey')
  const short = '.chatRow button[aria-label="hi"]'
  const transparent = 'rgba(0, 0, 0, 0)'
  const fill = (selector) => run(`getComputedStyle(document.querySelector('${selector}')).backgroundColor`)
  const width = await run(`document.querySelector('${short}').clientWidth`)
  await hover(win, short, 'ShortChat')
  assert.equal(await run(`document.querySelector('${short}').clientWidth`), width)
  assert.equal(await run(`document.querySelector('${short}').title`), '')
  const point = await run(`(() => {
    const r = document.querySelector('${short}').getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })()`)
  win.webContents.sendInputEvent({ type: 'mouseMove', ...point })
  await delay(600)
  assert.equal(await run("!!document.querySelector('.tabCard')"), false)
  await delay(150)
  await wait("!!document.querySelector('.tabCard')")
  assert.ok(
    await run(`document.querySelector('.tabCard').getBoundingClientRect().bottom <=
      document.querySelector('.composer').getBoundingClientRect().top`)
  )
  assert.notEqual(await fill('.chatRow:hover'), transparent)
  assert.equal(await fill(short), transparent)
  assert.equal(
    await run("getComputedStyle(document.querySelector('.chatRow:hover small')).visibility"),
    'hidden'
  )
  await hover(win, '.chatRow:hover .icon', 'Options')
  await wait("!document.querySelector('.tabCard')")
  assert.equal(await fill('.chatRow:hover .icon'), transparent)
  const original = await run("document.querySelector('.side').style.flexBasis")
  await run("document.querySelector('.side').style.flexBasis = '195px'")
  await checkBrand('OpenKey-narrow')
  await hover(win, '.chatRow button[aria-label="Last conversation"]', 'ClippedChat')
  await wait("!!document.querySelector('.tabCard')")
  assert.match(await run("document.querySelector('.tabCard').textContent"), /Last conversation/)
  await run(`window.dispatchEvent(new CustomEvent('notice',{detail:'Temporary notice'}))`)
  await wait("document.querySelector('.toast')?.textContent.includes('Temporary notice')")
  await delay(3100)
  assert.equal(await run("!!document.querySelector('.toast')"), false)
  await run(`window.dispatchEvent(new CustomEvent('notice',{detail:{message:'Persistent error',error:true}}))`)
  await wait("document.querySelector('.toast')?.getAttribute('role') === 'alert'")
  await delay(3100)
  assert.match(await run("document.querySelector('.toast').textContent"), /Persistent error/)
  await run(`document.querySelector('.toast [title="Dismiss"]').click()`)
  await wait("!document.querySelector('.toast')")
  await hover(win, '.project:has(.chatRow) .folder .grow', 'NarrowProject')
  assert.equal(await run(row + '.title'), '')
  assert.equal(await fill('.folder:hover .grow'), transparent)
  assert.deepEqual(
    await run(`[...document.querySelectorAll('.folder:hover .icon')].map(el => el.clientWidth)`),
    [22, 22]
  )
  assert.ok(
    await run(`[...document.querySelectorAll('.side nav button, .folder, .chatRow, .projects')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)`)
  )
  await run("document.querySelector('.side').style.flexBasis = " + JSON.stringify(original))
  const size = win.getSize()
  win.setSize(520, 660)
  await wait("!document.querySelector('.side')")
  await run('document.querySelector(\'header button[aria-label^="Toggle sidebar"]\').click()')
  await wait("document.querySelector('.side')")
  await checkBrand('OpenKey-drawer')
  await hover(win, short, 'Drawer')
  assert.ok(await run(`document.querySelector('.side').getBoundingClientRect().right <= innerWidth - 44`))
  win.setSize(...size)
  await wait("document.querySelector('.sideResize')")
}
async function test() {
  await ready.promise
  const greeting = await checkHome()
  await checkSidebar()
  await selectThread()
  await run(
    'localStorage.setItem("studio.workspace", JSON.stringify({...' +
      workspace +
      ', recent:' +
      JSON.stringify(chats.map((c) => c.id)) +
      '}))'
  )
  const loaded = once(win.webContents, 'did-finish-load')
  win.webContents.reload()
  await loaded
  assert.notEqual(await checkHome(), greeting)
  assert.equal(await run("document.querySelectorAll('.chatTabs').length"), 0)
  await selectThread()
  win.emit('focus')
  await delay(100)
  assert.equal(await run(workspace + '.id'), chats[1].id)
  await run("window.studio.call('hostState','keep',true)")
  // Keep synthetic hover tests isolated from the desktop cursor, then
  // exercise the real visible → hidden → visible transition.
  const initial = once(win, 'show')
  win.show = reveal
  win.show()
  await initial
  assert.equal(win.isVisible(), true)
  const hidden = once(win, 'hide')
  win.close()
  await hidden
  assert.ok(!win.isDestroyed())
  // A synthetic show event leaves the page hidden. Chromium then skips
  // intersection callbacks for saved media that scroll into the viewport.
  const shown = once(win, 'show')
  win.show()
  await shown
  await checkHome()
  await selectThread()
  win.emit('show')
  await delay(100)
  assert.equal(await run(workspace + '.id'), chats[1].id)
  await pictures.check({ dir, win, wait, run })
  assert.deepEqual(errors, [])
  console.log(
    'Passed fresh chat, last project, greeting rotation, tab recovery, focus and background reopen.'
  )
}
const timeout = setTimeout(() => app.exit(1), 30000)
app.once('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
require(path.join(source, 'main/index.cjs'))
test().then(
  () => app.quit(),
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
