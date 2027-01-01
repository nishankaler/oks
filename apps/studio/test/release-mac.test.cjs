const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chooseIdentity, verifySignature } = require('../scripts/release-mac.cjs')
const { studioBundleId } = require('../package.json')
const identity = 'Developer ID Application: Example (TEST)'
const list = '1) ABC "Apple Development: Example"\n2) DEF "' + identity + '"'

test('release requires a single matching distribution identity with a private key', () => {
  assert.equal(chooseIdentity(list), identity)
  assert.throws(() => chooseIdentity(list, '-'))
  assert.throws(() => chooseIdentity('0 valid identities found'))
  const two = list + '\n3) 123 "Developer ID Application: Another (OTHER)"'
  assert.throws(() => chooseIdentity(two))
  assert.equal(chooseIdentity(two, identity), identity)
})

test('verified exports must be timestamped Studio releases with hardened runtime and expected signer', () => {
  const fields = ['Identifier=' + studioBundleId, 'Authority=' + identity, 'flags=0x10000(runtime)', 'Timestamp=Today']
  verifySignature(fields.join('\n'), identity)
  for (const field of fields) assert.throws(() => verifySignature(fields.filter(value => value !== field).join('\n'), identity))
  assert.throws(() => verifySignature(fields.join('\n'), identity + ' Wrong'))
})
