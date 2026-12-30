const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Credentials, quietStorage, locked } = require('../main/credentials.cjs')
const { Vault } = require('../main/openkey.cjs')
const { Models } = require('../main/models.cjs')
const key = 'ok_live_p1.' + 's'.repeat(80)
const row = () => ({ id: 'key-example', model: 'sample', secret: Buffer.from('sealed').toString('base64') })
function fixture(t, storage) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-credential-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, storage)
  vault.save([row()])
  return { vault, models: new Models(dir, storage, vault) }
}
test('saved keys resolve locally until sign-out and explicit verification still refreshes access', async (t) => {
  let reads = 0,
    checks = 0
  const { vault, models } = fixture(t, {
    decryptString() {
      reads++
      return key
    },
  })
  const id = row().id
  t.mock.method(global, 'fetch', async (url, { headers }) => {
    assert.equal(url, 'https://openkey.site/v1/models')
    assert.equal(headers.Authorization, 'Bearer ' + key)
    checks++
    return Response.json({ data: ['sample'] })
  })
  assert.equal((await models.forRequest(id, t.signal)).key, key)
  assert.equal((await models.forRequest(id, t.signal)).key, key)
  assert.equal(checks, 0)
  await models.verify(id, t.signal)
  assert.equal(reads, 1)
  assert.equal(checks, 1)
  assert.equal(JSON.stringify(models.list()).includes(key), false)
  assert.equal(fs.readFileSync(vault.file, 'utf8').includes(key), false)
  vault.save([])
  assert.throws(() => models.read(id), /saved model/)
  vault.save([row()])
  assert.equal(models.read(id).key, key)
  assert.equal(reads, 2)
})
test('denied silent reads never retry or call the interactive API until explicit unlock', async (t) => {
  let reads = 0,
    unlocks = 0
  const { vault, models } = fixture(t, {
    decryptString() {
      reads++
      throw Error('locked')
    },
    decryptStringAsync: async () => {
      unlocks++
      if (unlocks === 1) throw Error('denied')
      return { result: key }
    },
  })
  const id = row().id
  for (let i = 0; i < 3; i++) assert.throws(() => models.read(id), { message: locked })
  assert.deepEqual([reads, unlocks], [1, 0])
  await assert.rejects(models.unlock(id), /still locked/)
  assert.throws(() => models.read(id), { message: locked })
  assert.deepEqual([reads, unlocks], [1, 1])
  await models.unlock(id)
  assert.equal(models.read(id).key, key)
  assert.deepEqual([reads, unlocks], [1, 2])
  vault.keys[0].hidden = true
  assert.throws(() => models.read(id), /saved model/)
  await assert.rejects(models.unlock(id), /saved model/)
})
test('late unlocks cannot restore removed or changed keys and failed native access stays silent', async (t) => {
  const { vault, models } = fixture(t, { decryptStringAsync: async () => ({ result: key }) })
  const pending = models.unlock(row().id)
  vault.save([])
  await assert.rejects(pending, /changed/)
  const cache = new Credentials(() => {
    throw Error('helper unavailable')
  })
  let calls = 0
  assert.throws(() => cache.read(row(), { decryptString: () => ++calls }), { message: locked })
  assert.equal(calls, 0)
})
test('replacing the encrypted provider record invalidates cached data and preserves endpoint checks', async (t) => {
  let reads = 0
  const { models } = fixture(t, {
    decryptString(data) {
      reads++
      return data.toString()
    },
  })
  const id = 'provider-test'
  const value = { model: 'example', base: 'https://example.test/v1', key: 'dummy', protocol: 'chat' }
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64')
  models.rows = [{ id, model: value.model, base: value.base, secret: encode(value) }]
  assert.equal(models.read(id).key, 'dummy')
  models.rows[0].secret = encode({ ...value, key: 'new' })
  assert.equal(models.read(id).key, 'new')
  models.rows[0].base = 'https://different.test'
  assert.throws(() => models.read(id), /changed/)
  assert.equal(reads, 2)
})
test(
  'Mac helper returns the synchronous value and propagates denial without retrying',
  { skip: process.platform !== 'darwin' || !fs.existsSync(path.join(__dirname, '../build/keychain.node')) },
  () => {
    const helper = require('../build/keychain.node')
    let calls = 0
    assert.throws(
      () =>
        helper.withoutPrompt(() => {
          calls++
          throw Error('denied')
        }),
      /denied/
    )
    assert.equal(calls, 1)
    assert.equal(
      helper.withoutPrompt(() => helper.withoutPrompt(() => 42)),
      42
    )
    assert.throws(() => helper.withoutPrompt('not an operation'), /synchronous/)
  }
)

const { takeConfiguredKey } = require('../main/configured-key.cjs')
const saved = () => ({ ...row(), label: 'Key •••• ' + key.slice(-4) })
function freshProfile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-launch-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  new Vault(dir, {}).save([saved()])
  return dir
}

test('Studio takes only the configured key and removes it before child processes inherit it', () => {
  const inherited = { OPENKEY_API_KEY: key }
  let calls = 0
  const login = () => {
    calls++
    return key + '\n'
  }
  assert.equal(takeConfiguredKey(inherited, login), key)
  assert.equal('OPENKEY_API_KEY' in inherited, false)
  assert.equal(calls, 0)
  assert.equal(takeConfiguredKey({}, login), key)
  assert.equal(takeConfiguredKey({ OPENKEY_API_KEY: key.repeat(6) }, login), key)
  assert.equal(takeConfiguredKey({ OPENKEY_API_KEY: 'unrelated' }, login), '')
  assert.equal(
    takeConfiguredKey({}, () => {
      throw Error('no login session')
    }),
    ''
  )
  assert.equal(
    takeConfiguredKey({}, () => key + ' ' + key),
    ''
  )
  assert.equal(takeConfiguredKey({}), '')
})

test('cold launches use the configured credential for chat without Keychain, credentials in transcripts or a manual unlock', async (t) => {
  const { Agent } = require('../main/agent.cjs'),
    { Library } = require('../main/library.cjs')
  const dir = freshProfile(t)
  const root = path.join(dir, 'project')
  fs.mkdirSync(root)
  let access = 0,
    checks = 0,
    chats = 0
  const forbidden = () => {
    access++
    throw Error('No credential prompts allowed')
  }
  const storage = { decryptString: forbidden, decryptStringAsync: forbidden, encryptString: forbidden }
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + key)
    if (url === 'https://openkey.site/v1/models') {
      checks++
      return Response.json({ data: [saved().model] })
    }
    assert.equal(url, 'https://openkey.site/v1/chat/completions')
    assert.equal(options.body.includes(key), false)
    chats++
    return Response.json({ choices: [{ message: { content: 'Done' } }] })
  })
  for (let i = 0; i < 2; i++) {
    const library = new Library(dir)
    const project = library.open(root).id
    const vault = new Vault(dir, storage, key)
    const models = new Models(dir, storage, vault)
    const [m] = models.list()
    assert.equal(m.configured, true)
    assert.equal(JSON.stringify(models.list()).includes(key), false)
    const end = Promise.withResolvers()
    const agent = new Agent(
      dir,
      library,
      models,
      (event) => {
        if (event.method === 'turn/completed') end.resolve(event.params.turn)
      },
      {}
    )
    t.after(() => agent.engine.close())
    const chat = await agent.send({ project, text: 'Check this code', mode: 'read', model: m.id })
    const turn = await end.promise
    agent.engine.close()
    assert.equal(turn.status, 'completed', turn.error?.message)
    assert.equal(JSON.stringify(agent.history(chat.id)).includes(key), false)
    assert.equal(fs.readFileSync(vault.configured.file, 'utf8').includes(key), false)
    assert.equal(fs.statSync(vault.configured.file).mode & 0o777, 0o600)
    assert.equal(fs.readFileSync(vault.file, 'utf8').includes(key), false)
    vault.configured.clear()
  }
  assert.deepEqual([access, checks, chats], [0, 1, 2])
})

test('an ambiguous, hidden, unapproved or different configured model cannot be selected automatically', async (t) => {
  const dir = freshProfile(t)
  const vault = new Vault(dir, {}, key)
  const id = saved().id
  vault.keys.push({ ...saved(), id: 'key-duplicate' })
  assert.equal(
    vault.list().some((m) => m.configured),
    false
  )
  vault.keys.pop()
  vault.keys[0].hidden = true
  assert.throws(() => vault.read(id), /saved model/)
  vault.keys[0].hidden = false
  const check = t.mock.method(global, 'fetch', async () => Response.json({ data: ['something-else'] }))
  await assert.rejects(vault.verify(id), /no longer/)
  assert.equal(fs.existsSync(vault.configured.file), false)
  check.mock.mockImplementation(async () => Response.json({ data: [saved().model] }))
  await vault.verify(id)
  const other = 'ok_live_p1.' + 'q'.repeat(76) + key.slice(-4)
  const swapped = new Vault(dir, {}, other)
  assert.equal(!!swapped.list()[0].configured, false)
  assert.throws(() => swapped.read(id), /locked/)
  const changed = new Vault(dir, {}, key)
  changed.keys[0].model = 'another'
  assert.throws(() => changed.read(id), /locked/)
  vault.save([])
  assert.equal(fs.existsSync(vault.configured.file), false)
  assert.deepEqual(new Vault(dir, {}, key).list(), [])
})

test('Agents storage never touches the keychain outside the no-prompt wrapper', () => {
  let silent = false
  let denied = false
  const guard = (value) => {
    assert.ok(silent, 'keychain access could show a password prompt')
    if (denied) throw Error('User interaction is not allowed.')
    return value
  }
  const quiet = (operation) => {
    silent = true
    try {
      return operation()
    } finally {
      silent = false
    }
  }
  const storage = quietStorage(
    {
      isEncryptionAvailable: () => guard(true),
      encryptString: (text) => guard(Buffer.from(text)),
      decryptString: (data) => guard(data.toString()),
    },
    quiet
  )
  assert.equal(storage.isEncryptionAvailable(), true)
  assert.equal(storage.decryptString(storage.encryptString('secret')), 'secret')
  denied = true
  assert.equal(storage.isEncryptionAvailable(), false)
  assert.throws(() => storage.decryptString(Buffer.from('secret')), /not allowed/)
})
