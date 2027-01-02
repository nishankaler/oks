const { test } = require('node:test')
const assert = require('node:assert/strict')
const { frames, order } = require('../main/scan-dots.cjs')
const { visualPair } = require('../main/visual-pair.cjs')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { resting } = require('../src/logo/motion.mjs')

test('two poses carry different halves without changing point sizes', () => {
  const set = frames(visualPair().image)
  assert.equal(set.length, 2)
  for (const frame of set) {
    assert.equal(frame.length, 72)
    for (const [i, d] of frame.entries()) {
      assert.equal(d.r, set[0][i].r)
      assert.ok(Math.hypot(d.x, d.y) - d.r > .39)
      for (const b of frame.slice(i + 1)) assert.ok(Math.hypot(d.x - b.x, d.y - b.y) > d.r + b.r)
    }
  }
})

test('432 points gather directly from the live frame into 72 logo dots at any approval time', () => {
  const file = fs.readFileSync(path.join(__dirname, '../main/scan-preload.cjs'), 'utf8')
  const { reveal, scanFrame } = vm.runInNewContext(file + '\n;({reveal, scanFrame})', {
    window: { addEventListener() {} }, require: () => ({ ipcRenderer: { once() {} } }),
  })
  const challenge = visualPair()
  const data = frames(challenge.image)
  for (const start of [0, 371, 1567, 4360, 9465, 36887, 44800]) {
    const scan = ms => scanFrame(data, challenge.id, start + ms, false)
    const first = scan(0)
    assert.strictEqual(reveal(0, first, order), first)
    const sorted = dots => dots.slice(0, 360).concat(order.map(i => dots[360 + i]))
    let previous = sorted(first)
    let rotation = 0
    for (let ms = 4; ms <= 1300; ms += 4) {
      const live = scan(ms)
      const dots = reveal(ms, live, order)
      assert.equal(dots.length, ms === 1300 ? 72 : 432)
      const current = ms === 4 ? sorted(live) : undefined
      for (const [i, a] of dots.entries()) {
        const distance = Math.hypot(a.x, a.y)
        assert.ok(distance - a.r > .30 && distance + a.r < 1.16)
        const b = ms === 1300 ? previous[360 + i] : previous[i]
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < .052)
        if (current) assert.ok(Math.hypot(a.x-current[i].x, a.y-current[i].y) < .000004)
        if (i === dots.length - 72) rotation += Math.atan2(b.x*a.y-b.y*a.x, b.x*a.x+b.y*a.y)
      }
      previous = dots
    }
    assert.ok(Math.abs(rotation - 2 * Math.PI) < 1.0)
    for (const [i, dot] of previous.entries())
      for (const key of ['x', 'y', 'r']) assert.ok(Math.abs(dot[key] * 312 - resting[i][key]) < 1e-8)
  }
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
  let previous = scan(sample, a, 0, false)
  const base = area(previous)
  for (let ms = 8; ms <= 5000; ms += 8) {
    const dots = scan(sample, a, ms, false)
    assert.equal(dots.length, 432)
    assert.ok(Math.abs(area(dots) - base) < 1e-12)
    for (const [i,d] of dots.entries()) {
      assert.ok(Math.hypot(d.x, d.y) - d.r > .30 && Math.hypot(d.x, d.y) + d.r < 1.16)
      assert.equal(d.r, previous[i].r)
      assert.equal(d.light, previous[i].light)
      assert.ok(Math.hypot(d.x - previous[i].x, d.y - previous[i].y) < .014)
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
