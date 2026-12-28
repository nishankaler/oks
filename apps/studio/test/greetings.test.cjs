const test = require('node:test')
const assert = require('node:assert/strict')

test('the greeting follows the local hour across midnight and daytime boundaries', async () => {
  const { timeOfDay } = await import('../src/greetings.mjs')
  for (const [hour, expected] of [
    [0, 'night'],
    [4, 'night'],
    [5, 'morning'],
    [11, 'morning'],
    [12, 'afternoon'],
    [16, 'afternoon'],
    [17, 'evening'],
    [21, 'evening'],
    [22, 'night'],
    [23, 'night'],
  ]) {
    assert.equal(timeOfDay(hour), expected)
  }
})

test('each time of day cycles through four distinct prompts before repeating', async () => {
  const { nextGreeting } = await import('../src/greetings.mjs')
  const seen = new Set()
  for (const period of ['morning', 'afternoon', 'evening', 'night']) {
    const first = nextGreeting(period, null)
    let line = first
    for (let i = 0; i < 4; i++) {
      assert.match(line, /\?$/)
      assert.ok(!seen.has(line), line)
      seen.add(line)
      line = nextGreeting(period, line)
    }
    assert.equal(line, first)
  }
  assert.equal(nextGreeting('night', 'Good night.'), 'What do we build tonight?')
})
