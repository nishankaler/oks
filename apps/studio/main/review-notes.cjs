const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { git, hidden, localPath } = require('./library.cjs')
const { repoRoot, review } = require('./revisions.cjs')
const { redact } = require('./stream.cjs')

const digest = (value) => createHash('sha256').update(value).digest('hex')
const maxBytes = 2 * 1024 * 1024
const changed = 'This patch changed. Refresh the review before continuing.'

// Keep only comments, anchors and patch identities. Never persist a copy of the diff.
function read(file) {
  let stat
  try {
    stat = fs.lstatSync(file)
  } catch (e) {
    if (e.code === 'ENOENT') return { marks: [], threads: [] }
    throw e
  }
  if (!stat.isFile() || stat.size > maxBytes) throw Error('Cannot read this review file.')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(data.marks) || !Array.isArray(data.threads)) throw Error('Invalid review file.')
  return data
}

function save(file, data) {
  const body = JSON.stringify(data)
  if (Buffer.byteLength(body) > maxBytes) throw Error('Remove older review notes to make room.')
  const temp = file + '.' + randomUUID()
  fs.writeFileSync(temp, body, { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function comment(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 3000 || redact(value) !== value)
    throw Error('Enter a note of up to 3,000 characters without keys.')
  return value.trim()
}

// Git returns plain text for an untracked file, even if the text itself looks like a patch.
function lines(text, plain) {
  const parts = redact(text).split('\n', 10001)
  const partial = parts.length > 10000
  if (partial || parts.at(-1) === '') parts.pop()
  let left, right
  const rows = parts.map((row, index) => {
    if (plain) return { right: index + 1, text: '+' + row }
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row)
    if (match) {
      left = Number(match[1])
      right = Number(match[2])
    } else if (right !== undefined && /^[-+ ]/.test(row)) {
      return {
        left: row.startsWith('+') ? null : left++,
        right: row.startsWith('-') ? null : right++,
        text: row,
      }
    }
    return { text: row }
  })
  return { rows, partial }
}

async function patch(root, source, file) {
  if (!file) throw Error(changed)
  const plain =
    file.status.includes('?') ||
    (source === 'all' &&
      file.status.includes('A') &&
      !(await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')))
  if (plain && (await localPath(root, file.path)) !== path.join(root, file.path))
    throw Error('Open a regular local file.')
  const text = await review(root, source, file.path)
  const version = digest(JSON.stringify([file.path, source, file.status, text]))
  return { version, text, plain }
}

const safe = (file) =>
  typeof file === 'string' &&
  file &&
  !path.isAbsolute(file) &&
  !/[\x00-\x1f\x7f]/.test(file) &&
  !file.split('/').some((s) => !s || s === '..' || s === '.' || hidden.test(s))

async function versions(root, source, available, paths) {
  const result = new Map()
  const pending = [...new Set(paths)].filter((name) => available.has(name))
  async function check() {
    while (pending.length) {
      const name = pending.pop()
      // Unavailable patches must never count as reviewed.
      const item = await patch(root, source, available.get(name)).catch(() => null)
      if (item) result.set(name, item.version)
    }
  }
  await Promise.all([check(), check()])
  return result
}

async function reviewNotes({ dir, project, root }, action, value = {}) {
  const { source = 'all', repo = '', path: name, id, version, text } = value
  if (typeof source !== 'string' || typeof repo !== 'string') throw Error('Choose a comparison.')
  const folder = await repoRoot(root, repo)
  const top = await git(folder, ['rev-parse', '--show-toplevel']).catch(() => '')
  if (top.replace(/\n$/, '') !== folder || fs.realpathSync(folder) !== folder)
    throw Error('Choose a local Git repository root.')
  const file = path.join(dir, 'review-notes-' + digest(JSON.stringify([project.id, folder])) + '.json')
  const available = new Map(
    (await review(folder, source)).filter((f) => safe(f.path)).map((f) => [f.path, f])
  )
  const current = (row) => row.source === source && safe(row.path)
  if (action === 'list' || action === 'draft') {
    const data = read(file)
    const threads = data.threads.filter(current)
    if (action === 'draft') {
      const { ids } = value
      if (!Array.isArray(ids) || !ids.length || ids.length > 24)
        throw Error('Choose up to 24 open threads.')
      const selected = threads.filter((t) => ids.includes(t.id) && !t.resolved)
      if (selected.length !== ids.length) throw Error('Refresh and select open threads.')
      const live = await versions(
        folder,
        source,
        available,
        selected.map((t) => t.path)
      )
      const now = read(file).threads
      const notes = selected.map((t) => {
        if (live.get(t.path) !== t.version || !now.some((n) => n.id === t.id && n.revision === t.revision))
          throw Error(changed)
        const where = path.join(repo, t.path) + ':' + t.line + (t.side === 'old' ? ' (removed)' : '')
        return where + '\n' + t.comments.map((s) => '  • ' + s).join('\n')
      })
      const draft =
        'Address these review notes (' +
        source +
        '). Check the current files and verify the fixes.\n\n' +
        notes.join('\n\n')
      if (draft.length > 60000) throw Error('Select fewer threads for this draft.')
      return redact(draft)
    }
    const marks = new Map(data.marks.filter(current).map((r) => [r.path, r.version]))
    const live = await versions(folder, source, available, [...marks.keys(), ...threads.map((t) => t.path)])
    for (const t of threads) {
      if (!available.has(t.path)) available.set(t.path, { path: t.path, missing: true })
      t.stale = t.version !== live.get(t.path)
    }
    const files = [...available.values()].map((f) => ({
      ...f,
      version: live.get(f.path),
      reviewed: marks.has(f.path) && live.get(f.path) === marks.get(f.path),
    }))
    return { files, threads }
  }

  if (['patch', 'add', 'mark', 'reply'].includes(action)) {
    const item = await patch(folder, source, available.get(name))
    if (action === 'patch') return { version: item.version, ...lines(item.text, item.plain) }
    if (version !== item.version) throw Error(changed)
    if (action === 'add' || action === 'mark') {
      const { rows, partial } = lines(item.text, item.plain)
      if (action === 'mark' && partial) throw Error('Only a partial patch is available.')
      if (
        action === 'add' &&
        !rows.some(
          (r) =>
            (r.right || r.left) &&
            (r.right ? 'new' : 'old') === value.side &&
            (r.right || r.left) === value.line
        )
      )
        throw Error('Choose a line in the current patch.')
    }
  }
  // Synchronous read/modify/rename after git awaits prevents two Studio windows losing each other's notes.
  const data = read(file)
  const matches = (row) => current(row) && row.path === name
  if (action === 'mark') {
    data.marks = data.marks.filter((m) => !matches(m))
    if (value.reviewed === true) data.marks.push({ source, path: name, version })
  } else if (action === 'add') {
    data.threads.push({
      id: randomUUID(),
      revision: 1,
      source,
      path: name,
      version,
      line: value.line,
      side: value.side,
      resolved: false,
      comments: [comment(text)],
    })
  } else {
    const thread = data.threads.find((t) => matches(t) && t.id === id)
    if (!thread || thread.revision !== value.revision)
      throw Error('This thread changed. Refresh the review.')
    if (action === 'reply') {
      if (thread.resolved || thread.version !== version) throw Error(changed)
      thread.comments.push(comment(text))
    } else if (action === 'resolve' && typeof value.resolved === 'boolean') {
      thread.resolved = value.resolved
    } else if (action === 'remove') {
      data.threads = data.threads.filter((t) => t !== thread)
    } else throw Error('Unknown review action.')
    thread.revision++
  }
  save(file, data)
}

module.exports = { reviewNotes }
