const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')

// Text-only on purpose. Never deserialize actions, local file paths, permission grants or checkpoints.
function archive(chat, turns) {
  const data = {
    format: 'openkey/1',
    title: redact(chat.title),
    turns: turns
      .map((t) =>
        t.items.flatMap((i) =>
          i.type === 'userMessage'
            ? [{ role: 'user', text: redact(i.content[0].text) }]
            : i.type === 'agentMessage'
              ? [{ role: 'assistant', text: redact(i.text) }]
              : []
        )
      )
      .filter((turn) => turn.length),
  }
  return JSON.stringify(data, null, 2)
}
function restore(agent, project, data, sourceDates = false) {
  agent.library.project(project)
  if (
    data?.format !== 'openkey/1' ||
    typeof data.title !== 'string' ||
    !Array.isArray(data.turns) ||
    !data.turns.length ||
    data.turns.length > 10000
  )
    throw Error('Choose a Studio transcript exported as JSON.')
  const turns = data.turns.map((messages) => {
    if (!Array.isArray(messages) || !messages.length || messages.length > 100) throw Error('Invalid turn.')
    const items = messages.map(({ role, text }) => {
      if (!['user', 'assistant'].includes(role) || typeof text !== 'string' || text.length > 500000)
        throw Error('Invalid message.')
      return role === 'user'
        ? { id: randomUUID(), type: 'userMessage', content: [{ type: 'text', text: redact(text) }] }
        : { id: randomUUID(), type: 'agentMessage', text: redact(text) }
    })
    const started = sourceDates && Date.parse(messages[0].created)
    const finished = sourceDates && Date.parse(messages.at(-1).created)
    return {
      id: randomUUID(),
      status: 'completed',
      items,
      ...(Number.isFinite(started) ? { started, finished: finished >= started ? finished : started } : {}),
    }
  })
  const chat = {
    id: 'local-' + randomUUID(),
    project,
    title: redact(data.title).slice(0, 90) || 'Imported chat',
    mode: 'read',
    updated: Date.now(),
  }
  agent.saveHistory(chat.id, turns)
  agent.library.data.chats.unshift(chat)
  agent.library.save()
  return chat
}
module.exports = { archive, restore }
