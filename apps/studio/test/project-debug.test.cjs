const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { projectDebug, projectDebugBusy, closeProjectDebug } = require('../main/project-debug.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio debug-')))
  const project = { root, id: path.basename(root) }
  const window = () =>
    Object.assign(new EventEmitter(), {
      view: { current: project.id },
      isDestroyed: () => false,
    })
  const owner = window()
  const file = (name) => path.join(root, name)
  const write = (name, text) => fs.writeFileSync(file(name), text)
  const call = (action, value, ask = async () => false, source = owner) =>
    projectDebug({ root, project, owner: source, ask }, action, value)
  async function wait(until) {
    for (let i = 0; i < 300; i++) {
      const snapshot = await call('status')
      if (until(snapshot)) return snapshot
      if (snapshot && !snapshot.active && snapshot.state === 'failed')
        assert.fail(snapshot.reason + '\n' + snapshot.output)
      await delay(40)
    }
    assert.fail('Debugger timeout: ' + JSON.stringify(await call('status')))
  }
  t.after(async () => {
    closeProjectDebug(project.id)
    for (let i = 0; i < 80 && projectDebugBusy(project.id); i++) await delay(25)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { owner, window, project, write, file, call, wait }
}
const yes = async () => true

test('Debugging requires an unchanged, explicitly approved project script and valid breakpoints', async (t) => {
  const { write, file, call } = fixture(t)
  write('demo.js', 'throw Error("must not run")')
  write('data.txt', 'not JavaScript')
  fs.symlinkSync(file('demo.js'), file('linked.js'))
  assert.deepEqual((await call('files')).paths, ['demo.js'])
  for (const name of ['../demo.js', file('demo.js'), 'linked.js', 'data.txt', '.hidden.js'])
    await assert.rejects(call('source', name))
  const entry = await call('source', 'demo.js')
  for (const lines of [[0], [2], ['1'], [1.5], Array(21).fill(1)])
    await assert.rejects(call('start', { ...entry, lines }, yes), /line numbers/)
  const request = { path: entry.path, version: entry.version, lines: [1] }
  assert.equal(await call('start', request), null)
  await assert.rejects(
    call('start', request, async (_title, detail) => {
      assert.match(detail, /Mac permissions/)
      write('demo.js', 'throw Error("changed while confirming")')
      return true
    }),
    /changed during review/
  )
  assert.equal(projectDebugBusy(), false)
  assert.equal(await call('status'), null)
})

test('A private debugger pauses the selected CJS file, inspects primitive locals, steps and finishes', async (t) => {
  const { call, write, wait, window } = fixture(t)
  write(
    'demo.cjs',
    [
      'function plus(value) {',
      '  const secretToken = "PRIVATE_FIXTURE"',
      '  const label = "INVISIBLE_TEXT"',
      '  const answer = value + 1',
      '  return answer',
      '}',
      'console.log("RESULT", plus(41))',
      'console.log("NO_PORT", !require("node:inspector").url())',
    ].join('\n')
  )
  const entry = await call('source', 'demo.cjs')
  const job = await call('start', { ...entry, lines: [4] }, yes)
  assert.equal(projectDebugBusy(), true)
  const paused = await wait((s) => s?.state === 'paused')
  assert.equal(paused.stack[0]?.path, 'demo.cjs')
  assert.equal(paused.stack[0].line, 4)
  assert.ok(paused.locals.some((row) => row.name === 'value' && row.display === '41'))
  assert.doesNotMatch(JSON.stringify(paused.locals), /secretToken|PRIVATE_FIXTURE|INVISIBLE_TEXT/)
  assert.equal(await call('status', null, yes, window()), null)
  await assert.rejects(call('continue', job.id, yes, window()), /unavailable/)
  await assert.rejects(call('start', { ...entry, lines: [] }, yes), /active debugger/)
  await assert.rejects(call('evaluate', job.id), /unavailable/)
  await call('step', job.id)
  const stepped = await wait((s) => s?.state === 'paused' && s.sequence > paused.sequence)
  assert.equal(stepped.stack[0]?.line, 5)
  await call('continue', job.id)
  const finished = await wait((s) => s?.state === 'completed' && s.output.includes('NO_PORT true'))
  assert.match(finished.output, /RESULT 42/)
  assert.equal(projectDebugBusy(), false)
})

test('ESM sessions can pause, stop and clean up on owner close', async (t) => {
  const { owner, call, write, wait } = fixture(t)
  write(
    'loop.mjs',
    ['let count = 0', 'setInterval(() => { count++ }, 20)', 'console.log("ACTIVE")'].join('\n')
  )
  const entry = await call('source', 'loop.mjs')
  const first = await call('start', { ...entry, lines: [] }, yes)
  await wait((s) => s?.state === 'running' && s.output.includes('ACTIVE'))
  await call('pause', first.id)
  await wait((s) => s?.state === 'paused')
  await call('stop', first.id)
  await wait((s) => s?.state === 'stopped')
  assert.equal(projectDebugBusy(), false)
  await call('start', { ...entry, lines: [2] }, yes)
  await wait((s) => s?.state === 'paused')
  await assert.rejects(call('stop', first.id), /unavailable/)
  owner.emit('closed')
  await wait((s) => s === null)
  assert.equal(projectDebugBusy(), false)
})
