const { test } = require('node:test')
const assert = require('node:assert/strict')
const { displacement, ripple, rippleDuration } = require('../src/bot-ripple.mjs')

test('ripple waits for each dot and settles after its impulse duration', () => {
  const point = { x: 80, y: 0, r: 4 }
  const wave = ripple([point], { x: 0, y: 0 }, 1000)
  const delay = wave.impulses[0].delay

  assert.deepEqual(displacement([wave], 1000 + delay - 1, point, 0), [0, 0])
  assert.deepEqual(displacement([wave], 1000 + delay, point, 0), [0, 0])
  assert.deepEqual(displacement([wave], 1000 + delay + 940, point, 0), [0, 0])
  assert.equal(rippleDuration, 1230)
})

test('ripple displacement stays inside the avatar bleed edge', () => {
  const points = [{ x: 115, y: 115, r: 6 }]
  const wave = ripple(points, { x: -115, y: -115 }, 0)
  const [dx, dy] = displacement(Array(50).fill(wave), 500, points[0], 0)

  assert.ok(Math.abs(points[0].x + dx) <= 184 - points[0].r)
  assert.ok(Math.abs(points[0].y + dy) <= 184 - points[0].r)
})

test('ripple reaches nearby dots before distant dots', () => {
  const points = [
    { x: 10, y: 0, r: 4 },
    { x: 150, y: 0, r: 4 },
  ]
  const wave = ripple(points, { x: 0, y: 0 }, 0)
  const near = displacement([wave], 150, points[0], 0)
  const far = displacement([wave], 150, points[1], 1)

  assert.ok(Math.hypot(...near) > Math.hypot(...far))
  assert.deepEqual(far, [0, 0])
})
