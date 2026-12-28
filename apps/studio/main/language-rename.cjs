const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { digest } = require('./checkpoints.cjs')
const { hidden } = require('./library.cjs')
const { source, commitRename, ignored, binary } = require('./project-replace.cjs')
const { redact } = require('./stream.cjs')

const identifier = (s) =>
  typeof s === 'string' &&
  s.length <= 128 &&
  /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(s) &&
  !/\p{Cf}/u.test(s)
const sensitive =
  /(?:\b(?:api[_-]?key|password|authorization|(?:access[_-]?)?token|secret)["']?\s*[:=]\s*["']?\S|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,})/i
const unsupported = () => Error('Unsupported rename. Use plain text edits for one complete identifier.')
const stale = () => Error('Rename preview expired or files changed. Preview again.')
const only = (value, keys) =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key))

// Accept exactly one edit format. Resource operations and annotations are never discarded silently.
function documents(edit) {
  if (!edit) throw Error('The server found no symbol to rename at this position.')
  if (
    only(edit, ['changes']) &&
    edit.changes &&
    typeof edit.changes === 'object' &&
    !Array.isArray(edit.changes)
  )
    return Object.entries(edit.changes).map(([uri, edits]) => ({
      textDocument: { uri, version: null },
      edits,
    }))
  if (only(edit, ['documentChanges']) && Array.isArray(edit.documentChanges)) return edit.documentChanges
  throw unsupported()
}

function relative(root, uri) {
  try {
    if (typeof uri !== 'string' || uri.length > 4096 || !uri.startsWith('file:///')) throw Error()
    const full = fileURLToPath(uri)
    const rel = path.relative(root, full)
    if (
      uri !== pathToFileURL(full).href ||
      !rel ||
      rel.length > 300 ||
      path.isAbsolute(rel) ||
      /[\\\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]/u.test(rel) ||
      rel.split('/').some((s) => s.startsWith('.') || hidden.test(s) || ignored.has(s)) ||
      binary.test(rel) ||
      redact(rel) !== rel
    )
      throw Error()
    return rel
  } catch {
    throw Error('Rename requires visible source files inside this project.')
  }
}

function load(root, rel) {
  try {
    const current = source(root, rel)
    if (sensitive.test(current.text) || /[\u202a-\u202e\u2066-\u2069]/u.test(current.text)) throw Error()
    return current
  } catch {
    throw Error('Rename includes a sensitive, linked, unreadable or unsupported file.')
  }
}

// LSP counts UTF-16 code units. Keep the original line terminators and BOM in the actual edits.
function transform(text, edits, oldName, newName, selected) {
  const lines = text.split(/\r\n?|\n/)
  const starts = [0]
  for (const br of text.matchAll(/\r\n?|\n/g)) starts.push(br.index + br[0].length)
  const spans = edits
    .map((edit) => {
      const { start, end } = edit?.range || {}
      if (
        !only(edit, ['range', 'newText']) ||
        edit.newText !== newName ||
        !only(edit.range, ['start', 'end']) ||
        !only(start, ['line', 'character']) ||
        !only(end, ['line', 'character']) ||
        !Number.isInteger(start.line) ||
        start.line < 0 ||
        start.line >= lines.length ||
        end.line !== start.line ||
        !Number.isInteger(start.character) ||
        start.character < 0 ||
        end.character !== start.character + oldName.length
      )
        throw unsupported()
      const line = lines[start.line]
      const at = start.character
      if (
        line.slice(at, end.character) !== oldName ||
        /[$\p{ID_Continue}]$/u.test(line.slice(Math.max(0, at - 2), at)) ||
        /^[$\p{ID_Continue}]/u.test(line.slice(end.character, end.character + 2))
      )
        throw unsupported()
      const sample = {
        line: start.line + 1,
        column: at + 1,
        left: line.slice(Math.max(0, at - 48), at).replace(/^[\udc00-\udfff]/, ''),
        right: line.slice(end.character, end.character + 48).replace(/[\ud800-\udbff]$/, ''),
      }
      return { offset: starts[start.line] + at, sample }
    })
    .sort((a, b) => a.offset - b.offset)
  if (
    selected &&
    !spans.some(
      ({ sample }) => sample.line === selected.line + 1 && sample.column === selected.character + 1
    )
  )
    throw unsupported()
  let previous = 0
  const pieces = []
  for (const { offset } of spans) {
    if (offset < previous) throw Error('The language server returned overlapping rename edits.')
    pieces.push(text.slice(previous, offset), newName)
    previous = offset + oldName.length
  }
  const to = pieces.join('') + text.slice(previous)
  if (Buffer.byteLength(to) > 512 * 1024 || redact(to) !== to || sensitive.test(to)) throw unsupported()
  const undo = spans.map(({ offset }, index) => ({
    offset: offset + index * (newName.length - oldName.length),
    removed: oldName,
  }))
  return { to, undo, samples: spans.map(({ sample }) => sample) }
}

async function previewRename(session, params, newName) {
  session.plan = null
  session.check()
  if (!identifier(newName) || sensitive.test(newName))
    throw Error('Enter a new identifier of up to 128 characters without credentials.')
  const { root, file } = session
  const { text } = load(root, file)
  if (digest(text) !== session.digest) throw stale()
  const { line, character } = params.position
  const current = text.split(/\r\n?|\n/)[line]
  let symbol
  for (const match of current.matchAll(/[$\p{ID_Continue}]+/gu)) {
    if (match.index > character) break
    if (character < match.index + match[0].length) {
      symbol = match
      break
    }
  }
  const oldName = symbol?.[0]
  if (!identifier(oldName) || /[\udc00-\udfff]/.test(current[character]) || oldName === newName)
    throw Error('Place the cursor on an identifier and choose a different name.')
  const result = await session.rpc.request('textDocument/rename', { ...params, newName })
  session.check()
  const docs = documents(result)
  const limit = () => Error('Rename exceeds 24 files, 250 edits or 4 MB. No files changed.')
  if (!docs.length) throw unsupported()
  if (docs.length > 24) throw limit()
  const changes = [],
    rows = [],
    paths = new Set()
  let count = 0,
    cost = 0
  for (const doc of docs) {
    if (
      !only(doc, ['textDocument', 'edits']) ||
      !only(doc.textDocument, ['uri', 'version']) ||
      !Array.isArray(doc.edits) ||
      !doc.edits.length
    )
      throw unsupported()
    count += doc.edits.length
    if (count > 250) throw limit()
    const { uri, version } = doc.textDocument
    const rel = relative(root, uri)
    if (paths.has(rel)) throw unsupported()
    paths.add(rel)
    const selected = rel === file
    if (version !== null && (!selected || version !== 1)) throw stale()
    const { text: from, mode, file: full } = load(root, rel)
    if (selected && from !== text) throw stale()
    const { to, undo, samples } = transform(
      from,
      doc.edits,
      oldName,
      newName,
      selected ? { line, character: symbol.index } : null
    )
    cost += Buffer.byteLength(from) + Buffer.byteLength(to)
    if (cost > 4 * 1024 * 1024) throw limit()
    rows.push({ path: rel, samples })
    changes.push({
      file: full,
      mode,
      from,
      to,
      entry: {
        path: rel,
        count: samples.length,
        edits: undo,
        mode,
        before: digest(from),
        after: digest(to),
      },
    })
  }
  if (!paths.has(file)) throw unsupported()
  const token = randomUUID()
  session.plan = { token, changes, count, oldName, newName }
  return { token, count, rows, oldName, newName }
}

// Accept a single-use review token, never a renderer-supplied list of edits or selected files.
async function applyRename(session, value, ask) {
  const plan = session.plan
  session.plan = null
  if (!plan || value.token !== plan.token || !only(value, ['id', 'token'])) throw stale()
  const { changes, count, oldName, newName } = plan
  const { root } = session
  function check() {
    session.check()
    for (const row of changes) {
      const current = load(root, row.entry.path)
      if (current.mode !== row.mode || current.text !== row.from) throw stale()
    }
  }
  check()
  const detail = [
    root,
    changes.map(({ entry }) => entry.path + '  ·  ' + entry.count).join('\n'),
    'Apply all ' +
      count +
      ' reviewed edits to saved files and stop the language server. Save open drafts first. This replaces the previous project undo. Use /replace → Undo batch to revert it.',
  ].join('\n\n')
  const approved = await ask('Rename ' + oldName + ' to ' + newName + '?', detail, 'Rename')
  if (approved !== true) return { changed: false }
  check()
  try {
    const error = commitRename(session.project, root, changes, oldName, newName)
    return { changed: true, count, files: changes.length, error }
  } catch {
    throw Error('Rename interrupted. All earlier writes in this batch were reverted.')
  } finally {
    session.stop()
  }
}
module.exports = { previewRename, applyRename }
