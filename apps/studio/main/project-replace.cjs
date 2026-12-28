const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { digest, read, write } = require('./checkpoints.cjs')
const { localPath, files } = require('./library.cjs')
const { redact } = require('./stream.cjs')

const ignored = new Set(['dist', 'build', 'out', 'vendor', 'target', 'coverage', 'venv', '__pycache__'])
const binary =
  /\.(?:zip|7z|gz|tar|pdf|png|jpe?g|gif|webp|ico|icns|mp[34]|mov|wav|woff2?|ttf|dylib|exe|sqlite3?|db|docx|xlsx|pptx)$/i
const maxFile = 512 * 1024
const maxMatches = 250
const maxFiles = 24
const invalid = /[\x00-\x08\x0a-\x1f\x7f\u2028\u2029\ufeff\ufffd\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u

function options(value) {
  const { find, replace, filter = '', caseSensitive, wholeWord } = value || {}
  if (
    !find ||
    [find, replace, filter].some(
      (s) => typeof s !== 'string' || s.length > 240 || invalid.test(s) || redact(s) !== s
    )
  )
    throw Error('Use single-line text up to 240 characters without keys or control characters.')
  if (caseSensitive === true && find === replace) throw Error('Enter a different replacement.')
  const term = find.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&')
  const word = '[\\p{L}\\p{N}\\p{M}_]'
  const pattern = wholeWord === true ? '(?<!' + word + ')' + term + '(?!' + word + ')' : term
  return {
    find,
    replace,
    filter: filter.toLowerCase(),
    pattern: new RegExp(pattern, caseSensitive === true ? 'gu' : 'gui'),
  }
}

// Retain exact original spelling at each new offset. Neither $ strings nor backslashes are templates.
function transform(text, { pattern, replace }, review) {
  const pieces = [],
    edits = [],
    samples = []
  let offset = 0,
    delta = 0,
    line = 1,
    start = 0
  for (const match of text.matchAll(pattern)) {
    const removed = match[0],
      at = match.index
    if (removed === replace) continue
    if (edits.length >= maxMatches) return null
    if (review) {
      for (let i = offset; i < at; i++) {
        if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) {
          line++
          start = i + 1
        }
      }
      const end = at + removed.length
      samples.push({
        line,
        left: (at - start > 70 ? '…' : '') + text.slice(Math.max(start, at - 70), at),
        removed,
        right: text.slice(end, end + 70).split(/[\r\n]/, 1)[0],
      })
    }
    edits.push({ offset: at + delta, removed })
    pieces.push(text.slice(offset, at), replace)
    offset = at + removed.length
    delta += replace.length - removed.length
  }
  if (!edits.length) return { edits }
  pieces.push(text.slice(offset))
  const to = pieces.join('')
  if (Buffer.byteLength(to) > maxFile || redact(to) !== to) return null
  return { to, edits, samples }
}

function restore(text, edits, replace) {
  let cursor = 0
  const parts = []
  for (const { offset, removed } of edits) {
    if (offset < cursor || !text.startsWith(replace, offset)) throw Error('Replacement no longer matches.')
    parts.push(text.slice(cursor, offset), removed)
    cursor = offset + replace.length
  }
  return parts.join('') + text.slice(cursor)
}

// Match Studio's checkpoint protections, and skip files whose permissions would change on replacement.
function source(root, rel) {
  const file = path.join(root, rel)
  const stat = fs.lstatSync(file)
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > maxFile ||
    !(stat.mode & 0o200) ||
    stat.mode & (0o7000 | process.umask()) ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw Error('Linked, read-only or unsupported file.')
  const { text, mode } = read(root, file)
  if (
    text === null ||
    Buffer.byteLength(text) > maxFile ||
    /[\x00-\x08\x0b\x0e-\x1f\ufffd]/.test(text) ||
    redact(text) !== text
  )
    throw Error('Unsupported text.')
  return { file, text, mode }
}

async function preview(state, value) {
  const spec = options(value)
  const id = randomUUID()
  state.search = id
  state.plan = null
  const rows = [],
    entries = [],
    queue = ['']
  const { root } = state
  let scanned = 0,
    bytes = 0,
    directories = 0,
    skipped = 0,
    hits = 0,
    size = 0
  let limited = false
  scan: while (queue.length && directories++ < 300) {
    const folder = queue.shift()
    const items = folder
      ? await files(root, folder).catch(() => {
          skipped++
          return []
        })
      : await files(root, '')
    for (const entry of items) {
      if (state.search !== id || state.closed) throw Error('Search superseded. Preview again.')
      const rel = entry.path
      if (entry.name.startsWith('.') || invalid.test(rel) || rel.length > 300 || redact(rel) !== rel)
        continue
      if (entry.dir) {
        if (!ignored.has(entry.name)) queue.push(rel)
        continue
      }
      if (!rel.toLowerCase().includes(spec.filter) || binary.test(rel)) continue
      if (scanned >= 2000 || bytes >= 16 * 1024 * 1024 || rows.length === maxFiles || hits === maxMatches) {
        limited = true
        break scan
      }
      scanned++
      try {
        if ((await localPath(root, rel)) !== path.join(root, rel)) throw Error('Linked file.')
        const { text, mode } = source(root, rel)
        bytes += Buffer.byteLength(text)
        const change = transform(text, spec, true)
        if (!change) {
          skipped++
          limited = true
          continue
        }
        if (!change.edits.length) continue
        const cost = Buffer.byteLength(text) + Buffer.byteLength(change.to)
        if (hits + change.edits.length > maxMatches || size + cost > 4 * 1024 * 1024) {
          limited = true
          skipped++
          continue
        }
        size += cost
        hits += change.edits.length
        rows.push({ path: rel, samples: change.samples })
        entries.push({
          path: rel,
          before: digest(text),
          after: digest(change.to),
          mode,
          count: change.edits.length,
        })
      } catch {
        skipped++
      }
    }
  }
  if (state.search !== id || state.closed) throw Error('Search superseded. Preview again.')
  state.plan = { id, spec, entries }
  return { id, rows, scanned, skipped, limited: limited || !!queue.length }
}

function prepare(root, entry, spec, undo) {
  const stale = () => Error(entry.path + ' changed or became unavailable. No files were written.')
  let current
  try {
    current = source(root, entry.path)
  } catch {
    throw stale()
  }
  const { file, text: from, mode } = current
  if (mode !== entry.mode || digest(from) !== (undo ? entry.after : entry.before)) throw stale()
  const edit = undo ? { to: restore(from, entry.edits, spec.replace) } : transform(from, spec, false)
  if (typeof edit?.to !== 'string' || digest(edit.to) !== (undo ? entry.before : entry.after)) throw stale()
  return { file, mode, from, to: edit.to, entry: { ...entry, edits: edit.edits } }
}

// Every write rechecks the expected contents. Never roll back over a concurrent edit.
function commit(root, changes) {
  const done = []
  try {
    for (const row of changes) {
      write(root, row)
      done.push(row)
    }
  } catch (error) {
    const conflicts = []
    for (const row of done.reverse()) {
      try {
        if (source(root, row.entry.path).mode !== row.mode) throw Error()
        write(root, { file: row.file, mode: row.mode, from: row.to, to: row.from })
      } catch {
        conflicts.push(row.entry.path)
      }
    }
    if (conflicts.length)
      return 'Could not roll back these files. Check them manually: ' + conflicts.join(', ')
    throw Error('Replacement interrupted. Reverted this batch. ' + error.message)
  }
}

function summary(batch) {
  if (!batch) return null
  const { id, entries } = batch
  return { id, files: entries.length, count: entries.reduce((sum, e) => sum + e.count, 0) }
}
async function review(state, undo, value, ask) {
  const batch = undo ? state.undo : state.plan
  if (!batch || batch.id !== value?.id) throw Error('Review expired. Refresh before continuing.')
  const paths = undo ? batch.entries.map((e) => e.path) : value.paths
  if (!Array.isArray(paths) || !paths.length || paths.length > maxFiles)
    throw Error('Choose files from the preview.')
  const entries = batch.entries.filter((entry) => paths.includes(entry.path))
  if (entries.length !== paths.length) throw Error('Choose only files listed in this preview.')
  const { root } = state
  const { find, replace } = batch.spec
  const count = entries.reduce((sum, entry) => sum + entry.count, 0)
  const verb = undo ? 'Undo' : 'Replace'
  const check = () => {
    if (state.closed || batch !== (undo ? state.undo : state.plan)) throw Error('Review expired.')
    return entries.map((entry) => prepare(root, entry, batch.spec, undo))
  }
  check()
  const fileCount = entries.length + (entries.length === 1 ? ' file' : ' files')
  const accepted = await ask(
    undo
      ? 'Undo the last replacement in ' + fileCount + '?'
      : 'Replace ' + count + (count === 1 ? ' match' : ' matches') + ' in ' + fileCount + '?',
    [
      root,
      (undo ? 'Previous replacement' : 'Replace') +
        ' ' +
        JSON.stringify(find) +
        ' → ' +
        JSON.stringify(replace),
      entries.map((e) => e.path + '  ·  ' + e.count).join('\n'),
      undo
        ? 'Restore the original text in all files listed above.'
        : 'This writes the selected files on disk and replaces the previous project undo. Save open drafts first.',
    ].join('\n\n'),
    verb
  )
  if (!accepted) return { changed: false, undo: summary(state.undo) }
  const changes = check()
  const error = commit(root, changes)
  state.plan = null
  state.undo =
    undo || error
      ? null
      : {
          id: randomUUID(),
          spec: batch.spec,
          entries: changes.map((row) => row.entry),
        }
  return { changed: true, count, files: entries.length, undo: summary(state.undo), error }
}

// Only bounded, in-memory instructions and exact removed spans survive a completed edit.
const sessions = new Map()
function closeProjectReplace(id) {
  const state = sessions.get(id)
  if (state) state.closed = true
  sessions.delete(id)
}
function currentState(id, root) {
  if (sessions.get(id)?.root !== root) closeProjectReplace(id)
  if (!sessions.has(id)) {
    if (sessions.size >= 12) closeProjectReplace(sessions.keys().next().value)
    sessions.set(id, { root })
  }
  const state = sessions.get(id)
  sessions.delete(id)
  sessions.set(id, state)
  if (state.busy) throw Error('Finish the open replacement review first.')
  return state
}
// Language renames share the same last-batch undo. Only the approved, exact offsets are eligible.
function commitRename(id, root, changes, find, replace) {
  const state = currentState(id, root)
  const undo = { id: randomUUID(), spec: { find, replace }, entries: changes.map(({ entry }) => entry) }
  const error = commit(root, changes)
  state.search = null
  state.plan = null
  state.undo = error ? null : undo
  return error
}
async function projectReplace({ project, root, ask }, action, value) {
  if (!project?.id || !root || project.root !== root) throw Error('Open a project first.')
  const { id } = project
  if (action === 'status') return sessions.get(id)?.root === root ? summary(sessions.get(id)?.undo) : null
  const state = currentState(id, root)
  if (action === 'preview') return preview(state, value)
  if (!['apply', 'undo'].includes(action)) throw Error('Unknown replacement request.')
  state.busy = true
  state.search = null
  try {
    return await review(state, action === 'undo', value, ask)
  } finally {
    state.busy = false
  }
}
module.exports = { projectReplace, closeProjectReplace, source, commitRename, binary, ignored }
