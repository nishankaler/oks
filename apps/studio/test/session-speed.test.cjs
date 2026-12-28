const { test } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { SessionStore } = require('../main/account-sync.cjs')
const { loginItem } = require('../main/mac-login.cjs')
const { CliModels } = require('../main/cli-models.cjs')
const { Models } = require('../main/models.cjs')
const { Vault } = require('../main/openkey.cjs')
const { streamText, publicDelta } = require('../main/stream.cjs')
function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oks-login-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('new logins survive a different app identity and sign-out removes only the current login', (t) => {
  const dir = directory(t)
  const items = new Map()
  const item = (id, value) => {
    if (value === null) return items.delete(id)
    if (value) return items.set(id, Buffer.from(value))
    return items.has(id) && Buffer.from(items.get(id))
  }
  const blocked = () => {
    throw Error('old build')
  }
  const first = new SessionStore(dir, blocked, item)
  const token = 'oks1.' + 'd'.repeat(150)
  first.save(token, true)
  const updated = new SessionStore(dir, blocked, item)
  assert.equal(updated.read(), token)
  assert(!fs.readFileSync(first.file, 'utf8').includes(token))
  updated.clear()
  assert.equal(items.size, 0)
  assert.equal(updated.read(), null)
})
test('the macOS client sends secrets only over stdin and verifies writes', () => {
  const id = randomUUID()
  const data = Buffer.from('a-test-grant')
  let input
  loginItem(id, data, (args, stdin) => {
    assert(!JSON.stringify(args).includes(data.toString()))
    if (stdin) {
      input = stdin
      assert.deepEqual(args, ['-i'])
      assert(input.toString().includes(data.toString('hex')))
    } else return Buffer.from(data)
  })
  assert(input.every((n) => n === 0))
  assert.throws(() => loginItem('bad\ninput', data, () => assert.fail()))
  assert.throws(() => loginItem(id, data, () => Buffer.from('wrong')), /unavailable/)
})
test('a session-only model with null ciphertext never invokes Keychain or a decrypt prompt', async (t) => {
  const vault = new Vault(directory(t), {
    decryptString: () => assert.fail(),
    decryptStringAsync: () => assert.fail(),
  })
  const row = { id: 'key-example', model: 'sample', secret: null, sessionOnly: true }
  vault.save([row])
  assert.equal(vault.list()[0].needsSync, true)
  assert.throws(() => vault.read(row.id), /Sync models/)
  await assert.rejects(vault.unlock(row.id), /Sync models/)
  vault.credentials.rememberPurchase(row, 'openkey_p1.' + 't'.repeat(80))
  assert(!vault.list()[0].needsSync)
  await vault.unlock(row.id)
  vault.save([])
  assert(!vault.credentials.ready(row))
})
test('terminal entries are distinct, selected explicitly, bound to the current profile and never copied into Studio', async (t) => {
  const dir = directory(t),
    file = path.join(dir, 'models.json')
  const prefix = 'openkey_p1.' + 's'.repeat(8)
  const row = { model: 'test-model', saved: true, prefix }
  const key = prefix + 'z'.repeat(72)
  fs.writeFileSync(
    file,
    JSON.stringify([row, { ...row, model: 'hidden', saved: false }, { ...row, prefix: 'injected\n' }]),
    { mode: 0o600 }
  )
  let reads = 0
  const cli = new CliModels(file, (args) => {
    reads++
    assert.deepEqual(args, [
      'find-generic-password',
      '-a',
      'OpenKey',
      '-s',
      'site.openkey.cli.' + Buffer.from(prefix).toString('hex'),
      '-w',
    ])
    return Buffer.from(key)
  })
  const vault = new Vault(dir, {})
  vault.save([{ id: 'key-unavailable', model: row.model, sessionOnly: true, secret: null }])
  const models = new Models(dir, {}, vault, null, cli)
  const [session, local] = models.list()
  assert.equal(models.list().length, 2)
  assert.throws(() => models.read(session.id), /Sync models/)
  assert.equal(reads, 0)
  assert(!JSON.stringify(local).includes(prefix))
  assert.equal(models.read(local.id).key, key)
  assert.equal((await models.verify(local.id, t.signal)).key, key)
  assert.equal(reads, 1)
  assert(!fs.readFileSync(vault.file, 'utf8').includes(key))
  fs.writeFileSync(file, '[]')
  assert.throws(() => models.read(local.id), /no longer connected/)
  fs.writeFileSync(file, JSON.stringify([row]))
  cli.readItem = () => Buffer.from('ok_live_p1.' + 'q'.repeat(80))
  assert.throws(() => models.read(local.id), /reconnect/)
})
test('chat on a verified purchase skips the extra list request but explicit verification still checks', async (t) => {
  const vault = new Vault(directory(t), { decryptString: () => 'openkey_p1.' + 'k'.repeat(80) })
  vault.save([{ id: 'key-1', secret: 'ZXhhbXBsZQ==', model: 'example' }])
  let checks = 0
  t.mock.method(global, 'fetch', async () => {
    checks++
    return Response.json({ data: ['example'] })
  })
  await vault.forRequest('key-1', t.signal)
  assert.equal(checks, 0)
  await vault.verify('key-1', t.signal)
  assert.equal(checks, 1)
})
test('streaming preserves split key redaction and ordinary code, hiding split actions', () => {
  for (const prefix of ['ok_live_p1.', 'openkey_p1.']) {
    const key = prefix + 'p'.repeat(100)
    for (let i = 1; i < key.length; i++) {
      let result = ''
      const display = publicDelta((t) => {
        result += t
      })
      display('Text ' + key.slice(0, i))
      display(key.slice(i))
      display(' end.')
      assert.equal(result, 'Text [hidden] end.')
    }
  }
  let shown = ''
  const display = publicDelta((t) => {
    shown += t
  })
  for (const p of [
    '```js\n',
    'function test() {',
    ' return true }\n```\n',
    'Hi { "stu',
    'dio"  ',
    ': "run" }',
  ])
    display(p)
  assert.equal(shown, '```js\nfunction test() { return true }\n```\nHi ')
})
test('one network buffer produces a single update, without waiting for end of stream', async () => {
  const parts = [],
    encoder = new TextEncoder(),
    first = Promise.withResolvers()
  let stream
  const response = new Response(
    new ReadableStream({
      start(c) {
        stream = c
      },
    })
  )
  const reply = streamText(response, (text) => {
    parts.push(text)
    first.resolve()
  })
  const token = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'chunk!' } }] }) + '\n\n'
  stream.enqueue(encoder.encode(token.repeat(250)))
  await first.promise
  assert.deepEqual(parts, ['chunk!'.repeat(250)])
  stream.enqueue(encoder.encode(token + 'data: [DONE]\n\n'))
  stream.close()
  assert.equal(await reply, 'chunk!'.repeat(251))
})
