const { resolveAutoModel, supportsChatEffort } = require('./agent.cjs')
const { complete } = require('./models.cjs')
const { redact } = require('./stream.cjs')
const { chatEffortNames, supportsPriority } = require('./shared/effort.cjs')
const { immediateReply } = require('./shared/immediate-reply.cjs')
const { modelSpecs } = require('./shared/model-specs.cjs')
const { hasStudioAction } = require('./shared/studio-reply.mjs')

// The renderer owns this conversation. Never open a project, create an Agent
// session, retrieve personal instructions, or run a tool from an answer.
async function temporaryReply(models, input, signal, onText) {
  signal.throwIfAborted()
  const { model, effort = 'default', fast = false, ultrafast = false } = input || {}
  if (typeof model !== 'string' || !model || model.length > 256) throw Error('Choose a connected model.')
  if (
    typeof effort !== 'string' ||
    !Object.hasOwn(chatEffortNames, effort) ||
    typeof fast !== 'boolean' ||
    typeof ultrafast !== 'boolean'
  )
    throw Error('Choose a supported effort and speed.')
  const messages = transcript(input.messages)
  const auto = model === 'studio:auto'
  if (auto && effort === 'default' && !ultrafast) {
    const answer = immediateReply(messages.at(-1).content, { followUp: messages.length > 1 })
    if (
      answer &&
      messages.every(
        (row, index) =>
          row.role === 'user' ||
          row.content === immediateReply(messages[index - 1].content, { followUp: index > 1 })
      )
    ) {
      onText?.(answer)
      return answer
    }
  }
  const selected = auto
    ? temporaryModel(models, messages, { noFolder: true, mode: 'read', effort, fast, ultrafast })
    : { id: model, access: models.read(model) }
  if (!selected) throw Error('Connect a text model to use Auto in temporary chat.')
  const { id, access } = selected
  // Gemini ACP starts a CLI session with a real working directory. Gemini
  // HTTP models, isolated ChatGPT threads and plain API keys can send text.
  if (access?.protocol === 'gemini-acp')
    throw Error('Choose a text API model instead of Gemini CLI for temporary chat.')
  if (!access || access.disabled || access.needsSync || modelSpecs(access).type !== 'Text')
    throw Error('Choose a connected text model.')
  if (!supportsChatEffort(access, effort)) throw Error('Choose a supported effort.')
  if (ultrafast && (access.protocol !== 'chatgpt' || !access.ultrafast))
    throw Error('Ultrafast speed requires a compatible ChatGPT model.')
  if (fast && !ultrafast && !supportsPriority(access)) throw Error('Choose a model with priority speed.')
  const pair = await models.forRequest(id, signal, access)
  signal.throwIfAborted()
  if (pair.model !== access.model || pair.protocol !== access.protocol)
    throw Error('Model changed. Choose the model again.')
  const chat = {
    model: pair.model,
    messages: [
      { role: 'system', content: 'Answer in text only. No tools, files or connected apps are available.' },
      ...messages,
    ],
    stream: true,
    store: false,
    ...(effort !== 'default' && { reasoning_effort: effort }),
    ...(ultrafast || fast ? { service_tier: ultrafast ? 'ultrafast' : 'priority' } : {}),
  }
  const result = await complete(pair, chat, signal, (chunk) => {
    if (!signal.aborted) onText?.(chunk)
  })
  signal.throwIfAborted()
  if (hasStudioAction(result)) throw Error('Temporary chat can only return text. No action was taken.')
  return result
}

function transcript(rows) {
  if (!Array.isArray(rows) || rows.at(-1)?.role !== 'user' || rows.length > 100)
    throw Error('Send a user message or start a new temporary chat.')
  let size = 0
  return Array.from(rows, (row, index) => {
    if (
      row?.role !== (index % 2 ? 'assistant' : 'user') ||
      typeof row.content !== 'string' ||
      !row.content.trim() ||
      (row.role === 'user' && row.content.length > 100000)
    )
      throw Error('Check the temporary chat messages.')
    size += row.content.length
    if (size > 400000) throw Error('These messages are too long. Start a new temporary chat.')
    return { role: row.role, content: redact(row.content) }
  })
}

function temporaryModel(models, messages, options) {
  const catalog = {
    list: () => models.list().filter((row) => row.protocol !== 'gemini-acp'),
    read: (id) => models.read(id),
  }
  const items = messages
    .slice(0, -1)
    .map((row) =>
      row.role === 'user'
        ? { type: 'userMessage', content: [row.content] }
        : { type: 'agentMessage', text: row.content }
    )
  return resolveAutoModel(catalog, {}, [{ items }], messages.at(-1).content, options)
}

module.exports = { temporaryReply }
