const { test } = require('node:test')
const assert = require('node:assert/strict')
const { frames, layout } = require('../main/scan-dots.cjs')
const { visualPair } = require('../main/visual-pair.cjs')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { resting } = require('../src/logo/motion.mjs')

test('eight frames use position alone with no external markers or pulsing', () => {
  const set = frames(visualPair().image)
  assert.equal(set.length, 8)
  for (const frame of set) {
    assert.equal(frame.length, 72)
    const radii = frame.map(d => Math.hypot(d.x, d.y))
    assert.ok(new Set(radii.map(r => Math.round(1000 * r))).size > 55)
    assert.ok(Math.min(...radii) < .18 && Math.max(...radii) < 1.01)
    for (const [i, d] of frame.entries()) {
      assert.equal(d.r, .031)
      for (const b of frame.slice(i + 1)) assert.ok(Math.hypot(d.x - b.x, d.y - b.y) > d.r + b.r)
    }
  }
})

test('72 distinct dots move from the optical layout to the canonical OpenKey mark', () => {
  const file = fs.readFileSync(path.join(__dirname, '../main/scan-preload.cjs'), 'utf8')
  const render = vm.runInNewContext(file + '\nreveal', {
    window: { addEventListener() {} }, require: () => ({ ipcRenderer: { once() {} } }),
  })
  const reveal = ms => render(ms, layout)
  const opening = reveal(0)
  const scattered = reveal(715)
  for (const [i, d] of opening.entries()) {
    assert.equal(d.r, .031)
    assert.ok(Math.hypot(d.x - scattered[i].x, d.y - scattered[i].y) > .035)
  }
  assert.ok(new Set(scattered.map(d => Math.round(1000 * Math.hypot(d.x,d.y)))).size > 56)
  let previous = opening, rotation = 0
  for (let ms = 0; ms <= 1300; ms += 4) {
    const dots = reveal(ms)
    assert.equal(dots.length, 72)
    for (const [i, a] of dots.entries()) {
      assert.ok(a.r > 0 && Math.hypot(a.x, a.y) + a.r < 1.07)
      const b = previous[i]
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < .055)
      if (i === 0) rotation += Math.atan2(b.x * a.y - b.y * a.x, b.x * a.x + b.y * a.y)
      for (const b of dots.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r)
    }
    previous = dots
  }
  assert.ok(Math.abs(rotation + Math.atan2(opening[0].y, opening[0].x) - Math.PI * 2) < 1e-9)
  for (const [i, dot] of reveal(1300).entries())
    for (const key of ['x', 'y', 'r']) assert.ok(Math.abs(dot[key] * 312 - resting[i][key]) < 1e-8)
})

test('fresh personalized paths keep the same light output and transition continuously', () => {
  const file = fs.readFileSync(path.join(__dirname, '../main/scan-preload.cjs'), 'utf8')
  const scan = vm.runInNewContext(file + '\nscanFrame', {
    window: { addEventListener() {} }, require: () => ({ ipcRenderer: { once() {} } }),
  })
  const sample = frames(visualPair().image)
  const a = '11AA55AB0203'
  const b = 'FF1188773344'
  assert.notDeepEqual(scan(sample, a, 640, false), scan(sample, b, 640, false))
  const area = dots => dots.reduce((n, d) => n + d.r ** 2, 0)
  const base = area(sample[0])
  let previous = scan(sample, a, 0, false)
  for (let ms = 8; ms <= 3200; ms += 8) {
    const dots = scan(sample, a, ms, false)
    assert.equal(dots.length, 72)
    assert.ok(Math.abs(area(dots) - base) < 1e-12)
    for (const [i,d] of dots.entries()) {
      assert.ok(d.r > .02 && Math.hypot(d.x, d.y) + d.r < 1.08)
      assert.equal(d.r, .031)
      for (const b of dots.slice(i + 1)) assert.ok(Math.hypot(d.x - b.x, d.y - b.y) > d.r + b.r)
      assert.ok(Math.hypot(d.x - previous[i].x, d.y - previous[i].y) < .006)
    }
    previous = dots
  }
})

test('a fresh image is bound to each request and an expired proof is never accepted', () => {
  let clock = 0
  const a = visualPair(() => clock)
  const b = visualPair(() => clock)
  const old = a.image
  assert.notEqual(a.id, b.id)
  assert.ok(!b.submit({ visual: old }))
  clock = 45000
  assert.equal(a.expired, true)
  assert.equal(a.submit({ visual: old }), false)
  assert.equal(a.submit({ fallback: true }), false)
  const c = visualPair(() => clock)
  assert.ok(c.submit({ visual: c.image }))
  assert.equal(c.image, undefined)
})
