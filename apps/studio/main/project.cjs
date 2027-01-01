const { files, preview, localPath } = require('./library.cjs')
const { read, write, checkpoint } = require('./checkpoints.cjs')
const { redact } = require('./stream.cjs')
const path = require('node:path')
const fs = require('node:fs')

async function glob(root, pattern, signal) {
  if (
    typeof pattern !== 'string' ||
    !pattern ||
    pattern.length > 200 ||
    pattern.includes('..') ||
    /[{}()\\]/.test(pattern) ||
    pattern.startsWith('/')
  )
    throw Error('Use a project glob such as src/**/*.ts.')
  const results = [],
    pending = ['']
  const ignored = new Set([
    'dist',
    'build',
    '.cache',
    '.next',
    'out',
    'target',
    '.venv',
    'coverage',
    'vendor',
  ])
  let visited = 0
  while (pending.length && visited++ < 800) {
    signal.throwIfAborted()
    for (const row of await files(root, pending.shift()).catch(() => [])) {
      if (row.dir) {
        if (!ignored.has(row.name)) pending.push(row.path)
      } else if (path.matchesGlob(row.path, pattern)) results.push(row.path)
      if (results.length >= 300) return { results, truncated: true }
    }
  }
  return { results, truncated: !!pending.length }
}
async function symbols(root, file) {
  const rows = (await preview(root, file))
    .split('\n')
    .flatMap((line, i) =>
      /^\s*(?:(?:export|default|static|public|private|protected|open|pub|async|final|abstract|override|declare|internal)\s+)*(?:class|struct|interface|enum|namespace|def|func|function|fn|impl|type|trait|const|let|var|module|protocol|actor|record)\s+[\w$]+/.test(
        line
      )
        ? [i + 1 + '  ' + line.trim().slice(0, 250)]
        : []
    )
  return rows.slice(0, 250).join('\n') || 'No declarations recognized. Use read or grep.'
}
async function searchHistory(agent, chat, query, signal) {
  if (typeof query !== 'string' || !query.trim() || query.length > 200)
    throw Error('Enter a short search query.')
  const results = []
  const needle = query.toLowerCase()
  for (const row of agent.library.data.chats
    .filter((c) => c.project === chat.project && c.id !== chat.id && !c.archived)
    .slice(0, 150)) {
    signal.throwIfAborted()
    if (
      [row.title, ...(row.previousTitles || [])].some(
        (title) => typeof title === 'string' && title.toLowerCase().includes(needle)
      )
    ) {
      results.push({ id: row.id, title: row.title, text: 'Chat title match.' })
      if (results.length >= 10) return results
      continue
    }
    const file = agent.file(row.id)
    const size = (await fs.promises.stat(file).catch(() => null))?.size
    if (!size || size > 8e6) continue
    for (const t of agent.history(row.id).reverse()) {
      for (const item of t.items) {
        const text =
          item.type === 'agentMessage'
            ? item.text
            : item.type === 'userMessage'
              ? item.content[0]?.text
              : ''
        const pos = text?.toLowerCase().indexOf(needle) ?? -1
        if (pos === -1) continue
        results.push({
          id: row.id,
          title: row.title,
          text: redact(text).slice(Math.max(0, pos - 160), pos + 360),
        })
        if (results.length >= 10) return results
      }
    }
  }
  return results
}
function safeCreateParent(root, file) {
  const base = fs.realpathSync(root)
  const parent = path.dirname(file)
  const relative = path.relative(base, parent)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw Error('Unavailable path.')
  let current = parent
  while (current !== base && !fs.existsSync(current)) current = path.dirname(current)
  const resolved = fs.realpathSync(current)
  const fromRoot = path.relative(base, resolved)
  if (
    resolved !== current ||
    fromRoot === '..' ||
    fromRoot.startsWith('..' + path.sep) ||
    path.isAbsolute(fromRoot) ||
    !fs.statSync(resolved).isDirectory()
  )
    throw Error('Unavailable path.')
}

function createParents(root, file) {
  const base = fs.realpathSync(root)
  const relative = path.relative(base, path.dirname(file))
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw Error('Unavailable path.')
  let current = base
  for (const segment of relative ? relative.split(path.sep) : []) {
    const next = path.join(current, segment)
    try {
      fs.mkdirSync(next, { mode: 0o755 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const resolved = fs.realpathSync(next)
    const fromRoot = path.relative(base, resolved)
    if (
      resolved !== next ||
      fromRoot === '..' ||
      fromRoot.startsWith('..' + path.sep) ||
      path.isAbsolute(fromRoot) ||
      !fs.statSync(resolved).isDirectory()
    )
      throw Error('Unavailable path.')
    current = resolved
  }
}

// Plan the entire change first. A conflict after review rolls back already applied files.
async function batch(root, edits, approve, signal) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 10) throw Error('Choose 1–10 edits.')
  const changes = [],
    rows = new Map()
  for (const op of edits) {
    if (
      !['create', 'replace'].includes(op?.studio) ||
      typeof op.path !== 'string' ||
      !op.path.trim() ||
      /[\r\n\0]/.test(op.path)
    )
      throw Error('Use create or replace with a project file.')
    const file = path.join(root, op.path)
    if (rows.has(file)) throw Error('Use one edit per file.')
    const exists = await localPath(root, op.path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
    if (exists && exists !== file) throw Error('Cannot edit a linked file.')
    const create = op.studio === 'create'
    if (create) safeCreateParent(root, file)
    const parentExists = fs.existsSync(path.dirname(file))
    const { text: from, mode } = parentExists ? read(root, file) : { text: null, mode: 0o644 }
    if (create ? from !== null : from === null || from.includes('\0') || from.includes('\uFFFD'))
      throw Error('Choose an existing text file for replace or a new path for create.')
    const remove = create ? '' : op.before,
      insert = create ? op.content : op.after
    if (
      typeof insert !== 'string' ||
      insert.includes('\0') ||
      (!create && (typeof remove !== 'string' || !remove || from.split(remove).length !== 2))
    )
      throw Error('Match exactly one occurrence.')
    const to = create ? insert : from.replace(remove, () => insert)
    const c = checkpoint(op, from, to)
    if (!c || Buffer.byteLength(to) > 512 * 1024) throw Error('Cannot safely checkpoint this edit.')
    const diff =
      '--- ' +
      op.path +
      '\n' +
      (create ? '' : '-' + remove.split('\n').join('\n-') + '\n') +
      '+' +
      insert.split('\n').join('\n+')
    changes.push({ path: op.path, diff, checkpoint: c })
    rows.set(file, { file, from, to, mode, create })
  }
  const review = changes.map((c) => c.diff).join('\n\n')
  if (review.length > 100000) throw Error('Split this patch into smaller edits.')
  await approve(review)
  signal.throwIfAborted()
  const done = []
  try {
    for (const row of rows.values()) {
      if (row.create) createParents(root, row.file)
      write(root, row)
      done.push(row)
    }
  } catch (e) {
    for (const row of done.reverse()) write(root, { ...row, from: row.to, to: row.from })
    throw e
  }
  return changes
}
module.exports = { batch, createParents, safeCreateParent, searchHistory, symbols, glob }
