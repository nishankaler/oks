const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ClaudeAccount } = require('../main/claude-account.cjs')

function fixture(t, login) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-claude-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'claude')
  fs.writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('node:fs')
const saved = ${JSON.stringify(path.join(dir, 'signed-in'))}
const [, command] = process.argv.slice(2)
if (process.env.OPENKEY_API_KEY || process.env.ANTHROPIC_API_KEY) process.exit(9)
if (command === 'status') {
  const loggedIn = fs.existsSync(saved)
  console.log(JSON.stringify({ loggedIn, ...(loggedIn ? { email: 'me@example.com', subscriptionType: 'max', token: 'hidden' } : {}) }))
  process.exitCode = loggedIn ? 0 : 1
}
if (command === 'logout') fs.rmSync(saved)
if (command === 'login') { ${login} }
`,
    { mode: 0o755 }
  )
  return file
}

test('Claude sign-in runs the CLI, reports progress and exposes no credentials', async (t) => {
  const file = fixture(t, `setTimeout(() => { fs.writeFileSync(saved, ''); process.exit(0) }, 300)`)
  const events = []
  const account = new ClaudeAccount({ find: () => file, emit: (row) => events.push(row) })
  assert.equal((await account.status()).connected, false)
  let returned = false
  const status = await account.connect(() => (returned = true))
  assert.equal(events[0].state, 'browser')
  assert.deepEqual(status, {
    installed: true,
    connected: true,
    state: 'idle',
    email: 'me@example.com',
    plan: 'max',
    organization: '',
  })
  assert.ok(returned)
  assert.equal((await account.disconnect()).connected, false)
})

test('Claude sign-in can be cancelled, timed out and retried', async (t) => {
  const file = fixture(t, 'setInterval(() => {}, 1000)')
  const account = new ClaudeAccount({ find: () => file })
  const job = account.connect()
  await assert.rejects(account.connect(), /browser/)
  account.cancel()
  assert.equal((await job).connected, false)
  account.loginTimeout = 50
  await assert.rejects(account.connect(), /timed out/)
})

test('Claude status handles a missing or incompatible CLI', async (t) => {
  assert.equal((await new ClaudeAccount({ find: () => undefined }).status()).installed, false)
  const file = fixture(t, 'process.exit(1)')
  await assert.rejects(new ClaudeAccount({ find: () => file }).connect(), /didn’t finish/)
  fs.writeFileSync(file, `#!${process.execPath}\nconsole.log('old version')`)
  assert.match((await new ClaudeAccount({ find: () => file }).status()).message, /Update Claude Code/)
})

test('Claude can switch between its isolated profile and the existing CLI sign-in', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-claude-home-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const account = new ClaudeAccount({ dir, find: () => undefined })
  assert.equal(account.configHome(), path.join(dir, 'claude-home'))
  await account.setSharedHome(true)
  assert.equal(account.configHome(), path.join(os.homedir(), '.claude'))
  assert.equal(account.environment().CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude'))
  assert.equal((await account.status()).usingSharedSignIn, true)
})

test('Claude sign-in downloads a missing CLI first and can be cancelled while downloading', async (t) => {
  const file = fixture(t, `fs.writeFileSync(saved, process.argv[4])`)
  const events = []
  let program
  let install = async ({ progress }) => {
    progress(40)
    return (program = file)
  }
  const account = new ClaudeAccount({
    find: () => program,
    emit: (row) => events.push(row),
    runtimes: { size: () => 100, install: (name, options) => install(options) },
  })
  const working = install
  install = ({ signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const job = account.connect()
  assert.equal((await account.status()).state, 'downloading')
  account.cancel()
  assert.deepEqual(await job, { installed: false, connected: false, state: 'idle', downloadSize: 100 })
  install = working
  assert.equal((await account.connect(undefined, 'console')).connected, true)
  assert.ok(events.some((row) => row.state === 'downloading' && row.progress === 40))
  assert.equal(fs.readFileSync(path.join(path.dirname(file), 'signed-in'), 'utf8'), '--console')
})
