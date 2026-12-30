const { test } = require('node:test')
const assert = require('node:assert/strict')

test('Preview sources accept loopback addresses with or without a scheme', async () => {
  const { localAddress } = await import('../src/preview-url.mjs')
  assert.equal(localAddress(' localhost:5173 '), 'http://localhost:5173/')
  assert.equal(localAddress('HTTPS://LOCALHOST:8443/demo'), 'https://localhost:8443/demo')
  assert.equal(localAddress('[::1]:5174/path#test'), 'http://[::1]:5174/path#test')
  assert.equal(localAddress('127.0.0.1:5010/?page=2'), 'http://127.0.0.1:5010/?page=2')
})
test('Remote hosts, paths and credentials cannot become local preview links', async () => {
  const { localAddress } = await import('../src/preview-url.mjs')
  for (const url of [
    null,
    '',
    'file:///tmp/file',
    'javascript:alert(1)',
    'http://localhost.attacker.example',
    'https://public.example/',
    'https://127.0.0.1:8080@public.example',
    'http://user:pass@localhost:8000',
    '/localhost',
    '//localhost',
    'http://[::2]',
    'localhost:99999',
    'http://192.168.1.4:80',
  ])
    assert.equal(localAddress(url), undefined, url)
})
test('website addresses accept only credential-free HTTP(S) URLs while preserving bare localhost', async () => {
  const { httpAddress } = await import('../src/preview-url.mjs')
  assert.equal(httpAddress('https://example.test/path'), 'https://example.test/path')
  assert.equal(httpAddress('http://example.test:8080/'), 'http://example.test:8080/')
  assert.equal(httpAddress('localhost:5173'), 'http://localhost:5173/')
  for (const url of [
    'file:///tmp/file',
    'javascript:alert(1)',
    'https://user:pass@example.test/',
    'example.test',
  ])
    assert.equal(httpAddress(url), undefined, url)
})
