const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createTree, cwd } = require('./workspaces.cjs')
async function command({ library, agent, queue, dir, ask, directory, reset }, name, id, project, messageId) {
  const { root, noFolder } = library.project(project)
  if (name === 'chat') {
    library.openChat()
    return { library: library.data }
  }
  if (name === 'scratch') {
    const scratch = path.join(dir, 'Scratch')
    fs.mkdirSync(scratch, { recursive: true, mode: 0o700 })
    library.open(scratch)
    return { library: library.data }
  }
  if (noFolder && (['worktree', 'undo', 'redo'].includes(name) || (name === 'cd' && messageId !== null)))
    throw Error('Open a project folder to use this command.')
  if (name === 'worktree') {
    const target = await createTree(root, dir, messageId, ask)
    if (!target) return
    library.open(target)
    return { library: library.data }
  }
  const chat = library.chat(id)
  if (chat.project !== project) throw Error('Choose a chat in this project.')
  const busy = agent.active.has(id)
  if (busy && !['pin', 'side', 'pause', 'resume', 'clear'].includes(name))
    throw Error('Wait for the reply to finish.')
  let selected = id,
    message
  switch (name) {
    case 'cd': {
      function checkLocation() {
        if (library.chat(id) !== chat || chat.project !== project) throw Error('Chat changed. Try again.')
        if (agent.active.has(id) || agent.consults?.has(id)) throw Error('Finish the current reply first.')
        if (queue?.rows.has(id)) throw Error('Finish, edit or remove queued messages before changing folders.')
      }
      checkLocation()
      if (messageId === null) {
        const chosen = await directory('Choose another project for this chat')
        checkLocation()
        if (
          !chosen ||
          !(await ask(
            'Change this chat’s project?',
            chosen +
              '\nFuture requests can include the previous conversation. File restoration stays bound to each original project.',
            'Change project'
          ))
        )
          return
        checkLocation()
        relocate({ library, agent, reset }, chat, chosen, agent.history(id, true))
        message = 'Working in ' + chosen
        break
      }
      const folder = await cwd(root, messageId)
      checkLocation()
      chat.cwd = path.relative(root, folder)
      message = 'Working in ' + (chat.cwd || 'the project root')
      break
    }
    case 'undo':
    case 'redo':
      return require('./checkpoints.cjs').rewind(agent, chat, root, name === 'redo', ask, messageId)

    case 'pin':
      chat.pinned = !chat.pinned
      break
    case 'archive':
      chat.archived = !chat.archived
      selected = null
      break
    case 'fork':
    case 'side': {
      const side = name === 'side'
      const next = {
        ...chat,
        title: (side ? 'Side chat · ' : 'Fork · ') + chat.title,
        updated: Date.now(),
        pinned: false,
      }
      delete next.research
      delete next.comparison
      next.id = 'local-' + randomUUID()
      let history = agent.history(id)
      if (messageId) {
        const i = history.findIndex((t) => t.items.some((m) => m.id === messageId))
        if (i < 0) throw Error('Message unavailable.')
        history = history.slice(0, i + 1)
        next.compactedThrough = Math.min(next.compactedThrough || 0, i)
      }
      agent.saveHistory(next.id, history)
      next.archived = false
      if (side) next.parent = id
      library.data.chats.unshift(next)
      selected = next.id
      break
    }
    case 'trim':
      chat.compactedThrough = Math.max(0, agent.history(id).length - 2)
      agent.engine.forget(id)
      message = 'Only the last two turns will be included in the next request. Your transcript is intact.'
      break
    case 'memories':
      chat.memoryOff = !chat.memoryOff
      message = chat.memoryOff
        ? 'Previous messages will be omitted from new requests.'
        : 'Previous messages will be included again.'
      break
    case 'pause':
    case 'resume':
    case 'clear':
      if (!chat.goal) throw Error('Set a chat goal first.')
      if (name === 'clear') delete chat.goal
      else chat.goal.status = name === 'pause' ? 'paused' : 'active'
      break
    default:
      throw Error('Unknown command.')
  }
  return { library: library.save(), selected, message }
}
function relocate({ library, agent, reset }, chat, chosen, turns) {
  for (const t of turns) t.project ??= chat.project
  agent.saveHistory(chat.id, turns)
  const project = library.open(chosen)
  reset(chat.id)
  chat.project = project.id
  delete chat.parent
  delete chat.cwd
  delete chat.research
  library.save()
}
module.exports = { command, relocate }
