const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
const { modelLabel } = require('./model-label.cjs')
const { git } = require('./library.cjs')
const { createTree } = require('./workspaces.cjs')
const review = require('./schedule-review.cjs')
const changed = async (folder) =>
  (await git(folder, ['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').filter(Boolean)
    .length
async function head(root) {
  const top = await git(root, ['rev-parse', '--show-toplevel']).catch(() => '')
  if (top.trim() !== root) throw Error('Tasks that edit files need the main folder of a Git repository.')
  return (
    await git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => {
      throw Error('Make a first commit before scheduling a task that edits files.')
    })
  ).trim()
}
const periods = { once: 0, hourly: 3600000, daily: 86400000, weekly: 604800000 }

class Schedules {
  constructor(dir, agent, ask) {
    this.home = dir
    this.file = path.join(dir, 'schedules.json')
    this.agent = agent
    this.ask = ask
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
    this.running = new Map()
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  list(project) {
    return this.rows
      .filter((r) => r.project === project)
      .map((r) => ({ ...r, running: this.running.has(r.id) }))
  }
  async create(project, { id, name, text, model, when, frequency, edits }, signal) {
    const root = this.agent.library.project(project).root
    const picked = this.agent.vault.list().find((m) => m.id === model)
    if (
      !picked ||
      !Object.hasOwn(periods, frequency) ||
      !Number.isSafeInteger(when) ||
      when <= Date.now() ||
      !Number.isFinite(new Date(when).getTime())
    )
      throw Error('Choose a connected model and future start time.')
    if (
      !name?.trim() ||
      name.length > 80 ||
      !text?.trim() ||
      text.length > 10000 ||
      redact(name + text) !== name + text
    )
      throw Error('Enter a name and prompt without keys.')
    // The agent's own schedule updates omit this, and must not change the user's choice silently.
    edits ??= !!this.rows.find((r) => r.id === id && r.project === project)?.edits
    if (edits) await head(root)
    if (
      !(await this.ask(
        edits ? 'Schedule a task that can edit files?' : 'Schedule a read-only task?',
        root +
          '\n' +
          modelLabel(picked.model) +
          ' · ' +
          (picked.base || 'OpenKey') +
          '\n' +
          frequency +
          ' from ' +
          new Date(when).toLocaleString() +
          '\n\n' +
          text +
          (edits
            ? '\n\nEach run edits files without asking, in a separate Git worktree. It starts from your last commit and can’t run commands. Your own files don’t change. Each run can send project text to this model and use up to 30 requests, including paid requests. Runs while Studio is running.'
            : '\n\nEach run can send project text to this model and use up to six requests, including paid requests. Runs while Studio is running.'),
        'Schedule'
      ))
    )
      return
    signal?.throwIfAborted()
    this.agent.library.project(project)
    const previous = this.rows.find((r) => r.id === id && r.project === project)
    if (id && (!previous || this.running.has(id))) throw Error('Finish the task before editing it.')
    const next = {
      id: id || randomUUID(),
      project,
      root,
      name,
      text,
      model,
      when,
      frequency,
      edits: !!edits,
      workspace: previous?.workspace,
      enabled: true,
      count: 0,
      history: previous?.history || [],
      chat: previous?.chat,
    }
    if (previous) this.rows[this.rows.indexOf(previous)] = next
    else this.rows.push(next)
    this.save()
    return this.list(project)
  }
  update(project, id, action) {
    const row = this.rows.find((r) => r.id === id && r.project === project)
    if (!row) throw Error('Task unavailable.')
    if (action === 'run') return this.runNow(row)
    if (action === 'remove') {
      this.running.delete(id)
      this.rows = this.rows.filter((r) => r !== row)
    } else if (action === 'pause') row.enabled = false
    else if (action === 'resume') {
      if (row.frequency === 'once' && row.count) throw Error('This one-time task already ran.')
      row.enabled = true
      delete row.error
    } else throw Error('Unknown schedule action.')
    this.save()
    return this.list(project)
  }
  async review(project, id, runId, action, token) {
    const row = this.rows.find((r) => r.id === id && r.project === project)
    const run = row?.history?.find((r) => r.id === runId)
    if (!run?.workspace) throw Error('This run has no changes to review.')
    const { library, active } = this.agent
    const { root } = library.project(project)
    if (row.root !== root) throw Error('Check the scheduled project.')
    const idle = () => {
      const roots = [...active.keys()].map((chat) => library.project(library.chat(chat).project).root)
      if (
        this.busy ||
        this.running.has(id) ||
        roots.includes(run.workspace) ||
        (action && roots.includes(root))
      )
        throw Error('Wait for active work in this project to finish.')
    }
    idle()
    if (!action) return review.read(this.home, root, run.workspace)
    if (!['apply', 'discard'].includes(action)) throw Error('Unknown review action.')
    if (
      action === 'discard' &&
      !(await this.ask('Discard these changes?', row.name + '\nThis can’t be undone.', 'Discard'))
    )
      return
    idle()
    this.busy = true
    try {
      await review.finish(this.home, root, run.workspace, token, action === 'apply')
    } finally {
      this.busy = false
    }
    run.files = 0
    run.review = action === 'apply' ? 'applied' : 'discarded'
    this.save()
    return this.list(project)
  }
  removeProject(id) {
    this.rows = this.rows.filter((r) => r.project !== id)
    this.save()
  }
  async runNow(row) {
    if (
      !(await this.ask(
        'Run this task now?',
        row.name +
          ' · ' +
          row.root +
          '\n' +
          row.text +
          '\nThis extra run can use up to ' +
          (row.edits ? '30' : 'six') +
          ' model requests' +
          (row.edits ? ' and edit files in a separate worktree' : '') +
          '. The next scheduled time stays the same.',
        'Run now'
      ))
    )
      return
    if (
      this.busy ||
      this.agent.active.size ||
      this.agent.consults.size ||
      !this.rows.includes(row) ||
      this.running.has(row.id)
    )
      throw Error('Finish active work first.')
    return this.tick(Date.now(), row)
  }
  // Reuse the last worktree only when nothing in it is waiting for review.
  async workspace(row, root) {
    const start = await head(root)
    const { library } = this.agent
    const last = row.workspace
    if (last && fs.existsSync(last)) {
      const ready = await changed(last)
        .then((count) => !count && git(last, ['merge', '--ff-only', start]))
        // Commits made in the worktree also wait for review.
        .then(async (result) => result !== false && (await head(last)) === start)
        .catch(() => false)
      if (ready) return library.open(last, { select: false }).id
    }
    const branch = 'studio/schedule-' + randomUUID().slice(0, 12)
    row.workspace = await createTree(root, this.home, branch, async () => true, start)
    const { id } = library.open(row.workspace, { select: false })
    this.agent.emit({ method: 'library/changed', params: {} })
    return id
  }
  async tick(now = Date.now(), manual) {
    if (this.busy || this.agent.active.size || this.agent.consults.size) return
    const row = manual || this.rows.find((r) => r.enabled && r.when <= now && !this.running.has(r.id))
    if (!row) return
    this.busy = true
    try {
      const root = this.agent.library.project(row.project).root
      if (row.root !== root || fs.realpathSync(root) !== root || !Object.hasOwn(periods, row.frequency))
        throw Error('Check the scheduled project.')
      this.agent.vault.read(row.model)
      const interval = periods[row.frequency]
      // Commit the next due time first. Do not replay a backlog of paid requests.
      if (!manual) {
        if (interval) row.when += interval * (1 + Math.floor((now - row.when) / interval))
        else row.enabled = false
        row.count++
      }
      row.lastRun = now
      delete row.error
      this.save()
      const chat = await this.agent.send(
        {
          project: row.edits ? await this.workspace(row, root) : row.project,
          model: row.model,
          mode: row.edits ? 'edit' : 'read',
          profile: row.edits ? 'build' : 'explore',
          text: row.text,
        },
        row.name,
        undefined,
        !!row.edits
      )
      row.chat = chat.id
      row.history = [
        { id: chat.id, time: now, manual: !!manual, ...(row.edits && { workspace: row.workspace }) },
        ...(row.history || []),
      ].slice(0, 20)
      this.running.set(row.id, chat.id)
      this.agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
    } catch (e) {
      row.enabled = false
      row.error = redact(e.message)
    } finally {
      this.busy = false
      this.save()
    }
  }
  completed({ threadId, turn }) {
    const row = this.rows.find((r) => this.running.get(r.id) === threadId)
    if (!row) return
    this.running.delete(row.id)
    const run = row.history?.find((r) => r.id === threadId)
    if (run) run.status = turn.status
    if (run?.workspace)
      changed(run.workspace)
        .then((files) => {
          run.files = files
          this.save()
        })
        .catch(() => {})
    if (turn.status !== 'completed') {
      row.error = turn.error?.message || 'Stopped'
      row.enabled = false
    }
    this.save()
  }
}
module.exports = { Schedules }
