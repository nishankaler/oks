const test = require('node:test')
const assert = require('node:assert/strict')
const { resolve, reference } = require('../main/one-password.cjs')
test('MCP vault references pin the HTTPS destination and never disclose resolved values through storage or errors', async () => {
  const endpoint = 'https://example.invalid/mcp'
  const input = { opRef: 'op://Vault/Service/Access token', opAccount: 'personal' }
  const ref = reference(input, endpoint)
  const signal = new AbortController().signal
  let calls = 0
  const run = async (program, args, opts) => {
    assert.equal(program, '/fixture/op')
    assert.deepEqual(args, ['read', '--account=personal', '--no-newline', input.opRef])
    assert.equal(opts.env.OPENKEY_API_KEY, undefined)
    assert.equal(opts.env.OP_SERVICE_ACCOUNT_TOKEN, 'fixture-service')
    calls++
    return { stdout: 'fixture-provider' }
  }
  const read = (url) =>
    resolve(ref, url, signal, run, '/fixture/op', {
      OPENKEY_API_KEY: 'never',
      OP_SERVICE_ACCOUNT_TOKEN: 'fixture-service',
    })
  assert.equal(await read(endpoint), 'fixture-provider')
  assert.ok(!JSON.stringify(ref).includes('fixture-provider'))
  await assert.rejects(read('https://example.invalid/other'), /destination/)
  assert.equal(calls, 1)
  assert.throws(() => reference(input, 'http://localhost'))
  assert.throws(() => reference({ ...input, token: 'second' }, endpoint))
  assert.throws(() => reference({ ...input, opRef: 'op://bad' }, endpoint))
  await assert.rejects(
    resolve(
      ref,
      endpoint,
      signal,
      async () => {
        throw Error('fixture-provider')
      },
      '/fixture/op',
      {}
    ),
    (e) => !e.message.includes('fixture-provider')
  )
  await assert.rejects(
    resolve(ref, endpoint, signal, async () => ({ stdout: 'ok_live_p1.hidden' }), '/fixture/op', {}),
    /provider access token/
  )
})
