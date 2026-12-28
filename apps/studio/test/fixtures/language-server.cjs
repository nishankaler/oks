// Executed only in a temporary Node child. No external tools, packages or network.
function mockServer() {
  const assert = require('node:assert/strict')
  const { pathToFileURL } = require('node:url')
  const mode = process.argv[2]
  const uri = pathToFileURL('sample file.ts').href
  const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } }
  let opened = false,
    denied = 0,
    initialized = false
  function send(packet) {
    const body = JSON.stringify({ jsonrpc: '2.0', ...packet })
    const bytes = Buffer.from('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
    const offset = Math.max(5, bytes.indexOf('🧭') + 2)
    process.stdout.write(bytes.subarray(0, offset))
    process.stdout.write(bytes.subarray(offset))
  }
  function handle({ id, method, params, error }) {
    if (mode === 'silent') return
    if (mode === 'oversize') return process.stdout.write('Content-Length: 9999999\r\n\r\n')
    if (mode === 'invalid') return process.stdout.write('Content-Length: 3\r\n\r\n???')
    if (mode === 'exit') process.exit(1)
    if (!method) {
      assert.equal(error.code, -32601)
      denied++
      return
    }
    const reply = (result) => send({ id, result })
    if (method === 'initialize') {
      assert.equal(process.env.LANGUAGE_TEST_SECRET, undefined)
      assert.equal(process.env.NODE_OPTIONS, undefined)
      assert.equal(params.rootUri, pathToFileURL(process.cwd()).href)
      for (const name of [
        'workspace/applyEdit',
        'client/registerCapability',
        'workspace/executeCommand',
        'workspace/readFile',
      ])
        send({ id: name, method: name, params: { uri } })
      return reply({
        capabilities: {
          diagnosticProvider: {},
          positionEncoding: mode === 'encoding' ? 'utf-8' : 'utf-16',
        },
      })
    }
    if (method === 'initialized') {
      assert.equal(denied, 4)
      initialized = true
      return
    }
    if (method === 'textDocument/didOpen') {
      assert.ok(initialized)
      assert.deepEqual(params.textDocument, {
        uri,
        languageId: mode === 'language-id' ? 'typescriptreact' : 'typescript',
        version: 1,
        text: '// hi\r\n🧭foo',
      })
      opened = true
      const publish = (uri, version, message) =>
        send({
          method: 'textDocument/publishDiagnostics',
          params: { uri, version, diagnostics: [{ range, message, severity: 2 }] },
        })
      publish(uri, 1, 'Check openkey_p1.redacted')
      publish(uri, 0, 'stale')
      publish(pathToFileURL('other.ts').href, 1, 'unrequested')
      return
    }
    if (method === 'textDocument/didClose') return
    if (method === 'shutdown') return reply(null)
    if (method === 'exit') process.exit(0)
    assert.ok(opened)
    assert.deepEqual(params.textDocument, { uri })
    if (method === 'textDocument/diagnostic') return reply({ kind: 'full', items: [] })
    assert.deepEqual(params.position, range.start)
    if (mode === 'error')
      return send({ id, error: { code: -1, message: 'openkey_p1.secret /home/private' } })
    if (method === 'textDocument/rename') {
      const edits = [{ range, newText: params.newName }]
      return reply({ changes: { [uri]: edits, [pathToFileURL('other.ts').href]: edits } })
    }
    if (method === 'textDocument/definition')
      return reply([{ targetUri: pathToFileURL('other.ts').href, targetSelectionRange: range }])
    if (method === 'textDocument/references') {
      assert.equal(params.context.includeDeclaration, true)
      return reply(
        [
          uri,
          'https://example.org',
          ...['../outside.ts', '.env', 'link.ts', 'missing.ts'].map((f) => pathToFileURL(f).href),
        ].map((uri) => ({ uri, range }))
      )
    }
    if (method === 'textDocument/hover')
      return reply({ contents: { value: '🧭 <b>text</b> ok_live_p1.hidden' } })
    if (method === 'textDocument/completion')
      return reply({ items: [{ label: 'foo', command: { command: 'ignored' }, insertText: 'never' }] })
    assert.fail('Unexpected request')
  }
  let data = Buffer.alloc(0)
  process.stdin.on('data', (chunk) => {
    data = Buffer.concat([data, chunk])
    for (;;) {
      const header = data.indexOf('\r\n\r\n')
      if (header < 0) return
      const end = header + 4 + Number(data.toString('ascii', 0, header).split(':')[1])
      if (data.length < end) return
      handle(JSON.parse(data.toString('utf8', header + 4, end)))
      data = data.subarray(end)
    }
  })
}

module.exports = mockServer
