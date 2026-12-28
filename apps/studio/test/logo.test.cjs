const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const mark = Array.from(
  fs
    .readFileSync(path.resolve(__dirname, '../assets/mark.svg'), 'utf8')
    .matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g),
  (match) => match.slice(1).map(Number)
)

// Effects may reassign dots to nearer slots, so compare geometry, not indices.
function checkLogo(frame, name) {
  assert.equal(frame.length, mark.length)
  for (const [x, y, r] of mark) {
    assert(
      frame.some((p) => Math.hypot(p.x - x, p.y - y, p.r - r, 1 - p.opacity) < 0.001),
      name
    )
  }
}

function checkSpacing(frame, name) {
  assert.equal(frame.length, 72)
  for (let i = 0; i < frame.length; i++) {
    const p = frame[i]
    assert(p.r >= 0 && p.opacity >= 0 && p.opacity <= 1, name)
    assert(Math.max(Math.abs(p.x), Math.abs(p.y)) + p.r < 312, name)
    if (!p.r) continue
    for (let j = 0; j < i; j++) {
      const q = frame[j]
      if (q.r && (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < (p.r + q.r + 2) ** 2)
        assert.fail(`${name} has insufficient space between dots ${i} and ${j}`)
    }
  }
}

test('the 60 fps greeting keeps dots apart throughout the loop and on typing', async () => {
  const { sequence } = await import('../src/logo/choreography.mjs')
  const { opening, finish, plan, settle, fps } = await import('../src/logo/motion.mjs')
  assert.equal(fps, 60)
  assert.equal(new Set(sequence).size, 72)
  assert.equal(sequence[0], 'blink')
  for (const name of [opening, ...sequence]) {
    const frames = finish(plan(name))
    assert.equal(frames.length - 1, name === opening ? 122 : 4 * fps)
    if (name !== opening) checkLogo(frames[0], name)
    checkLogo(frames.at(-1), name)
    for (const frame of frames) checkSpacing(frame, name)

    const displayed = frames[Math.floor(frames.length / 2)]
    const stop = settle(displayed)
    assert.equal(stop[0], displayed)
    for (const frame of stop) checkSpacing(frame, name)
    checkLogo(stop.at(-1), name)
  }
})

test('Full access sweeps red across the current pose, forms a triangle and returns to the normal logo', async () => {
  const { accessWarning, finish, plan, resting, fps } = await import('../src/logo/motion.mjs')
  const poses = [
    resting,
    finish(plan('opening'))[18],
    finish(plan('blink'))[104],
    finish(plan('globe'))[116],
  ]
  for (const pose of poses) {
    const frames = accessWarning(pose)
    assert.equal(frames[0], pose)
    const wave = frames[Math.round(0.4 * fps)]
    assert.ok(wave.some((p) => p.red === 1) && wave.some((p) => !p.red))
    const sign = frames[Math.round(1.9 * fps)]
    assert.ok(sign.every((p) => p.red === 1))
    const center = sign.filter((p) => Math.abs(p.x) < 0.35).sort((a, b) => a.y - b.y)
    assert.equal(center.length, 8)
    assert.ok(center[0].y < -220 && center[7].y > 210)
    assert.ok(center[6].y - center[5].y > 60)
    for (const [i, frame] of frames.entries()) {
      checkSpacing(frame, 'warning frame ' + i)
      if (!i) continue
      for (const [j, p] of frame.entries()) {
        const prev = frames[i - 1][j]
        assert.ok(Math.abs((p.red || 0) - (prev.red || 0)) < 0.13)
        assert.ok(Math.hypot(p.x - prev.x, p.y - prev.y) < 16)
      }
    }
    checkLogo(frames.at(-1), 'warning ends on the brand mark')
    assert.ok(frames.at(-1).every((p) => !p.red))
  }
})
