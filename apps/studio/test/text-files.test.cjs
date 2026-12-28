const test = require('node:test')
const assert = require('node:assert/strict')
const { readTextFiles, addTextFiles } = require('../src/text-files.mjs')
const file = (value = 'Ready', name = 'notes.md', type = 'text/plain') => new File([value], name, { type })

test('Manual excerpts keep the draft, literal text, filename and nested fences without paths', async () => {
  const items = await readTextFiles([file('first\r\n~~~\nlast'), file('const count = 2', 'sample.js')])
  assert.deepEqual(items, [
    { name: 'notes.md', body: 'first\n~~~\nlast' },
    { name: 'sample.js', body: 'const count = 2' },
  ])
  const value = addTextFiles('Check this', items)
  assert.match(value, /^Check this\n\nFile /)
  assert.match(value, /\n~~~~\nfirst\n~~~\nlast\n~~~~\n\nFile /)
  assert.match(value, /const count = 2\n~~~$/)
  assert.throws(() => addTextFiles('x'.repeat(99990), items), /Shorten/)
})

test('No partial insertion for unsupported, private or invalid source selections', async () => {
  for (const item of [
    file('key', '.env'),
    file('key', 'credentials.json'),
    file('x', 'id_rsa'),
    file('x', 'a/secret.txt'),
    file('x', 'client.pem'),
    file(''),
    file(Buffer.from([0xff, 0])),
    file('hello\0binary'),
    file('openkey_p1.test'),
    file('token = "private"'),
    file('x', 'pic.png', 'image/png'),
  ]) {
    await assert.rejects(readTextFiles([file(), item]))
  }
  await assert.rejects(readTextFiles(Array(7).fill(file())), /six/)
  await assert.rejects(readTextFiles([file('x'.repeat(128001))]), /128 KB/)
  await assert.rejects(readTextFiles([file('x'.repeat(31000)), file('x'.repeat(1001))]), /32,000/)
})
