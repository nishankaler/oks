const fs = require('node:fs/promises')
const path = require('node:path')
const { git, changes, diff, localPath, files, hidden } = require('./library.cjs')

const { nested: repositories } = require('./repo-group.cjs')
async function repoRoot(root, rel = '') {
  if (!rel) return root
  if (
    typeof rel !== 'string' ||
    rel.split('/').length > 2 ||
    rel.split('/').some((s) => !s || s === '.' || s === '..') ||
    !(await repositories(root)).includes(rel)
  )
    throw Error('Choose a repository in this project.')
  const dir = await localPath(root, rel)
  if (dir !== path.join(root, rel) || (await git(dir, ['rev-parse', '--show-toplevel'])).trim() !== dir)
    throw Error('Choose a local repository.')
  return dir
}
async function overview(root) {
  const [history, refs, branch, staged] = await Promise.all([
    git(root, ['log', '-100', '--format=%H%x00%s%x00%an%x00%as']).catch(() => ''),
    git(root, [
      'for-each-ref',
      '--sort=-committerdate',
      '--count=150',
      '--format=%(objectname) %(refname:short)',
      'refs/heads/',
      'refs/remotes/',
    ]),
    git(root, ['symbolic-ref', '--short', 'HEAD']).catch(() => ''),
    changes(root, 'staged'),
  ])
  return {
    branch: branch.trim(),
    staged: staged.map((f) => f.path),
    commits: history
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [id, title, author, date] = line.split('\0')
        return { id, title, author, date }
      }),
    bases: refs
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [id, name] = line.split(' ')
        return { id, name }
      })
      .filter((r) => r.name !== branch.trim()),
  }
}
async function review(root, source = 'all', file) {
  if (['all', 'working', 'staged'].includes(source))
    return file === undefined ? changes(root, source) : diff(root, file, source)
  if (
    file !== undefined &&
    (!file ||
      path.isAbsolute(file) ||
      file.split('/').some((p) => !p || p === '..' || p === '.' || hidden.test(p)))
  )
    throw Error('Unavailable path.')
  const match = /^(commit|base):([0-9a-f]{40}|[0-9a-f]{64})$/.exec(source)
  if (!match) throw Error('Choose a commit or base branch.')
  const flags = ['--no-color', '--no-textconv', '--no-ext-diff', '--no-renames']
  const args =
    match[1] === 'commit'
      ? ['show', '--format=', '--first-parent', ...flags, match[2]]
      : ['diff', ...flags, match[2] + '...HEAD']
  if (file !== undefined) return git(root, ['--literal-pathspecs', ...args, '--', file])
  const fields = (await git(root, [...args, '--name-status', '-z', '--'])).split('\0')
  const rows = []
  for (let i = 0; i + 1 < fields.length; i += 2)
    if (fields[i]) rows.push({ status: fields[i], path: fields[i + 1] })
  return rows
}
module.exports = { repositories, repoRoot, overview, review }

// Show captured edits, independent of the current contents of the checkout. Command
// snapshots hold whole files, so trim the unchanged lines before sending them to the UI.
function savedPatch(c) {
  const lines = (s) => (s === '' ? [] : s.split('\n'))
  const a = lines(c.removed),
    b = lines(c.inserted)
  let first = 0,
    end = 0
  while (first < a.length && first < b.length && a[first] === b[first]) first++
  while (
    end < a.length - first &&
    end < b.length - first &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++
  const removed = a.slice(first, a.length - end),
    added = b.slice(first, b.length - end)
  return ['--- ' + c.path, ...removed.map((s) => '-' + s), ...added.map((s) => '+' + s)].join('\n')
}
function savedReview(agent, project, id, turnId, file) {
  if (!id || agent.library.chat(id).project !== project) throw Error('Open a chat from this project.')
  const turns = agent.history(id)
  if (!turnId)
    return turns
      .flatMap((turn, i) => {
        if (
          turn.project !== project ||
          !turn.id ||
          !turn.items.some((item) => item.changes?.length || item.checkpoint || item.checkpoints?.length)
        )
          return []
        const question = turn.items.find((item) => item.type === 'userMessage')?.content?.[0]?.text || ''
        return [
          {
            id: turn.id,
            label: 'Turn ' + (i + 1) + ' · ' + question.trim().replace(/\s+/g, ' ').slice(0, 68),
          },
        ]
      })
      .reverse()
      .slice(0, 100)
  const turn = turns.find((t) => t.project === project && t.id === turnId)
  if (!turn) throw Error('This turn is unavailable. Refresh the panel.')
  const paths = new Map()
  function add(name, patch) {
    if (!name || name.split('/').some((p) => p === '..' || hidden.test(p))) return
    if (!paths.has(name)) paths.set(name, [])
    if (name === file) paths.get(name).push(patch())
  }
  for (const item of turn.items) {
    if (item.changes?.length) {
      for (const change of item.changes) add(change.path, () => change.diff)
    } else
      for (const c of item.checkpoints || (item.checkpoint ? [item.checkpoint] : []))
        add(c.path, () => savedPatch(c))
  }
  if (file === undefined) return [...paths.keys()].map((path) => ({ path, status: 'Δ' }))
  if (!paths.has(file)) throw Error('This turn did not record edits for this file.')
  const patch = paths.get(file).join('\n\n')
  return patch.length > 550000 ? patch.slice(0, 550000) + '\n… Partial patch' : patch
}
module.exports.savedReview = savedReview
