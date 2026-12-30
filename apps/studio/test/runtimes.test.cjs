const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Runtimes } = require('../main/runtimes.cjs')

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-runtimes-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'source/package/vendor/test')
  fs.mkdirSync(path.join(source, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(source, 'bin/codex'), '#!/bin/sh\necho ready\n', { mode: 0o755 })
  fs.writeFileSync(path.join(source, 'unused'), 'extra')
  const archive = path.join(dir, 'source.tgz')
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', path.join(dir, 'source'), 'package'])
  const data = fs.readFileSync(archive)
  const catalog = {
    codex: {
      label: 'Codex',
      version: '2.0.0',
      program: 'bin/codex',
      keep: ['bin'],
      algorithm: 'sha512',
      encoding: 'base64',
      space: 1,
      targets: {
        test: {
          url: 'https://example.test/codex.tgz',
          size: data.length,
          digest: createHash('sha512').update(data).digest('base64'),
          root: 'package/vendor/test',
        },
      },
    },
  }
  const create = (body, options) =>
    new Runtimes(dir, { catalog, target: 'test', get: async () => new Response(body), ...options })
  return { dir, data, create, home: path.join(dir, 'runtimes') }
}

test('a verified download installs, reports progress and replaces the older version', async (t) => {
  const { data, create, home } = setup(t)
  fs.mkdirSync(path.join(home, 'codex-1.0.0'), { recursive: true })
  const runtimes = create(data)
  assert.equal(runtimes.find('codex'), undefined)
  const progress = []
  const program = await runtimes.install('codex', { progress: (n) => progress.push(n) })
  assert.equal(execFileSync(program, { encoding: 'utf8' }), 'ready\n')
  assert.equal(runtimes.find('codex'), program)
  assert.equal(progress.at(-1), 100)
  assert.deepEqual(fs.readdirSync(home), ['codex-2.0.0'])
  assert.equal(fs.existsSync(path.join(home, 'codex-2.0.0/unused')), false)
})

test('a single-file program installs without unpacking', async (t) => {
  const { dir, home } = setup(t)
  const data = Buffer.from('#!/bin/sh\necho claude\n')
  const catalog = {
    claude: {
      label: 'Claude Code',
      version: '1.0.0',
      program: 'claude',
      algorithm: 'sha256',
      encoding: 'hex',
      space: 1,
      targets: {
        test: {
          url: 'https://example.test/claude',
          size: data.length,
          digest: createHash('sha256').update(data).digest('hex'),
        },
      },
    },
  }
  const runtimes = new Runtimes(dir, { catalog, target: 'test', get: async () => new Response(data) })
  const program = await runtimes.install('claude')
  assert.equal(execFileSync(program, { encoding: 'utf8' }), 'claude\n')
  assert.deepEqual(fs.readdirSync(home), ['claude-1.0.0'])
})

test('changed, short, oversized, failed and cancelled downloads never install', async (t) => {
  const { data, create, home } = setup(t)
  const changed = Buffer.from(data)
  changed[20] ^= 1
  for (const body of [changed, data.subarray(1), Buffer.concat([data, data])]) {
    const runtimes = create(body)
    await assert.rejects(runtimes.install('codex'), /didn’t match the official release/)
    assert.equal(runtimes.find('codex'), undefined)
  }
  const offline = create(data, { get: async () => new Response('', { status: 503 }) })
  await assert.rejects(offline.install('codex'), /Check your connection/)
  const controller = new AbortController()
  await assert.rejects(
    create(data).install('codex', { signal: controller.signal, progress: () => controller.abort() }),
    { name: 'AbortError' }
  )
  await assert.rejects(create(data, { target: 'other' }).install('codex'), /isn’t available/)
  assert.deepEqual(fs.readdirSync(home), [])
})
