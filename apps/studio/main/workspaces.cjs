const path = require('node:path')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { git, localPath } = require('./library.cjs')
const { archive, restore } = require('./archive.cjs')

async function cwd(root, relative) {
  const full = await localPath(root, relative ?? '')
  if (!(await fs.promises.stat(full)).isDirectory()) throw Error('Choose a folder inside this project.')
  return full
}

async function transfer(agent, id, destination, ask, queued) {
  const { library } = agent
  const chat = library.chat(id)
  const target = library.project(destination)
  const idle = () => !agent.active.has(id) && !agent.consults.has(id) && !queued.has(id)
  if (chat.project === destination || !idle())
    throw Error('Choose another project and finish pending replies.')
  const data = archive(chat, agent.history(id))
  if (
    !(await ask(
      'Move chat to ' + target.name + '?',
      (target.noFolder ? 'Chat without a project' : target.root) +
        '\nStudio will continue the conversation here in read-only mode. Only text moves. The original, including attachments, tools and undo history, stays in the archive.',
      'Move'
    ))
  )
    return
  if (!idle() || data !== archive(library.chat(id), agent.history(id)))
    throw Error('Chat changed. Try again.')
  const copy = restore(agent, destination, JSON.parse(data))
  chat.archived = true
  library.data.current = destination
  library.save()
  return copy
}

async function trees(root, dir) {
  const rows = (await git(root, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0').filter(Boolean)
  return rows.map((row, i) => {
    const [name, ...info] = row.split('\0')
    const folder = name.slice('worktree '.length)
    const branch = info.find((s) => s.startsWith('branch refs/heads/'))?.slice(18)
    return {
      folder,
      branch,
      head: info.find((s) => s.startsWith('HEAD '))?.slice(5, 15),
      main: i === 0,
      locked: info.some((s) => s.startsWith('locked')),
      managed: i > 0 && path.dirname(folder) === path.join(dir, 'Worktrees') && folder !== root,
    }
  })
}

async function createTree(root, dir, branch, ask, start = 'HEAD') {
  if (start !== 'HEAD' && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(start))
    throw Error('Invalid base commit.')
  const base = path.join(dir, 'Worktrees')
  const target = path.join(base, path.basename(root) + '-' + randomUUID().slice(0, 8))
  if (branch) {
    if (typeof branch !== 'string' || branch.startsWith('-') || branch.length > 200)
      throw Error('Invalid branch name.')
    await git(root, ['check-ref-format', 'refs/heads/' + branch]).catch(() => {
      throw Error('Invalid branch name.')
    })
  }
  if (
    !(await ask(
      'Create a Git worktree?',
      target +
        '\nStarts at ' +
        (start === 'HEAD' ? start : start.slice(0, 12)) +
        ' ' +
        (branch ? 'on a new branch named ' + branch : 'in detached mode') +
        '. Uncommitted changes stay here.',
      'Create'
    ))
  )
    return
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base) throw Error('Worktree folder changed.')
  await git(root, ['worktree', 'add', ...(branch ? ['-b', branch] : ['--detach']), target, start], 60000)
  return target
}
async function removeTree(root, dir, folder, ask, inUse) {
  async function check() {
    const row = (await trees(root, dir)).find((t) => t.folder === folder)
    if (!row?.managed || row.locked || fs.realpathSync(folder) !== folder || !row.branch)
      throw Error(
        'Remove only unlocked Studio worktrees on a branch. Save detached work to a branch first.'
      )
    if (inUse(folder)) throw Error('Remove this project from Settings before deleting its worktree.')
    if ((await git(folder, ['status', '--porcelain', '--ignored', '--untracked-files=all'])).length)
      throw Error('This worktree contains changes, untracked or ignored files.')
    return row
  }
  const original = await check()
  if (
    !(await ask(
      'Remove this clean worktree?',
      folder +
        '\nGit will delete this checkout. Branch ' +
        original.branch +
        ' and its commits stay in the repository.',
      'Remove'
    ))
  )
    return
  const current = await check()
  if (original.head !== current.head || original.branch !== current.branch)
    throw Error('The worktree changed.')
  await git(root, ['worktree', 'remove', '--', folder], 60000)
  return true
}

module.exports = { cwd, transfer, trees, createTree, removeTree }
