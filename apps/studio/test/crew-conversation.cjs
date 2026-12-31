const { app, dialog } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')

const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-agent-chat-')))
const root = path.join(dir, 'Scout')
fs.mkdirSync(root)
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
const { Library } = require(path.join(source, 'main/library.cjs'))
const library = new Library(dir)
const project = library.open(root)
project.agent = 'agent-scout'
library.openChat()
library.data.current = project.id
const chats = ['First conversation', 'Second conversation', 'Third conversation'].map((title, index) => ({
  id: 'local-' + randomUUID(),
  title,
  project: project.id,
  updated: index + 1,
  model: 'studio-test',
}))
const child = {
  id: 'local-' + randomUUID(),
  title: 'Child activity',
  project: project.id,
  parent: chats[0].id,
  updated: 99,
  model: 'studio-test',
}
library.data.chats = [...chats, child]
library.save()
fs.writeFileSync(
  path.join(dir, 'crew.json'),
  JSON.stringify([
    {
      id: 'agent-scout',
      project: project.id,
      name: 'Scout',
      created: 1,
      instructions: '',
      model: 'studio-test',
      tags: [],
      full: false,
      daily: 0,
    },
  ])
)

let win
let reveal
const ready = Promise.withResolvers()
app.on('browser-window-created', (_event, window) => {
  if (win) {
    window.show = window.showInactive = () => {}
    return
  }
  win = window
  reveal = window.show.bind(window)
  window.show = window.showInactive = () => {}
  window.webContents.once('did-finish-load', ready.resolve)
})
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
app.on('quit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))

const run = (code) => win.webContents.executeJavaScript(code)
async function wait(expression) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await run('Boolean(' + expression + ')')) return
    await delay(50)
  }
  throw Error('Timed out on ' + expression + '\n' + (await run('document.body.innerText')))
}
async function click(selector) {
  const element = 'document.querySelector(' + JSON.stringify(selector) + ')'
  await wait(element + ' && !' + element + '.disabled')
  await run(element + '.click()')
}
async function test() {
  await ready.promise
  await wait('window.studio && document.querySelector(".agentRow")')
  reveal?.()
  await click('.agentRow')
  await wait('JSON.parse(localStorage.getItem("studio.workspace"))?.id === ' + JSON.stringify(chats[2].id))
  const data = await run('window.studio.call("library")')
  const conversations = data.chats.filter((chat) => chat.project === project.id && !chat.parent)
  assert.equal(conversations.filter((chat) => !chat.archived).length, 1)
  assert.equal(conversations.find((chat) => !chat.archived).id, chats[2].id)
  assert.ok(
    conversations
      .filter((chat) => chat.archived)
      .every((chat) => [chats[0].id, chats[1].id].includes(chat.id))
  )
  assert.equal(data.chats.find((chat) => chat.id === child.id).archived, undefined)
  await click('header [aria-label="Dark"]')
  await wait('document.documentElement.dataset.theme === "dark"')
  for (const title of ['Second conversation', 'First conversation']) {
    await click('[title^="Search chats"]')
    await wait('document.querySelector(".modal input")')
    await run(`(() => {
      const input = document.querySelector(".modal input")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(title)})
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })()`)
    const result = `Array.from(document.querySelectorAll(".modal button")).find(button => button.innerText.includes(${JSON.stringify(title)}))`
    await wait(result)
    await run(result + '.click()')
    await wait('!document.querySelector(".modal")')
  }
  await wait('JSON.parse(localStorage.getItem("studio.workspace"))?.recent.length === 3')
  assert.equal(await run('document.querySelectorAll(".chatTabs").length'), 0)
  assert.equal(await run('document.querySelectorAll(".chatRow").length'), 0)
  assert.equal(
    await run(
      'Array.from(document.querySelectorAll("aside nav button")).some((button) => button.innerText.includes("New chat"))'
    ),
    true
  )
  assert.equal(await run('document.querySelector("header b")?.textContent'), 'Scout')
  assert.equal(
    await run(
      'Array.from(document.querySelectorAll("button")).some((button) => button.innerText.startsWith("Tabs ·"))'
    ),
    false
  )
  await click('.agentRow')
  await wait('JSON.parse(localStorage.getItem("studio.workspace"))?.id === ' + JSON.stringify(chats[2].id))
  await click('header [title="Chat options"]')
  await wait('document.querySelector(".modal")')
  assert.equal(await run('!!document.querySelector(".modal input[name=title]")'), false)
  assert.equal(
    await run(
      'Array.from(document.querySelectorAll(".modal button")).some((button) => button.innerText.trim() === "Rename")'
    ),
    false
  )
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
  await wait('!document.querySelector(".modal")')
  const screenshot = await win.webContents.capturePage()
  fs.writeFileSync('/home/ubuntu/shots/s5-agent.png', screenshot.toPNG())
  await click('aside nav button')
  await wait('document.querySelector(".folder.chosen")?.innerText.includes("No folder")')
  const afterNewChat = await run('window.studio.call("library")')
  assert.equal(afterNewChat.projects.find((row) => row.id === afterNewChat.current)?.noFolder, true)
  console.log('Opening Scout selects its kept conversation; agent projects show no chat tabs or list.')
}

require(path.join(source, 'main/index.cjs'))
test()
  .then(
    () => 0,
    (error) => {
      console.error(error)
      return 1
    }
  )
  .then((code) => app.exit(code))
