const test = require('node:test')
const assert = require('node:assert/strict')
const merge = import('../src/merge-conflicts.mjs')

const normal = '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch name\n'
const diff3 = '<<<<<<< updated\nleft\n||||||| common ancestor\nbase\n=======\nright\n>>>>>>> stashed\n'

function edited(draft, { from, to, text }) {
  return draft.slice(0, from) + text + draft.slice(to)
}

test('Resolve one block at a time, preserving Unicode, adjacent blocks and undo history', async () => {
  const { scanConflicts, resolveConflict } = await merge
  const { EditorHistory } = await import('../src/editor-history.mjs')
  const before = '🔀\n' + normal + diff3 + 'tail'
  const { blocks, warning } = scanConflicts(before)
  assert.equal(warning, undefined)
  assert.deepEqual(
    blocks.map((block) => block.line),
    [2, 7]
  )
  assert.equal(blocks[0].current.label, 'HEAD')
  assert.equal(blocks[0].incoming.label, 'branch name')
  assert.equal(blocks[1].base.label, 'common ancestor')
  assert.equal(resolveConflict(before, blocks[0], 'base'), undefined)
  assert.equal(resolveConflict(before, blocks[1], 'other'), undefined)
  const history = new EditorHistory(before)
  const first = history.replace(history.current, resolveConflict(before, blocks[1], 'base'))
  assert.equal(first.value, '🔀\n' + normal + 'base\ntail')
  assert.equal(first.start, first.value.indexOf('tail'))
  assert.equal(first.start, first.end)
  assert.equal(resolveConflict(first.value, blocks[1], 'incoming'), undefined)
  const second = history.replace(first, resolveConflict(first.value, blocks[0], 'both'))
  assert.equal(second.value, '🔀\nours\ntheirs\nbase\ntail')
  assert.equal(scanConflicts(second.value).blocks.length, 0)
  assert.equal(history.move('undo').value, first.value)
  assert.equal(history.move('undo').value, before)
  assert.equal(history.move('redo').value, first.value)
})

test('Normal and diff3 choices preserve CRLF, blank sides and final newline style', async () => {
  const { scanConflicts, resolveConflict } = await merge
  function pick(text, side) {
    return edited(text, resolveConflict(text, scanConflicts(text).blocks[0], side))
  }
  assert.equal(pick(normal, 'incoming'), 'theirs\n')
  assert.equal(pick(normal.trimEnd(), 'current'), 'ours')
  assert.equal(pick(diff3, 'both'), 'left\nright\n')
  assert.equal(pick(diff3.replaceAll('\n', '\r\n'), 'base'), 'base\r\n')
  assert.equal(pick(diff3.replaceAll('\n', '\r\n').trimEnd(), 'incoming'), 'right')
  assert.equal(pick('start\n' + normal.replace('ours\n', '') + 'end\n', 'current'), 'start\nend\n')
  assert.equal(pick(normal.replace('theirs\n', '\n\n'), 'both'), 'ours\n\n\n')
  assert.equal(pick('<<<<<<<<\n1\n========\n2\n>>>>>>>>\n', 'incoming'), '2\n')
})

test('Skip malformed, partial and nested conflicts without editing unrelated text', async () => {
  const { scanConflicts } = await merge
  const ordinary = '  <<<<<<< HEAD\n=======\n>>>>>>> branch\n'
  assert.equal(scanConflicts(ordinary).blocks.length, 0)
  for (const input of [
    '<<<<<<< HEAD\nunfinished\n',
    normal.replace('=======', '========'),
    normal.replace('=======', '=======\n======='),
    normal.replace('=======', '======= text'),
    normal.replace('=======', '||||||| missing divider'),
    normal.replace('ours', diff3),
    diff3.replace('base', '||||||| duplicate base'),
    normal.repeat(257),
    'x'.repeat(512 * 1024) + normal,
  ]) {
    const result = scanConflicts(input)
    assert.equal(result.blocks.length, 0)
    assert.ok(result.warning)
  }
  const later = scanConflicts('<<<<<<< bad\n>>>>>>> bad\n' + normal)
  assert.ok(later.warning)
  assert.equal(later.blocks[0].line, 3)
})
