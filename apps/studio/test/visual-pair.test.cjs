const { test } = require('node:test')
const assert = require('node:assert/strict')
const { frames } = require('../main/scan-dots.cjs')
const { visualPair } = require('../main/visual-pair.cjs')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { resting } = require('../src/logo/motion.mjs')

test('eight scan frames carry one challenge with 72 visible points and constant area', () => {
  const set = frames(visualPair().image)
  assert.equal(set.length, 8)
  for (const frame of set) {
    assert.equal(frame.length, 72)
    for (let i = 0; i < 68; i += 2) {
      assert.equal(frame[i].r ** 2 + frame[i + 1].r ** 2, .052 ** 2 + .023 ** 2)
      assert.ok(frame[i].r >= .023 && frame[i + 1].r >= .023)
    }
  }
})

test('72 distinct dots move from the optical layout to the canonical OpenKey mark', () => {
  const file = fs.readFileSync(path.join(__dirname, '../main/scan-preload.cjs'), 'utf8')
  const reveal = vm.runInNewContext(file + '\nreveal', {
    window: { addEventListener() {} }, require: () => ({ ipcRenderer: { once() {} } }),
  })
  const layout = frames(visualPair().image)[0]
  for (const d of reveal(0)) assert.ok(layout.some(a => Math.hypot(a.x - d.x, a.y - d.y) < 1e-8))
  for (let ms = 0; ms <= 1300; ms += 10) {
    const dots = reveal(ms)
    assert.equal(dots.length, 72)
    for (const [i, a] of dots.entries()) {
      assert.ok(a.r > 0)
      for (const b of dots.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r)
    }
  }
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
      assert.ok(d.r > .02 && Math.hypot(d.x, d.y) + d.r < 1.23)
      assert.ok(Math.abs(d.r - previous[i].r) < .0023)
      assert.ok(Math.hypot(d.x - previous[i].x, d.y - previous[i].y) < .004)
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
