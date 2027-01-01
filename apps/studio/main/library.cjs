const fs = require('node:fs')
const fsp = fs.promises
const { isMainThread } = require('node:worker_threads')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const run = promisify(require('node:child_process').execFile)
const { env } = require('./environment.cjs')
const { checkTreeSize } = require('./tree-size.cjs')

const noGitRepository =
  "This folder isn't a Git repository. Use worktrees with action init to set one up."
class Library {
  constructor(dir) {
    this.file = path.join(dir, 'workspace.json')
    const saved = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}
    // Older workspaces can contain pointers to externally stored sessions.
    // Preserve their metadata separately without trying to load their transcripts.
    const { projects = [], chats = [], current = null, externalChats = [], servers = [] } = saved
    // Continue older Studio transcripts locally. Never load another runtime or its credentials.
    for (const c of chats) {
      if (!c.opencode || !c.id.startsWith('local-')) continue
      c.legacySession = c.opencode
      delete c.opencode
      delete c.model
      c.mode = 'read'
      if (c.title === 'New OpenCode chat') c.title = 'New chat'
    }
    // Rebind storage when a profile is restored or moved. Never interpret a saved
    // path from another machine as the workspace for a folderless chat.
    for (const project of projects) {
      if (project.noFolder) project.root = this.chatRoot()
    }
    this.data = {
      projects,
      current,
      servers,
      chats: chats.filter((c) => c.id.startsWith('local-')),
      externalChats: [...externalChats, ...chats.filter((c) => !c.id.startsWith('local-'))],
    }
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    return this.data
  }
  // A stable conversation group keeps drafts, tabs and history working without
  // choosing a checkout. Never fall back to process.cwd() or a user's home.
  chatRoot() {
    const base = fs.realpathSync(path.dirname(this.file))
    const root = path.join(base, 'ChatSpace')
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    if (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== root)
      throw Error('Chat storage cannot be a link.')
    return root
  }
  openChat() {
    const root = this.chatRoot()
    let group = this.data.projects.find((row) => row.noFolder)
    if (!group) {
      group = { id: randomUUID(), name: 'No folder', noFolder: true, root }
      this.data.projects.push(group)
    }
    group.root = root
    this.data.current = group.id
    this.save()
    return group
  }
  ensureSelection() {
    if (!this.data.projects.some((row) => row.id === this.data.current)) this.openChat()
    return this.data
  }
  open(folder, { select = true } = {}) {
    const root = fs.realpathSync(folder)
    if (!fs.statSync(root).isDirectory()) throw Error('Choose a project folder.')
    let project = this.data.projects.find((p) => p.root === root)
    if (!project) {
      project = { id: randomUUID(), root, name: path.basename(root) || root }
      this.data.projects.unshift(project)
    }
    if (select) this.data.current = project.id
    this.save()
    return project
  }
  openProjectForChat(chat, title, base = path.join(os.homedir(), 'Documents', 'OpenKey')) {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 })
    const slug =
      String(title || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 64) || 'chat'
    let root
    for (let suffix = 1; !root; suffix++) {
      const name = suffix === 1 ? slug : slug + '-' + suffix
      const candidate = path.join(base, name)
      try {
        fs.mkdirSync(candidate, { mode: 0o700 })
        root = candidate
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    }
    const project = this.open(root, { select: false })
    if (chat) chat.project = project.id
    this.save()
    return project
  }
  project(id) {
    const project = this.data.projects.find((p) => p.id === id)
    if (!project) throw Error('Open a project first.')
    return project
  }
  chat(id) {
    const chat = this.data.chats.find((c) => c.id === id)
    if (!chat) throw Error('Chat unavailable.')
    return chat
  }
}
const hidden =
  /^(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|credentials|secrets|.*\.(?:pem|key|p12|pfx)|id_(?:rsa|ed25519)|node_modules|\.DS_Store)$/i
async function localPath(root, relative = '') {
  if (
    typeof relative !== 'string' ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((s) => s === '..' || hidden.test(s))
  )
    throw Error('Unavailable path.')
  // File scans have a dedicated worker. Avoid the trip through the libuv
  // thread pool per entry while preserving the same canonical-path check.
  const file = path.join(root, relative)
  const full = isMainThread ? await fsp.realpath(file) : fs.realpathSync.native(file)
  const resolved = path.relative(root, full)
  if (
    resolved.startsWith('..' + path.sep) ||
    resolved === '..' ||
    path.isAbsolute(resolved) ||
    resolved.split(path.sep).some((s) => hidden.test(s))
  )
    throw Error('Unavailable path.')
  return full
}
async function files(root, relative, exact = false) {
  const folder = await localPath(root, relative)
  if (exact && folder !== path.join(root, relative)) throw Error('Unavailable path.')
  const list = isMainThread
    ? await fsp.readdir(folder, { withFileTypes: true })
    : fs.readdirSync(folder, { withFileTypes: true })
  return list
    .filter((f) => !hidden.test(f.name) && (f.isDirectory() || f.isFile()))
    .map((f) => ({ name: f.name, dir: f.isDirectory(), path: path.join(relative || '', f.name) }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
}
async function preview(root, relative) {
  const file = await localPath(root, relative)
  const stat = await fsp.stat(file)
  if (!stat.isFile() || stat.size > 512 * 1024)
    throw Error('Preview only supports text files under 512 KB.')
  const text = await fsp.readFile(file, 'utf8')
  if (text.includes('\0')) throw Error('This appears to be a binary file.')
  return text
}
async function git(root, args, timeout = 7000, signal) {
  const { stdout } = await run(
    'git',
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: root, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout, signal, maxBuffer: 3 * 1024 * 1024 }
  )
  return stdout
}
async function isGitRepository(root, run = git, signal) {
  try {
    await run(root, ['rev-parse', '--show-toplevel'], 7000, signal)
    return true
  } catch (error) {
    if (/not a git repository/i.test(String(error.stderr || error.message))) return false
    throw error
  }
}
async function ensureGitRepository(root, { approve, fullAccess = false, signal, run = git } = {}) {
  if (await isGitRepository(root, run, signal)) return false
  if (!fullAccess) {
    if (typeof approve !== 'function') return false
    if ((await approve('Initialize Git and create an initial commit?\n' + root)) === false)
      throw Error('Action declined.')
  }
  signal?.throwIfAborted()
  if (await isGitRepository(root, run, signal)) return false
  let initialized = false
  let stage = 'init'
  try {
    await run(root, ['init', '-b', 'main'], 15000, signal)
    initialized = true
    stage = 'size'
    const files = await run(root, ['ls-files', '--others', '--exclude-standard', '-z'], 15000, signal)
    checkTreeSize(root, files)
    stage = 'add'
    await run(root, ['add', '-A'], 30000, signal)
    stage = 'commit'
    await run(root, ['commit', '-m', 'Initial commit'], 60000, signal)
  } catch (error) {
    const gitPath = path.join(root, '.git')
    if (initialized && fs.existsSync(gitPath)) {
      const stat = fs.lstatSync(gitPath)
      if (stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(gitPath) === gitPath)
        fs.rmSync(gitPath, { recursive: true, force: true })
    }
    if (stage === 'commit') throw Error('Set your Git name and email, then try again.')
    throw error
  }
  return true
}
async function branch(root) {
  try {
    return (await git(root, ['symbolic-ref', '--short', 'HEAD'])).trim()
  } catch {
    return git(root, ['rev-parse', '--short', 'HEAD']).then(
      (s) => s.trim(),
      () => null
    )
  }
}
async function branches(root) {
  return (
    await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/'])
  )
    .trim()
    .split('\n')
    .filter(Boolean)
}
async function switchBranch(root, name, create, ask, idle) {
  if (!idle()) throw Error('Finish running chats and close project terminals before switching branches.')
  if (
    typeof name !== 'string' ||
    !name ||
    name.startsWith('-') ||
    name.length > 240 ||
    /[\s\\]/.test(name) ||
    name.includes('@{')
  )
    throw Error('Choose a valid branch name.')
  await git(root, ['check-ref-format', 'refs/heads/' + name]).catch(() => {
    throw Error('Invalid branch name.')
  })
  const existing = (await branches(root)).includes(name)
  if (create === existing) throw Error(create ? 'This branch already exists.' : 'Branch unavailable.')
  if ((await changes(root)).length)
    throw Error('Commit or stash changes first, or create a worktree instead.')
  if (
    !(await ask(
      (create ? 'Create and switch to ' : 'Switch to ') + name + '?',
      root + '\nGit will update this working tree. Use a worktree for an isolated copy.',
      create ? 'Create branch' : 'Switch'
    ))
  )
    return
  if (!idle() || (await changes(root)).length) throw Error('The project changed. Try again.')
  await git(root, ['switch', '--no-guess', ...(create ? ['-c'] : []), name])
  return branch(root)
}
async function changes(root, source = 'all') {
  const status = await git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
  ]).catch((e) => {
    throw Error(
      e.killed
        ? 'Git timed out. Check that the repository is available locally.'
        : 'Git status unavailable. Open a local Git repository.'
    )
  })
  return status
    .split('\0')
    .filter(Boolean)
    .filter((row) =>
      source === 'staged' ? ![' ', '?'].includes(row[0]) : source === 'working' ? row[1] !== ' ' : true
    )
    .map((row) => ({
      status: (source === 'staged' ? row[0] : source === 'working' ? row[1] : row.slice(0, 2)).trim(),
      path: row.slice(3),
    }))
}
async function diff(root, relative, source = 'all', untracked = preview) {
  if (
    !relative ||
    relative.split('/').some((s) => hidden.test(s) || s === '..') ||
    path.isAbsolute(relative)
  )
    throw Error('Unavailable path.')
  const output = await git(root, [
    '--literal-pathspecs',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    ...(source === 'staged' ? ['--cached'] : source === 'working' ? [] : ['HEAD']),
    '--',
    relative,
  ]).catch(async (e) => {
    if (/bad revision|ambiguous argument 'HEAD'/.test(e.stderr)) return ''
    throw e
  })
  if (output) return output
  if (source === 'staged') return 'No staged changes.'
  if (
    !(await git(root, ['--literal-pathspecs', 'ls-files', '--', relative])).trim() ||
    (source === 'all' && !(await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')))
  )
    return untracked(root, relative)
  return 'No changes for this source.'
}
function repoName(value) {
  const name = value
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/.test(name) ||
    ['.', '..', '.git'].includes(name.split('/')[1])
  )
    throw Error('Enter a GitHub owner/repository or HTTPS URL.')
  return name
}
async function gh(args, timeout = 20000) {
  try {
    return (
      await run('gh', args, {
        cwd: require('node:os').homedir(),
        timeout,
        env: { ...env, GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com' },
        maxBuffer: 4 * 1024 * 1024,
      })
    ).stdout
  } catch (e) {
    if (e.code === 'ENOENT') throw Error('Install GitHub CLI, then run gh auth login in Terminal.')
    throw Error(e.stderr?.trim().slice(-450) || 'GitHub unavailable. Check gh auth status in Terminal.')
  }
}
async function repos() {
  const rows = JSON.parse(
    await gh([
      'api',
      'user/repos?sort=pushed&per_page=100',
      '--jq',
      'map({name:.full_name,private,language,description})',
    ])
  )
  return rows
}
async function clone(input, parent) {
  const name = repoName(input)
  const target = path.join(parent, name.split('/')[1])
  if (fs.existsSync(target))
    throw Error('That folder already exists. Open it or choose a different parent folder.')
  await gh(['repo', 'clone', name, target], 300000)
  return target
}
module.exports = {
  hidden,
  git,
  ensureGitRepository,
  noGitRepository,
  isGitRepository,
  branches,
  switchBranch,
  Library,
  localPath,
  files,
  preview,
  branch,
  changes,
  diff,
  repoName,
  gh,
  repos,
  clone,
}
