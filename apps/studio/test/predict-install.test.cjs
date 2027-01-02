const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { install } = require('../main/predict-install.cjs')

function setup(t, gib = 3) {
  // Installation is simulated, including the volume the fake download lands on.
  t.mock.method(fs.promises, 'statfs', async () => ({ bavail: gib * 1024 ** 2, bsize: 1024 }))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio model '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const controller = new AbortController()
  const calls = []
  const phases = []
  const body = 'weights'
  const options = {
    target: 'darwin-arm64',
    files: { 'model.safetensors': [body.length, createHash('sha256').update(body).digest('hex')] },
    async run(command, args, settings) {
      calls.push({ command, args, settings })
      if (args.includes('venv')) {
        fs.mkdirSync(path.join(args.at(-1), 'bin'), { recursive: true })
        fs.writeFileSync(path.join(args.at(-1), 'bin/python3'), 'runtime')
      }
      if (command === '/usr/bin/curl') fs.writeFileSync(args[args.indexOf('-o') + 1], body)
    },
  }
  const start = () => install(root, controller.signal, (phase) => phases.push(phase), options)
  return { root, controller, calls, phases, options, start }
}

test('explicit setup verifies the download, isolates credentials and keeps existing files', async (t) => {
  const { root, calls, phases, start } = setup(t)
  fs.mkdirSync(path.join(root, 'personal-01'))
  assert.equal(calls.length, 0)
  await start()
  assert.deepEqual(phases, ['runtime', 'model', 'verifying'])
  assert.deepEqual(fs.readdirSync(root).sort(), ['model', 'personal-01', 'runtime'])
  assert.equal(fs.readFileSync(path.join(root, 'model/model.safetensors'), 'utf8'), 'weights')
  assert.equal(fs.readFileSync(path.join(root, 'runtime/bin/python3'), 'utf8'), 'runtime')
  const pip = calls.find((c) => c.args.includes('pip'))
  assert.ok(pip.args.includes('mlx-lm==0.32.2'))
  assert.ok(pip.args.includes('--only-binary=:all:'))
  const download = calls.find((c) => c.command === '/usr/bin/curl')
  assert.match(
    download.args.at(-1),
    /^https:\/\/huggingface\.co\/mlx-community\/[^/]+\/resolve\/[0-9a-f]{40}\/model\.safetensors$/
  )
  assert.equal(download.args[0], '-q')
  assert.equal(download.settings.env.HOME, download.settings.cwd)
  assert.equal(download.settings.env.HF_TOKEN, undefined)
  assert.equal(download.settings.env.PIP_CONFIG_FILE, '/dev/null')
  calls.length = 0
  await start()
  assert.deepEqual(
    calls.map((c) => c.command),
    [path.join(root, 'runtime/bin/python3')]
  )
})

test('a cancelled, corrupt or incomplete download never activates or leaves staging files', async (t) => {
  for (const mode of ['cancel', 'corrupt', 'short']) {
    const { root, controller, options, start } = setup(t)
    const initial = options.run
    options.run = async (...args) => {
      await initial(...args)
      if (args[0] !== '/usr/bin/curl') return
      if (mode === 'cancel') return controller.abort()
      fs.writeFileSync(args[1][args[1].indexOf('-o') + 1], mode === 'short' ? 'w' : 'changed')
    }
    await assert.rejects(start(), mode === 'cancel' ? { name: 'AbortError' } : /failed verification/)
    assert.deepEqual(fs.readdirSync(root), [])
  }
})

test('unsupported hosts, missing Python and pip failures expose no raw diagnostics', async (t) => {
  const { root, calls, options, start } = setup(t)
  options.target = 'darwin-x64'
  await assert.rejects(start(), /Apple silicon/)
  assert.equal(calls.length, 0)
  options.target = 'darwin-arm64'
  const initial = options.run
  options.run = async () => {
    throw Error('sensitive diagnostics')
  }
  await assert.rejects(start(), /^Error: Install Python/)
  options.run = async (...args) => {
    if (args[1].includes('pip')) throw Error('sensitive diagnostics')
    return initial(...args)
  }
  await assert.rejects(start(), {
    message: 'Couldn’t install MLX. Check your Python installation, macOS version and internet connection.',
  })
  assert.deepEqual(fs.readdirSync(root), [])
})

test('low space stops setup before staging or downloading anything', async (t) => {
  const { root, calls, phases, start } = setup(t, 1)
  await assert.rejects(start(), /Free up 2 GB/)
  assert.deepEqual(calls, [])
  assert.deepEqual(phases, [])
  assert.deepEqual(fs.readdirSync(root), [])
})
