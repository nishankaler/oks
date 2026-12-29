// Simulate an old inaccessible Studio login and a matching terminal model.
// No actual account, macOS secret, website or paid request is used.
const { app, dialog, nativeTheme, shell } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { completion } = require('./chat-fixture.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-session-ui-'))
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
const project = path.join(dir, 'Sample website')
fs.mkdirSync(project)
fs.writeFileSync(path.join(project, 'main.js'), 'console.log(42)')
fs.writeFileSync(path.join(project, 'styles.css'), 'p { color: blue }')
process.argv.push('--project=' + project)
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { Models } = require(source + '/main/models.cjs')
const { CliModels } = require(source + '/main/cli-models.cjs')
const { SessionStore } = require(source + '/main/account-sync.cjs')
const model = 'qwen4-max-uncensored',
  prefix = 'openkey_p1.abcdefgh'
fs.writeFileSync(
  path.join(dir, 'openkey-keys.json'),
  JSON.stringify([
    {
      id: 'key-old',
      purchase: 'fixture',
      model,
      label: 'OpenKey',
      sessionOnly: true,
      secret: null,
    },
  ])
)
const file = path.join(dir, 'models.json')
fs.writeFileSync(file, JSON.stringify([{ model, saved: true, prefix }]), { mode: 0o600 })
let reads = 0,
  requests = 0
const original = Models.prototype.list
Models.prototype.list = function () {
  this.cli ??= new CliModels(file, () => {
    reads++
    return Buffer.from(prefix + 'z'.repeat(80))
  })
  return original.call(this)
}
SessionStore.prototype.exists = () => true
SessionStore.prototype.read = () => {
  throw Error('previous build')
}
shell.openExternal = () => assert.fail('unexpected browser login')
dialog.showErrorBox = (_, error) => {
  console.error(error)
  app.exit(1)
}
require(source + '/main/library.cjs').gh = async () => 'fixture'
const first = 'Start with the main JavaScript file.'
const final = ' Then review the styles.'
const note = 'Checking the project structure to find the website’s entry point.'
const list = '{"studio":"list","path":"."}'
let writeAnswer, finish
// Keep the OpenCode event stream on the real loopback transport.
require(path.join(source, 'main/engine/runtime.cjs'))
global.fetch = async (url, options) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  assert.equal(JSON.parse(options.body).model, model)
  assert.equal(options.headers.Authorization, 'Bearer ' + prefix + 'z'.repeat(80))
  requests++
  // Replay the exact duplicate shape seen on Astra with a real local project.
  if (requests === 2) return Response.json({ choices: [{ message: { content: list + list } }] })
  if (requests === 3) return completion({ studio: 'list', path: '.' })
  if (requests === 4) {
    const { messages } = JSON.parse(options.body)
    assert.equal(messages.at(-2).tool_calls.length, 1)
    assert.equal(messages.at(-2).tool_calls[0].function.name, 'read')
    assert.match(messages.at(-1).content, /main\.js/)
    assert.match(messages.at(-1).content, /styles\.css/)
    assert.ok(!JSON.stringify(messages).includes(note))
    return Response.json({
      choices: [{ message: { content: 'The project contains `main.js` and `styles.css`.' } }],
    })
  }
  const chunk = (delta) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (s) => controller.enqueue(new TextEncoder().encode(s))
        send(chunk({ reasoning_summary: note.slice(0, 15), reasoning_content: 'private' }))
        send(chunk({ reasoning_summary: note.slice(15) }))
        writeAnswer = () => send(chunk({ content: first }))
        finish = () => {
          send(chunk({ content: final }) + 'data: [DONE]\n\n')
          controller.close()
        }
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } }
  )
}
const ready = Promise.withResolvers(),
  errors = []
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.once('browser-window-created', (_, win) => {
  win.show = win.showInactive = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.once('did-finish-load', () => ready.resolve(win))
})
async function run() {
  const win = await ready.promise
  nativeTheme.themeSource = 'dark'
  win.setSize(1170, 780)
  const evaluate = (code) => win.webContents.executeJavaScript(code)
  const wait = async (code) => {
    for (let i = 0; i < 180; i++) {
      if (await evaluate('!!(' + code + ')')) return
      await delay(30)
    }
    throw Error('Timeout ' + code + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors)
  }
  const shot = async (name) => {
    if (!process.env.STUDIO_TEST_PREVIEWS) return
    await delay(200)
    fs.writeFileSync(
      path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
      (await win.webContents.capturePage()).resize({ width: 1100 }).toPNG()
    )
  }
  const use = '[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Use OpenKey CLI")'
  await wait(use)
  assert.equal(reads, 0)
  await evaluate(
    `{const el=document.querySelector("textarea[aria-label=Message]");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Where should I start?');el.dispatchEvent(new Event('input',{bubbles:true}))}`
  )
  await shot('Recovery')
  await evaluate(use + '.click()')
  await wait('document.querySelector("select[aria-label=Model]")?.value.startsWith("cli-")')
  await wait('document.querySelector("textarea[aria-label=Message]").value === "Where should I start?"')
  await wait('localStorage.getItem("preferredModel")?.startsWith("cli-")')
  assert.equal(requests, 0)
  const start = Date.now()
  await evaluate('document.querySelector(\'button[title="Send message"]\').click()')
  await wait(
    'document.querySelector(".modelSummary[open] .summaryText")?.textContent === ' + JSON.stringify(note)
  )
  const elapsed = Date.now() - start
  assert.equal(await evaluate('document.querySelectorAll(".activity").length'), 1)
  assert.equal(await evaluate('!!document.querySelector(".agentMsg")'), false)
  assert.ok(!(await evaluate('document.body.innerText.includes("private")')))
  await shot('Thinking')
  writeAnswer()
  await wait('document.querySelector(".agentMsg.live")?.innerText.includes(' + JSON.stringify(first) + ')')
  await wait('!document.querySelector(".modelSummary").open')
  finish()
  await wait(
    'document.querySelector(".agentMsg:not(.live)")?.innerText.includes(' +
      JSON.stringify(first + final) +
      ')'
  )
  await wait('document.querySelector(\'.activityToggle[aria-expanded="false"]\')')
  await evaluate('document.querySelector(".activityToggle").click()')
  await wait('document.querySelectorAll(".modelSummary").length === 1')
  await evaluate('document.querySelector(".modelSummary summary").click()')
  await wait('document.querySelector(".modelSummary").open')
  assert.equal(await evaluate('document.querySelector(".modelSummary .summaryText").innerText'), note)
  assert.equal(reads, 1)
  assert.equal(requests, 1)
  assert.doesNotMatch(
    await evaluate('document.body.innerText'),
    /Received null|macOS needs permission|Unlock model/
  )
  assert.deepEqual(errors, [])
  await shot('Terminal-model')
  await evaluate('document.querySelector(".modelSummary summary").click()')
  async function listFiles() {
    await evaluate(
      `{const el=document.querySelector("textarea[aria-label=Message]");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'List the project files.');el.dispatchEvent(new Event('input',{bubbles:true}))}`
    )
    await wait(`document.querySelector('button[title="Send message"]:enabled')`)
    await evaluate(`document.querySelector('button[title="Send message"]').click()`)
  }
  await listFiles()
  await wait('document.body.innerText.includes("No action was taken.")')
  assert.equal(requests, 2)
  assert.equal(await evaluate('document.querySelectorAll(".activityToggle").length'), 1)
  await listFiles()
  await wait('document.body.innerText.includes("The project contains")')
  assert.equal(requests, 4)
  await wait('document.querySelectorAll(".activityToggle").length === 2')
  assert.equal(
    await evaluate('document.querySelectorAll(\'.activityToggle[aria-expanded="true"]\').length'),
    1
  )
  await evaluate('document.querySelectorAll(".activityToggle")[1].click()')
  await wait('document.querySelector(".activitySteps .toolActivity")')
  assert.equal(await evaluate('document.querySelectorAll(".modelSummary").length'), 1)
  assert.equal(await evaluate('document.querySelectorAll(".action:not(.modelSummary)").length'), 1)
  await evaluate('document.querySelector(".action:not(.modelSummary) summary").click()')
  assert.doesNotMatch(await evaluate('document.body.innerText'), /"studio"|invalid actions/)
  await shot('Action-once')
  assert.deepEqual(errors, [])
  console.log(
    'Restored draft, streamed a live summary in a single request within ' +
      elapsed +
      ' ms, verified independent activity groups, ignored plain text commands and ran one structured action.'
  )
}
const timeout = setTimeout(() => app.exit(1), 40000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
require(source + '/main/index.cjs')
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
