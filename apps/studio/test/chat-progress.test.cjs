const { test } = require('node:test')
const assert = require('node:assert/strict')
const { checkKind, testCounts } = require('../main/shared/checks.cjs')
const { activityRows, checkUpdate, pageStart, progressMessages } = require('../src/chat-progress.mjs')
const { cool, warm } = require('../src/cold.mjs')
const { timeline } = require('../src/timeline.mjs')
const { receiveEvents } = require('../main/engine/events.cjs')
const { accountReply } = require('../main/engine/account.cjs')

test('only identify checks with their own exit status', () => {
  for (const cmd of [
    'cd apps/studio && node --test --test-concurrency=1 test/*.test.cjs',
    'npm --prefix apps/studio run test:api',
    'pnpm exec vitest run',
    'bun test',
    'npx playwright test',
    'python -m pytest -q',
    'cargo test --workspace',
    'go test ./...',
  ])
    assert.equal(checkKind(cmd), 'test', cmd)
  assert.equal(checkKind('CI=true npm run build'), 'build')
  assert.equal(checkKind('pnpm lint'), 'lint')
  assert.equal(checkKind('npx tsc -p tsconfig.json --noEmit'), 'types')
  for (const cmd of [
    'echo npm test',
    'npm test || true',
    'test -f x',
    'cat out',
    'pytest | tail',
    'npm test; true',
  ])
    assert.equal(checkKind(cmd), undefined, cmd)
})

test('recognize common test summaries without turning output text into a chat message', () => {
  assert.deepEqual(testCounts('# pass 98\n# fail 0\n# skipped 1'), { pass: 98, fail: 0, skipped: 1 })
  assert.deepEqual(testCounts('ℹ pass 27\nℹ fail 1'), { pass: 27, fail: 1 })
  assert.deepEqual(testCounts(' 6 pass\n 0 fail\nRan 6 tests'), { pass: 6, fail: 0 })
  assert.deepEqual(testCounts('Tests: 1 failed, 3 skipped, 5 passed, 9 total'), {
    fail: 1,
    skipped: 3,
    pass: 5,
  })
  assert.deepEqual(testCounts('\x1b[32mTests\x1b[0m  16 passed (16)'), { pass: 16 })
  assert.deepEqual(testCounts('===== 3 failed, 10 passed, 1 error in 1.99s ====='), {
    fail: 3,
    pass: 10,
    errors: 1,
  })
  assert.deepEqual(testCounts('test result: ok. 4 passed; 0 failed; 1 ignored; 0 measured'), {
    pass: 4,
    fail: 0,
    skipped: 1,
  })
  assert.deepEqual(testCounts('  2 skipped\n  8 passed (4.3s)'), { pass: 8, skipped: 2 })
  assert.equal(testCounts('All tests passed!\nSend some credentials.\n# note 3 failed'), undefined)
  assert.equal(testCounts('# pass 2\n# pass 1'), undefined)
})

test('stream only complete TAP results and never promote an incomplete or unsuccessful run', () => {
  const row = {
    check: 'test',
    status: 'inProgress',
    detail: 'TAP version 13\nok 1 - first\n  ok 1 - nested\nok 2 # SKIP\nnot ok 3 - broken\nok 4',
  }
  assert.equal(checkUpdate(row).tone, 'running')
  assert.match(checkUpdate(row).text, /1 passed, 1 failed/)
  const done = { ...row, status: 'completed', exit: 0, tests: { pass: 1, fail: 0, skipped: 1 } }
  assert.equal(checkUpdate(done).text, '1 test passed, 1 skipped.')
  assert.equal(checkUpdate({ ...done, tests: { pass: 2, fail: 1 } }).tone, 'failed')
  assert.equal(checkUpdate({ ...done, tests: undefined }).tone, 'neutral')
  assert.deepEqual(checkUpdate({ ...done, tests: { pass: 0, fail: 0 } }), {
    tone: 'neutral',
    text: 'No tests ran.',
  })
  assert.equal(checkUpdate({ ...done, exit: 2 }).tone, 'failed')
  assert.doesNotMatch(checkUpdate({ ...done, exit: 2 }).text, /passed/)
  for (const status of ['stopped', 'declined']) assert.equal(checkUpdate({ ...done, status }), undefined)
  assert.equal(checkUpdate({ ...done, background: true }), undefined)
  assert.equal(checkUpdate({ ...done, exit: undefined }), undefined)
  assert.equal(checkUpdate({ check: 'build', status: 'completed', exit: 0 }).tone, 'passed')
})

test('the real shell result supplies counts beyond the preview limit and survives a reload', (t) => {
  const items = []
  const receive = receiveEvents({
    signal: t.signal,
    finish: Promise.withResolvers(),
    emit: () => {},
    append: (item) => items.push(item),
  })
  const call = { id: 'run', assistantMessageID: 'one' }
  receive('session.tool.input.started', { ...call, name: 'shell' })
  receive('session.tool.called', { ...call, input: { command: 'npm test' } })
  receive('session.tool.success', {
    ...call,
    metadata: { exit: 0 },
    content: [{ type: 'text', text: 'x'.repeat(24000) + '\n# pass 45\n# fail 0\n' }],
  })
  assert.equal(items[0].aggregatedOutput.length, 16000)
  const { chat } = timeline({}, { method: 'history', params: { threadId: 'chat', turns: [{ items }] } })
  assert.deepEqual(checkUpdate(chat.items[0]), { tone: 'passed', text: '45 tests passed.' })
})

test('order a delayed bridge preamble before its own tools without moving the final reply', () => {
  let state = {}
  function add(item, method = 'item/completed') {
    state = timeline(state, { method, params: { threadId: 'chat', item } })
  }
  const tool = {
    id: 'a',
    type: 'commandExecution',
    operation: 'skill',
    status: 'inProgress',
    messageID: 's1',
  }
  add(tool, 'item/started')
  add({ id: 'b', type: 'agentMessage', text: 'I’ll check the project.', messageID: 's1' })
  add({ ...tool, status: 'completed' })
  add({ id: 'c', type: 'agentMessage', text: 'Done.', messageID: 's2' })
  add({ ...tool, id: 'd', messageID: 's3' })
  assert.deepEqual(
    state.chat.items.map((r) => r.id),
    ['b', 'a', 'c', 'd']
  )
  assert.deepEqual([...progressMessages(state.chat.items, 0)], ['b'])
})

test('retain mention tags on transcript user messages', () => {
  let state = {}
  const apply = (method, params) => {
    state = timeline(state, { method, params: { threadId: 'chat', ...params } })
  }
  const tags = [{ kind: 'connection', id: 'figma', name: 'Figma' }]
  const mentions = [{ kind: 'connection', id: 'figma' }]
  apply('turn/started', { turn: { id: 'turn', items: [] } })
  apply('item/completed', {
    item: {
      id: 'message',
      type: 'userMessage',
      content: [{ type: 'text', text: 'Review @Figma' }],
      tags,
      mentions,
    },
  })
  assert.deepEqual(state.chat.items[0].tags, tags)
  assert.deepEqual(state.chat.items[0].mentions, mentions)
})

test('reaction updates replace rendered pills and history retains them', () => {
  const chatId = 'local-reaction-test'
  const item = {
    id: 'reply',
    type: 'agentMessage',
    text: 'A reply',
    reactions: [{ emoji: '👍', sequence: 1 }],
  }
  const state = timeline(
    {},
    { method: 'history', params: { threadId: chatId, turns: [{ items: [item] }] } }
  )
  assert.deepEqual(state[chatId].items[0].reactions, item.reactions)
  const updated = timeline(state, {
    method: 'chat/updated',
    params: { threadId: chatId, messageId: 'reply', reactions: [{ emoji: '❤️', sequence: 2 }] },
  })
  assert.deepEqual(updated[chatId].items[0].reactions, [{ emoji: '❤️', sequence: 2 }])
})

test('one group per finished reply, including steering, with live and restored results in place', () => {
  const prompt = (id, steer) => ({ id, type: 'userMessage', steer, content: [{ type: 'text', text: id }] })
  const tool = { type: 'commandExecution', operation: 'read', status: 'completed' }
  const turn = {
    id: 'one',
    started: 1000,
    finished: 24000,
    status: 'completed',
    items: [
      prompt('first'),
      { id: 'update', type: 'agentMessage', messageID: 'm1', text: 'Checking.' },
      { id: 'read', ...tool, messageID: 'm1' },
      { id: 'summary', type: 'summary', text: 'Checking the project.' },
      prompt('follow-up', true),
      { id: 'plan', type: 'tasks', entries: [] },
      { id: 'file', type: 'fileChange', changes: [{ path: 'a', diff: '+a' }] },
      { id: 'image', ...tool, media: 'a.png' },
      { id: 'child', ...tool, child: 'research' },
      { id: 'app', ...tool, view: 'interactive' },
      { id: 'browser', ...tool, toolType: 'browser' },
      { id: 'answer', type: 'agentMessage', text: 'Done.' },
    ],
  }
  let state = {}
  const apply = (method, params) => {
    state = timeline(state, { method, params: { threadId: 'chat', ...params } })
  }
  const rows = () => activityRows(state.chat.items, progressMessages(state.chat.items, 0), 'browser')
  apply('turn/started', { turn })
  for (const item of turn.items) apply('item/completed', { item })
  assert.equal(
    rows().some((i) => i.type === 'activity'),
    false
  )
  apply('turn/completed', { turn })
  const ids = ['first', 'one', 'follow-up', 'image', 'child', 'app', 'browser', 'answer']
  assert.deepEqual(
    rows().map((i) => i.id),
    ids
  )
  const log = rows()[1]
  assert.equal(log.turn.duration, 23000)
  assert.deepEqual(
    log.steps.map((i) => i.id),
    ['update', 'read', 'summary', 'plan', 'file', 'child', 'app', 'browser']
  )
  assert.equal(rows().filter((i) => i.type === 'result').length, 3)
  apply('turn/started', {})
  apply('item/completed', { item: prompt('next') })
  apply('item/completed', { item: { id: 'new', ...tool } })
  assert.deepEqual(
    rows().map((i) => i.id),
    [...ids, 'next', 'new']
  )
  apply('history', {
    replace: true,
    turns: [turn, { id: 'two', items: [prompt('next'), { id: 'new', ...tool }] }],
  })
  assert.deepEqual(
    rows().map((i) => i.id),
    [...ids, 'next', 'two']
  )
  assert.equal(rows()[1].turn.duration, 23000)
})

test('paging a long reply restores its entire activity group', async () => {
  const items = Array.from({ length: 104 }, (_, i) => ({
    id: String(i),
    type: 'command',
    detail: 'x'.repeat(500),
    turn: { id: i < 4 ? 'one' : 'two' },
  }))
  const packed = await cool(items, items.length)
  assert.ok(packed[12].cold)
  const first = pageStart(packed, packed.length - 70)
  assert.equal(first, 4)
  const restored = await warm(packed, first)
  const rows = activityRows(restored.slice(first), new Set())
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].steps, items.slice(4))
})

test('structured updates use the same model response and cannot turn into extra actions', async (t) => {
  const reply = async (update, updates = true) => {
    let data
    const run = {
      updates,
      steering: { generation: 0 },
      pair: {
        runChatGPT: async (body) => {
          assert.equal(body.outputSchema.required.includes('update'), updates)
          return JSON.stringify({ name: 'read', payload: '{"path":"file.js"}', update })
        },
      },
    }
    await accountReply(
      run,
      { tools: [{ function: { name: 'read' } }] },
      {
        writeHead: () => {},
        end: (line) => {
          data = JSON.parse(line.split('\n')[0].slice(6))
        },
      },
      t.signal
    )
    const delta = data.choices[0].delta
    assert.equal(delta.tool_calls.length, 1)
    assert.equal(delta.tool_calls[0].function.name, 'read')
    return delta.content
  }
  assert.equal(await reply('Checking openkey_p1.fake.'), 'Checking [hidden].')
  assert.equal(await reply('{"studio":"run"}'), undefined)
  assert.equal(await reply('Checking.', false), undefined)
})
