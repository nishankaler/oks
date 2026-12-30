const { gh } = require('./library.cjs')
const { origin } = require('./source-control.cjs')

// Watch only a reviewed GitHub origin and PR number. Keep summaries in memory for this app session.
function snapshot(pr) {
  const checks = (pr.statusCheckRollup || [])
    .map((c) => [c.name || c.context, c.conclusion || c.state || c.status])
    .sort()
  const failed = checks.filter(([, s]) =>
    ['FAILURE', 'ERROR', 'ACTION_REQUIRED', 'CANCELLED', 'TIMED_OUT', 'STALE', 'STARTUP_FAILURE'].includes(
      s
    )
  ).length
  const running = checks.filter(([, s]) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(s)).length - failed
  const summary = failed
    ? failed + (failed === 1 ? ' check needs attention' : ' checks need attention')
    : running
      ? running + (running === 1 ? ' check pending' : ' checks pending')
      : checks.length
        ? 'Checks passed'
        : 'No checks'
  return {
    state: pr.state,
    head: pr.headRefOid,
    conflict: pr.mergeable === 'CONFLICTING',
    checks: JSON.stringify(checks),
    comments: (pr.comments || []).map((c) => c.id).join(','),
    reviews: JSON.stringify([pr.reviewDecision, (pr.reviews || []).map((r) => [r.id, r.state])]),
    summary: pr.mergeable === 'CONFLICTING' ? 'Merge conflict' : summary,
  }
}
function difference(old, now) {
  if (now.state !== 'OPEN') return now.state === 'MERGED' ? 'Merged' : 'Closed'
  if (!old) return ''
  const changes = []
  if (old.head !== now.head) changes.push('New commit')
  if (old.conflict !== now.conflict) changes.push(now.conflict ? 'Merge conflict' : 'Conflict cleared')
  if (old.checks !== now.checks) changes.push(now.summary)
  if (old.reviews !== now.reviews) changes.push('Review updated')
  if (old.comments !== now.comments) changes.push('Comments updated')
  return changes.join(' · ')
}
class Watches {
  rows = new Map()
  constructor(root, notify, remote = gh) {
    this.root = root
    this.notify = notify
    this.remote = remote
  }
  list(project) {
    return [...this.rows.values()]
      .filter((r) => r.project === project)
      .map(({ repo, number, last, errors, time }) => ({
        repo,
        number,
        time,
        summary: errors ? 'Retrying…' : last?.summary || 'Checking…',
        fix: this.fixes?.view(project, number),
      }))
  }
  remove(row, message = '') {
    if (this.rows.get(row.key) !== row) return
    this.rows.delete(row.key)
    clearTimeout(row.timer)
    this.fixes?.stop(row.project, row.number)
    this.notify(row.project, row.number, message)
  }
  close() {
    for (const row of this.rows.values()) clearTimeout(row.timer)
    this.rows.clear()
  }
  async change(project, action, { repo, number } = {}) {
    if (action === 'list') return this.list(project)
    if (!Number.isSafeInteger(number) || number < 1) throw Error('Choose a pull request.')
    const key = JSON.stringify([project, number])
    if (action === 'stop') {
      const row = this.rows.get(key)
      if (row) this.remove(row)
      return this.list(project)
    }
    if (action !== 'start' || !repo || (await origin(this.root(project))) !== repo)
      throw Error('Refresh the repository first.')
    if (!this.rows.has(key)) {
      if (this.rows.size >= 16) throw Error('Stop a watch before adding more.')
      const row = { project, key, repo, number, errors: 0 }
      this.rows.set(key, row)
      await this.poll(row)
    }
    return this.list(project)
  }
  async fix(project, action, { number, model } = {}) {
    const row = this.rows.get(JSON.stringify([project, number]))
    if (!row) throw Error('Watch this pull request first.')
    if (action === 'stop') this.fixes.stop(project, number)
    else if (await this.fixes.start(project, row.repo, number, model)) this.fixes.check(project, number)
    return this.list(project)
  }
  async poll(row) {
    if (this.rows.get(row.key) !== row || row.busy) return
    clearTimeout(row.timer)
    row.busy = true
    const { project, repo, number } = row
    try {
      const root = this.root(project)
      if ((await origin(root)) !== repo) return this.remove(row, 'Watch stopped after a repository change')
      if (this.rows.get(row.key) !== row) return
      const raw = await this.remote([
        'pr',
        'view',
        String(number),
        '--repo',
        repo,
        '--json',
        'state,headRefOid,mergeable,statusCheckRollup,reviewDecision,reviews,comments',
      ])
      if (this.rows.get(row.key) !== row) return
      const now = snapshot(JSON.parse(raw))
      if (!['OPEN', 'MERGED', 'CLOSED'].includes(now.state)) throw Error('Unavailable pull request.')
      const message = difference(row.last, now)
      if (now.state !== 'OPEN') return this.remove(row, message)
      row.last = now
      row.time = Date.now()
      row.errors = 0
      this.notify(project, number, message)
      this.fixes?.check(project, number)
    } catch {
      if (this.rows.get(row.key) !== row) return
      if (++row.errors >= 8) return this.remove(row, 'Watch stopped after repeated GitHub errors')
      this.notify(project, number, row.errors === 1 ? 'GitHub unavailable, retrying' : '')
    } finally {
      row.busy = false
      if (this.rows.get(row.key) === row) row.timer = setTimeout(() => this.poll(row), 120000).unref()
    }
  }
}
module.exports = { Watches }
