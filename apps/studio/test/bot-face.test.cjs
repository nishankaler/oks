const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  blendEye,
  crossfade,
  eyeEdge,
  eyePose,
  expressions,
  faceFrame,
  highlight,
  poseDots,
  swimTempo,
} = require('../src/bot-face.mjs')
const { formations } = require('../src/account-dots.mjs')
const { botWorkState, operationState } = require('../src/bot-work-state.mjs')

test('bot face uses all shared formations and keeps eye poses shaped by expression', () => {
  assert.equal(formations.size, 24)
  for (const expression of expressions) {
    for (const side of [-1, 1]) {
      const eye = eyePose(expression, side, 0.7)
      assert.ok(Number.isFinite(eye.width ?? 1))
      assert.ok(Number.isFinite(eye.height ?? 1))
      assert.ok(eyeEdge({ x: 0, y: 0, width: 1, height: 1, ...eye }, [1, 0]).every(Number.isFinite))
    }
  }
  assert.notEqual(eyePose('coding', -1, 0.7).point, eyePose('idle', -1, 0.7).point)
  assert.notEqual(eyePose('done', -1, 0.7).bend, eyePose('idle', -1, 0.7).bend)
  assert.equal(eyePose('love', 1, 0.7).heart, 1)
  assert.equal(poseDots('jellyfish/violet', 0.7, swimTempo('thinking') * 0.7).length, 70)
  assert.equal(faceFrame({ value: 'ring/graphite', expression: 'alert', time: 1 }).eyes.length, 2)
})

test('bot face highlights stay between zero and one for all expressions', () => {
  for (const expression of expressions) {
    for (const time of [0, 0.1, 0.7, 1.6, 4.4]) {
      for (const [x, y] of [[0, 0], [-104, -20], [35, 88]]) {
        const value = highlight(expression, x, y, time)
        assert.ok(value >= 0 && value <= 1, `${expression} produced ${value}`)
      }
    }
  }
})

test('expression crossfades preserve exact endpoints', () => {
  assert.equal(crossfade(0.23, 0.91, 0), 0.23)
  assert.equal(crossfade(0.23, 0.91, 1), 0.91)
  const from = { x: 3, width: 0.5 }
  const to = { y: -2, height: 1.4 }
  assert.deepEqual(blendEye(from, to, 0), from)
  assert.deepEqual(blendEye(from, to, 1), to)
})

test('bot work states map iOS operations and terminal outcomes', () => {
  assert.equal(operationState('read · README.md'), 'reading')
  assert.equal(operationState('edit'), 'coding')
  assert.equal(operationState('websearch'), 'researching')
  assert.equal(operationState('test'), 'checking')
  assert.equal(operationState('plan'), 'planning')
  assert.equal(operationState('connect'), 'connecting')
  assert.equal(operationState('question'), 'waiting')
  assert.equal(operationState('unknown'), 'running')
  assert.equal(botWorkState({ pending: true, busy: true }), 'alert')
  assert.equal(botWorkState({ busy: true, operation: 'bash' }), 'running')
  assert.equal(botWorkState({ lastType: 'agentMessage', lastStatus: 'completed' }), 'done')
  assert.equal(botWorkState({ error: true }), 'failed')
})
