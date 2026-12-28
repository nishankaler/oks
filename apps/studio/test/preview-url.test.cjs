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
