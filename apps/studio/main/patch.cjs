const { localPath, preview } = require('./library.cjs')
const { digest, read, write } = require('./checkpoints.cjs')
const { createParents, safeCreateParent } = require('./project.cjs')
const path = require('node:path')
const fs = require('node:fs')
const { redact } = require('./stream.cjs')

// Apply unified hunks against the exact original positions. No fuzz or partial application.
function parse(text) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 100000 ||
    text.includes('\0') ||
    redact(text) !== text
  )
    throw Error('Use a short unified text diff.')
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (lines[0] === '*** Begin Patch') {
    lines.shift()
    if (lines.at(-1) === '*** End Patch') lines.pop()
  }
  const files = []
  const name = (line) => (line === '/dev/null' ? null : line.replace(/^[ab]\//, ''))
  let i = 0
  while (i < lines.length) {
    if (lines[i].startsWith('*** Add File: ')) {
      const to = name(lines[i++].slice(14))
      const after = []
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        if (!lines[i].startsWith('+')) throw Error('Invalid add-file patch.')
        after.push(lines[i++].slice(1) + '\n')
      }
      files.push({ from: null, to, hunks: [{ start: 0, next: 0, before: [], after }] })
      continue
    }
    if (lines[i].startsWith('*** Delete File: ')) {
      files.push({ from: name(lines[i++].slice(17)), to: null, hunks: [] })
      continue
    }
    if (lines[i].startsWith('*** Update File: ')) {
      const from = name(lines[i++].slice(17))
      const hunks = []
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        if (!lines[i].startsWith('@@')) throw Error('Invalid update-file patch.')
        const header = lines[i++]
        const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header)
        if (match) {
          const [, old, oldCount = '1', next, nextCount = '1'] = match
          const before = []
          const after = []
          while (before.length < +oldCount || after.length < +nextCount) {
            const row = lines[i++]
            if (!row || ![' ', '+', '-'].includes(row[0])) throw Error('Incomplete hunk.')
            if (row[0] !== '+') before.push(row.slice(1) + '\n')
            if (row[0] !== '-') after.push(row.slice(1) + '\n')
          }
          hunks.push({
            start: +old - (before.length ? 1 : 0),
            next: +next - (before.length ? 1 : 0),
            before,
            after,
          })
          continue
        }
        const before = []
        const after = []
        while (i < lines.length && !lines[i].startsWith('@@') && !lines[i].startsWith('*** ')) {
          const row = lines[i++]
          if (![' ', '+', '-'].includes(row[0])) throw Error('Invalid update-file patch.')
          if (row[0] !== '+') before.push(row.slice(1) + '\n')
          if (row[0] !== '-') after.push(row.slice(1) + '\n')
        }
        hunks.push({ start: 0, next: 0, before, after, floating: true })
      }
      if (!hunks.length) throw Error('Use a hunk for each changed file.')
      files.push({ from, to: from, hunks })
      continue
    }
    if (/^(diff --git |index |new file mode |deleted file mode )/.test(lines[i])) {
      i++
      continue
    }
    if (!lines[i].startsWith('--- ') || !lines[i + 1]?.startsWith('+++ '))
      throw Error('Expected unified file headers.')
    const from = name(lines[i++].slice(4).split('\t')[0])
    const to = name(lines[i++].slice(4).split('\t')[0])
    const hunks = []
    while (lines[i]?.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i++])
      if (!match) throw Error('Invalid hunk header.')
      const [, old, oldCount = '1', next, nextCount = '1'] = match
      const before = [],
        after = []
      let last
      while (
        before.length < +oldCount ||
        after.length < +nextCount ||
        lines[i] === '\\ No newline at end of file'
      ) {
        const row = lines[i++]
        if (row === '\\ No newline at end of file' && last) {
          if (last !== '+') before[before.length - 1] = before.at(-1).slice(0, -1)
          if (last !== '-') after[after.length - 1] = after.at(-1).slice(0, -1)
          last = null
          continue
        }
        if (!row || ![' ', '+', '-'].includes(row[0])) throw Error('Incomplete hunk.')
        last = row[0]
        if (last !== '+') before.push(row.slice(1) + '\n')
        if (last !== '-') after.push(row.slice(1) + '\n')
      }
      if (before.length !== +oldCount || after.length !== +nextCount) throw Error('Hunk counts disagree.')
      hunks.push({
        start: +old - (before.length ? 1 : 0),
        next: +next - (after.length ? 1 : 0),
        before,
        after,
      })
    }
    if (!hunks.length || (!from && !to)) throw Error('Use a hunk for each changed file.')
    files.push({ from, to, hunks })
  }
  return files
}
function apply(text, hunks) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || []
  let cursor = 0
  const result = []
  for (const h of hunks) {
    let start = h.start
    if (h.floating) {
      start = cursor
      while (
        start <= lines.length - h.before.length &&
        h.before.some((line, i) => lines[start + i] !== line)
      )
        start++
    }
    if (
      start < cursor ||
      start > lines.length ||
      h.before.some((line, i) => lines[start + i] !== line)
    )
      throw Error('Patch no longer matches this file.')
    for (; cursor < start; cursor++) result.push(lines[cursor])
    if (!h.floating && result.length !== h.next) throw Error('Unexpected new line position.')
    for (const line of h.after) result.push(line)
    cursor += h.before.length
  }
  return result.join('') + lines.slice(cursor).join('')
}
async function patch(root, op, approve, signal) {
  const files = op.unified ? parse(op.unified) : [{ from: op.from, to: op.to, hunks: [] }]
  if (!files.length || files.length > 10) throw Error('Choose up to ten files.')
  const paths = new Set(),
    changes = [],
    rows = []
  for (const { from, to, hunks } of files) {
    if (!hunks.length && (!from || !to || to === from)) throw Error('Choose both paths for a rename.')
    for (const name of new Set([from, to].filter((x) => x !== null))) {
      if (
        typeof name !== 'string' ||
        !name ||
        /[\x00-\x1f]/.test(name) ||
        path.normalize(name) !== name ||
        paths.has(name)
      )
        throw Error('Choose unique project files.')
      paths.add(name)
      const actual = await localPath(root, name).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (actual && actual !== path.join(root, name)) throw Error('Linked path.')
      if (name === to && to !== from) safeCreateParent(root, path.join(root, name))
    }
    const original = from ? await preview(root, from) : ''
    const updated = apply(original, hunks)
    if (
      updated.includes('\uFFFD') ||
      Buffer.byteLength(updated) > 512 * 1024 ||
      (!to && updated) ||
      redact(original) !== original ||
      redact(updated) !== updated
    )
      throw Error('Unsupported patch contents.')
    const mode = from ? read(root, path.join(root, from)).mode : 0o644
    function plan(name, src, dst) {
      const file = path.join(root, name)
      const current = !fs.existsSync(path.dirname(file))
        ? null
        : read(root, file).text
      if (current !== src) throw Error('Target already exists or changed.')
      rows.push({ file, mode, from: src, to: dst })
      changes.push({
        path: name,
        diff: op.unified || 'Rename ' + from + ' → ' + to,
        checkpoint: {
          path: name,
          mode,
          before: digest(src),
          after: digest(dst),
          offset: 0,
          removed: src || '',
          inserted: dst || '',
        },
      })
    }
    if (from === to) plan(from, original, updated)
    else {
      if (to) plan(to, null, updated)
      if (from) plan(from, original, null)
    }
  }
  await approve(op.unified || changes[0].diff)
  signal.throwIfAborted()
  const done = []
  try {
    for (const row of rows) {
      if (row.to !== null) createParents(root, row.file)
      write(root, row)
      done.push(row)
    }
  } catch (e) {
    for (const row of done.reverse()) write(root, { ...row, from: row.to, to: row.from })
    throw e
  }
  return changes
}
module.exports = { patch, parse, apply }
