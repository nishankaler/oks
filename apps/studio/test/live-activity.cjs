// Real Electron UI, OpenCode engine and terminal. No account or paid calls.
const { app, dialog, nativeTheme } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { completion, toolCall } = require('./chat-fixture.cjs')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-activity-')))
process.env.STUDIO_DATA_DIR = process.env.HOME = dir
const root = path.join(dir, 'Website')
fs.mkdirSync(path.join(root, '.agents/skills'), { recursive: true })
fs.writeFileSync(path.join(root, '.agents/skills/verify.md'), 'Private skill content')
fs.writeFileSync(path.join(root, 'index.js'), 'const version = 1')
fs.writeFileSync(
  path.join(root, 'verify.test.cjs'),
  [
    "const test = require('node:test')",
    "console.log('Checking index.js…')",
    "test('entry point loads', () => require('./index.js'))",
    "test('delayed check', () => require('node:timers/promises').setTimeout(2200))",
  ].join('\n')
)
process.argv.push('--project=' + root)
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
Vault.prototype.list = () => [{ id: 'key-test', model: 'studio-test', label: 'Test' }]
Vault.prototype.read = () => ({ model: 'studio-test', key: 'openkey_p1.' + 'x'.repeat(80) })
require(path.join(source, 'main/engine/runtime.cjs'))
const tools = [
  { studio: 'skill', id: 'Project/.agents/skills/verify.md' },
  { studio: 'read', path: 'index.js' },
  {
    content: 'I found the entry point. I’ll run both checks to verify it loads.',
    tool_calls: [toolCall({ studio: 'run', argv: 'node --test --test-reporter=tap verify.test.cjs' })],
  },
]
let requests = 0
let release
global.fetch = async (url) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  requests++
  if (tools.length) return completion(tools.shift())
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (delta) =>
          controller.enqueue(Buffer.from('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'))
        send({ reasoning_summary: 'Checking the result ', reasoning_content: 'private reasoning' })
        send({ reasoning_summary: 'against the project requirements.' })
        release = () => {
          for (const content of ['The ', 'checks ', 'passed.']) send({ content })
          controller.enqueue(Buffer.from('data: [DONE]\n\n'))
          controller.close()
        }
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}
const ready = Promise.withResolvers()
const errors = []
app.once('browser-window-created', (_, w) => {
  w.show = w.showInactive = () => {}
  w.webContents.setBackgroundThrottling(false)
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  w.webContents.once('did-finish-load', () => ready.resolve(w))
})
dialog.showErrorBox = (_, message) => {
  console.error(message)
  app.exit(1)
}
async function test() {
  const win = await ready.promise
  win.setSize(1170, 790)
  nativeTheme.themeSource = 'dark'
  const run = (code) => win.webContents.executeJavaScript(code)
  async function wait(expr) {
    for (let i = 0; i < 240; i++) {
      if (await run(expr)) return
      await delay(40)
    }
    throw Error(expr + '\n' + (await run('document.body.innerText')) + '\n' + errors.join('\n'))
  }
  async function shot(name) {
    if (!process.env.STUDIO_TEST_PREVIEWS) return
    await delay(160)
    const page = await win.webContents.capturePage()
    fs.writeFileSync(
      path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
      page.resize({ width: 1100 }).toPNG()
    )
  }
  await wait('!!document.querySelector(".home textarea")')
  // Model a focused, visible composer without taking the developer's keyboard focus.
  await run(
    `Object.defineProperty(document,'hidden',{value:false});document.hasFocus=()=>true;window.dispatchEvent(new Event("focus"))`
  )
  await wait('window.studio.call("engineStatus").then(s=>s.running)')
  assert.equal(requests, 0)
  await run(`{
    const e=document.querySelector('textarea[aria-label=Message]')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Check the project with the verify skill.')
    e.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  await wait('!!document.querySelector(\'[title="Send message"]:enabled\')')
  await run('document.querySelector(\'[title="Send message"]\').click()')
  for (const text of ['Load skill', 'verify.test.cjs']) {
    await wait('document.querySelector(".approval")?.innerText.includes(' + JSON.stringify(text) + ')')
    await run('document.querySelector(".approval .primary").click()')
  }
  await wait('!!document.querySelector(".commandActivity.running .checkUpdate")')
  assert.equal(await run('!!document.querySelector(".turnActivity")'), false)
  const output = await run('document.body.innerText')
  await wait('document.querySelector(".progressUpdate")?.innerText.includes("I found the entry point.")')
  await wait('document.querySelector(".checkUpdate.running")?.innerText.includes("Running tests")')
  assert.equal(await run('document.querySelectorAll(".checkUpdate.passed").length'), 0)
  assert.match(output, /Loaded skill\s+verify/)
  assert.match(output, /Read\s+index.js/)
  assert.equal(
    await run('document.querySelector(".toolHeader .activity")?.getAttribute("aria-label")'),
    'Running command'
  )
  assert.doesNotMatch(output, /Private skill content|Passed|verify\.test\.cjs|Checking index\.js/)
  assert.equal(await run('document.querySelector(".commandActivity").open'), false)
  assert.equal(
    await run('!!document.querySelector(".commandActivity pre, .commandActivity [title]")'),
    false
  )
  assert.equal(requests, 3)
  await shot('Running')
  await run('document.querySelector(".commandActivity .checkUpdate").click()')
  await wait(
    'document.querySelector(".commandActivity[open] pre")?.innerText.includes("Checking index.js")'
  )
  assert.match(await run('document.querySelector(".commandActivity code").innerText'), /verify\.test\.cjs/)
  await run('document.querySelector(".commandActivity summary").click()')
  await wait('!document.querySelector(".commandActivity pre")')
  await wait('document.querySelector(".modelSummary[open]")?.innerText.includes("project requirements.")')
  await wait('document.querySelector(".checkUpdate.passed")?.innerText === "2 tests passed."')
  assert.match(
    await run('document.querySelector(".modelSummary .activity").innerText'),
    /Thinking\s+Step 4/
  )
  assert.equal(await run('document.querySelectorAll(".activity").length'), 1)
  assert.doesNotMatch(await run('document.body.innerText'), /private reasoning/i)
  assert.doesNotMatch(await run('document.body.innerText'), /Exit 0|verify\.test\.cjs|Checking index\.js/)
  await shot('Thinking')
  release()
  await wait(
    'document.querySelector(".agentMsg:not(.live):not(.progressUpdate)")?.innerText.includes("The checks passed.")'
  )
  await wait('!document.querySelector(".activity, .toolActivity.running, .modelSummary[open]")')
  await wait('!!document.querySelector(\'.activityToggle[aria-expanded="false"]\')')
  assert.equal(await run('document.querySelectorAll(".turnActivity").length'), 1)
  assert.match(await run('document.querySelector(".activityToggle").innerText'), /^Worked for \d+s$/)
  assert.equal(
    await run('!!document.querySelector(".toolActivity, .progressUpdate, .modelSummary")'),
    false
  )
  assert.match(await run('document.querySelector(".messages").innerText'), /The checks passed\./)
  await shot('Collapsed')
  await run('document.querySelector(".activityToggle").click()')
  await wait(
    'document.querySelector(".activitySteps .checkUpdate.passed")?.innerText === "2 tests passed."'
  )
  const shown = await run('document.querySelector(".activitySteps").innerText')
  assert.match(
    shown,
    /Loaded skill\s+verify.*Read\s+index.js.*I found the entry point.*2 tests passed.*Model summary/s
  )
  assert.doesNotMatch(shown, /The checks passed|verify\.test\.cjs|Checking index\.js/)
  await shot('Expanded')
  await run('document.querySelector(".checkUpdate.passed").click()')
  await wait('document.querySelector(".toolActivity[open] pre")?.innerText.includes("# pass 2")')
  assert.match(await run('document.querySelector(".commandActivity").innerText'), /Exit 0/)
  await shot('Finished')
  await run('document.querySelector(".activityToggle").click()')
  await wait('!document.querySelector(".commandDetails")')
  assert.match(await run('document.querySelector(".messages").innerText'), /The checks passed\./)
  await run('window.dispatchEvent(new Event("jump"))')
  const match =
    '[...document.querySelectorAll(".jumpList button")].find(b => b.innerText.includes("I found the entry point"))'
  await wait('!!' + match)
  await run(match + '.click()')
  await wait(
    'document.querySelector(".activitySteps .progressUpdate")?.innerText.includes("I found the entry point")'
  )
  assert.equal(await run('!!document.querySelector(".commandDetails")'), false)
  assert.deepEqual(errors, [])
  assert.equal(requests, 4)
  console.log(
    'Passed warmup, same-request updates, real Node test counts, skills, summaries, approvals and final output.'
  )
}
require(source + '/main/index.cjs')
const timer = setTimeout(() => app.exit(1), 45000)
test()
  .then(
    () => app.exit(0),
    (err) => {
      console.error(err)
      app.exit(1)
    }
  )
  .finally(() => clearTimeout(timer))
app.on('quit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
