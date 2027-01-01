const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  blendEye,
  changeShape,
  selectionFrame,
  crossfade,
  eyeEdge,
  eyePose,
  expressions,
  faceFrame,
  highlight,
  perimeter,
  poseDots,
  swimTempo,
} = require('../src/bot-face.mjs')
const { formations } = require('../src/account-dots.mjs')
const { botPortrait, botWorkState, operationState } = require('../src/bot-work-state.mjs')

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
      for (const [x, y] of [
        [0, 0],
        [-104, -20],
        [35, 88],
      ]) {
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

test('Studio portraits follow live metadata and reserve celebration for a confirmed reply', () => {
  const assistant = { type: 'agentMessage', text: 'researching', turn: { status: 'completed' } }
  assert.equal(botPortrait({ busy: true, items: [assistant] }).expression, 'thinking')
  assert.equal(botPortrait({ busy: true, items: [{ ...assistant, live: true }] }).expression, 'writing')
  for (const [operation, expression] of [
    ['webfetch', 'researching'],
    ['create', 'coding'],
    ['test', 'checking'],
  ]) {
    const session = { busy: true, items: [assistant, { operation, status: 'inProgress' }] }
    assert.equal(botPortrait(session).expression, expression)
    assert.equal(botPortrait(session, { pending: true }).expression, 'alert')
  }
  assert.equal(botPortrait({ items: [assistant] }).completed, true)
  assert.equal(botPortrait({}).completed, false)
  for (const [session, expression] of [
    [{ error: 'Failed' }, 'sad'],
    [{ items: [assistant], interrupted: true }, 'sleepy'],
    [{ items: [{ type: 'assistant', status: 'partial' }] }, 'concerned'],
    [{ stopping: true, busy: true }, 'waiting'],
    [{ busy: true, items: [{ type: 'assistant' }] }, 'writing'],
  ]) {
    const view = botPortrait(session)
    assert.equal(view.expression, expression)
    assert.ok(expressions.includes(view.expression))
    assert.equal(view.completed, false)
  }
})

test('all expressions keep two finite eyes at rest, in motion and while forming', () => {
  for (const shape of formations.keys()) {
    for (const expression of expressions) {
      for (const options of [{ animate: false }, { time: 3.1 }, { introduction: true, time: 0.6 }]) {
        const frame = faceFrame({ value: shape + '/lagoon', expression, ...options })
        assert.equal(frame.eyes.length, 2)
        assert.equal(frame.dots.length, 70)
        for (const [index, eye] of frame.eyes.entries()) {
          for (const key of ['x', 'y', 'width', 'height', 'slope', 'bend', 'point', 'heart']) {
            assert.ok(Number.isFinite(eye[key]), [shape, expression, key].join(' '))
          }
          assert.ok(eye.width > 0 && eye.height > 0)
          assert.equal(Math.sign(eye.x), index ? 1 : -1)
        }
      }
    }
  }
})

test('all shapes and expressions keep two positive, separate eyes within face bounds through blink phases', () => {
  const samples = Array.from({ length: 121 }, (_, index) => index * 0.05)
  for (const shape of formations.keys()) {
    for (const [expressionIndex, expression] of expressions.entries()) {
      const previousExpression = expressions[(expressionIndex + expressions.length - 1) % expressions.length]
      for (const time of samples) {
        const frame = faceFrame({
          value: shape + '/lagoon',
          expression,
          previousExpression,
          expressionProgress: 0.68,
          time,
        })
        assert.equal(frame.eyes.length, 2, `${shape} ${expression} ${time}`)
        const boxes = frame.eyes.map((eye) => {
          assert.ok(eye.width > 0 && eye.height > 0, `${shape} ${expression} ${time}`)
          const points = perimeter.map((sample) => eyeEdge(eye, sample))
          const xs = points.map(([x]) => x)
          const ys = points.map(([, y]) => y)
          const box = {
            left: Math.min(...xs),
            right: Math.max(...xs),
            top: Math.min(...ys),
            bottom: Math.max(...ys),
          }
          assert.ok(box.left >= -115 && box.right <= 115, `${shape} ${expression} ${time} x`)
          assert.ok(box.top >= -115 && box.bottom <= 115, `${shape} ${expression} ${time} y`)
          return box
        })
        assert.ok(boxes[0].right < boxes[1].left, `${shape} ${expression} ${time} overlap`)
      }
    }
  }
})

test('each introduction starts at the same 72 logo dots and retains the three weights', () => {
  const ring = formations.get('ring')
  for (const shape of formations.keys()) {
    const value = shape + '/ocean'
    const start = faceFrame({ value, introduction: true, time: 0.35, expression: 'love' })
    assert.deepEqual(
      start.dots.map(({ x, y, radius }) => [x, y, radius]),
      ring.origins
    )
    assert.ok(start.dots.every((dot) => dot.opacity === 1))
    const [left, right] = start.eyes
    assert.equal(left.x, -68)
    assert.equal(right.x, 68)
    assert.ok(start.eyes.every((eye) => !eye.y && eye.width === 10.7 && eye.height === 10.7 && eye.oval))
    const still = faceFrame({ value, animate: false, introduction: true })
    assert.equal(still.arrival.opacity, 1)
    assert.deepEqual(
      still.dots.map((dot) => dot.radius),
      ring.dots.map((dot) => dot[2])
    )
    assert.deepEqual(
      still.dots.map((dot) => dot.opacity),
      ring.alpha
    )
    const moving = faceFrame({ value, expression: 'researching', introduction: true, time: 1.1 })
    assert.deepEqual(
      moving.dots.map((dot) => dot.radius),
      still.dots.map((dot) => dot.radius)
    )
  }
})

test('switching shapes passes through the mark once and can be interrupted on either side', () => {
  for (const from of formations.keys()) {
    for (const to of formations.keys()) {
      const change = changeShape(from, to, 1)
      const mark = faceFrame({ value: to + '/rose', time: 1.22, change })
      assert.deepEqual(
        mark.dots.map(({ x, y, radius }) => [x, y, radius]),
        formations.get('ring').origins
      )
      assert.deepEqual(
        mark.eyes.map((eye) => eye.x),
        [-68, 68]
      )
      for (const t of [1.01, 1.17, 1.28, 1.61]) {
        const next = changeShape(to, 'jellyfish', t, change)
        const before = selectionFrame(change, t)
        const after = selectionFrame(next, t)
        assert.equal(before.shape, after.shape)
        assert.ok(Math.abs(before.elapsed - after.elapsed) < 1e-9)
        assert.equal(selectionFrame(next, t + 0.87).shape, 'jellyfish')
      }
    }
  }
})
