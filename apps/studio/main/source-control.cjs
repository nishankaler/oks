const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const gitlab = require('./gitlab.cjs')
const { env } = require('./environment.cjs')
const { git, gh, localPath, repoName, hidden } = require('./library.cjs')
const { redact } = require('./stream.cjs')

function githubOrigin(value) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s/]+\/[^\s/]+)\/?$/i.exec(
      value
    )
  if (!match) return ''
  try {
    return repoName(match[1])
  } catch {
    return ''
  }
}
async function origin(root) {
  const remote = await git(root, ['remote', 'get-url', '--push', '--all', 'origin']).catch(() => '')
  return githubOrigin(remote.trim())
}

async function status(root) {
  const prefix = await git(root, ['rev-parse', '--show-prefix']).catch(() => null)
  if (prefix === null) return { missing: true }
  if (prefix.trim()) throw Error('Open the repository root in Studio to manage the Git index.')
  const [raw, head, branch, remote, counts, log] = await Promise.all([
    git(root, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z']),
    git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => ''),
    git(root, ['symbolic-ref', '--short', 'HEAD']).catch(() => ''),
    git(root, ['remote', 'get-url', '--push', '--all', 'origin']).catch(() => ''),
    git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']).catch(() => ''),
    git(root, ['log', '-100', '--format=%H%x00%s']).catch(() => ''),
  ])
  const files = raw
    .split('\0')
    .filter(Boolean)
    .map((line) => ({
      path: line.slice(3),
      staged: !['?', ' '].includes(line[0]),
      working: line[1] !== ' ',
      code: line.slice(0, 2).trim(),
      conflict: /^(DD|AU|UD|UA|DU|AA|UU)$/.test(line.slice(0, 2)),
    }))
  const [ahead, behind] = counts.trim().split(/\s+/).map(Number)
  return {
    files,
    head: head.trim(),
    branch: branch.trim(),
    repo: githubOrigin(remote.trim()),
    lab: gitlab.parse(remote.trim()),
    ahead,
    behind: behind || 0,
    tracking: !!counts,
    log: log
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\0')),
  }
}

// Normal user-invoked Git operations honor signing and repository hooks. Never run through a shell.
async function writeGit(root, args) {
  try {
    await exec('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd: root,
      timeout: 90000,
      maxBuffer: 1024 * 1024,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false' },
    })
  } catch (e) {
    throw Error(redact((e.stderr || e.message).trim()).slice(-850))
  }
}
function text(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0'))
    throw Error('Check the text and try again.')
  return value.trim()
}
async function indexTree(root) {
  return (await git(root, ['write-tree'])).trim()
}
async function checkPath(root, file) {
  // Deleted files can only be reached through the status list. Validate the nearest surviving parent.
  if (
    path.isAbsolute(file) ||
    file.split('/').some((part) => !part || part === '..' || part === '.' || hidden.test(part))
  )
    throw Error('Unavailable path.')
  let candidate = file
  while (candidate !== '.' && !fs.existsSync(path.join(root, candidate)))
    candidate = path.dirname(candidate)
  const target = await localPath(root, candidate)
  if (candidate === file && fs.statSync(target).isDirectory())
    throw Error('Open the nested repository separately.')
}

const writing = new Set()
async function sourceControl(root, action, data = {}, ask, idle, remote = gh, labAPI) {
  if (action === 'status') return status(root)
  const state = await status(root)
  const { head, branch, repo, files, lab } = state
  const labClient = lab && gitlab.client(lab, labAPI)
  if (data.lab && data.lab !== lab) throw Error('GitLab origin changed. Refresh and try again.')
  if (action === 'init') {
    if (!state.missing) throw Error('A repository already exists.')
    if (
      await ask(
        'Initialize Git?',
        root + '\nCreate a local repository. No files will be staged.',
        'Initialize'
      )
    ) {
      if (!(await status(root)).missing || !idle()) throw Error('Project changed or busy.')
      await writeGit(root, ['init', '-b', 'main'])
    }
    return (await status(root)).missing ? undefined : { ok: true }
  }
  if (state.missing) throw Error('Open a Git repository first.')
  if (labClient && ['pulls', 'issues', 'issueView', 'checks'].includes(action))
    return labClient.read(action, data)
  if (action === 'pulls' || action === 'issues') {
    if (!repo) throw Error('Connect a GitHub origin first.')
    const pulls = action === 'pulls'
    const fields =
      'number,title,url,author,updatedAt' +
      (pulls ? ',headRefName,baseRefName,isDraft,reviewDecision,isCrossRepository' : '')
    const list = JSON.parse(
      await remote([pulls ? 'pr' : 'issue', 'list', '--repo', repo, '--limit', '60', '--json', fields])
    )
    return list.map(
      ({
        number,
        title,
        url,
        author,
        headRefName,
        baseRefName,
        isDraft,
        reviewDecision,
        isCrossRepository,
      }) => ({
        number,
        title,
        url,
        author: author?.login,
        headRefName,
        baseRefName,
        isDraft,
        reviewDecision,
        isCrossRepository,
      })
    )
  }
  if (action === 'issueView') {
    if (!repo || !Number.isSafeInteger(data.number) || data.number < 1)
      throw Error('Choose a GitHub issue.')
    return JSON.parse(
      await remote([
        'issue',
        'view',
        String(data.number),
        '--repo',
        repo,
        '--json',
        'body,comments,title,url',
      ])
    )
  }
  if (action === 'checks') {
    if (!repo || !Number.isSafeInteger(data.number) || data.number < 1)
      throw Error('Choose an open pull request.')
    const pr = JSON.parse(
      await remote([
        'pr',
        'view',
        String(data.number),
        '--repo',
        repo,
        '--json',
        'statusCheckRollup,mergeable,additions,deletions,changedFiles,files,title,body,comments,url,baseRefName,headRefOid,isDraft,state',
      ])
    )
    return {
      ...pr,
      statusCheckRollup: (pr.statusCheckRollup || []).map((s) => ({
        name: s.name || s.context,
        status: s.conclusion || s.state || s.status,
      })),
    }
  }
  if (writing.has(root) || !idle()) throw Error('Finish running project tasks before changing Git state.')
  writing.add(root)
  try {
    const guard = async (title, info, button) => {
      if (!(await ask(title, root + '\n' + info, button))) return false
      const next = await status(root)
      if (!idle() || next.head !== head || next.branch !== branch || next.repo !== repo || next.lab !== lab)
        throw Error('The checkout changed. Refresh and try again.')
      return true
    }
    if (action === 'comment') {
      const body = text(data.body, 20000),
        n = data.number
      if (!Number.isSafeInteger(n) || n < 1 || redact(body) !== body)
        throw Error('Check the comment and issue number.')
      if (labClient && data.lab === lab) return labClient.comment(data.issue, n, body, guard)
      if (!repo || data.repo !== repo) throw Error('Refresh the repository.')
      const url = 'https://github.com/' + repo + (data.issue ? '/issues/' : '/pull/') + n
      if (!(await guard('Post comment to GitHub?', url + '\n\n' + body, 'Post Comment'))) return
      await remote([
        'api',
        '--method',
        'POST',
        'repos/' + repo + '/issues/' + n + '/comments',
        '-f',
        'body=' + body,
      ])
      return { url }
    }
    if (action === 'issue') {
      const title = text(data.title, 240),
        body = text(data.body, 20000)
      if (labClient && data.lab === lab) {
        if (
          !(await guard('Create issue in gitlab.com/' + lab + '?', title + '\n\n' + body, 'Create issue'))
        )
          return
        return labClient.create(title, body)
      }
      if (!repo) throw Error('Choose a GitHub repository.')
      if (!(await guard('Create issue in ' + repo + '?', title + '\n\n' + body, 'Create issue'))) return
      const issue = JSON.parse(
        await remote([
          'api',
          '--method',
          'POST',
          'repos/' + repo + '/issues',
          '-f',
          'title=' + title,
          '-f',
          'body=' + body,
        ])
      )
      return { url: issue.html_url }
    }
    if (action === 'merge') {
      if (labClient && data.lab === lab) return labClient.merge(data, guard)
      if (
        !repo ||
        data.repo !== repo ||
        !Number.isSafeInteger(data.number) ||
        data.number < 1 ||
        !/^[0-9a-f]{40}$/.test(data.sha)
      )
        throw Error('Refresh the pull request.')
      const url = 'repos/' + repo + '/pulls/' + data.number
      const verify = async () => {
        const pr = JSON.parse(await remote(['api', url]))
        if (pr.state !== 'open' || pr.draft || pr.head?.sha !== data.sha || pr.base?.ref !== data.base)
          throw Error('Pull request changed. Review it again.')
        return pr
      }
      const pr = await verify()
      if (
        !(await guard(
          'Squash and merge #' + data.number + '?',
          repo +
            ' → ' +
            data.base +
            '\n' +
            pr.title +
            '\n' +
            data.sha +
            '\nThis publishes the combined changes to the base branch.',
          'Merge'
        ))
      )
        return
      await verify()
      const response = JSON.parse(
        await remote([
          'api',
          '--method',
          'PUT',
          url + '/merge',
          '-f',
          'merge_method=squash',
          '-f',
          'sha=' + data.sha,
        ])
      )
      if (!response.merged) throw Error('GitHub did not merge this pull request.')
      return { ok: true }
    }
    if (action === 'stage' || action === 'unstage') {
      const stage = action === 'stage'
      if (!Array.isArray(data.paths) || !data.paths.length || data.paths.length > 500)
        throw Error('Select 1–500 files.')
      const paths = [...new Set(data.paths)]
      for (const file of paths) {
        const row = files.find((f) => f.path === file)
        if (!row || row.conflict || !(stage ? row.working : row.staged))
          throw Error('Refresh the file list or resolve conflicts in Terminal.')
        await checkPath(root, file)
      }
      const verb = stage ? 'Stage' : 'Unstage'
      if (
        !(await guard(
          verb + ' ' + paths.length + ' file(s)?',
          paths.join('\n') + (stage ? '\nGit may run repository filters.' : ''),
          verb
        ))
      )
        return
      for (const file of paths) await checkPath(root, file)
      await writeGit(root, [
        ...(stage ? ['add'] : head ? ['restore', '--staged'] : ['rm', '--cached', '--quiet']),
        '--',
        ...paths,
      ])
    } else if (action === 'commit') {
      const message = text(data.message, 4000)
      const staged = files.filter((f) => f.staged).map((f) => f.path)
      if (!staged.length || files.some((f) => f.conflict))
        throw Error('Stage changes and resolve conflicts first.')
      for (const file of staged) await checkPath(root, file)
      const tree = await indexTree(root)
      if (
        !(await guard(
          'Commit staged changes?',
          (branch || 'Detached HEAD') +
            '\n' +
            message +
            '\n\n' +
            staged.join('\n') +
            '\nGit may run repository hooks.',
          'Commit'
        ))
      )
        return
      if ((await indexTree(root)) !== tree) throw Error('The staged content changed. Review it again.')
      await writeGit(root, ['commit', '-m', message])
    } else if (action === 'push' || action === 'pr') {
      if ((!repo && (!lab || data.lab !== lab)) || !branch || !head)
        throw Error('Choose a local branch with a single GitHub or GitLab origin.')
      const destination = repo || 'gitlab.com/' + lab
      if (action === 'push') {
        if (
          !(await guard(
            'Push to ' + destination + '?',
            branch +
              ' · ' +
              head.slice(0, 10) +
              '\nPublish committed changes to the same branch on the remote. Git may run repository hooks.',
            'Push'
          ))
        )
          return
        await writeGit(root, [
          '-c',
          'remote.origin.mirror=false',
          'push',
          '--no-follow-tags',
          '--recurse-submodules=no',
          '-u',
          'origin',
          'refs/heads/' + branch + ':refs/heads/' + branch,
        ])
      } else {
        const title = text(data.title, 240),
          base = text(data.base, 240),
          body = text(data.body || ' ', 20000)
        if (base.startsWith('-') || base === branch) throw Error('Choose a different base branch.')
        await git(root, ['check-ref-format', 'refs/heads/' + base])
        if (
          !(await guard(
            'Open a ' + (data.draft ? 'draft ' : '') + (lab ? 'merge request?' : 'pull request?'),
            destination + ' · ' + branch + ' → ' + base + '\n' + title + '\n\n' + body,
            'Create'
          ))
        )
          return
        if (labClient) return labClient.create(title, body, branch, base, !!data.draft)
        const result = JSON.parse(
          await remote([
            'api',
            '--method',
            'POST',
            'repos/' + repo + '/pulls',
            '-f',
            'head=' + branch,
            '-f',
            'base=' + base,
            '-f',
            'title=' + title,
            '-f',
            'body=' + body,
            '-F',
            'draft=' + !!data.draft,
          ])
        )
        return { url: result.html_url }
      }
    } else throw Error('Unknown source control action.')
    return { ok: true }
  } finally {
    writing.delete(root)
  }
}
module.exports = { sourceControl, githubOrigin, origin, writeGit }
