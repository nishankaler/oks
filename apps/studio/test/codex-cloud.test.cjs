const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { CodexCloud, needsApproval } = require('../main/codex-cloud.cjs')

const threadId = '12345678-1234-1234-1234-123456789abc'

function child() {
  const process = new EventEmitter()
  process.pid = 4242
  process.exitCode = null
  process.killed = false
  process.stdout = new PassThrough()
  process.stderr = new PassThrough()
  process.kill = (signal) => {
    process.killed = true
    process.emit('close', null, signal)
    return true
  }
  return process
}

function setup({ runtime = '/managed/codex', spawnProcess, origin = true, local = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-codex-cloud-'))
  const cwd = path.join(dir, 'repo')
  fs.mkdirSync(cwd)
  if (origin) {
    execFileSync('git', ['init', '--quiet'], { cwd })
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/21ar/TMS.git'], { cwd })
  }
  const runtimes = {
    find: () => runtime,
    install: async () => {
      return runtime
    },
  }
  const chatgpt = {
    account: {},
    codexHome: path.join(dir, 'codex-home'),
    sessionOnly: false,
    local,
  }
  const service = new CodexCloud({
    dir,
    runtimes,
    chatgpt,
    spawnProcess: spawnProcess || (() => child()),
  })
  return {
    service,
    dir,
    cwd,
    runtimes,
    chatgpt,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

test('Codex Cloud uses no shell, separates the prompt with --, parses and redacts JSONL', async () => {
  let args
  let options
  const { service, cwd, dir, cleanup } = setup({
    spawnProcess: (_program, nextArgs, nextOptions) => {
      args = nextArgs
      options = nextOptions
      return spawn(process.execPath, [
        path.join(__dirname, 'fixtures', 'fake-codex-cloud.cjs'),
        ...nextArgs,
      ], nextOptions)
    },
  })
  try {
    const prompt = 'fix the tests; printf unsafe'
    const result = await service.start({ cwd, prompt, env: 'project_123' })
    assert.equal(options.shell, false)
    assert.equal(options.env.CODEX_HOME, path.join(dir, 'chatgpt-profile'))
    assert.equal(args.includes('-c'), false)
    assert.deepEqual(args, [
      'exec', '--cloud', '--env', 'project_123', '--json', '-C', cwd, '--', prompt,
    ])
    assert.equal(result.threadId, threadId)
    assert.equal(result.status, 'completed')
    assert.deepEqual(result.steps, ['Finished [redacted]'])
    assert.equal(result.currentStep, 'Finished')
    assert.equal(result.finalText, 'Finished [redacted]')
    assert.equal(result.url, undefined)
  } finally {
    cleanup()
  }
})

test('Codex Cloud reads the real 0.180 JSONL phases and uses the final answer only', () => {
  const { service, cleanup } = setup()
  try {
    const run = {
      id: 'fixture',
      status: 'running',
      steps: [],
      finalText: '',
      started: Date.now(),
    }
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'codex-cloud-real.jsonl'), 'utf8')
    for (const line of fixture.trim().split('\n')) service.event(run, JSON.parse(line))
    const commentary = JSON.parse(fixture.trim().split('\n')[2]).item.text
    assert.ok(run.steps.includes(commentary))
    assert.notEqual(run.finalText, commentary)
    assert.equal(run.finalText, JSON.parse(fixture.trim().split('\n')[3]).item.text)
    assert.equal(run.status, 'completed')
  } finally {
    cleanup()
  }
})

test('Codex Cloud falls back to the existing local Codex sign-in', async () => {
  let options
  const { service, cwd, chatgpt, dir, cleanup } = setup({
    local: true,
    spawnProcess: (_program, _args, nextOptions) => {
      options = nextOptions
      const fake = child()
      setImmediate(() => {
        fake.exitCode = 0
        fake.emit('close', 0, null)
      })
      return fake
    },
  })
  try {
    await service.start({ cwd, prompt: 'test' })
    assert.equal(options.env.CODEX_HOME, chatgpt.codexHome)
    assert.equal(options.env.HOME, os.homedir())
    assert.equal(options.cwd, cwd)
    assert.ok(fs.existsSync(path.join(dir, 'chatgpt-local')))
  } finally {
    cleanup()
  }
})

test('Codex Cloud asks for a GitHub origin and saved environment when the project has none', async () => {
  const { service, cwd, cleanup } = setup({ origin: false })
  try {
    await assert.rejects(
      service.start({ cwd, prompt: 'test' }),
      /GitHub origin and Codex Cloud setup.*https:\/\/chatgpt\.com\/codex\/settings\/environments/
    )
  } finally {
    cleanup()
  }
})

test('Codex Cloud links an unconfigured GitHub repository to environment setup', async () => {
  const { service, cwd, cleanup } = setup({
    spawnProcess: () => {
      const fake = child()
      setImmediate(() => {
        fake.stderr.write('Repository is not configured for Codex Cloud')
        fake.exitCode = 1
        fake.emit('close', 1, null)
      })
      return fake
    },
  })
  try {
    const result = await service.start({ cwd, prompt: 'test' })
    assert.equal(result.status, 'failed')
    assert.match(result.error, /https:\/\/chatgpt\.com\/codex\/settings\/environments/)
  } finally {
    cleanup()
  }
})

test('Codex Cloud probe uses plain Node and prints usage without Electron', () => {
  const script = path.join(__dirname, '..', 'scripts', 'codex-cloud-probe.cjs')
  const result = spawnSync(process.execPath, [script, '--invalid'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Usage: node codex-cloud-probe\.cjs/)
})

test('Codex Cloud resumes a known cloud thread and validates environment IDs', async () => {
  const calls = []
  const { service, cwd, cleanup } = setup({
    spawnProcess: (_program, args) => {
      calls.push(args)
      const fake = child()
      setImmediate(() => {
        fake.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: threadId }) + '\n')
        fake.exitCode = 0
        fake.emit('close', 0, null)
      })
      return fake
    },
  })
  try {
    await service.start({ cwd, prompt: 'start', env: 'env-1234' })
    await service.followUp({ threadId, prompt: 'follow up' })
    assert.equal(calls[1][0], 'exec')
    assert.equal(calls[1][1], 'resume')
    assert.equal(calls[1][2], threadId)
    assert.ok(calls[1].includes('--cloud'))
    await assert.rejects(
      service.start({ cwd, prompt: 'bad env', env: '../bad' }),
      /Invalid Codex Cloud environment ID/
    )
    await assert.rejects(
      service.start({ cwd, prompt: 'x'.repeat(32001) }),
      /up to 32,000 characters/
    )
    assert.throws(
      () => service.followUp({ threadId: 'not-a-uuid', prompt: 'bad id' }),
      /Invalid Codex Cloud thread ID/
    )
  } finally {
    cleanup()
  }
})

test('Codex Cloud installs the managed runtime when missing', async () => {
  let installed = false
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-codex-runtime-'))
  const cwd = path.join(dir, 'repo')
  fs.mkdirSync(cwd)
  execFileSync('git', ['init', '--quiet'], { cwd })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/21ar/TMS.git'], { cwd })
  const runtime = '/managed/codex-0.180.0'
  const fake = child()
  const service = new CodexCloud({
    dir,
    chatgpt: { account: {}, codexHome: path.join(dir, 'codex-home') },
    runtimes: {
      find: () => installed ? runtime : null,
      install: async (name) => {
        assert.equal(name, 'codex')
        installed = true
      },
    },
    spawnProcess: (program) => {
      assert.equal(program, runtime)
      setImmediate(() => {
        fake.exitCode = 0
        fake.emit('close', 0, null)
      })
      return fake
    },
  })
  try {
    await service.start({ cwd, prompt: 'safe fake task' })
    assert.equal(installed, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Codex Cloud stop terminates the process group', async (t) => {
  const fake = child()
  const { service, cwd, cleanup } = setup({ spawnProcess: () => fake })
  const originalKill = process.kill
  const signals = []
  process.kill = (pid, signal) => {
    signals.push([pid, signal])
    fake.exitCode = null
    fake.emit('close', null, signal)
    return true
  }
  t.after(() => {
    process.kill = originalKill
    cleanup()
  })
  const running = service.start({ cwd, prompt: 'wait' })
  await new Promise(setImmediate)
  const [run] = service.list()
  assert.equal(service.stop(run.id), true)
  assert.deepEqual(signals[0], [-fake.pid, 'SIGTERM'])
  assert.equal((await running).status, 'stopped')
})

test('Codex Cloud bounds output and reports an exceeded limit as failure', async (t) => {
  const fake = child()
  const { service, cwd, cleanup } = setup({ spawnProcess: () => fake })
  const originalKill = process.kill
  process.kill = (_pid, signal) => {
    fake.exitCode = null
    fake.emit('close', null, signal)
    return true
  }
  t.after(() => {
    process.kill = originalKill
    cleanup()
  })
  const running = service.start({ cwd, prompt: 'bounded output' })
  await new Promise(setImmediate)
  fake.stdout.write('x'.repeat(1024 * 1024 + 1))
  const result = await running
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'Codex Cloud output exceeded the 1 MB limit.')
})

test('Codex Cloud approval is required by default and unavailable in Read Only', () => {
  assert.equal(needsApproval('edit', false), true)
  assert.equal(needsApproval('edit', true), false)
  assert.throws(() => needsApproval('read', false), /unavailable in Read Only/)
})
