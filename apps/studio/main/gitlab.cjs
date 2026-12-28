// Keep host selection independent of gitlab configuration in an untrusted working tree.
const { execFile } = require('node:child_process')
const { homedir } = require('node:os')
const { env } = require('./environment.cjs')
const { redact } = require('./stream.cjs')
function parse(remote) {
  const m = /^(?:https:\/\/gitlab\.com\/|git@gitlab\.com:|ssh:\/\/git@gitlab\.com\/)([\w./-]+)\/?$/i.exec(
    remote
  )
  if (!m) return ''
  const name = m[1].replace(/\/$/, '').replace(/\.git$/i, '')
  const parts = name.split('/')
  return name.length <= 500 && parts.length >= 2 && parts.every((p) => /^[a-z0-9_][a-z0-9_.-]*$/i.test(p))
    ? name
    : ''
}
function api(path, method = 'GET', body) {
  const args = ['api', '--hostname', 'gitlab.com', '--method', method, path]
  if (body) args.push('--input', '-', '--header', 'Content-Type: application/json')
  const config = Object.fromEntries(
    ['HOME', 'PATH', 'USER', 'XDG_CONFIG_HOME', 'LANG', 'TMPDIR']
      .filter((k) => env[k])
      .map((k) => [k, env[k]])
  )
  return new Promise((resolve, reject) => {
    const child = execFile(
      'glab',
      args,
      {
        cwd: homedir(),
        timeout: 35000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...config, GITLAB_HOST: 'gitlab.com', NO_COLOR: '1' },
      },
      (err, out) => {
        if (err)
          return reject(Error('GitLab request failed. Check the GitLab CLI, sign-in and project access.'))
        try {
          resolve(JSON.parse(out))
        } catch {
          reject(Error('Unexpected response from GitLab.'))
        }
      }
    )
    child.stdin.on('error', () => {})
    child.stdin.end(body ? JSON.stringify(body) : '')
  })
}
function client(repo, request = api) {
  const prefix = 'projects/' + encodeURIComponent(repo) + '/'
  const get = (path, method, body) => request(prefix + path, method, body)
  const url = (kind, id) => {
    if (!Number.isSafeInteger(id) || id < 1) throw Error('Choose a GitLab item.')
    return 'https://gitlab.com/' + repo + '/-/' + kind + '/' + id
  }
  const text = (s) => redact(String(s || '')).slice(0, 30000)
  return {
    async read(action, { number }) {
      const prs = action === 'pulls' || action === 'checks'
      const kind = prs ? 'merge_requests' : 'issues'
      if (['pulls', 'issues'].includes(action)) {
        const list = await get(kind + '?state=opened&per_page=60&order_by=updated_at')
        return list.map((r) => ({
          number: r.iid,
          title: text(r.title),
          author: text(r.author?.username),
          url: url(kind, r.iid),
          headRefName: r.source_branch,
          baseRefName: r.target_branch,
          isDraft: r.draft,
          isCrossRepository: r.source_project_id !== r.target_project_id,
        }))
      }
      const link = url(kind, number)
      const path = kind + '/' + number
      const [row, notes] = await Promise.all([get(path), get(path + '/notes?per_page=40&sort=desc')])
      return {
        title: text(row.title),
        body: text(row.description),
        url: link,
        comments: notes
          .filter((n) => !n.system)
          .reverse()
          .map((n) => ({ author: { login: text(n.author?.username) }, body: text(n.body) })),
        mergeable: row.has_conflicts
          ? 'CONFLICTING'
          : String(row.detailed_merge_status || 'unknown').replaceAll('_', ' '),
        changedFiles: row.changes_count ?? 'Unknown',
        headRefOid: row.sha,
        baseRefName: row.target_branch,
        isDraft: !!row.draft,
        state: row.state === 'opened' ? 'OPEN' : 'CLOSED',
        statusCheckRollup: row.head_pipeline
          ? [{ name: 'GitLab Pipeline', status: row.head_pipeline.status }]
          : [],
      }
    },
    async create(title, description, source, target, draft) {
      const kind = source ? 'merge_requests' : 'issues'
      const row = await get(kind, 'POST', {
        title: (draft ? 'Draft: ' : '') + title,
        description,
        ...(source ? { source_branch: source, target_branch: target } : {}),
      })
      return { url: url(kind, row.iid) }
    },
    async comment(issue, number, body, guard) {
      const kind = issue ? 'issues' : 'merge_requests'
      const link = url(kind, number)
      if (!(await guard('Post comment to GitLab?', link + '\n\n' + body, 'Post Comment'))) return
      await get(kind + '/' + number + '/notes', 'POST', { body })
      return { url: link }
    },
    async merge({ number, sha, base }, guard) {
      const link = url('merge_requests', number)
      const key = 'merge_requests/' + number
      const check = async () => {
        const row = await get(key)
        if (
          !/^[a-f0-9]{40}$/.test(sha) ||
          row.sha !== sha ||
          row.target_branch !== base ||
          row.draft ||
          row.state !== 'opened' ||
          row.has_conflicts
        )
          throw Error('Merge request changed or unavailable. Review it again.')
        return row
      }
      const mr = await check()
      if (
        !(await guard(
          'Squash and merge on GitLab?',
          link +
            ' → ' +
            base +
            '\n' +
            text(mr.title) +
            '\n' +
            sha +
            '\nThis publishes the combined changes to the base branch.',
          'Merge'
        ))
      )
        return
      await check()
      const result = await get(key + '/merge', 'PUT', {
        sha,
        squash: true,
        should_remove_source_branch: false,
      })
      if (result.state !== 'merged') throw Error('Check the merge status in GitLab.')
      return { url: link }
    },
  }
}
module.exports = { parse, client }
