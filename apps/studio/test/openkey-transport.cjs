// Exercise Chromium's real API transport against a local, unbilled stream.
const { app, session } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { preconnect, apiFetch, useTransport, base } = require(path.join(source, 'main/openkey.cjs'))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-transport-'))
app.setPath('userData', dir)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')

async function test() {
  const sockets = new Set()
  const received = []
  const finish = Promise.withResolvers()
  const server = http.createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    received.push({ socket: req.socket, headers: req.headers, url: req.url, data })
    if (req.url === '/v1/models') {
      res.writeHead(302, { location: '/other' })
      res.end()
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'set-cookie': 'issued=ignore',
    })
    res.write('data: first\n\n')
    await finish.promise
    res.end('data: [DONE]\n\n')
  })
  server.on('connection', (socket) => sockets.add(socket))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = 'http://127.0.0.1:' + server.address().port
    const network = session.fromPartition('openkey-api', { cache: false })
    await network.cookies.set({ url, name: 'sample', value: 'unused' })
    let preparations = 0
    useTransport({
      webRequest: network.webRequest,
      preconnect(opts) {
        assert.equal(opts.url, base)
        preparations++
        network.preconnect({ ...opts, url })
      },
      fetch(endpoint, opts) {
        return network.fetch(url + new URL(endpoint).pathname, opts)
      },
    })
    preconnect()
    preconnect()
    for (let i = 0; i < 100 && !sockets.size; i++) await delay(20)
    assert.equal(preparations, 1)
    assert.equal(sockets.size, 1)
    assert.equal(received.length, 0)
    const socket = [...sockets][0]
    const response = await apiFetch(base + '/chat/completions', {
      method: 'POST',
      body: '{"stream":true}',
      headers: { authorization: 'Bearer fixture-only', 'content-type': 'application/json' },
    })
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    assert.equal((await reader.read()).value, 'data: first\n\n')
    finish.resolve()
    assert.equal((await reader.read()).value, 'data: [DONE]\n\n')
    await reader.read()
    assert.equal(received[0].headers.cookie, undefined)
    assert.deepEqual(await network.cookies.get({ name: 'issued' }), [])
    assert.equal(received[0].headers.authorization, 'Bearer fixture-only')
    assert.equal(received[0].data, '{"stream":true}')
    assert.ok(received[0].socket === socket, 'The first message must use the prepared socket')
    await assert.rejects(apiFetch(base + '/models', {}))
    assert.equal(received.length, 2)
    assert.ok(received[1].socket === socket, 'Subsequent requests should use the live connection')
    assert.throws(() => apiFetch('https://example.org/v1/models', {}), /destination/)
    console.log('Passed preconnection, socket reuse, streaming, cookie isolation and redirect checks.')
  } finally {
    finish.resolve()
    server.close()
    server.closeAllConnections()
  }
}
const timeout = setTimeout(() => {
  console.error('Transport timeout')
  app.exit(1)
}, 15000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
app
  .whenReady()
  .then(test)
  .then(
    () => app.quit(),
    (e) => {
      console.error(e)
      app.exit(1)
    }
  )
