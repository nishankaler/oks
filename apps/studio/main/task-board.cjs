const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
const { git } = require('./library.cjs')
const { createTree } = require('./workspaces.cjs')
const { modelLabel } = require('./model-label.cjs')
const { agentNames } = require('./shared/studio-agents.cjs')

// One main process serves all Studio windows. Never restore in-flight approvals or replay paid work.
const editing = new Set()
const owners = new WeakMap()
const profiles = ['explore', 'plan', 'review', 'general']
const stages = ['todo', 'doing', 'review', 'done']

function clean(value, max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || redact(value) !== value)
    throw Error('Check field lengths and remove credentials from the task.')
  return value.trim()
}
function fields({ title, instructions = '', criteria = '', priority = 'normal', profile = 'explore' }) {
  title = clean(title, 120)
  if (!title || /[\r\n]/.test(title))
    throw Error('Give each task a one-line title of up to 120 characters.')
  if (!profiles.includes(profile) || !['high', 'normal', 'low'].includes(priority))
    throw Error('Choose a priority and a read-only agent.')
  return {
    title,
    instructions: clean(instructions, 6000),
    criteria: clean(criteria, 1500),
    priority,
    profile,
  }
}
function prompt(row) {
  return [row.title, row.instructions, row.criteria && 'Acceptance criteria\n' + row.criteria]
    .filter(Boolean)
    .join('\n\n')
}
function newTasks(value) {
  const lines =
    value.list === undefined
      ? [value.title]
      : clean(value.list, 6000)
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
  if (!lines.length || lines.length > 25) throw Error('Add between 1 and 25 tasks at once.')
  return lines.map((line) => {
    const check =
      value.list === undefined ? null : /^(?:(?:[-*+]|\d+[.)])\s+)?(?:\[([xX ])\]\s+)?/.exec(line)
    return {
      ...fields({ ...value, title: check ? line.slice(check[0].length) : line }),
      id: randomUUID(),
      version: 1,
      status: check?.[1]?.trim() ? 'done' : 'todo',
      runs: [],
    }
  })
}

// Follow only the initial turn of a dedicated chat, even if the user continues that chat later.
function firstTurn({ library, agent }, row, run) {
  const chat = library.chat(run.chat)
  if (chat.project !== (run.project || row.project)) throw Error('The task chat moved to another project.')
  const turn = agent.history(run.chat, true)[0]
  if (run.turn && run.turn !== turn?.id) throw Error('This result is no longer available.')
  return { chat, turn }
}
function reconcile(ctx, rows) {
  let changed = false
  for (const row of rows) {
    if (row.status !== 'running') continue
    const run = row.runs[0]
    let turn
    try {
      turn = firstTurn(ctx, row, run).turn
    } catch {
      // A removed chat or a restart may have left no final turn.
    }
    if (!turn && owners.get(ctx.agent.active.get(run.chat)) === row.id) continue
    run.status = turn?.status || 'interrupted'
    run.turn = turn?.id
    row.status = run.status === 'completed' ? 'review' : run.status === 'failed' ? 'failed' : 'interrupted'
    if (row.status === 'failed') row.error = redact(turn.error?.message || 'Request failed.').slice(0, 400)
    row.version++
    changed = true
  }
  return changed
}

async function taskBoard(ctx, action, value = {}) {
  const { dir, project, agent, library, ask, models } = ctx
  const file = path.join(dir, 'task-board.json')
  const rows = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
  const tasks = () => rows.filter((task) => task.project === project.id)
  const active = () => rows.filter((task) => task.status === 'running').length
  let implementation
  const board = () => ({ tasks: tasks(), active: active(), ...(implementation && { implementation }) })
  const save = () => {
    const temp = file + '.' + randomUUID()
    fs.writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' })
    try {
      fs.renameSync(temp, file)
    } catch (error) {
      fs.rmSync(temp, { force: true })
      throw error
    }
  }
  function find(item) {
    const row = tasks().find((task) => task.id === item?.id)
    if (!row || item.version !== row.version)
      throw Error('Task changed. Reopen it and check the latest version.')
    return row
  }
  if (reconcile(ctx, rows) && !editing.has(file)) save()
  if (action === 'list') return board()
  if (action === 'result') {
    const row = find(value)
    const run = row.runs.find((r) => r.chat === value.chat)
    if (!run) throw Error('Choose a previous run of this task.')
    const { chat, turn } = firstTurn(ctx, row, run)
    const answer = turn?.items.findLast((i) => i.type === 'agentMessage')?.text || ''
    return {
      chat,
      answer: turn?.status === 'completed' ? redact(answer).slice(0, 24000) : '',
      truncated: answer.length > 24000,
      tokens: turn?.tokens,
      error: redact(turn?.error?.message || '').slice(0, 400),
    }
  }
  if (editing.has(file)) throw Error('Finish the current task review first.')
  editing.add(file)
  try {
    if (action === 'create') {
      const added = newTasks(value)
      if (tasks().length + added.length > 150) throw Error('Keep at most 150 tasks per project.')
      rows.unshift(...added.map((task) => ({ ...task, project: project.id })))
    } else if (action === 'run') {
      const selected = value.tasks
      if (!Array.isArray(selected) || !selected.length || selected.length + active() > 2)
        throw Error('Run up to two board tasks at once across Studio.')
      const batch = selected.map(find)
      if (new Set(batch).size !== batch.length || batch.some((r) => ['running', 'done'].includes(r.status)))
        throw Error('Choose distinct open tasks.')
      const build = value.worktree === true
      if (build && batch.length !== 1) throw Error('Choose one task to implement in a worktree.')
      const root = project.root
      function destination() {
        const model = models.list().find((m) => m.id === value.model)
        if (!model) throw Error('Choose a connected model.')
        if (library.project(project.id).root !== root || fs.realpathSync(root) !== root)
          throw Error('The project changed. Review the tasks again.')
        return [model.model, model.base, model.protocol, model.label]
      }
      const target = destination()
      const label = modelLabel(target[0])
      const details = [
        root,
        [label, target[1] || 'OpenKey', target[3]].filter(Boolean).join(' · '),
        build
          ? 'Start a task in a new Git worktree. Project text goes to the selected model. ' +
            'Model usage can cost money. Studio asks before changing files or running commands. ' +
            'Keep the new worktree and branch for review, even if the run stops.'
          : 'Each task starts a separate read-only chat. Project text can go to this model. ' +
            'Each chat may use six paid steps and two extra requests to correct invalid responses.',
        ...batch.map((task) => {
          const checked = fields(task)
          return agentNames[build ? 'build' : checked.profile] + ' · ' + prompt(checked)
        }),
      ].join('\n\n')
      const verify = () => {
        if (JSON.stringify(destination()) !== JSON.stringify(target))
          throw Error('The selected model changed. Review the tasks again.')
      }
      let workspace = project
      let branch
      if (build) {
        const head = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => '')).trim()
        if (!head) throw Error('Choose a Git repository with a committed starting point.')
        branch = 'studio/task-' + randomUUID().slice(0, 12)
        const approve = async (_title, tree) => {
          const allowed = await ask(
            'Implement this task in a new worktree?',
            details + '\n\n' + tree,
            'Create and run'
          )
          if (allowed) verify()
          return allowed
        }
        const folder = await createTree(root, dir, branch, approve, head)
        if (!folder) return { ...board(), cancelled: true }
        // Register the independent checkout without moving any other window or draft.
        workspace = library.open(folder, { select: false })
        agent.emit({ method: 'library/changed', params: {} })
      } else if (
        !(await ask('Run ' + batch.length + (batch.length === 1 ? ' task?' : ' tasks?'), details, 'Run'))
      ) {
        return { ...board(), cancelled: true }
      }
      for (const row of batch) {
        verify()
        delete row.error
        row.version++
        let chat
        try {
          // Passing a title selects Studio's bounded independent research loop.
          chat = await agent.send(
            {
              project: workspace.id,
              text: prompt(row),
              model: value.model,
              mode: build ? 'edit' : 'read',
              profile: build ? 'build' : row.profile,
            },
            build ? undefined : 'Task · ' + row.title
          )
        } catch (error) {
          row.status = 'failed'
          row.error = redact(error.message).slice(0, 400)
        }
        if (chat) {
          if (build) implementation = chat
          const controller = agent.active.get(chat.id)
          if (controller) owners.set(controller, row.id)
          row.runs = [
            {
              chat: chat.id,
              started: Date.now(),
              model: label,
              profile: build ? 'build' : row.profile,
              status: 'running',
              ...(build && { project: workspace.id, branch }),
            },
            ...row.runs.slice(0, 9),
          ]
          row.status = 'running'
        }
        try {
          save()
        } catch (error) {
          if (chat) agent.stop(chat.id)
          throw error
        }
        if (chat) agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
      }
    } else {
      const row = find(value)
      if (action === 'stop') {
        const chat = row.runs[0]?.chat
        if (row.status !== 'running' || owners.get(agent.active.get(chat)) !== row.id)
          throw Error('This task is no longer running.')
        agent.stop(chat)
      } else if (row.status === 'running') throw Error('Stop this task before changing it.')
      else if (action === 'edit') {
        Object.assign(row, fields(value))
        row.version++
      } else if (action === 'move' && stages.includes(value.status)) {
        row.status = value.status
        delete row.error
        row.version++
      } else if (action === 'remove') {
        if (!(await ask('Remove task?', row.title + '\nLinked chats stay in Studio.', 'Remove')))
          return { ...board(), cancelled: true }
        rows.splice(rows.indexOf(row), 1)
      } else throw Error('Choose an available task action.')
    }
    reconcile(ctx, rows)
    save()
    agent.emit({ method: 'tasks/changed', params: { project: project.id } })
    return board()
  } finally {
    editing.delete(file)
  }
}
module.exports = { taskBoard }
