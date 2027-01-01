const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fetchWebpage, domain, unsafeAddress } = require('../main/webfetch.cjs')

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]
const html = (body) => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body,
})

test('webfetch rejects restricted IPv4, IPv6, mapped, and metadata addresses', async () => {
  for (const address of [
    '127.0.0.1',
    '10.20.30.40',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.169.254',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '2001:db8::1',
  ])
    assert.equal(unsafeAddress(address), true, address)
  assert.equal(unsafeAddress('8.8.8.8'), false)
  assert.equal(unsafeAddress('2606:4700:4700::1111'), false)
  assert.equal(domain('https://Example.test/path'), 'example.test')
  assert.throws(() => domain('http://127.0.0.1'), /restricted network/)
})

test('webfetch blocks unsafe DNS and rechecks redirects before making a request', async (t) => {
  const request = t.mock.fn(async () => html('page'))
  await assert.rejects(
    fetchWebpage('https://private.example/page', undefined, {
      lookup: async () => [{ address: '10.0.0.8', family: 4 }],
      request,
    }),
    /restricted network/
  )
  await assert.rejects(
    fetchWebpage('https://public.example/page', undefined, {
      lookup: publicLookup,
      request: async (url) =>
        url.hostname === 'public.example'
          ? { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }
          : html('unreachable'),
    }),
    /restricted network/
  )
  assert.equal(request.mock.callCount(), 0)
})

test('webfetch follows at most five public redirects and rejects unsupported schemes', async () => {
  let calls = 0
  const deps = {
    lookup: publicLookup,
    request: async (url) => {
      calls++
      return calls < 6
        ? { status: 302, headers: { location: `/step-${calls}` } }
        : html('<p>Finished</p>')
    },
  }
  assert.equal(await fetchWebpage('https://public.example/start', undefined, deps), 'Finished')
  calls = 0
  await assert.rejects(
    fetchWebpage('https://public.example/start', undefined, {
      ...deps,
      request: async () => {
        calls++
        return { status: 302, headers: { location: `/step-${calls}` } }
      },
    }),
    /redirected too many times/
  )
  await assert.rejects(fetchWebpage('file:///etc/passwd', undefined, deps), /HTTP and HTTPS/)
})

test('webfetch extracts readable HTML links, redacts output, and caps bytes and characters', async () => {
  const secret = 'openkey_p1.' + 's'.repeat(80)
  const page = await fetchWebpage('https://public.example/path', undefined, {
    lookup: publicLookup,
    request: async () =>
      html(`<nav>hidden nav</nav><script>hidden script</script><p>Read &amp; review</p><a href="/docs">Docs</a>${secret}`),
  })
  assert.match(page, /Read & review/)
  assert.match(page, /Docs \(https:\/\/public\.example\/docs\)/)
  assert.doesNotMatch(page, /hidden nav|hidden script|openkey_p1\./)

  await assert.rejects(
    fetchWebpage('https://public.example/large', undefined, {
      lookup: publicLookup,
      request: async () => html(Buffer.alloc(2 * 1024 * 1024 + 1)),
    }),
    /larger than 2 MB/
  )
  const long = await fetchWebpage('https://public.example/long', undefined, {
    lookup: publicLookup,
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'x'.repeat(20000),
    }),
  })
  assert.equal(long.length, 16000)
})

test('webfetch applies its timeout while resolving a host', async () => {
  await assert.rejects(
    fetchWebpage('https://slow.example/page', undefined, {
      timeoutMs: 10,
      lookup: () => new Promise(() => {}),
      request: async () => html('unreachable'),
    }),
    /timed out/
  )
})
