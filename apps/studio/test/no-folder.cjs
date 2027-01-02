// Exercise a clean app profile and the real renderer with a simulated gateway.
const { app, dialog, nativeTheme } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chat-')))
const root = path.join(dir, 'Project')
fs.mkdirSync(root)
if (process.env.STUDIO_TEST_CALCULATOR === '1') {
  fs.mkdirSync(path.join(dir, 'Personal'))
  fs.writeFileSync(path.join(dir, 'Personal', 'AGENTS.md'), 'Keep answers concise.')
}
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
require(path.join(source, 'main/engine/runtime.cjs'))
const { messageFor } = require('./chat-fixture.cjs')
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
Vault.prototype.list = () => [
  { id: 'key-test', model: 'studio-test', label: 'Test' },
  { id: 'alternate', model: 'studio-alt', label: 'Alternate' },
  {
    id: 'long-model',
    model: 'studio-a-very-long-model-name-that-must-be-ellipsized',
    label: 'Long fixture key model with a very long display name that should ellipsize',
  },
]
Vault.prototype.read = (id) => ({
  model:
    id === 'alternate'
      ? 'studio-alt'
      : id === 'long-model'
        ? 'studio-a-very-long-model-name-that-must-be-ellipsized'
        : 'studio-test',
  key: 'openkey_p1.' + 'x'.repeat(80),
})
Vault.prototype.verify = async function (id) {
  return this.read(id)
}
const replies = [
  { studio: 'read', path: 'sample.txt' },
  { studio: 'run', argv: ['echo', 'unexpected'] },
  'Hello from chat.',
  'Follow-up complete.',
]
const prompts = []
const followUp = Promise.withResolvers()
global.fetch = async (url, options) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  prompts.push(JSON.parse(options.body).messages)
  const value = replies.shift()
  assert.ok(value, 'Unexpected model request')
  if (value === 'Follow-up complete.') await followUp.promise
  return Response.json({
    choices: [{ message: messageFor(value) }],
  })
}
require('./marketplace-plugins.cjs').install()
let win
let reveal
const ready = Promise.withResolvers(),
  errors = []
app.on('browser-window-created', (_e, w) => {
  if (win) {
    w.show = () => {}
    return
  }
  win = w
  reveal = w.show.bind(w)
  w.show = () => {}
  w.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message)
  })
  w.webContents.once('did-finish-load', ready.resolve)
})
dialog.showMessageBox = async () => ({ response: 1 })
dialog.showMessageBoxSync = () => 1
dialog.showErrorBox = (title, msg) => {
  console.error(title, msg)
  app.exit(1)
}
let folderPrompts = 0
dialog.showOpenDialog = async () => {
  folderPrompts++
  return { filePaths: [root], canceled: false }
}
const run = (code) => win.webContents.executeJavaScript(code)
const el = (sel) => 'document.querySelector(' + JSON.stringify(sel) + ')'
async function wait(expr) {
  for (let i = 0; i < 220; i++) {
    if (await run('Boolean(' + expr + ')')) return
    await delay(50)
  }
  throw Error(
    'Timeout on ' + expr + '\n' + (await run('document.body.innerText')) + '\n' + errors.join('\n')
  )
}
async function click(sel) {
  await wait(el(sel) + ' && !' + el(sel) + '.disabled')
  await run(el(sel) + '.click()')
}
async function set(value, sel = 'textarea[aria-label=Message]') {
  await wait(el(sel))
  await run(
    '{const e=' +
      el(sel) +
      ';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,' +
      JSON.stringify(value) +
      ');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));}'
  )
}
async function screenshot(name) {
  if (!process.env.STUDIO_TEST_PREVIEWS) return
  if (name === 's1-composer') {
    reveal?.()
    reveal = null
  }
  if (name.startsWith('plugin-catalog')) {
    await delay(850)
  }
  win.webContents.invalidate()
  await delay(300)
  const shot = await win.webContents.capturePage()
  fs.writeFileSync(
    path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
    shot.resize({ width: 1120 }).toPNG()
  )
}
async function mouse(type, point) {
  if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type,
    ...point,
    button: 'left',
    clickCount: 1,
  })
}
const has = (s) => 'document.body.innerText.includes(' + JSON.stringify(s) + ')'
async function command(name, prefix = '') {
  await set(prefix + '/' + name)
  await wait(el('.palette [aria-selected="true"] strong') + '?.innerText==="/' + name + '"')
  await click('.palette [aria-selected="true"]')
}

const studio = (name, ...args) => run('window.studio.call(...' + JSON.stringify([name, ...args]) + ')')
async function test() {
  await ready.promise
  nativeTheme.themeSource = 'light'
  await run('window.addEventListener("error", e => console.error(e.error?.stack || e.message))')
  await wait(el('.modelLabel') + '?.getAttribute("aria-valuetext")==="Default"')
  await wait(el('textarea[aria-label=Message]'))
  await wait(has('No folder · Open folder'))
  // Mode changes must leave the same input, selection and Auto route in place.
  // Temporary replies must never create a Library entry or call the model for arithmetic.
  {
    const mode = 'button[aria-label="Temporary chat"]'
    const original = await studio('library')
    await set('ordinary draft')
    await run(`window.testInput = document.querySelector('textarea[aria-label=Message]')
      testInput.focus()
      testInput.setSelectionRange(1, 5)`)
    const state = () => run(`[document.activeElement === window.testInput, testInput.selectionStart,
      testInput.selectionEnd, testInput.value, document.querySelector('.effortInline').dataset.value]`)
    const before = await state()
    await click(mode)
    await wait(el(mode) + '.getAttribute("aria-pressed") === "true"')
    assert.deepEqual(await state(), before)
    await set('What is 23 plus 19?')
    await click('.send[aria-label="Send message"]')
    await wait('document.querySelector(".temporaryExchange .agentMsg")?.textContent === "42"')
    await click(mode)
    await wait('!document.querySelector(".temporaryExchange")')
    assert.equal((await state())[3], 'ordinary draft')
    assert.deepEqual((await studio('library')).chats, original.chats)
    assert.equal(prompts.length, 0)
    await run('delete window.testInput')
    await set('')
  }
  await wait(el('.modelLabel'))
  if (process.env.STUDIO_TEST_CALCULATOR === '1') {
    if ((await run(el('.modelLabel') + '.dataset.value')) !== 'studio:auto') {
      await click('.modelLabel')
      await click('.modelModeSwitch button')
      if (await run('!!document.querySelector(".modelPanel[data-open]")')) await click('.modelLabel')
    }
    await wait(el('.modelLabel') + '.dataset.value === "studio:auto"')
    await set('173 + 268')
    await click('[aria-label="Send message"]')
    await wait(has('441'))
    assert.equal(prompts.length, 0)
    const trace = await studio('replyTraces', 'summary')
    assert.equal(trace.spans.firstText.count, 1)
    console.log('Personalized Auto calculation, zero model requests. First text ms', trace.spans.firstText.median)
    return
  }
  await command('theme')
  await click('.modal [aria-label="Dark"]')
  await click('.modal [title="Close"]')
  await wait(
    'localStorage.getItem("appearance")==="dark" && document.documentElement.dataset.theme==="dark" && !matchMedia("(prefers-color-scheme: dark)").matches'
  )
  await click('[title="Add context"]')
  const pluginAction =
    '[...document.querySelectorAll(".menu button")].find(b => b.textContent.trim() === "Plugins")'
  const contextMenu = el('.pluginMenuAnchor .menu')
  await wait(contextMenu + ' && !!(' + pluginAction + ')')
  assert.equal(
    await run(
      'Math.round(document.querySelector(".pluginMenuAnchor .menu").getBoundingClientRect().width)'
    ),
    240
  )
  assert.equal(
    await run(
      'parseFloat(getComputedStyle(document.querySelector(".pluginMenuAnchor .menu")).paddingLeft)'
    ),
    8
  )
  await run(pluginAction + '.click()')
  await wait(el('.pluginMenu input'))
  assert.equal(
    await run('Math.round(document.querySelector(".pluginMenu").getBoundingClientRect().width)'),
    240
  )
  assert.equal(
    await run('parseFloat(getComputedStyle(document.querySelector(".pluginMenu")).paddingLeft)'),
    8
  )
  await wait(
    '!document.querySelector(".pluginRows [role=status]") && document.querySelectorAll(".pluginRows button").length > 0'
  )
  await wait(
    'localStorage.getItem("appearance")==="dark" && document.documentElement.dataset.theme==="dark" && getComputedStyle(document.documentElement).backgroundColor==="rgb(0, 0, 0)"'
  )
  await run(el('.pluginMenu') + '.hidePopover()')
  await wait('!document.querySelector(".pluginMenu:popover-open")')
  await wait('!' + contextMenu)
  await screenshot('s1-composer')
  await click('[title="Add context"]')
  await wait(contextMenu + ' && !!(' + pluginAction + ')')
  await screenshot('s1-plus')
  await run(pluginAction + '.click()')
  await wait(el('.pluginMenu input'))
  await set('zzzunknownplugin', '.pluginMenu input')
  await wait(has('No matching plugins'))
  await run(el('.pluginMenu') + '.hidePopover()')
  await wait('!document.querySelector(".pluginMenu:popover-open")')
  await wait('!' + contextMenu)
  assert.equal(await run('!!' + el('.composer .pluginButton')), false)
  await set('@zzzunknownplugin')
  await wait(has('No matches. Press Esc to keep typing.'))
  await set('')
  await wait('!' + el('.palette'))
  const initial = await studio('library')
  const group = initial.projects.find((p) => p.id === initial.current)
  assert.equal(group.noFolder, true)
  assert.equal(initial.projects.filter((row) => !row.agent).length, 1)
  const privateText = 'UNSENT_FILE_CONTENT_8a19'
  fs.writeFileSync(path.join(group.root, 'AGENTS.md'), privateText)
  fs.writeFileSync(path.join(group.root, 'sample.txt'), privateText)
  const input = { project: group.id, text: 'Hello', model: 'key-test', mode: 'edit' }
  // A folder-only action now requests a new private workspace. If the
  // folder cannot be created, never fall back to executing in No folder.
  const { Library } = require(path.join(source, 'main/library.cjs'))
  const openProject = Library.prototype.openProjectForChat
  let requested = 0
  Library.prototype.openProjectForChat = () => {
    requested++
    throw Error('No writable project folder')
  }
  try {
    for (const bad of [{ shell: true }, { autoEdit: true }, { refs: ['sample.txt'] }, { accessToken: 'test' }])
      await assert.rejects(studio('send', { ...input, ...bad }), /No writable project folder/)
  } finally {
    Library.prototype.openProjectForChat = openProject
  }
  assert.equal(requested, 4)
  assert.equal(prompts.length, 0)
  const panel = el('.modelPanel')
  await screenshot('s5-pill')
  await screenshot('s10-short')
  const closedSliderTop = await run(el('.effortTrack') + '.getBoundingClientRect().top')
  await click('.modelLabel')
  await wait(el('.effortInline'))
  await screenshot('s5-pill-slider')
  await wait(panel + '.hasAttribute("data-open")')
  await screenshot('s5-models')
  await screenshot('s10-dropdown')
  const geometry = await run(`(() => {
    const pill = document.querySelector('.modelPill').getBoundingClientRect()
    const lane = document.querySelector('.effortInline').getBoundingClientRect()
    const slider = document.querySelector('.effortTrack').getBoundingClientRect()
    const menu = document.querySelector('.modelPanel').getBoundingClientRect()
    const inner = document.querySelector('.modelRows')
    const name = document.querySelector('.modelRow[data-model="long-model"] .modelRowName')
    const meta = document.querySelector('.modelRow[data-model="long-model"] .modelMeta')
    const actions = [...document.querySelectorAll('.modelActions .modelRow')]
    const firstAction = actions[0].getBoundingClientRect()
    const lastAction = actions.at(-1).getBoundingClientRect()
    return {
      pill: pill.width,
      menu: menu.width,
      left: slider.left - lane.left,
      right: lane.right - slider.right,
      alignedRight: Math.abs(menu.right - pill.right) < 1,
      padding: parseFloat(getComputedStyle(document.querySelector('.modelPanel')).paddingLeft),
      innerPadding: parseFloat(getComputedStyle(inner).paddingLeft),
      nameWhiteSpace: getComputedStyle(name).whiteSpace,
      nameOverflow: getComputedStyle(name).textOverflow,
      nameClips: name.scrollWidth > name.clientWidth,
      metaWhiteSpace: getComputedStyle(meta).whiteSpace,
      footerActions: actions.length,
      footerLeft: firstAction.left - menu.left,
      footerRight: menu.right - lastAction.right,
      footerWhiteSpace: getComputedStyle(actions[0]).whiteSpace,
      footerTextFits: actions.every((action) => {
        const text = action.querySelector('.modelRowName')
        return text.scrollWidth <= text.clientWidth
      }),
      ariaValue: document.querySelector('.effortInline').getAttribute('aria-valuetext'),
      label: document.querySelector('.effortInline').getAttribute('aria-label'),
      upward: menu.top < slider.top,
      controlEdges: Math.abs(menu.left - pill.left) < 1 && Math.abs(menu.right - pill.right) < 1,
      sliderTop: slider.top,
    }
  })()`)
  assert.equal(Math.round(geometry.menu), Math.round(geometry.pill))
  assert.equal(geometry.alignedRight, true)
  assert.ok(Math.abs(geometry.left - geometry.right) < 1)
  assert.equal(geometry.padding, 0)
  assert.equal(geometry.innerPadding, 8)
  assert.equal(geometry.upward, true)
  assert.equal(geometry.controlEdges, true)
  assert.equal(geometry.sliderTop, closedSliderTop)
  assert.equal(geometry.nameWhiteSpace, 'nowrap')
  assert.equal(geometry.nameOverflow, 'ellipsis')
  assert.equal(geometry.nameClips, true)
  assert.equal(geometry.metaWhiteSpace, 'nowrap')
  assert.equal(geometry.footerActions, 2)
  assert.ok(Math.abs(geometry.footerLeft - geometry.footerRight) < 1)
  assert.equal(geometry.footerWhiteSpace, 'nowrap')
  assert.equal(geometry.footerTextFits, true)
  assert.equal(geometry.label, 'Effort')
  assert.equal(geometry.ariaValue, 'Default')
  assert.equal(await run('document.querySelectorAll(".contextRingButton").length'), 1)
  assert.equal(
    await run('document.querySelector(".contextRingButton").classList.contains("usageButton")'),
    true
  )
  assert.equal(await run('document.querySelector(".modelControlWrap .contextRingButton") === null'), true)
  const shortWidth = await run(el('.modelPill') + '.getBoundingClientRect().width')
  await click('.modelRow[data-model="long-model"]')
  await wait(el('.modelLabel') + '.dataset.value === "long-model"')
  const longWidth = await run(el('.modelPill') + '.getBoundingClientRect().width')
  assert.equal(longWidth, shortWidth)
  assert.equal(await run(el('.modelControlWrap') + '.querySelector(".modelName") === null'), true)
  await screenshot('s10-long')
  await click('.modelLabel')
  await wait(panel + '.hasAttribute("data-open")')
  await click('.modelRow[data-model="key-test"]')
  const permission = el('.contextRingButton')
  const holding = permission + '.hasAttribute("data-holding")'
  const position = await run(`(() => {
    const rect = document.querySelector('.contextRingButton').getBoundingClientRect()
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
  })()`)
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await wait('!' + panel + '.hasAttribute("data-open")')
  await delay(600)
  await screenshot('s5-perm-hold')
  await screenshot('s10-hold')
  await mouse('mouseReleased', position)
  await wait('!' + holding)
  assert.notEqual(await run(permission + '.getAttribute("aria-label")'), 'Permissions: Full Access')
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await wait('!' + panel + '.hasAttribute("data-open")')
  await wait(permission + '.getAttribute("aria-pressed") === "true"')
  await mouse('mouseReleased', position)
  await wait('!' + holding)
  await screenshot('s5-perm-full')
  await click('.contextRingButton')
  await wait(permission + '.getAttribute("aria-label") === "Permissions: Default"')
  for (const op of ['branch', 'repoGroup', 'launchers', 'previewOptions', 'projectTools', 'projectDebug'])
    await assert.rejects(studio(op, group.id, 'list'), /Open a project folder/)
  await assert.rejects(studio('codeContext', group.id, 'main.js'), /Open a project folder/)
  for (const name of ['skills', 'agents']) {
    const folder = path.join(group.root, '.openkey', name)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'private-fixture.md'), privateText)
  }
  assert.ok(!(await studio('skills', group.id)).some((s) => s.id.startsWith('Project/')))
  assert.ok(!(await studio('profiles', group.id)).some((p) => p.source === 'Project'))
  const { fileRequest } = require(path.join(source, 'main/transfers.cjs'))
  await assert.rejects(
    fileRequest({ project: () => group }, assert.fail, ['read', group.id, 'sample.txt']),
    /Open a project folder/
  )
  assert.equal(await run(el('.agentChoice') + ' != null'), false)
  assert.equal(await run(el('[title="Project settings · No folder"]') + ' != null'), false)
  await command('guide')
  await set('declarative data', '[aria-label="Search the guide"]')
  await wait(el('.studioGuide article[aria-label="Bring your plugins"]'))
  await wait(has('VSIX'))
  await screenshot('studio-guide')
  await click('.modal [title="Close"]')
  const resize = async (width, height) => {
    win.setContentSize(width, height)
    await wait('window.innerWidth === ' + width)
  }
  const original = win.getContentSize()
  await resize(540, 670)
  await wait(el('.slimTabs'))
  assert.doesNotMatch(await run(el('.slimTabs') + '.innerText'), /Changes/)
  await wait(el('textarea[aria-label=Message]'))
  await screenshot('compact-chat')
  await resize(...original)
  await set('Keep my original question')
  await click('[title="Add context"]')
  await wait(has('Add text files'))
  await click('.toolbar .dismiss')
  const files = 'new DataTransfer()'
  const textInput = el('[aria-label="Choose text files"]')
  await run(
    '{const dt=' +
      files +
      ';dt.items.add(new File(["first example"],"notes.md"));dt.items.add(new File(["second example"],"sample.js")); const e=' +
      textInput +
      '; e.files=dt.files;e.dispatchEvent(new Event("change",{bubbles:true}))}'
  )
  await wait(el('.textFiles input'))
  await click('.textFiles input')
  await screenshot('text-files')
  await click('.modal .footer .primary')
  const message = el('textarea[aria-label=Message]')
  await wait(message + '.value.includes("second example")')
  assert.ok((await run(message + '.value')).startsWith('Keep my original question'))
  assert.ok(!(await run(message + '.value')).includes('first example'))
  await run(
    '{const dt=' +
      files +
      ';dt.items.add(new File(["a draft"],"second.txt"));document.querySelector(".composer").dispatchEvent(new DragEvent("drop",{dataTransfer:dt,bubbles:true,cancelable:true}))}'
  )
  await wait(el('.textFiles input'))
  await click('.modal [title="Close"]')
  assert.ok(!(await run(message + '.value')).includes('second.txt'))
  assert.equal(folderPrompts, 0)
  assert.equal(prompts.length, 0)
  console.log(
    'Passed individual text review, selection and cancelled drop without project context or a send.'
  )
  await set('Hello without files')
  await click('[aria-label="Send message"]')
  await wait(has('Hello from chat.'))
  assert.equal(prompts.length, 3)
  assert.match(prompts[0][0].content, /no project folder/)
  assert.ok(!JSON.stringify(prompts).includes(privateText))
  assert.ok(prompts[2].filter((m) => m.role === 'tool').length === 2)
  for (const item of prompts[2].filter((m) => m.role === 'tool'))
    assert.match(item.content, /not available|No tool named/)
  assert.equal(folderPrompts, 0)
  const [chat] = (await studio('library')).chats
  assert.equal(chat.project, group.id)
  const restored = new Library(dir)
  assert.equal(restored.openChat().id, group.id)
  assert.equal(restored.chat(chat.id).project, group.id)
  await wait(el('[title="Fork after this turn"]'))
  assert.equal(await run(el('[title="Undo from this prompt"]') + ' != null'), false)
  assert.ok((await studio('plugins')).some((p) => p.id === 'review' && p.installed))
  if (!(await run('!!document.querySelector(".modelPanel[data-open]")'))) await click('.modelLabel')
  await click('.modelRow[data-model="alternate"]')
  await click('.contextRingButton')
  await command('plan')
  await command('plugins', 'Tell me more ')
  await wait(el('.quickTransfer .primary'))
  assert.equal(await run(el('.quickTransfer .primary') + '.textContent'), 'Transfer everything')
  assert.equal(await run('document.querySelectorAll(".marketRow").length'), 0)
  await screenshot('plugin-overview')
  await click('.browsePlugins')
  await click('.marketRow[data-instruction="review"] .instructionDetail')
  await click('.modal .footer .button.primary')
  await wait(el('.selectedTags') + '?.textContent.includes("Code review")')
  await wait(has('Plan only'))
  assert.equal(await run(message + '.value'), 'Tell me more ')
  assert.equal(await run(el('.modelLabel') + '.dataset.value'), 'alternate')
  assert.equal(await run(el('.contextRingButton') + '.getAttribute("aria-label")'), 'Permissions: Read Only')
  await click('[aria-label="Send message"]')
  await wait(el('button[title="Stop"]'))
  await set('Keep this queued text')
  await click('[title="Queue message"]')
  await wait(el('[title="Edit queued message"]'))
  await studio('queued', chat.id, null, 'pause')
  followUp.resolve()
  await wait(has('Follow-up complete.'))
  await wait(has('Queue paused'))
  await wait(el('[aria-label="Send message"]'))
  const sent = (await studio('library')).chats.find((c) => c.id === chat.id)
  assert.equal(sent.model, 'alternate')
  assert.equal(sent.mode, 'read')
  assert.equal(sent.profile, 'plan')
  assert.doesNotMatch(JSON.stringify(prompts.at(-1)), /You are (Pico|Atlas|Scout|Iris|Quill)\b/)
  assert.match(JSON.stringify(prompts.at(-1)), /Selected plugin Code review/)
  await assert.rejects(studio('command', 'cd', chat.id, group.id, null), /queued messages/)
  await click('[title="Edit queued message"]')
  await wait(message + '.value==="Keep this queued text"')
  await set('')
  await studio('pluginChange', 'review', false)
  console.log(
    'Passed unsent model and mode choices across Plugins, paused queue and folder attachment guard.'
  )
  assert.match(JSON.stringify(prompts.at(-1)), /Hello without files/)
  assert.equal(folderPrompts, 0)
  const priorCalls = prompts.length
  const report = (message) =>
    win.webContents.send('studio:event', {
      method: 'error',
      params: { threadId: chat.id, error: { message } },
    })
  report('Step limit reached. Send a follow-up to continue.')
  await click('.stepResume button')
  await wait(el('textarea[aria-label=Message]') + '.value.includes("previous task")')
  assert.equal(prompts.length, priorCalls)
  await set('')
  report('Studio stopped before running an unclear tool request. No part of that request ran.')
  await wait(has('Draft text-only retry'))
  await click('.stepResume button')
  await wait(message + '.value.startsWith("Text only: ")')
  assert.equal(prompts.length, priorCalls)
  await set('')
  report('')
  await wait('!' + el('.stepResume'))
  await command('side')
  await wait(has('Main chat'))
  const mainChat =
    '[...document.querySelectorAll("header button")].find(b=>b.innerText.trim()==="Main chat")'
  await run(mainChat + '.click()')
  await wait('!' + '(' + mainChat + ')')
  await click('[title="Attach a folder to this chat"]')
  await wait(el('[title="Files and changes"]'))
  const moved = await studio('library')
  assert.equal(folderPrompts, 1)
  assert.equal(moved.chats.find((c) => c.id === chat.id).project, moved.current)
  assert.equal(moved.projects.find((p) => p.id === moved.current).root, root)
  await click('[title="Back in history"]')
  await wait(el('[title="Attach a folder to this chat"]'))
  await wait(mainChat)
  assert.equal((await studio('library')).current, group.id)
  await click('[title="Forward in history"]')
  await wait(el('[title="Files and changes"]'))
  assert.equal((await studio('library')).current, moved.current)
  await wait(has('Follow-up complete.'))
  await click('.side .chatRow [aria-label^="Side chat ·"]')
  await wait(el('[title="Attach a folder to this chat"]'))
  await wait(mainChat)
  await run(mainChat + '.click()')
  await wait(el('[title="Files and changes"]'))
  assert.equal((await studio('library')).current, moved.current)
  replies.push('Back in the parent.')
  await set('Continue after moving')
  await click('[aria-label="Send message"]')
  await wait(has('Back in the parent.'))
  assert.equal((await studio('library')).chats.find((c) => c.title === chat.title).id, chat.id)
  await command('chat')
  await wait(has('No folder · Open folder'))
  assert.equal((await studio('library')).current, group.id)
  assert.equal(folderPrompts, 1)
  dialog.showOpenDialog = async () => {
    folderPrompts++
    return { filePaths: [], canceled: true }
  }
  await set('Keep my draft')
  await click('[title="Open a project folder"]')
  await delay(150)
  assert.equal(folderPrompts, 2)
  assert.equal(await run(el('textarea[aria-label=Message]') + '.value'), 'Keep my draft')
  await command('chat', 'Keep this ')
  await wait(el('textarea[aria-label=Message]') + '.value==="Keep this "')
  await command('scratch', 'Stay here ')
  await wait(el('[title="Files and changes"]'))
  await command('chat')
  await wait(el('textarea[aria-label=Message]') + '.value==="Stay here "')
  await set('')
  assert.deepEqual(errors, [])
  console.log('Passed first launch, no-folder permissions, follow-ups, history and attaching a project.')
  await require('./ide-flows.cjs')({
    studio,
    wait,
    run,
    el,
    click,
    set,
    has,
    command,
    screenshot,
    root,
    dir,
    group,
    replies,
    prompts,
    resize: (narrow) => (narrow ? resize(540, 670) : resize(...original)),
    keepWorking() {
      const original = dialog.showMessageBoxSync
      try {
        let asked = false
        dialog.showMessageBoxSync = (_win, opts) => {
          asked = true
          assert.equal(opts.buttons[0], 'Keep working')
          return 0
        }
        win.close()
        assert.ok(asked && !win.isDestroyed(), 'Canceling quit keeps an active project session alive')
      } finally {
        dialog.showMessageBoxSync = original
      }
    },
    choose: (file) => {
      dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    },
  })
  assert.deepEqual(errors, [])
}
const timeout = setTimeout(() => app.exit(1), 150000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
require(path.join(source, 'main/index.cjs'))
test().then(
  () => app.quit(),
  (e) => {
    console.error(e, errors)
    app.exit(1)
  }
)
