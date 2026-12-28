const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')
const { projectTools, closeProjectTools, projectToolsBusy, problems } = require('../main/project-tools.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tools-')))
  const project = { id: path.basename(root), root }
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  const invoke = (action, value, ask = async () => false) =>
    projectTools({ project, root, ask }, action, value)
  t.after(() => {
    closeProjectTools(project.id)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, project, write, invoke }
}

test('Project symbols and tests skip hidden, linked and generated paths', async (t) => {
  const { root, write, invoke } = fixture(t)
  write('src/lib.ts', '// Header\nexport async function startHere() {}\nexport class Runner {}')
  write('test/local.test.cjs', '// Test')
  write('tests/test_main.py', '# Test')
  write('pkg/value_test.go', 'package pkg')
  write('node_modules/x/lib.ts', 'export class Module {}')
  write('dist/external.test.cjs', 'const copied = 1')
  write('secrets/hide.js', 'const secret = 1')
  fs.symlinkSync(path.join(root, 'test/local.test.cjs'), path.join(root, 'link.test.cjs'))
  const { rows } = await invoke('symbols')
  assert.deepEqual(
    rows.map((r) => [r.name, r.kind, r.line]),
    [
      ['startHere', 'function', 2],
      ['Runner', 'class', 3],
    ]
  )
  const tasks = (await invoke('tests')).rows
  assert.equal(tasks.length, 3)
  assert.ok(tasks.some((r) => r.command === 'go test -p 2 ./pkg'))
  assert.ok(tasks.some((r) => r.command === 'python3 -m pytest -q ./tests/test_main.py'))
  assert.ok(tasks.some((r) => r.command.startsWith('node --test ')))
  assert.equal(await invoke('status'), null)
})

test('Task review includes lifecycle scripts and rejects changed manifests or arbitrary commands', async (t) => {
  const { invoke, write } = fixture(t)
  const manifest = (text) =>
    write(
      'package.json',
      JSON.stringify({
        scripts: {
          check: text,
          precheck: 'echo before',
          prebuild: 'docker build .',
          build: 'echo skip',
          'bad;name': 'echo never',
        },
      })
    )
  manifest('echo checked')
  const { rows } = await invoke('tests')
  assert.deepEqual(
    rows.map((r) => r.name),
    ['check', 'precheck']
  )
  await assert.rejects(invoke('run', { argv: ['node'] }), /Task changed/)
  await assert.rejects(
    invoke('run', rows[0].id, async (_title, detail) => {
      assert.match(detail, /precheck = echo before/)
      assert.match(detail, /check = echo checked/)
      return false
    }),
    /Declined/
  )
  await assert.rejects(
    invoke('run', rows[0].id, async () => {
      manifest('echo changed')
      return true
    }),
    /Task changed/
  )
  assert.equal(await invoke('status'), null)
  assert.equal(projectToolsBusy(), false)
})

test('Problems recognize compiler, Python and JS formats with bounded workspace-only links', () => {
  const root = '/tmp/Studio docs'
  const files = new Set(['src/lib.ts', 'test.py', 'a.js'])
  const log = [
    '\x1b[31msrc/lib.ts(2,8): error TS2010: missing symbol\x1b[0m',
    'src/lib.ts(2,8): error TS2010: missing symbol',
    root + '/src/lib.ts:4:19: warning: unused name',
    'File "test.py", line 11, in check',
    'at Object.test (' + pathToFileURL(root + '/a.js').href + ':19:4)',
    'a.js:8:1: error: openkey_p1.DoNotShare',
    'missing.py:8:1: error: unknown',
    '../test.py:8:1: error: outside',
    '/etc/hosts:1:1: error: outside',
    'src/lib.ts:0:1: invalid line',
  ].join('\n')
  const rows = problems(root, files, log)
  assert.deepEqual(
    rows.map((r) => [r.path, r.line, r.column]),
    [
      ['src/lib.ts', 2, 8],
      ['src/lib.ts', 4, 19],
      ['test.py', 11, 0],
      ['a.js', 19, 4],
      ['a.js', 8, 1],
    ]
  )
  assert.equal(rows[1].level, 'warning')
  assert.equal(JSON.stringify(rows).includes('DoNotShare'), false)
  const many = Array.from({ length: 180 }, (_, i) => 'a.js:' + (i + 1) + ':4: issue')
  assert.equal(problems(root, files, many.join('\n')).length, 100)
})

async function finish(invoke) {
  for (let i = 0; i < 200; i++) {
    const result = await invoke('status')
    if (result.status !== 'running') return result
    await delay(50)
  }
  assert.fail('Local test process did not finish.')
}

test('A reviewed run returns linked failures, reruns require approval and Stop is scoped to the job', async (t) => {
  const { invoke, write, project } = fixture(t)
  write('src/lib.ts', 'const answer = 42')
  write('local.test.cjs', "console.error('src/lib.ts:1:2: error: fixture failure')\nprocess.exitCode = 1")
  const task = (await invoke('tests')).rows[0]
  const yes = async () => true
  await invoke('run', task.id, yes)
  const failed = await finish(invoke)
  assert.equal(failed.status, 'failed')
  assert.ok(failed.problems.some((p) => p.path === 'src/lib.ts' && p.message.includes('fixture failure')))
  await assert.rejects(invoke('run', failed.task), /Declined/)
  assert.equal((await invoke('status')).id, failed.id)
  write('local.test.cjs', 'setTimeout(() => {}, 10000)')
  const job = await invoke('run', task.id, yes)
  assert.equal(projectToolsBusy(project.id), true)
  await assert.rejects(invoke('run', task.id, yes), /Finish or stop/)
  await assert.rejects(invoke('stop', failed.id), /Choose a running task/)
  await invoke('stop', job.id)
  assert.equal((await finish(invoke)).status, 'stopped')
  assert.equal(projectToolsBusy(project.id), false)
  closeProjectTools(project.id)
  assert.equal(await invoke('status'), null)
})
