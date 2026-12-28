const test = require('node:test')
const assert = require('node:assert/strict')
const tools = import('../src/edit-tools.mjs')

function apply(value, edit) {
  assert.ok(edit.from >= 0 && edit.to >= edit.from && edit.to <= value.length)
  const next = value.slice(0, edit.from) + edit.text + value.slice(edit.to)
  assert.ok(edit.anchor >= 0 && edit.focus >= edit.anchor && edit.focus <= next.length)
  return next
}

test('Line offsets, columns and the outline follow unsaved text, including trailing empty lines', async () => {
  const { lineStarts, outline, position } = await tools
  const text = '🧭\n  export async function run() {}\n# Header\n'
  const starts = lineStarts(text)
  assert.deepEqual(lineStarts(''), [0])
  assert.deepEqual(position(starts, 2), { line: 1, column: 3 })
  assert.deepEqual(position(starts, text.length), { line: 4, column: 1 })
  assert.equal(outline(text, starts, 'demo.js', 'RUN')[0].offset, 5)
  assert.equal(outline(text, starts, 'demo.md', '')[0].line, 3)
  assert.equal(outline(text, starts, 'demo.js', '2:3')[0].offset, 5)
  assert.equal(outline(text, starts, 'demo.js', '3:999')[0].offset, text.length - 1)
  assert.deepEqual(outline(text, starts, 'demo.js', '5'), [])
})

test('Find is literal, supports code word boundaries, preserves offsets and wraps in both directions', async () => {
  const { findMatches, nextMatch } = await tools
  assert.deepEqual(findMatches('(?!)$\\ (?!)$\\', '(?!)$\\'), [0, 7])
  assert.deepEqual(findMatches('Ab aB AB', 'Ab', true), [0])
  assert.deepEqual(findMatches('πab ab2 $ab ab_ aB', 'ab', false, true), [16])
  assert.deepEqual(findMatches('A a', ''), [])
  assert.deepEqual(findMatches('🧭 É é', 'é'), [3, 5])
  assert.equal(nextMatch([3, 5], 3, true), 5)
  assert.equal(nextMatch([3, 5], 5, true), 3)
  assert.equal(nextMatch([3, 5], 6), 3)
  assert.equal(nextMatch([], 0), undefined)
})

test('Replace all is one literal range edit with a preallocation limit', async () => {
  const { findMatches, replaceAll } = await tools
  const text = 'x.A.ya.'
  const hits = findMatches(text, 'a.')
  assert.equal(apply(text, replaceAll(text, hits, 'a.', '$&')), 'x.$&y$&')
  assert.equal(apply(text, replaceAll(text, hits, 'a.', '')), 'x.y')
  assert.throws(() => replaceAll(text, hits, 'a.', 'x'.repeat(300000)), /512 KB/)
})

test('Indent excludes a line touched only at its start and restores the selection when outdenting', async () => {
  const { lineEdit, preferredIndent } = await tools
  assert.equal(preferredIndent('fn\n    foo'), '    ')
  assert.equal(preferredIndent('\t\tfoo'), '\t')
  const text = 'a\nb\nc\n'
  const edit = lineEdit(text, 0, 4, 'tab', '  ')
  const changed = apply(text, edit)
  assert.equal(changed, '  a\n  b\nc\n')
  const undo = lineEdit(changed, edit.anchor, edit.focus, 'outdent', '  ')
  assert.equal(apply(changed, undo), text)
  assert.deepEqual([undo.anchor, undo.focus], [0, 4])
  assert.equal(apply('abc', lineEdit('abc', 1, 1, 'tab', '    ')), 'a   bc')
  assert.equal(apply('\tx', lineEdit('\tx', 0, 0, 'outdent', '  ')), 'x')
})

test('Line commands preserve file boundaries and selection offsets when moving or duplicating', async () => {
  const { lineEdit } = await tools
  const text = 'one\ntwo\nthree'
  const moved = lineEdit(text, 0, 8, 'down', '  ')
  const next = apply(text, moved)
  assert.equal(next, 'three\none\ntwo')
  assert.equal(next.slice(moved.anchor, moved.focus), 'one\ntwo')
  assert.equal(apply(next, lineEdit(next, moved.anchor, moved.focus, 'up', '  ')), text)
  assert.equal(lineEdit(text, 0, 1, 'up', '  '), undefined)
  assert.equal(lineEdit('a\nb\n', 2, 2, 'down', '  '), undefined)
  const duplicate = lineEdit(text, 4, 8, 'duplicate', '  ')
  const doubled = apply(text, duplicate)
  assert.equal(doubled, 'one\ntwo\ntwo\nthree')
  assert.equal(doubled.slice(duplicate.anchor, duplicate.focus), 'two\n')
})

test('Comments round-trip mixed indentation and automatic indentation leaves the caret inside pairs', async () => {
  const { lineEdit, commentMarker } = await tools
  const marker = commentMarker('src/main.py')
  const text = '  foo\n\n\tbar'
  const comment = lineEdit(text, 0, text.length, 'comment', '  ', marker)
  const next = apply(text, comment)
  assert.equal(next, '  # foo\n\n\t# bar')
  assert.equal(apply(next, lineEdit(next, 0, next.length, 'comment', '  ', marker)), text)
  assert.equal(commentMarker('file.json'), '')
  assert.equal(commentMarker('file.sql'), '--')
  assert.equal(commentMarker('file.tsx'), '//')
  const edit = lineEdit('  {}', 3, 3, 'newline', '  ', '//')
  assert.equal(apply('  {}', edit), '  {\n    \n  }')
  assert.equal(edit.anchor, 8)
})

test('Completion uses local identifiers, keeps literal dollars and indents inserted lines once', async () => {
  const { suggestions, wordPrefix, insertSuggestion } = await tools
  const text = 'let snippetName = snippetName\n  sni'
  const at = text.length
  const prefix = wordPrefix(text, at, at)
  assert.equal(prefix, 'sni')
  assert.equal(wordPrefix(text, at - 1, at), '')
  const rows = suggestions(text, [{ name: 'Snippet', prefix: 'snip', body: 'a\r\n$1 $&' }], prefix)
  assert.deepEqual(
    rows.map((r) => r.name),
    ['snippetName', 'Snippet']
  )
  assert.ok(apply(text, insertSuggestion(text, at, at, rows[0], prefix)).endsWith('  snippetName'))
  assert.ok(apply(text, insertSuggestion(text, at, at, rows[1], prefix)).endsWith('  a\n  $1 $&'))
  const huge = ' '.repeat(1000)
  assert.throws(
    () => insertSuggestion(huge, 1000, 1000, { snippet: true, body: '\n'.repeat(1000) }, ''),
    /512 KB/
  )
})

test('Selection prompts contain only the explicit excerpt with the correct line range', async () => {
  const { lineStarts, selectionPrompt } = await tools
  const text = 'before\none\ntwo\nafter'
  const prompt = selectionPrompt('Explain', text, 7, 15, 'source.py', lineStarts(text))
  assert.match(prompt, /source\.py:2–3/)
  assert.match(prompt, /one\ntwo/)
  assert.doesNotMatch(prompt, /before|after/)
  assert.throws(() => selectionPrompt('Test', text, 0, 0), /Select code/)
  assert.throws(() => selectionPrompt('Test', 'a'.repeat(12001), 0, 12001), /12,000/)
})
