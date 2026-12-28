const test = require('node:test')
const assert = require('node:assert/strict')
const editor = import('../src/editor-history.mjs')
const helpers = import('../src/edit-tools.mjs')

function state(value, start = value.length, end = start, direction = 'none') {
  return { value, start, end, direction }
}

test('Replace All, undo, redo, snippet insertion and inline edit preserve every unmodified line', async () => {
  const { EditorHistory } = await editor
  const { findMatches, replaceAll, insertSuggestion } = await helpers
  const source = (word) => 'function greet() {\n  return "' + word + '"\n}\n'
  const original = source('Hello')
  const next = source('Bonjour')
  const history = new EditorHistory(original)
  const start = original.indexOf('Hello')
  const selected = state(original, start, start + 5, 'backward')
  const edit = replaceAll(original, findMatches(original, 'Hello'), 'Hello', 'Bonjour')
  const replaced = history.replace(selected, edit)
  assert.equal(replaced.value, next)
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(history.move('undo'), selected)
    assert.deepEqual(history.move('redo'), state(next, start, start + 7))
  }
  const cursor = state(next, 0)
  const snippet = insertSuggestion(next, 0, 0, { snippet: true, body: '// hello studio\n' }, '')
  assert.equal(history.replace(cursor, snippet).value, '// hello studio\n' + next)
  assert.deepEqual(history.move('undo'), cursor)
  const range = state(next, start, start + 7)
  const accepted = history.replace(range, {
    from: start,
    to: start + 7,
    text: 'Bienvenue',
    anchor: start,
    focus: start + 9,
  })
  assert.equal(accepted.value, source('Bienvenue'))
  assert.deepEqual(history.move('undo'), range)
  assert.deepEqual(history.move('redo'), accepted)
})

test('Contiguous typing groups until a pause, caret move, paste or range replacement', async () => {
  const { EditorHistory } = await editor
  const history = new EditorHistory('')
  history.capture(state(''))
  history.input(state('a'), 'insertText', 100)
  history.capture(state('a'))
  history.input(state('ab'), 'insertText', 110)
  history.input(state('abc'), 'insertText', 1200)
  history.capture(state('abc', 1))
  history.input(state('axbc', 2), 'insertText', 1300)
  history.input(state('ax++bc', 4), 'insertFromPaste', 1350)
  history.capture(state('ax++bc', 2, 4, 'backward'))
  history.input(state('ax!bc', 3), 'insertText', 1400)
  assert.deepEqual(history.move('undo'), state('ax++bc', 2, 4, 'backward'))
  assert.deepEqual(history.move('undo'), state('axbc', 2))
  assert.deepEqual(history.move('undo'), state('abc', 1))
  assert.deepEqual(history.move('undo'), state('ab'))
  assert.deepEqual(history.move('undo'), state(''))
  assert.equal(history.canUndo, false)
  assert.deepEqual(history.move('redo'), state('ab'))
  history.input(state('abx'), 'insertText', 1500)
  assert.equal(history.canRedo, false)
  assert.equal(history.move('undo').value, 'ab')
})

test('Backward and forward deletes group separately and stop at line boundaries', async () => {
  const { EditorHistory } = await editor
  const history = new EditorHistory('ab\ncd')
  history.capture(state('ab\ncd'))
  history.input(state('ab\nc'), 'deleteContentBackward', 10)
  history.input(state('ab\n'), 'deleteContentBackward', 50)
  history.input(state('ab'), 'deleteContentBackward', 80)
  history.capture(state('ab', 0))
  history.input(state('b', 0), 'deleteContentForward', 110)
  history.input(state('', 0), 'deleteContentForward', 160)
  assert.deepEqual(history.move('undo'), state('ab', 0))
  assert.deepEqual(history.move('undo'), state('ab\n'))
  assert.deepEqual(history.move('undo'), state('ab\ncd'))
  assert.equal(history.canUndo, false)
})

test('An IME session is one edit and canceling it preserves an existing redo branch', async () => {
  const { EditorHistory } = await editor
  const history = new EditorHistory('a')
  history.startComposition(state('a'))
  history.input(state('an'), 'insertCompositionText')
  history.input(state('ani'), 'insertCompositionText')
  assert.equal(history.canUndo, false)
  history.finishComposition(state('aに'))
  history.input(state('a日'), 'insertFromComposition')
  assert.deepEqual(history.move('undo'), state('a'))
  history.startComposition(state('a'))
  history.input(state('ax'), 'insertCompositionText')
  history.finishComposition(state('a'))
  assert.equal(history.canUndo, false)
  assert.deepEqual(history.move('redo'), state('a日'))
})

test('Native history notifications discard stale browser values and never append a second edit', async () => {
  const { EditorHistory, snapshot } = await editor
  const history = new EditorHistory('one')
  const captured = snapshot({
    value: 'one',
    selectionStart: 0,
    selectionEnd: 3,
    selectionDirection: 'backward',
  })
  history.capture(captured)
  history.input(state('two'), 'insertText')
  assert.deepEqual(history.input(state('truncated'), 'historyUndo'), captured)
  assert.deepEqual(history.input(state('truncated'), 'historyRedo'), state('two'))
  assert.deepEqual(history.input(state('corrupt'), 'historyRedo'), state('two'))
  assert.equal(history.replace(state('stale'), { from: 0, to: 4, text: '' }), undefined)
  assert.equal(history.canRedo, false)
  assert.deepEqual(history.move('undo'), captured)
  assert.equal(history.canUndo, false)
})

test('History evicts whole edits by snapshot count and retained UTF-16 size', async () => {
  const { EditorHistory } = await editor
  for (const limits of [{ maxEntries: 2 }, { maxUnits: 12 }]) {
    const history = new EditorHistory('000', limits)
    for (const value of ['111', '222', '333']) history.input(state(value), 'insertFromPaste')
    assert.equal(history.move('undo').value, '222')
    assert.equal(history.move('undo').value, '111')
    assert.equal(history.canUndo, false)
    assert.equal(history.move('redo').value, '222')
    history.input(state('444'), 'insertFromPaste')
    assert.equal(history.canRedo, false)
    assert.equal(history.move('undo').value, '222')
    assert.equal(history.move('undo').value, '111')
  }
})
