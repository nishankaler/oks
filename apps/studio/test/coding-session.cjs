// A multi-turn session with the real renderer, OpenCode, workspace and HTTP transport.
// Hold the loopback provider at each step so clicks never depend on the speed of a model.
const { app, dialog, shell } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { messageFor } = require('./chat-fixture.cjs')

const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-coding-')))
process.env.STUDIO_DATA_DIR = process.env.HOME = dir
process.env.SHELL = '/bin/sh'
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const { Library } = require(path.join(source, 'main/library.cjs'))
const { Models } = require(path.join(source, 'main/models.cjs'))
const { Queue } = require(path.join(source, 'main/queue.cjs'))
const library = new Library(dir)
const root = path.join(dir, 'Timer')
const other = path.join(dir, 'Notes')
fs.mkdirSync(root)
fs.mkdirSync(other)
library.open(other)
library.open(root)
const file = path.join(root, 'index.html')
fs.writeFileSync(
  file,
  '<title>Timer</title><h1>15:00</h1><button onclick="this.innerText=\'Pause\'">Start</button>'
)
fs.writeFileSync(
  path.join(root, 'timer.test.cjs'),
  [
    "const test = require('node:test')",
    "const assert = require('node:assert/strict')",
    "const html = require('node:fs').readFileSync('index.html','utf8')",
    "test('duration',()=>assert.match(html, /25:00/))",
    "test('button',()=>assert.match(html, /Start/))",
  ].join('\n')
)

const requests = []
const provider = http.createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions')
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  const { messages, model } = JSON.parse(body)
  assert.equal(model, 'coding-fixture')
  requests.push({ messages, res })
})
Models.prototype.list = () => [{ id: 'provider-session', model: 'coding-fixture', label: 'Local' }]
Models.prototype.read = () => ({
  model: 'coding-fixture',
  base: 'http://127.0.0.1:' + provider.address().port + '/v1',
  key: 'fixture',
  protocol: 'chat',
})
const ready = Promise.withResolvers()
const errors = []
let win
app.on('browser-window-created', (_, window) => {
  window.show = window.showInactive = () => {}
  if (win) return
  win = window
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.once('did-finish-load', ready.resolve)
})
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
shell.openExternal = () => assert.fail('No external links expected')
const run = (code) => win.webContents.executeJavaScript(code)
const el = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
const input = el('textarea[aria-label=Message]')
async function wait(check, label) {
  for (let i = 0; i < 250; i++) {
    if (typeof check === 'string' ? await run('!!(' + check + ')') : await check()) return
    await delay(30)
  }
  throw Error((label || check) + '\n' + (await run('document.body.innerText')) + '\n' + errors.join('\n'))
}
async function click(selector) {
  const element = el(selector)
  await wait(element + ' && !' + element + '.disabled', selector)
  await run(element + '.click()')
}
async function queueMessage() {
  const button = el('[title="Queue message"]')
  await wait(button + ' && !' + button + '.disabled')
  const point = await run(`(() => {
    const box = ${button}.getBoundingClientRect()
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
  })()`)
  for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
    win.webContents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
  }
  await wait('!' + input + '.value && ' + el('.queue'))
  assert.ok(await run('document.activeElement===' + input), 'Queue should leave the composer focused')
}
async function type(text) {
  await wait(input + ' && !' + input + '.readOnly && !' + input + '.value', 'Idle composer')
  await run(input + '.focus()')
  await win.webContents.insertText(text)
  await wait(input + '.value === ' + JSON.stringify(text))
}
async function enter(text) {
  await type(text)
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
  await wait('!' + input + '.value', 'Enter should submit ' + text)
}
let seen = 0
async function next(expected) {
  await wait(() => requests.length > seen, 'Waiting for ' + expected)
  const { messages, res } = requests[seen++]
  assert.match(JSON.stringify(messages.at(-1).content), expected)
  return res
}
function finish(res, reply) {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: messageFor(reply) }] }))
}
function stream(res, content) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + '\n\n')
}
const preview = () =>
  win.contentView.children.find(
    (v) => v.getVisible() && v.webContents?.getURL().startsWith('http://127.0.0.1:')
  )?.webContents
async function done(answer) {
  await wait(
    el('.messages') + '?.innerText.includes(' + JSON.stringify(answer) + ') && !' + el('[title=Stop]'),
    answer
  )
}
// Hold one submission before acceptance, e.g. while model access refreshes.
function holdNextSend() {
  const gate = Promise.withResolvers()
  const original = Queue.prototype.send
  Queue.prototype.send = async function (options) {
    Queue.prototype.send = original
    await gate.promise
    return original.call(this, options)
  }
  return gate
}
async function test() {
  await ready.promise
  win.setContentSize(1350, 850)
  await wait(el('.home textarea'))
  await wait(
    async () => await preview()?.executeJavaScript('document.querySelector("h1")?.innerText==="15:00"'),
    'Initial preview'
  )
  await run(`localStorage.setItem('studio.prefs', JSON.stringify({followUp:'steer'}))
    window.dispatchEvent(new StorageEvent('storage',{key:'studio.prefs'}))`)
  await enter('Make the timer 25 minutes')
  const first = await next(/25 minutes/)
  await type('Test the button afterwards')
  await queueMessage()
  assert.ok(
    await run(el('.queue') + '?.innerText.includes("Test the button afterwards")'),
    'Queue must override the steer preference'
  )
  assert.equal(requests.length, 1)
  await enter('Add a reset later')
  await wait('document.querySelectorAll(".queue span.grow").length === 2')
  await click('[title="Move message down"]')
  await wait(el('.queue span.grow') + '?.innerText==="Add a reset later"')
  await click('[title="Remove queued message"]')
  await wait('document.querySelectorAll(".queue span.grow").length === 1')
  finish(first, { studio: 'replace', path: 'index.html', before: '15:00', after: '25:00' })
  await wait(el('.approval') + '?.innerText.includes("index.html")')
  assert.match(fs.readFileSync(file, 'utf8'), /15:00/)
  await click('.approval .primary')
  finish(await next(/./), 'Updated the timer.')
  const second = await next(/Test the button afterwards/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /Add a reset later/)
  await wait(
    async () => await preview()?.executeJavaScript('document.querySelector("h1")?.innerText==="25:00"'),
    'Live edited preview'
  )
  await click('.liveSizes [aria-label=Phone]')
  await wait(async () => await preview()?.executeJavaScript('innerWidth===390'), 'Phone width')
  assert.equal(
    await preview().executeJavaScript(
      'document.querySelector("button").click(); document.querySelector("button").innerText'
    ),
    'Pause'
  )
  finish(second, { studio: 'run', argv: 'node --test --test-reporter=tap timer.test.cjs' })
  await wait(el('.approval') + '?.innerText.includes("timer.test.cjs")')
  await click('.approval .primary')
  finish(await next(/# pass 2/), 'The button works.')
  await done('The button works.')
  assert.equal(await run('document.querySelectorAll(".activityToggle[aria-expanded=false]").length'), 2)
  assert.doesNotMatch(await run(el('.messages') + '.innerText'), /timer\.test\.cjs|# pass 2/)
  await run('document.querySelectorAll(".activityToggle")[1].click()')
  await wait(el('.checkUpdate.passed') + '?.innerText.includes("2 tests passed")')
  await click('.checkUpdate.passed')
  await wait(el('.commandDetails') + '?.innerText.includes("# pass 2")')
  console.log(
    'Passed explicit queue, reorder, remove, real approved edits, live phone preview, tests and nested activity.'
  )

  await enter('Change it to 45 minutes')
  const stale = await next(/45 minutes/)
  await wait(input + '.placeholder.includes("Steer")')
  await enter('Actually leave it at 25')
  await wait(el('.messages') + '?.innerText.includes("Actually leave it at 25")')
  finish(stale, { studio: 'replace', path: 'index.html', before: '25:00', after: '45:00' })
  finish(await next(/Actually leave it at 25/), 'Kept it at 25.')
  await done('Kept it at 25.')
  assert.match(fs.readFileSync(file, 'utf8'), /25:00/)
  assert.equal(await run('!!' + el('.approval')), false)
  console.log('Passed in-flight steer without stale edit.')
  await run(`localStorage.removeItem('studio.prefs')
    window.dispatchEvent(new StorageEvent('storage',{key:'studio.prefs'}))`)
  await enter('Review the timer')
  const reviewing = await next(/Review the timer/)
  await wait(input + '.placeholder.includes("Queue")')
  await enter('Keep the current timer. '.repeat(10) + 'Only check the button.')
  await wait(el('.queue') + '?.innerText.includes("Keep the current timer")')
  await type('Explore alternatives')
  await click('.queue [title="Steer current reply with this message"]')
  await wait('!' + el('.queue'))
  assert.equal(await run(input + '.value'), 'Explore alternatives')
  finish(reviewing, 'Reviewing the whole timer.')
  finish(await next(/Only check the button/), 'Button checked.')
  await done('Button checked.')
  assert.equal(requests.length, seen)
  console.log('Passed default queue and steering the entire queued message without touching the draft.')
  await click('[title="Send message"]')
  const slow = await next(/Explore alternatives/)
  stream(slow, 'Comparing options')
  await wait(el('.agentMsg.live') + '?.innerText.includes("Comparing options")')
  await type('Keep this for later')
  await queueMessage()
  await wait(el('.queue') + '?.innerText.includes("Keep this for later")')
  await click('button[title=Stop]')
  await wait(() => slow.destroyed, 'Abort provider request')
  await wait(el('.queue') + '?.innerText.includes("Queue paused")')
  await wait('!' + el('[title=Stop]'))
  assert.equal(requests.length, seen)
  await click('[title="Edit queued message"]')
  await wait(input + '.value==="Keep this for later"')
  await win.webContents.insertText(' with shortcuts')
  await wait(input + '.value.endsWith(" with shortcuts")')
  await click('[title="Send message"]')
  finish(await next(/Keep this for later with shortcuts/), 'Shortcuts noted.')
  await done('Shortcuts noted.')
  console.log('Passed stop mid-stream, actual provider disconnect, pause, edit and resend.')

  await enter('Review the timer')
  const timer = await next(/Review the timer/)
  await type('My timer draft')
  await click('[title="New chat in Notes"]')
  await wait(el('.home textarea') + '?.value==="" && !' + el('.livePane'))
  await enter('Outline the notes')
  const notes = await next(/Outline the notes/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /Make the timer|My timer draft/)
  await type('My notes draft')
  finish(timer, 'Timer reviewed.')
  finish(notes, 'Notes outlined.')
  await done('Notes outlined.')
  assert.equal(await run(input + '.value'), 'My notes draft')
  assert.doesNotMatch(await run(el('.messages') + '.innerText'), /Timer reviewed/)
  await click('.chatRow button[aria-label="Make the timer 25 minutes"]')
  await done('Timer reviewed.')
  await wait(input + '.value==="My timer draft"')
  await wait(
    async () => await preview()?.executeJavaScript('document.querySelector("h1")?.innerText==="25:00"'),
    'Preview after project switch'
  )
  assert.doesNotMatch(await run(el('.messages') + '.innerText'), /Notes outlined/)
  await click('.chatRow button[aria-label="Outline the notes"]')
  await wait(input + '.value==="My notes draft" && !' + el('.livePane'))
  assert.equal(requests.length, seen)
  console.log('Passed simultaneous projects, background completion, separate drafts, context and preview.')

  await click('[title="New chat in Notes"]')
  await wait(el('.home textarea') + '?.value===""')
  const gate = holdNextSend()
  await enter('Write a headline')
  await wait(el('.userMsg') + '?.innerText.includes("Write a headline")')
  await type('Also add a date')
  gate.resolve()
  finish(await next(/Write a headline/), 'Headline added.')
  await done('Headline added.')
  assert.equal(await run(input + '.value'), 'Also add a date', 'Preserve typing during first send')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /Also add a date/)
  console.log('Passed immediate follow-up typing across first message acceptance.')

  const failure = holdNextSend()
  await click('[title="Send message"]')
  await type('Use today')
  await click('[title="New chat in Timer"]')
  await wait(el('.home textarea') + '?.value===""')
  await enter('Check the duration')
  finish(await next(/Check the duration/), 'Still 25.')
  await done('Still 25.')
  failure.reject(Error('Simulated rejection.'))
  await wait('document.body.innerText.includes("Saved drafts")')
  assert.equal(await run(input + '.value'), '')
  await click('.chatRow button[aria-label="Write a headline"]')
  await wait(input + '.value==="Also add a date"')
  await click('[title="Send message"]')
  finish(await next(/Also add a date/), 'Date added.')
  await done('Date added.')
  await type('/pop')
  await wait(el('.palette [aria-selected="true"] strong') + '?.innerText==="/pop"')
  await click('.palette [aria-selected="true"]')
  await wait(input + '.value==="Use today"')
  assert.equal(requests.length, seen)
  console.log('Passed independent pending sends, rejection, retry and follow-up recovery.')

  await click('[title="Send message"]')
  const interrupted = await next(/Use today/)
  stream(interrupted, 'Checking the date')
  await wait(el('.agentMsg.live') + '?.innerText.includes("Checking the date")')
  await type('Show me the result')
  await queueMessage()
  interrupted.destroy()
  await wait(el('.messages .error') + '?.innerText.includes("connection to the model dropped")')
  await wait(el('.queue') + '?.innerText.includes("Queue paused")')
  assert.equal(requests.length, seen)
  await click('.queue button.link')
  finish(await next(/Show me the result/), 'Here is the result.')
  await done('Here is the result.')
  assert.equal(await run('!!' + el('.messages .error, .queue')), false)
  assert.equal(requests.length, seen)
  console.log('Passed dropped stream, paused queue and explicit resume without replay.')
  assert.deepEqual(errors, [])
}
provider.listen(0, '127.0.0.1')
require(path.join(source, 'main/index.cjs'))
const timeout = setTimeout(() => {
  console.error('Session timed out')
  app.exit(1)
}, 90000)
app.on('quit', () => {
  clearTimeout(timeout)
  provider.close()
  provider.closeAllConnections()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
test().then(
  () => app.exit(0),
  (err) => {
    console.error(err)
    app.exit(1)
  }
)
