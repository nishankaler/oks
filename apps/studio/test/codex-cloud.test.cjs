const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { spawn } = require('node:child_process')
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

function setup({ runtime = '/managed/codex', spawnProcess } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-codex-cloud-'))
  const cwd = path.join(dir, 'repo')
  fs.mkdirSync(cwd)
  const runtimes = {
    find: () => runtime,
    install: async () => {
      return runtime
    },
  }
  const chatgpt = { account: {}, codexHome: path.join(dir, 'codex-home'), sessionOnly: false }
  const service = new CodexCloud({
    dir,
    runtimes,
    chatgpt,
    spawnProcess: spawnProcess || (() => child()),
  })
  return { service, dir, cwd, runtimes, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('Codex Cloud uses no shell, separates the prompt with --, parses and redacts JSONL', async () => {
  let args
  let options
  const { service, cwd, cleanup } = setup({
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
