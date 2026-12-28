const fs = require('node:fs')
const path = require('node:path')
const { git, hidden, preview } = require('./library.cjs')

const verbs = {
  create: 'Create file',
  mkdir: 'Create folder',
  rename: 'Rename file',
  duplicate: 'Duplicate file',
}
const privateName =
  /^(?:\.?(?:credentials?|secrets?)\.(?:json|ya?ml|toml|ini|txt|csv)|\.pypirc|\.git-credentials)$/i

function location(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative.trim() ||
    relative.length > 2048 ||
    /[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(relative) ||
    relative
      .split('/')
      .some((s) => !s || s.trim() !== s || s === '.' || s === '..' || hidden.test(s) || privateName.test(s))
  )
    throw Error('Choose a project-relative path without linked or private files.')
  const file = path.join(root, relative)
  const folder = path.dirname(file)
  // Reject links inside the project as well as links that escape it.
  if (fs.realpathSync(folder) !== folder) throw Error('Choose the original folder.')
  const parent = fs.statSync(folder, { bigint: true })
  if (!parent.isDirectory()) throw Error('Choose an existing folder.')
  return { file, parent, stat: fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }) }
}

function original(root, relative) {
  const { file, stat } = location(root, relative)
  if (!stat?.isFile() || stat.nlink !== 1n || fs.realpathSync(file) !== file)
    throw Error('Choose an existing file without links.')
  return { file, stat }
}

function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

// link() refuses an existing destination, unlike rename(). Remove the original
// name only after verifying that both names refer to the reviewed object.
function renameFile(source, target) {
  fs.linkSync(source.file, target)
  try {
    const from = fs.lstatSync(source.file, { bigint: true })
    const to = fs.lstatSync(target, { bigint: true })
    if (!same(from, source.stat) || !same(from, to) || from.nlink !== 2n) throw Error()
    fs.unlinkSync(source.file)
  } catch {
    throw Error('Rename stopped after adding the new name. Check both paths before continuing.')
  }
}

async function change(root, ask, action, value) {
  const copy = action === 'duplicate'
  const source = action === 'rename' || copy ? original(root, value.from) : null
  if (copy && source.stat.size > 16n * 1024n * 1024n) throw Error('Duplicate files up to 16 MB.')
  const target = location(root, value.path)
  if (target.stat) throw Error('An item already exists at that path.')
  const verb = verbs[action]
  const detail = source ? source.file + '\n→ ' + target.file : target.file
  if (!(await ask(verb + '?', detail, verb))) return null

  const next = location(root, value.path)
  if (!same(target.parent, next.parent) || next.stat) throw Error('The destination changed. Try again.')
  if (source) {
    const { stat } = original(root, value.from)
    if (!same(source.stat, stat) || source.stat.ctimeNs !== stat.ctimeNs || source.stat.size !== stat.size)
      throw Error('The original file changed. Try again.')
    if (copy) fs.copyFileSync(source.file, target.file, fs.constants.COPYFILE_EXCL)
    else renameFile(source, target.file)
  } else if (action === 'mkdir') fs.mkdirSync(target.file, { mode: 0o755 })
  else fs.writeFileSync(target.file, '', { flag: 'wx', mode: 0o644 })
  return { path: value.path }
}

async function history(root, file) {
  const output = await git(root, [
    '--literal-pathspecs',
    'log',
    '-50',
    '--no-show-signature',
    '--no-renames',
    '--no-textconv',
    '--no-ext-diff',
    '--format=%H%x00%as%x00%an%x00%s',
    '--',
    file,
  ]).catch(() => {
    throw Error('Open a Git repository with commits to view file history.')
  })
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, date, author, title] = line.split('\0')
      return { id, date, author, title }
    })
}

async function blame(root, file, start = 1) {
  const text = await preview(root, file)
  const total = text ? text.split('\n').length - Number(text.endsWith('\n')) : 0
  if (!total) return { total, rows: [] }
  if (!Number.isSafeInteger(start) || start < 1 || start > total)
    throw Error('Choose a line in the current file.')
  const end = Math.min(total, start + 159)
  const output = await git(root, [
    '--literal-pathspecs',
    'blame',
    '--line-porcelain',
    '--no-textconv',
    '-L',
    start + ',' + end,
    '--',
    file,
  ]).catch(() => {
    throw Error('Git blame requires a tracked text file in a local repository.')
  })
  const rows = []
  let row
  for (const line of output.split('\n')) {
    const header = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/.exec(line)
    if (header) row = { id: header[1], line: Number(header[2]) }
    else if (row && line.startsWith('author ')) row.author = line.slice(7, 167)
    else if (row && line.startsWith('summary ')) row.title = line.slice(8, 248)
    else if (row && line.startsWith('\t')) {
      rows.push({ ...row, text: line.slice(1, 501) })
      row = null
    }
  }
  if (rows.length !== end - start + 1) throw Error('File changed. Reopen Git blame.')
  return { total, rows }
}

async function explorer({ root, ask }, action, value) {
  if (typeof action !== 'string' || !value || typeof value !== 'object')
    throw Error('Choose a file action.')
  if (Object.hasOwn(verbs, action)) return change(root, ask, action, value)
  original(root, value.path)
  if (action === 'history') return history(root, value.path)
  if (action === 'blame') return blame(root, value.path, value.start)
  throw Error('Unknown file action.')
}

module.exports = { explorer }
