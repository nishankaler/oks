// Compare eligible project text around an approved shell command. Keep unchanged
// bytes in memory only. Opaque files are never treated as creations or deletions.
const fs = require('node:fs')
const path = require('node:path')
const { files, git } = require('./library.cjs')
const { redact } = require('./stream.cjs')
const { digest } = require('./checkpoints.cjs')
const omit = /^(?:dist|build|out|vendor|\.cache|coverage|\.next|\.venv|target|\.turbo|__pycache__)$/
async function scan(root) {
  const paths = new Map()
  let count = 0,
    bytes = 0
  let tracked
  try {
    tracked = new Set(
      (await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']))
        .split('\0')
        .filter(Boolean)
    )
  } catch {}
  const pending = ['']
  while (pending.length) {
    const folder = pending.pop()
    for (const entry of await files(root, folder)) {
      if (++count > 15000) throw Error('File count exceeds snapshot budget')
      if (entry.dir) {
        if (!omit.test(entry.name)) pending.push(entry.path)
        continue
      }
      paths.set(entry.path, null)
      if (tracked && !tracked.has(entry.path)) continue
      const name = path.join(root, entry.path)
      const info = await fs.promises.lstat(name)
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.size > 512 * 1024 ||
        (await fs.promises.realpath(name)) !== name
      )
        continue
      bytes += info.size
      if (bytes > 24 * 1024 * 1024) throw Error('Text exceeds snapshot budget')
      const raw = await fs.promises.readFile(name)
      const text = raw.toString('utf8')
      if (text.includes('\0') || !Buffer.from(text).equals(raw) || redact(text) !== text) continue
      paths.set(entry.path, { text, mode: info.mode & 0o777 })
    }
  }
  return paths
}
function compare(before, after) {
  const edits = []
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name),
      b = after.get(name)
    if (a === null || b === null || a?.text === b?.text) continue
    edits.push({
      path: name,
      offset: 0,
      removed: a?.text || '',
      inserted: b?.text || '',
      before: digest(a?.text ?? null),
      after: digest(b?.text ?? null),
      mode: a?.mode || b?.mode,
    })
  }
  return edits
}
const capturing = new Map()
async function capture(root, item, run) {
  const state = { collision: false }
  const others = capturing.get(root) || new Set()
  if (others.size) {
    state.collision = true
    for (const row of others) row.collision = true
  }
  others.add(state)
  capturing.set(root, others)
  try {
    const before = await scan(root).catch(() => null)
    try {
      return await run()
    } finally {
      const after = before && !state.collision ? await scan(root).catch(() => null) : null
      if (after && !state.collision) item.checkpoints = compare(before, after)
      else item.snapshotSkipped = true
    }
  } finally {
    others.delete(state)
    if (!others.size) capturing.delete(root)
  }
}
module.exports = { capture, compare, scan }
