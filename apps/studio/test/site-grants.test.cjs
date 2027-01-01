const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { SiteGrants } = require('../main/site-grants.cjs')

test('always allowed websites are normalized, persisted securely, and removable', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sites-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sites = new SiteGrants(dir)
  sites.add('EXAMPLE.Test')
  assert.deepEqual(sites.list(), ['example.test'])
  assert.equal(sites.has('Example.Test'), true)
  assert.equal(fs.statSync(sites.file).mode & 0o777, 0o600)
  assert.equal(fs.existsSync(sites.file + '.tmp'), false)

  const reopened = new SiteGrants(dir)
  assert.deepEqual(reopened.remove('EXAMPLE.test'), [])
  assert.deepEqual(reopened.list(), [])
})

test('always allowed websites reject schemes, paths, ports, and malformed hostnames', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sites-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sites = new SiteGrants(dir)
  for (const value of [
    'https://example.test',
    'example.test/path',
    'example.test:443',
    'example..test',
    '-example.test',
  ])
    assert.throws(() => sites.add(value), /hostname without a scheme or path/)
  assert.deepEqual(sites.list(), [])
})
