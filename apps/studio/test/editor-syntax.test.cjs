const test = require('node:test')
const assert = require('node:assert/strict')
const syntax = import('../src/editor-syntax.mjs')

test('Syntax ranges reconstruct the exact source including indentation, blank lines and untrusted markup', async () => {
  const { lexCode, paintRuns } = await syntax
  for (const [path, text, example] of [
    ['a.tsx', '\tconst size = measure(0x2f)\n\n', 'measure'],
    ['a.js', 'let x = "a\\\"b"; // hi\n', '// hi'],
    ['a.swift', 'struct State { let n = 1 }', 'struct'],
    ['a.py', 'def f(x):\n    return 1  # test', 'def'],
    ['a.json', '{"hello": [true, 12]}', '"hello"'],
    ['a.css', '.box { margin: 0 }', 'margin'],
    ['a.sql', 'SELECT a FROM test WHERE flag = 1', 'SELECT'],
    ['a.html', '<img src=x onerror="test()"><!-- ignored -->', '<!-- ignored -->'],
  ]) {
    const parsed = lexCode(path, text)
    const runs = paintRuns(text, parsed)
    assert.equal(runs.map((r) => r.text).join(''), text)
    assert.ok(runs.some((r) => r.text === example && r.kind))
    for (const { start, text: value } of runs) assert.equal(text.slice(start, start + value.length), value)
  }
})

test('Matching ignores comments, quoted delimiters and regular expressions', async () => {
  const { lexCode, adjacentPair, paintRuns } = await syntax
  const text = 'test([/[(]/, ")]", \x60[\x60, /* ) */ 2]) // ('
  const parsed = lexCode('index.js', text)
  const outer = [text.indexOf('('), text.lastIndexOf(')')]
  assert.deepEqual(adjacentPair(parsed, 4, 4), outer)
  assert.deepEqual(adjacentPair(parsed, outer[1] + 1, outer[1] + 1), outer.slice().reverse())
  assert.deepEqual(adjacentPair(parsed, 5, 5), [5, outer[1] - 1])
  assert.equal(adjacentPair(parsed, 4, 5), undefined)
  assert.equal(parsed.pairs.size, 4)
  const painted = paintRuns(text, parsed, ...outer)
  assert.deepEqual(
    painted.filter((run) => run.kind === 'pair').map((run) => run.text),
    ['(', ')']
  )
  assert.equal(painted.map((run) => run.text).join(''), text)
  assert.equal(lexCode('broken.js', '([)]').pairs.size, 0)
  assert.equal(lexCode('a.py', 'f("""(\n]""") # {').pairs.size, 2)
  assert.equal(lexCode('a.sql', "x('it''s }') -- [").pairs.size, 2)
})

test('A dense, oversized, unknown or shaped-text buffer falls back before building a mirror', async () => {
  const { lexCode, adjacentPair } = await syntax
  for (const text of [
    'a'.repeat(2049),
    'a\n'.repeat(2001),
    ('a'.repeat(1024) + '\n').repeat(65),
    'let n = 0\n'.repeat(900),
    'const a = "مرحبا"',
    'const b = "e\u0301"',
    'const c = "🧭"',
  ]) {
    const parsed = lexCode('file.js', text)
    assert.ok(parsed.reason)
    assert.equal(parsed.tokens, undefined)
    assert.equal(adjacentPair(parsed, 1, 1), undefined)
  }
  assert.ok(lexCode('README', 'nothing').reason)
  assert.ok(lexCode('sample.txt', '').reason)
  assert.deepEqual(lexCode('sample.JS', '').tokens, [])
})

test('Incomplete edits keep valid, non-overlapping ranges and reversible bracket positions', async () => {
  const { lexCode, paintRuns } = await syntax
  const text = 'function f(x) { const data = {key: ["a\\\"()", 2]}; /* } */ return /[(a)]/.test(x) }\n'
  for (let end = 0; end <= text.length; end++) {
    const current = text.slice(0, end)
    const parsed = lexCode('test.ts', current)
    assert.equal(
      paintRuns(current, parsed)
        .map((r) => r.text)
        .join(''),
      current
    )
    for (const [from, to] of parsed.pairs) {
      assert.equal(parsed.pairs.get(to), from)
      assert.equal(
        paintRuns(current, parsed, from, to)
          .map((r) => r.text)
          .join(''),
        current
      )
    }
  }
})
