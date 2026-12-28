const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { localPath } = require('./library.cjs')
const { redact } = require('./stream.cjs')
const digest = (s) => (s === null ? null : createHash('sha256').update(s).digest('hex'))

// Store only the exact edit and content fingerprints, never a second copy of the project.
function checkpoint(op, before, after) {
  const create = op.studio === 'create'
  const removed = create ? '' : op.before,
    inserted = create ? op.content : op.after
  if (redact(removed) !== removed || redact(inserted) !== inserted) return null
  return {
    path: path.normalize(op.path),
    offset: create ? 0 : before.indexOf(removed),
    removed,
    inserted,
    before: digest(create ? null : before),
    after: digest(after),
  }
}

function read(root, file) {
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file) || !file.startsWith(root + path.sep))
    throw Error('The directory changed.')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return { text: null, mode: 0o644 }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024 || fs.realpathSync(file) !== file)
    throw Error('Cannot restore a linked or unsupported file.')
  return { text: fs.readFileSync(file, 'utf8'), mode: stat.mode & 0o777 }
}
function write(root, { file, mode, from, to }) {
  if (read(root, file).text !== from)
    throw Error('File changed since this edit. Nothing will overwrite it.')
  if (to === null) return fs.unlinkSync(file)
  if (from === null) return fs.writeFileSync(file, to, { flag: 'wx', mode })
  const tmp = path.join(path.dirname(file), '.studio-' + randomUUID())
  fs.writeFileSync(tmp, to, { mode, flag: 'wx' })
  try {
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
async function rewind(agent, chat, root, redo, ask, messageId) {
  const id = chat.id
  const all = agent.history(id, true)
  const first = all.findIndex((t) => t.undone)
  const end = first < 0 ? all.length : first
  const index = redo
    ? end
    : messageId
      ? all.findIndex(
          (t) => !t.undone && t.items.some((i) => i.id === messageId && i.type === 'userMessage')
        )
      : end - 1
  const turn = all[index]
  if (!turn) throw Error(redo ? 'Nothing to redo.' : 'Nothing to undo.')
  const affected = redo ? [turn] : all.slice(index, end)
  if (affected.some((t) => t.project && t.project !== chat.project))
    throw Error('Return this chat to its original project before restoring edits there.')
  const edits = affected
    .flatMap((t) => t.items)
    .filter((i) => i.type === 'fileChange' || i.checkpoints?.length)
    .flatMap((i) => (i.checkpoints ? i.checkpoints.map((checkpoint) => ({ checkpoint })) : [i]))
  if (edits.some((i) => !i.checkpoint))
    throw Error('This turn has no restorable checkpoint. Fork the conversation instead.')
  const paths = [...new Set(edits.map((i) => i.checkpoint.path))]
  const verb = redo ? 'Redo' : 'Undo'
  if (
    !(await ask(
      verb + (affected.length === 1 ? ' this turn?' : ' these ' + affected.length + ' turns?'),
      (paths.length ? 'Project file changes will be restored in\n' + paths.join('\n') + '\n\n' : '') +
        'Review these paths carefully. Snapshots cover eligible text changes while commands ran, including concurrent edits. External actions and unlisted files stay unchanged. Sending a new message clears redo history.',
      verb
    ))
  )
    return
  const files = new Map()
  for (const { checkpoint: c } of redo ? edits : edits.reverse()) {
    await localPath(root, c.path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    const file = path.join(root, c.path)
    let row = files.get(file)
    if (!row) {
      const { text, mode } = read(root, file)
      row = { file, from: text, to: text, mode: text === null ? (c.mode ?? mode) : mode }
      files.set(file, row)
    }
    const [src, dst, remove, insert] = redo
      ? [c.before, c.after, c.removed, c.inserted]
      : [c.after, c.before, c.inserted, c.removed]
    if (digest(row.to) !== src) throw Error(c.path + ' changed since this edit. No files were restored.')
    const text = row.to ?? ''
    row.to = dst === null ? null : text.slice(0, c.offset) + insert + text.slice(c.offset + remove.length)
    if (digest(row.to) !== dst) throw Error('Invalid checkpoint. No files were restored.')
  }
  if (agent.active.has(id) || JSON.stringify(agent.history(id, true)) !== JSON.stringify(all))
    throw Error('The chat has changed. Try again.')
  const done = []
  try {
    for (const row of files.values()) {
      write(root, row)
      done.push(row)
    }
    for (const affectedTurn of affected) affectedTurn.undone = !redo
    agent.saveHistory(id, all)
  } catch (e) {
    for (const row of done.reverse()) write(root, { ...row, to: row.from, from: row.to })
    throw e
  }
  const user = turn.items.find((i) => i.type === 'userMessage')
  const history = all.filter((t) => !t.undone)
  return {
    history,
    selected: id,
    library: agent.library.data,
    restored: redo ? null : user,
    redo,
    filesRestored: files.size > 0,
  }
}
module.exports = { digest, checkpoint, rewind, read, write }
