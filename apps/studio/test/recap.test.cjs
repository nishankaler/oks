const { test } = require('node:test')
const assert = require('node:assert/strict')
const { recap } = require('../main/recap.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
test('Year in Studio counts local calendar days and omits identifying labels', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-recap-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'history')
  const days = [
    new Date(2023, 11, 31, 23),
    new Date(2024, 1, 28, 23),
    new Date(2024, 1, 29, 10),
    new Date(2024, 2, 1, 10),
    new Date(2024, 5, 1, 10),
  ]
  fs.writeFileSync(
    file,
    JSON.stringify(
      days.map((d) => ({ started: +d, model: 'private', items: [{ type: 'fileChange' }], tokens: 9 }))
    )
  )
  const agent = {
    file: () => file,
    library: { data: { chats: [{ id: 'private', title: 'Secret', archived: true }] } },
    vault: { list: () => [{ id: 'private', label: 'private', model: 'gpt-6.3-astra' }] },
  }
  const result = await recap(agent, 2024)
  assert.equal(result.highlight, 'GPT 6.3 Astra')
  assert.equal(result.streak, 3)
  assert.equal(result.tokens, 36)
  assert.equal(result.actions, 4)
  assert.equal(result.hours[10], 3)
  assert.equal(result.months[1], 2)
  assert.doesNotMatch(JSON.stringify(result), /Secret|private/)
})
