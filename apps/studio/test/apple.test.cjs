const { test } = require('node:test')
const assert = require('node:assert/strict')
const { appleActions, dispatchApple } = require('../main/apple.cjs')

const run = (text, op, options = {}) => dispatchApple(op, {
  text, platform: 'darwin', signal: new AbortController().signal, mode: 'edit',
  approve: async () => true, invoke: async request => request, ...options,
})

test('native Apple tool is confined to interactive Mac chats', () => {
  const { agentTools, validateCall } = require('../main/agent-tools.cjs')
  const tools = (...args) => agentTools(...args).some(tool => tool.name === 'apple')
  assert.equal(tools('edit', false, [], false, false, 'darwin'), true)
  assert.equal(tools('full', false, [], false, true, 'darwin'), true)
  assert.equal(tools('edit', true, [], false, true, 'darwin'), false)
  assert.equal(tools('edit', false, [], true, true, 'darwin'), false)
  assert.equal(tools('read', false, [], false, false, 'darwin'), false)
  assert.equal(tools('edit', false, [], false, false, 'linux'), false)
  assert.throws(() => validateCall(agentTools('edit', false, [], false, false, 'darwin'),
    { name: 'apple', input: { action: 'send' } }), /arguments/)
})

test('user-requested native reads resolve the requested scope before review', async () => {
  for (const [text, action] of [['Show my calendar', 'events'], ['Check my reminders', 'reminders']]) {
    const op = JSON.parse(await run(text, { action, range: '2027-02-03', days: 2 }))
    assert.match(op.start, /^2027-02-03T00:00/)
    assert.match(op.end, /^2027-02-05T00:00/)
    assert.equal(op.action, action === 'events' ? 'calendar' : 'apple')
    await assert.rejects(run(text, { action, range: 'today', days: 15 }), /14/)
  }
  const request = { action: 'contact', name: 'Taylor Park', field: 'phone' }
  assert.equal(JSON.parse(await run('Check my Contacts for Taylor Park', request)).name, 'Taylor Park')
  await assert.rejects(run('Look up my contacts', { ...request, name: '*' }), /Specify/)
  await assert.rejects(run('Look up my contacts', { ...request, field: 'notes' }), /Specify/)
})

test('calendar reads, event creation, app launch and reminders stay separate', () => {
  for (const [text, expected] of [
    ['Open Calendar', ['open']],
    ['Find a book in my calendar', ['events']],
    ['Show my Apple Calendar tomorrow', ['events']],
    ['Schedule an appointment tomorrow at 10', ['addEvent']],
    ['Please schedule dinner on my calendar', ['addEvent']],
    ['Use Apple Calendar to add an event for tomorrow', ['addEvent']],
    ['Apple Calendar: add an appointment at 10 am tomorrow', ['addEvent']],
    ['Add a reminder to check my calendar', ['addReminder']],
    ['Remind me to check my calendar', ['addReminder']],
    ['Search Apple Notes for calendar', ['noteTitles']],
    ['What calendar app should I buy?', []],
    ['What is Apple Calendar?', []],
    ['Write a blog post about Apple Calendar', []],
    ['Read Calendar.swift', []],
    ['Check my Google Calendar tomorrow', []],
    ['Explain how to add a calendar event', []],
  ]) assert.deepEqual([...appleActions(text)], expected, text)
  for (const text of ['Show emails today', 'Show weather today', 'Show messages today'])
    assert.equal(appleActions(text, true).has('events'), false, text)
  for (const text of ['What’s on today?', 'What meetings do I have today?', 'Check my schedule today'])
    assert.equal(appleActions(text, true).has('events'), true, text)
})

test('native saves validate times and do not include unknown payloads', async () => {
  const op = { action: 'addEvent', start: '2027-01-04T19:00-07:00', end: '2027-01-04T20:00-07:00', title: 'Dinner' }
  const text = 'Add dinner to the calendar'
  assert.equal(JSON.parse(await run(text, op)).start, '2027-01-05T02:00:00.000Z')
  await assert.rejects(run(text, { ...op, end: op.start }), /must end/)
  await assert.rejects(run(text, { ...op, start: '2027-02-30T11:00Z' }), /valid ISO/)
  await assert.rejects(run(text, { ...op, invitees: [] }), /Unexpected/)
  await assert.rejects(run('Show my calendar', op), /explicitly/)
  await assert.rejects(run('Check my schedule', op), /explicitly/)
  assert.equal(JSON.parse(await run('Remind me to water plants',
    { action: 'addReminder', title: 'Water plants', due: op.start })).due, '2027-01-05T02:00:00.000Z')
})

test('draft handoffs and app launch accept constrained requests only', async () => {
  const draft = { action: 'mailDraft', recipient: 'sender@example.org', subject: 'Book', body: 'Line one\nLine two' }
  const text = 'Compose an email in Apple Mail'
  assert.equal(JSON.parse(await run(text, draft)).body, draft.body)
  for (const recipient of ['a@a.com?cc=x', 'a@example.org,b@example.org', 'a@a.com\nX-Mail: a']) {
    await assert.rejects(run(text, { ...draft, recipient }))
  }
  await assert.rejects(run(text, { ...draft, send: true }), /Unexpected/)
  await assert.rejects(run('Read my Apple Mail inbox', draft), /explicitly/)
  await assert.rejects(run('Draft only in Apple Mail', draft), /explicitly/)
  assert.equal(JSON.parse(await run('Compose a text message',
    { action: 'messageDraft', recipient: '+1 (202) 555-0142', body: 'Hello' })).operation, 'messageDraft')
  assert.equal(JSON.parse(await run('Open Apple Home', { action: 'open', app: 'Home' })).app, 'Home')
  await assert.rejects(run('Open Home', { action: 'open', app: 'Mail' }), /Name an Apple app/)
  await assert.rejects(run('Open Home', { action: 'open', app: '../path' }), /Name an Apple app/)
  assert.equal(JSON.parse(await run('Find Calgary in Maps', { action: 'maps', query: 'Calgary' })).query, 'Calgary')
  for (const prompt of ['Never open Mail', 'Text only: Open Calendar', 'open Mail on a cloud computer',
    'Do not add a reminder', 'What is the capital of France?'])
    assert.equal(appleActions(prompt).size, 0)
})

test('review remains mandatory in full access and rechecks paired authority at dispatch and return', async () => {
  const text = 'Check my contacts'
  const op = { action: 'contact', name: 'Taylor Park', field: 'email' }
  let calls = 0
  const invoke = () => { calls++; return {} }
  await assert.rejects(run(text, op, { mode: 'full', invoke, approve(...args) {
    assert.equal(args[3], true)
    assert.match(args[0], /Taylor Park/)
    assert.deepEqual(args[5], { title: 'Check Contacts?', summary: 'Look up one email address' })
    return false
  } }), /declined/)
  for (const context of [{ mode: 'read' }, { child: true }, { unattendedEdits: true }, { draftOnlyTurn: true }])
    await assert.rejects(run(text, op, { ...context, invoke }), /explicitly/)
  const controller = new AbortController()
  await assert.rejects(run(text, op, { invoke, signal: controller.signal, approve: () => controller.abort() }), { name: 'AbortError' })
  let active = true
  const validatePhone = () => { if (!active) throw Error('Phone disconnected') }
  await assert.rejects(run(text, op, { invoke, validatePhone, approve() { active = false } }), /disconnected/)
  assert.equal(calls, 0)
  active = true
  await assert.rejects(run(text, op, { validatePhone, invoke() { active = false; return invoke() } }), /disconnected/)
  assert.equal(calls, 1)
})

test('Mail search is a reviewed, user-supplied subject phrase only', async () => {
  const op = { action: 'mailSubjects', query: 'Travel confirmation' }
  const text = 'Search Apple Mail inbox for travel confirmation'
  let calls = 0
  const invoke = async (request) => {
    calls++
    assert.deepEqual(request, { action: 'apple', operation: 'mailSubjects', query: op.query })
    return { subjects: ['Travel confirmation'] }
  }
  await assert.rejects(run(text, op, { invoke, approve: () => false }), /declined/)
  await assert.rejects(run('Search Gmail for travel confirmation', op, { invoke }), /explicitly/)
  await assert.rejects(run('Search Apple Mail for hotel', op, { invoke }), /specific phrase/)
  await assert.rejects(run(text, { ...op, query: 'inbox' }, { invoke }), /specific phrase/)
  await assert.rejects(run(text, { ...op, body: 'all' }, { invoke }), /Unexpected/)
  assert.equal(calls, 0)
  const answer = await run(text, op, {
    invoke, mode: 'full', approve(...args) {
      assert.equal(args[3], true)
      assert.match(args[0], /Travel confirmation/)
      assert.deepEqual(args[5], { title: 'Search Apple Mail?', summary: 'Up to five matching inbox subjects' })
      return true
    },
  })
  assert.equal(calls, 1)
  assert.deepEqual(JSON.parse(answer), { subjects: ['Travel confirmation'] })
})

test('hardened distribution grants Mail automation only to the exact control helper', (t) => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const child = require('node:child_process')
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-signing-test-')))
  t.after(() => fs.rmSync(app, { recursive: true, force: true }))
  const control = path.join(app, 'Contents/Resources/app.asar.unpacked/build/StudioControl')
  const dictation = path.join(path.dirname(control), 'StudioDictation')
  const engine = path.join(app, 'Contents/Resources/opencode-cli')
  const other = path.join(app, 'Contents/Resources/other/StudioControl')
  for (const file of [control, dictation, engine, other]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from('cffaedfe', 'hex'))
  }
  t.mock.method(child, 'spawnSync', () => ({ stdout: '', stderr: '' }))
  const calls = []
  t.mock.method(child, 'execFileSync', (command, args) => {
    assert.equal(command, 'codesign')
    if (args.includes('--sign')) calls.push(args)
  })
  const script = require.resolve('../scripts/sign.cjs')
  delete require.cache[script]
  t.after(() => { delete require.cache[script] })
  require(script).sign(app, 'test')
  assert.equal(calls.length, 5)
  assert.ok(calls.every(args => args.includes('runtime') && args.includes('--timestamp')))
  const signed = calls.filter(args => args.some(arg => arg.endsWith('/Control.entitlements')))
  assert.deepEqual(signed.map(args => args.at(-1)), [control])
  for (const file of ['Studio', 'Engine', 'Control']) {
    const content = fs.readFileSync(path.join(__dirname, '../native', file + '.entitlements'), 'utf8')
    assert.equal(content.includes('com.apple.security.automation.apple-events'), file === 'Control')
  }
})

test('Notes title search and note creation cannot authorize each other', async () => {
  const text = 'Search Apple Notes for shopping lists'
  const query = { action: 'noteTitles', query: 'shopping lists' }
  const create = { action: 'newNote', title: 'Shopping', body: 'Apples & pears\n<3' }
  assert.deepEqual(JSON.parse(await run(text, query)), {
    action: 'apple', operation: 'noteTitles', query: 'shopping lists',
  })
  await assert.rejects(run(text, { ...query, query: 'personal' }), /specific phrase/)
  await assert.rejects(run(text, { ...query, body: true }), /Unexpected/)
  await assert.rejects(run(text, create), /explicitly/)
  const instruction = 'Create a note about shopping'
  await assert.rejects(run(instruction, query), /explicitly/)
  await assert.rejects(run(instruction, { ...create, folder: 'Shared' }), /Unexpected/)
  await assert.rejects(run(instruction, { ...create, title: 'one\ntwo' }), /Check the text/)
  const result = await run(instruction, create, {
    mode: 'full', approve(...args) {
      assert.equal(args[3], true)
      assert.match(args[0], /Apples & pears/)
      assert.deepEqual(args[5], { title: 'Create note?', summary: 'Save in your default Notes folder' })
      return true
    },
  })
  assert.deepEqual(JSON.parse(result), {
    action: 'apple', operation: 'newNote', title: 'Shopping', body: 'Apples & pears\n<3',
  })
})

test('Finder accepts one explicitly named standard folder, never a file path', async () => {
  const text = 'Please reveal my Downloads folder in Finder'
  const reveal = { action: 'reveal', folder: 'Downloads' }
  assert.deepEqual(JSON.parse(await run(text, reveal)), { action: 'apple', operation: 'reveal', folder: 'Downloads' })
  for (const folder of ['Documents', '../Downloads', '/tmp', 'Downloads/file.txt'])
    await assert.rejects(run(text, { ...reveal, folder }), /standard Finder folder/)
  await assert.rejects(run('Reveal Downloads/private in Finder', reveal), /explicitly/)
  await assert.rejects(run(text, { ...reveal, path: '/tmp' }), /Unexpected/)
  await assert.rejects(run(text, reveal, { approve: () => false }), /declined/)
})

test('Dictionary definition lookups are restricted to terms from the request', async () => {
  const text = 'Look up starlight in Apple Dictionary'
  const op = { action: 'dictionary', query: 'starlight' }
  assert.equal(JSON.parse(await run(text, op)).query, 'starlight')
  await assert.rejects(run(text, { ...op, query: 'comet' }), /Name the term/)
  await assert.rejects(run('Describe the moon', op), /explicitly/)
})

test('Shortcuts only accepts an explicit request for a name list', async () => {
  const op = { action: 'shortcuts' }
  assert.deepEqual(JSON.parse(await run('List my shortcuts', op)), { action: 'apple', operation: 'shortcuts' })
  await assert.rejects(run('Run my shortcuts', op), /explicitly/)
  await assert.rejects(run('List my shortcuts and run the first', op), /explicitly/)
  await assert.rejects(run('List shortcuts', { ...op, name: 'Run this' }), /Unexpected/)
  await assert.rejects(run('List shortcuts', op, { approve: () => false }), /declined/)
})

test('Shortcuts calls one fixed subcommand and returns bounded names only', { skip: process.platform !== 'darwin' }, async (t) => {
  const child = require('node:child_process')
  let calls = 0
  const command = t.mock.method(child, 'execFile', (file, args, options, done) => {
    assert.equal(file, '/usr/bin/shortcuts')
    assert.deepEqual(args, ['list'])
    assert.equal(options.shell, undefined)
    calls++
    done(null, Array.from({ length: 25 }, (_, i) => 'Shortcut ' + i).join('\n'))
  })
  const control = require.resolve('../main/control.cjs')
  delete require.cache[control]
  t.after(() => { delete require.cache[control] })
  const invoke = require(control).computer
  const result = JSON.parse(await run('List my shortcuts', { action: 'shortcuts' }, { invoke }))
  assert.equal(calls, 1)
  assert.equal(result.names.length, 20)
  assert.equal(result.names[19], 'Shortcut 19')
  assert.equal(result.truncated, true)
  command.mock.mockImplementation((_file, _args, _options, done) => done(Error('private output')))
  await assert.rejects(run('List my shortcuts', { action: 'shortcuts' }, { invoke }), /^Error: Cannot list shortcuts/)
})
