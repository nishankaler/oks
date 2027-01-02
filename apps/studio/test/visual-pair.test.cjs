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
