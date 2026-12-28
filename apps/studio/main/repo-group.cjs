const path = require('node:path')
const fs = require('node:fs/promises')
const { git, files, localPath, hidden } = require('./library.cjs')
const { randomUUID } = require('node:crypto')
const ignored = new Set([
  'out',
  'build',
  'dist',
  'target',
  '.cache',
  '.next',
  '.venv',
  'Pods',
  'DerivedData',
  'vendor',
])
async function excludes(root) {
  try {
    const file = await localPath(root, 't3.json')
    if (file !== path.join(root, 't3.json') || (await fs.stat(file)).size > 524288) return []
    const data = JSON.parse(await fs.readFile(file, 'utf8'))
    return Array.isArray(data.ignoreRepositories)
      ? data.ignoreRepositories
          .filter((v) => typeof v === 'string')
          .map((v) => v.replace(/^\.\//, '').replace(/\/+$/, ''))
      : []
  } catch {
    return []
  }
}
async function nested(root) {
  const skip = await excludes(root)
  const rows = []
  async function scan(folder, depth) {
    const dirs = (await files(root, folder))
      .filter((d) => d.dir && !ignored.has(d.name) && !skip.includes(d.path))
      .slice(0, 200)
    for (let start = 0; start < dirs.length && rows.length < 256; start += 12)
      await Promise.all(
        dirs.slice(start, start + 12).map(async (d) => {
          const mark = await fs.lstat(path.join(root, d.path, '.git')).catch(() => null)
          if (mark?.isDirectory() || mark?.isFile()) rows.push(d.path)
          else if (!depth) await scan(d.path, 1).catch(() => {})
        })
      )
  }
  await scan('', 0)
  return rows.sort((a, b) => a.localeCompare(b)).slice(0, 256)
}
async function checkout(root) {
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim()
  if (top !== root || (await fs.realpath(root)) !== root) throw Error('Select a Git repository root.')
  return root
}
async function inspect(dir) {
  await checkout(dir)
  const rev = (await git(dir, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim()
  const branch = (await git(dir, ['symbolic-ref', '--short', 'HEAD']).catch(() => '')).trim()
  return { root: dir, rev, branch }
}
async function list(p) {
  const children = await nested(p.root)
  const inputs = [p.root, ...children.map((n) => path.join(p.root, n)), ...(p.repositories || [])]
  const rows = []
  const unique = [...new Set(inputs)]
  for (let i = 0; i < unique.length; i += 6) {
    const batch = await Promise.all(
      unique.slice(i, i + 6).map(async (dir) => {
        const external = (p.repositories || []).includes(dir)
        const label = external || dir === p.root ? path.basename(dir) : path.relative(p.root, dir)
        if (!external && dir !== p.root && (await localPath(p.root, label).catch(() => null)) !== dir)
          return
        try {
          return { ...(await inspect(dir)), external, label }
        } catch {
          if (external) return { root: dir, label, external, missing: true }
        }
      })
    )
    rows.push(...batch.filter(Boolean))
  }
  return rows
}
async function readWorkspace(file) {
  if ((await fs.stat(file)).size > 524288) throw Error('Choose a smaller workspace file.')
  const data = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  if (!Array.isArray(data.folders)) throw Error('Choose a workspace with a folders list.')
  return data.folders
    .slice(0, 128)
    .flatMap((f) =>
      typeof f?.path === 'string' && f.path ? [path.resolve(path.dirname(file), f.path)] : []
    )
}
async function add(library, p, dirs, ask) {
  const known = new Set((await list(p)).map((r) => r.root))
  const targets = []
  for (const directory of dirs) {
    let root
    try {
      root = await checkout(await fs.realpath(directory))
    } catch {
      continue
    }
    if (known.has(root)) continue
    known.add(root)
    targets.push(root)
  }
  if (!targets.length) throw Error('No new Git repository roots found.')
  if ((p.repositories || []).length + targets.length > 128)
    throw Error('A project can track up to 128 external repositories.')
  if (
    !(await ask(
      'Track these repositories in ' + p.name + '?',
      targets.join('\n') +
        '\n\nStudio can open these folders as projects and create worktrees. Existing chats keep their original folder access.',
      'Track Repositories'
    ))
  )
    return
  if (library.project(p.id) !== p) throw Error('Project changed.')
  p.repositories = [...new Set([...(p.repositories || []), ...targets])]
  library.save()
}
async function create(library, p, home, { branch, roots }, ask) {
  if (
    !Array.isArray(roots) ||
    roots.length < 1 ||
    roots.length > 16 ||
    new Set(roots).size !== roots.length
  )
    throw Error('Select 1 to 16 repositories.')
  if (typeof branch !== 'string' || branch.startsWith('-') || !branch || branch.length > 180)
    throw Error('Name a new Git branch.')
  const choices = await list(p)
  const rows = roots.map((root) => choices.find((r) => r.root === root))
  if (rows.some((r) => !r?.rev || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(r.rev)))
    throw Error('Refresh the list and choose committed repositories.')
  const names = rows.map((r) => r.label.toLowerCase())
  if (
    names.some(
      (s, i) =>
        !s ||
        s.split('/').some((part) => hidden.test(part) || part === '.' || part === '..') ||
        names.some((n, j) => j !== i && (n === s || s.startsWith(n + '/')))
    )
  )
    throw Error('These checkout names overlap. Choose repositories with distinct folder names.')
  const check = async (r) => {
    if ((await inspect(r.root)).rev !== r.rev)
      throw Error('A base commit changed. Review the selection again.')
    await git(r.root, ['check-ref-format', 'refs/heads/' + branch]).catch(() => {
      throw Error('Invalid Git branch name.')
    })
    if ((await git(r.root, ['branch', '--list', branch])).trim())
      throw Error('Branch already exists in ' + r.label)
  }
  for (const r of rows) await check(r)
  if (
    !(await ask(
      'Create ' + rows.length + ' linked worktrees?',
      branch +
        '\n\n' +
        rows.map((r) => r.root + ' · ' + r.rev.slice(0, 9)).join('\n') +
        '\n\nEach checkout starts at its committed HEAD. Uncommitted files and unrelated folders stay in place.',
      'Create Workspace'
    ))
  )
    return
  if (library.project(p.id) !== p) throw Error('Project changed.')
  for (const r of rows) await check(r)
  const base = path.join(home, 'Worktrees')
  await fs.mkdir(base, { recursive: true, mode: 0o700 })
  if ((await fs.realpath(base)) !== base) throw Error('Worktree folder changed.')
  const dest = path.join(base, 'Group-' + randomUUID().slice(0, 8))
  await fs.mkdir(dest, { mode: 0o700 })
  const made = []
  try {
    for (const r of rows) {
      const folder = path.join(dest, r.label)
      await fs.mkdir(path.dirname(folder), { recursive: true })
      if ((await fs.realpath(path.dirname(folder))) !== path.dirname(folder))
        throw Error('Checkout path changed.')
      await git(r.root, ['worktree', 'add', '-b', branch, folder, r.rev], 60000)
      made.push({ source: r.root, folder })
    }
  } catch {
    throw Error(
      'Git stopped after ' +
        made.length +
        ' checkouts. Existing work and branches were preserved. Inspect ' +
        dest
    )
  }
  const project = library.open(dest)
  project.name = p.name + ' · ' + branch
  project.group = { origin: p.id, branch, rows: made }
  library.save()
  return library.data
}
module.exports = { nested, list, readWorkspace, add, create, checkout }
