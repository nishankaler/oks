const { trees, createTree, removeTree } = require('./workspaces.cjs')
const { redact } = require('./stream.cjs')
const { ensureGitRepository, isGitRepository, noGitRepository } = require('./library.cjs')

async function action(agent, chat, op, tags, approve, signal, fullAccess = false, mode = 'edit') {
  const { library, schedules } = agent
  const root = library.project(chat.project).root
  switch (op.studio) {
    case 'automation': {
      if (!schedules) throw Error('Scheduling unavailable.')
      const list = schedules.list(chat.project)
      const row = list.find((r) => r.id === op.id)
      if (op.action === 'list') {
        await approve('List task names, times and status in this project for this model?')
        return JSON.stringify(
          list.map(({ id, name, when, frequency, enabled, running }) => ({
            id,
            name,
            when,
            frequency,
            enabled,
            running,
          }))
        )
      }
      if (op.action === 'create' || op.action === 'update') {
        if (op.action === 'update' && !row) throw Error('Task unavailable.')
        if (!fullAccess)
          await approve(
            'Review a proposed ' +
              op.action +
              ' operation for ' +
              (op.action === 'update' ? row.name : 'a new task') +
              '? The schedule and cost will be shown separately.'
          )
        const result = await schedules.create(
          chat.project,
          {
            id: op.action === 'update' ? row.id : undefined,
            name: op.name,
            text: op.prompt,
            model: chat.model,
            when: Date.parse(op.start),
            frequency: op.frequency,
          },
          signal
        )
        if (!result) throw Error('Action declined.')
        return 'Schedule saved.'
      }
      if (!row || !['pause', 'resume', 'remove'].includes(op.action))
        throw Error('Choose a scheduled task and action.')
      if (!fullAccess)
        await approve(
          'Confirm ' +
            op.action +
            ' for ' +
            row.name +
            ' (' +
            row.frequency +
            ')' +
            (op.action === 'resume'
              ? '\nFuture runs may incur charges. Each run sends project context to the scheduled model.\n' +
                row.text
              : '')
        )
      if (
        !schedules.rows.some(
          (r) =>
            r.id === row.id && r.text === row.text && r.model === row.model && r.frequency === row.frequency
        )
      )
        throw Error('Task changed.')
      schedules.update(chat.project, row.id, op.action)
      return 'Schedule updated.'
    }
    case 'worktrees': {
      if (op.action === 'init') {
        if (mode === 'read') throw Error('Read only. Ask the user to enable edits.')
        const initialized = await ensureGitRepository(root, {
          approve: async (title) => {
            await approve(title)
            return true
          },
          fullAccess,
          signal,
        })
        return initialized
          ? 'Initialized Git and created an initial commit.'
          : 'This folder is already a Git repository.'
      }
      if (!(await isGitRepository(root, undefined, signal))) return noGitRepository
      if (op.action === 'list') {
        await approve('Send this project’s local Git worktree paths and branches to this model?')
        return JSON.stringify(await trees(root, agent.home))
      }
      const ask = async (title, detail) => {
        await approve(title + '\n' + detail)
        return true
      }
      if (op.action === 'create') return await createTree(root, agent.home, op.branch, ask)
      if (op.action === 'remove') {
        await removeTree(root, agent.home, op.folder, ask, (f) =>
          library.data.projects.some((p) => p.root === f || p.root.startsWith(f + '/'))
        )
        return 'Removed checkout.'
      }
      throw Error('Choose list, create or remove.')
    }
    case 'interrupt': {
      const target = library.chat(op.id)
      if (target.project !== chat.project || !agent.active.has(target.id))
        throw Error('Choose a running project chat.')
      const visited = new Set()
      for (let p = chat; p && !visited.has(p.id); p = library.data.chats.find((c) => c.id === p.parent)) {
        if (p.id === target.id) throw Error('Cannot interrupt the current chat or its parents.')
        visited.add(p.id)
      }
      const job = agent.active.get(target.id)
      await approve('Interrupt “' + target.title + '” and its research helpers?')
      if (agent.active.get(target.id) !== job) throw Error('The other reply finished.')
      agent.stop(op.id)
      return 'Interrupted.'
    }
    case 'events': {
      const id = op.server
      if (!tags.some((t) => t.kind === 'connection' && t.id === id))
        throw Error('Select the connection in the composer first.')
      const row = agent.tools.connections.list().find((r) => r.id === id && !r.disabled)
      if (!row) throw Error('Connection unavailable.')
      await approve('Read recent MCP event types and times from ' + redact(row.name) + '?')
      return JSON.stringify(agent.tools.connections.events.get(id) || [])
    }
    default:
      throw Error('Unknown workspace action.')
  }
}
module.exports = { action }
