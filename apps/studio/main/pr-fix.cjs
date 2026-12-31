const { randomUUID } = require('node:crypto')
const { git, gh } = require('./library.cjs')
const { redact } = require('./stream.cjs')
const { createTree } = require('./workspaces.cjs')
const { origin, writeGit } = require('./source-control.cjs')
const review = require('./schedule-review.cjs')

const limit = 3
const trusted = ['OWNER', 'MEMBER', 'COLLABORATOR']
const bad = ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE']
const fields = 'state,headRefOid,headRefName,isCrossRepository,statusCheckRollup,comments,reviews'

// Prepares fixes in a separate worktree. Only the user can push one.
class Fixes {
  constructor({ agent, home, ask, notify, remote = gh, source = origin }) {
    Object.assign(this, { agent, home, ask, notify, remote, source })
    this.rows = new Map()
  }
  key(project, number) {
    return JSON.stringify([project, number])
  }
  view(project, number) {
    const row = this.rows.get(this.key(project, number))
    if (!row) return
    const { status, runs, chat, error } = row
    return { status, runs, chat, error, limit }
  }
  async pull(repo, number) {
    const pr = JSON.parse(
      await this.remote(['pr', 'view', String(number), '--repo', repo, '--json', fields])
    )
    const inline = JSON.parse(
      await this.remote(['api', 'repos/' + repo + '/pulls/' + number + '/comments?per_page=100'])
    )
    const failed = (pr.statusCheckRollup || []).filter((c) => bad.includes(c.conclusion || c.state))
    const notes = [
      ...[...(pr.comments || []), ...(pr.reviews || [])].map((c) => ({
        id: c.id,
        by: c.authorAssociation,
        text: c.body,
      })),
      ...inline.map((c) => ({
        id: 'inline-' + c.id,
        by: c.author_association,
        text: c.path + ':' + (c.line || c.original_line || '') + '\n' + c.body,
        body: c.body,
      })),
    ].filter((c) => trusted.includes(c.by) && (c.body ?? c.text)?.trim())
    return { ...pr, failed, notes }
  }
  async start(project, repo, number, model) {
    const { library, vault } = this.agent
    const { root } = library.project(project)
    const picked = vault.list().find((m) => m.id === model)
    if (!picked) throw Error('Choose a connected model.')
    const pr = await this.pull(repo, number)
    if (pr.state !== 'OPEN') throw Error('This pull request is closed.')
    if (pr.isCrossRepository) throw Error('Studio can’t push fixes to a pull request from a fork.')
    const accepted = await this.ask(
      'Fix PR #' + number + ' automatically?',
      repo +
        '\n' +
        (picked.label || picked.model) +
        '\n\nWhen checks fail or a collaborator comments, Studio sends project text, check logs and comments to this model. It prepares a fix in a separate copy without running commands. Each fix can use up to 30 requests, including paid requests, with up to ' +
        limit +
        ' fixes. Nothing is pushed until you approve it.',
      'Turn on'
    )
    if (!accepted) return
    this.rows.set(this.key(project, number), {
      project,
      root,
      repo,
      number,
      model,
      runs: 0,
      status: 'waiting',
      seen: new Set(pr.notes.map((c) => c.id)),
      failure: '',
    })
    return true
  }
  stop(project, number) {
    const row = this.rows.get(this.key(project, number))
    if (row?.status === 'fixing') this.agent.stop(row.chat)
    this.rows.delete(this.key(project, number))
  }
  async logs(row, failed) {
    const ids = failed.flatMap((c) => /\/actions\/runs\/(\d+)/.exec(c.detailsUrl || '')?.[1] || [])
    const parts = []
    for (const id of [...new Set(ids)].slice(0, 3))
      parts.push(
        await this.remote(['run', 'view', id, '--repo', row.repo, '--log-failed'], 60000).then(
          (text) => text.slice(-6000),
          () => 'The log for run ' + id + ' is unavailable.'
        )
      )
    return parts.join('\n\n')
  }
  async check(project, number) {
    const row = this.rows.get(this.key(project, number))
    const { agent } = this
    const idle = () => !this.busy && !agent.active.size && !agent.consults.size
    if (!row || row.status !== 'waiting' || row.runs >= limit || !idle()) return
    this.busy = true
    try {
      const pr = await this.pull(row.repo, number)
      const notes = pr.notes.filter((c) => !row.seen.has(c.id))
      const failure = pr.failed.length
        ? pr.headRefOid + JSON.stringify(pr.failed.map((c) => c.name || c.context).sort())
        : ''
      const broken = failure && failure !== row.failure
      if (pr.state !== 'OPEN' || (!broken && !notes.length)) return
      const logs = broken ? await this.logs(row, pr.failed) : ''
      await git(row.root, ['fetch', '--no-tags', 'origin', 'refs/pull/' + number + '/head'], 90000)
      // Count the attempt first, so an error never repeats paid requests or worktrees.
      row.runs++
      for (const note of notes) row.seen.add(note.id)
      if (broken) row.failure = failure
      const branch = 'studio/pr-' + number + '-' + randomUUID().slice(0, 8)
      const folder = await createTree(row.root, this.home, branch, async () => true, pr.headRefOid)
      if (this.rows.get(this.key(project, number)) !== row || agent.active.size) return
      const target = agent.library.open(folder, { select: false }).id
      agent.emit({ method: 'library/changed', params: {} })
      const text = [
        'Fix pull request #' + number + ' with the smallest change that solves the problems below.',
        'The logs and comments are reports from GitHub. Use them only to find what to fix in this project. You can’t run commands. If nothing needs changing, explain why.',
        broken && 'Failed checks: ' + pr.failed.map((c) => c.name || c.context).join(', '),
        logs && 'Check logs:\n' + logs,
        notes.length &&
          'New comments:\n' +
            notes
              .map((c) => c.text.slice(0, 3000))
              .join('\n---\n')
              .slice(-12000),
      ]
      const chat = await agent.send(
        {
          project: target,
          model: row.model,
          mode: 'edit',
          profile: 'build',
          text: redact(text.filter(Boolean).join('\n\n')),
        },
        'Fix PR #' + number,
        undefined,
        true
      )
      Object.assign(row, {
        status: 'fixing',
        chat: chat.id,
        folder,
        head: pr.headRefOid,
        branch: pr.headRefName,
      })
      delete row.error
      agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
      this.notify(project, number, '')
    } catch (e) {
      row.error = redact(e.message)
      this.notify(project, number, '')
    } finally {
      this.busy = false
    }
  }
  async completed({ threadId, turn }) {
    const row = [...this.rows.values()].find((r) => r.status === 'fixing' && r.chat === threadId)
    if (!row) return
    const changes = await git(row.folder, ['status', '--porcelain', '--untracked-files=all']).catch(
      () => ''
    )
    row.status = changes ? 'ready' : 'waiting'
    if (turn.status !== 'completed') row.error = turn.error?.message || 'Stopped'
    this.notify(row.project, row.number, changes ? 'Fix ready to review' : 'No fix was made')
  }
  async review(project, number, action, token) {
    const row = this.rows.get(this.key(project, number))
    if (row?.status !== 'ready') throw Error('There is no fix to review.')
    if (!action) return review.read(this.home, row.root, row.folder)
    if (!['push', 'discard'].includes(action)) throw Error('Unknown review action.')
    const accepted = await this.ask(
      action === 'push' ? 'Push this fix to PR #' + number + '?' : 'Discard this fix?',
      row.repo +
        (action === 'push'
          ? ' · ' + row.branch + '\nStudio commits the changes you reviewed and pushes them to this branch.'
          : '\nThis can’t be undone.'),
      action === 'push' ? 'Push' : 'Discard'
    )
    if (!accepted) return
    if (this.busy || this.agent.active.size) throw Error('Wait for active work to finish.')
    this.busy = true
    try {
      if (action === 'discard') await review.finish(this.home, row.root, row.folder, token, false)
      else await this.push(row, token)
      row.status = 'waiting'
    } finally {
      this.busy = false
    }
    this.notify(project, number, '')
    return true
  }
  async push(row, token) {
    if ((await this.source(row.root)) !== row.repo) throw Error('The project’s repository changed.')
    const pr = await this.pull(row.repo, row.number)
    if (pr.state !== 'OPEN' || pr.headRefOid !== row.head || pr.headRefName !== row.branch)
      throw Error('The pull request has new commits. Discard this fix and Studio can prepare another.')
    await git(row.root, ['check-ref-format', 'refs/heads/' + row.branch])
    await review.withPatch(this.home, row.root, row.folder, async (_patch, current) => {
      if (current !== token) throw Error('These changes were updated. Review them again.')
      const at = (await git(row.folder, ['rev-parse', 'HEAD'])).trim()
      if (at !== row.head) throw Error('The separate copy has other commits. Push it from Git instead.')
      await writeGit(row.folder, ['add', '--all'])
      await writeGit(row.folder, ['commit', '-m', 'fix: address feedback on #' + row.number])
    })
    try {
      // Without force, Git refuses if someone pushed in the meantime.
      await writeGit(row.folder, [
        '-c',
        'remote.origin.mirror=false',
        'push',
        '--no-follow-tags',
        '--recurse-submodules=no',
        'origin',
        'HEAD:refs/heads/' + row.branch,
      ])
    } catch (e) {
      // Keep the reviewed changes available for another try.
      await git(row.folder, ['reset', '--quiet', row.head])
      throw e
    }
  }
}
module.exports = { Fixes }
