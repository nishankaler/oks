const path = require('node:path')
const { files, preview, localPath } = require('./library.cjs')
const { artifact } = require('./outputs.cjs')

async function fromDirectory(root, dir, signal) {
  if (typeof dir !== 'string' || !dir.trim()) throw Error('Choose a project-relative directory.')
  const base = await localPath(root, dir)
  const result = Object.create(null)
  let total = 0,
    visited = 0,
    count = 0
  async function visit(folder) {
    if (++visited > 100) throw Error('Choose a smaller directory.')
    for (const entry of await files(base, folder)) {
      signal.throwIfAborted()
      if (entry.name.startsWith('.')) continue
      if (path.join(base, entry.path) !== (await localPath(base, entry.path)))
        throw Error('Directory changed.')
      if (entry.dir) {
        await visit(entry.path)
        continue
      }
      if (++count > 32) throw Error('Choose a directory with at most 32 text files.')
      const text = await preview(base, entry.path)
      if (text.includes('\uFFFD') || (total += Buffer.byteLength(text)) > 512 * 1024)
        throw Error('Choose up to 512 KB of UTF-8 text.')
      result[entry.path] = text
    }
  }
  await visit('')
  return result
}
function getBundle(items, id) {
  const row = items.find((i) => i.id === id && i.artifact)
  if (!row) throw Error('Choose an available artifact in this chat.')
  return row
}
async function manageArtifact(op, { item, items, root, signal, approve, remove }) {
  const action = op.action || 'create'
  if (action === 'list')
    return JSON.stringify(
      items.filter((i) => i.artifact).map((i) => ({ id: i.id, title: i.artifact.title }))
    )
  const previous = action === 'create' ? null : getBundle(items, op.id)
  if (action === 'read') {
    const bundle = previous.artifact
    await approve('Read ' + bundle.title + ' from this chat into the selected model?')
    const file = op.path ? bundle.files.find((f) => f.name === op.path) : null
    if (op.path && !file) throw Error('Unknown file.')
    const offset = Math.max(0, parseInt(op.offset) || 0)
    return file
      ? file.text.slice(offset, offset + 16000)
      : JSON.stringify(bundle.files.map((f) => ({ name: f.name, length: f.text.length })))
  }
  if (action === 'delete') {
    if (!remove) throw Error('Use default permissions or /artifacts to delete artifacts.')
    await remove(previous)
    return 'Removed the saved artifact.'
  }
  if (!['create', 'update'].includes(action)) throw Error('Choose create, list, read, update or delete.')
  if (op.directory != null && op.files != null) throw Error('Use either directory or files.')
  let files = op.files
  if (op.directory != null) {
    await approve(
      'Bundle project text files from ' +
        String(op.directory) +
        ' in this chat? Hidden files and links are skipped. Up to 32 files and 512 KB.'
    )
    files = await fromDirectory(root, op.directory, signal)
  } else if (action === 'update' && files == null)
    files = Object.fromEntries(previous.artifact.files.map((f) => [f.name, f.text]))
  const bundle = artifact({ title: op.title ?? previous?.artifact.title, files })
  if (op.entry != null) {
    const index = bundle.files.findIndex((f) => f.name === op.entry)
    if (index < 0) throw Error('Choose an entry file from the bundle.')
    bundle.files.unshift(...bundle.files.splice(index, 1))
  }
  if (previous) bundle.previous = previous.id
  item.artifact = bundle
  item.command = bundle.title
  return 'Saved in chat (' + item.id + '): ' + bundle.files.map((f) => f.name).join(', ')
}
module.exports = { fromDirectory, getBundle, manageArtifact }
