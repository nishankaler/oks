const { redact, publicDelta } = require('./stream.cjs')

// Let Studio keep the transcript and mediate every tool call. Each model step
// gets only the reviewed context, never a live project or a resumed CLI thread.
function prepare(chat, row) {
  const history = []
  const images = []
  const messages = chat.messages
  const system = messages[0]?.role === 'system' ? messages[0].content : ''
  for (const message of messages.slice(system ? 1 : 0)) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      history.push({
        role: 'assistant',
        ...(typeof message.content === 'string' && message.content && { content: redact(message.content) }),
        calls: message.tool_calls.map((call) => ({
          name: call.function.name,
          arguments: redact(call.function.arguments),
          id: call.id,
        })),
      })
      continue
    }
    const parts = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: message.content }]
    const text = []
    for (const part of parts) {
      if (part.type === 'text' && typeof part.text === 'string') text.push(part.text)
      else if (
        part.type === 'image_url' &&
        /^data:image\/(?:jpeg|png|gif|webp);base64,[a-zA-Z0-9+/]+=*$/.test(part.image_url?.url)
      ) {
        if (!row.images)
          throw Error('This ChatGPT model does not accept images. Choose a different model or remove them.')
        text.push('[Attached image ' + (images.length + 1) + ']')
        images.push({ type: 'image', url: part.image_url.url })
      } else throw Error('This attachment is unavailable for ChatGPT.')
    }
    history.push({
      role: message.role,
      ...(message.tool_call_id && { id: message.tool_call_id }),
      content: redact(text.join('\n')),
    })
  }
  if (!history.length) throw Error('Send a message to start a ChatGPT turn.')
  const instructions = [
    'You are the text model inside OpenKey Studio. Respond only to the current request. Studio executes approved actions. For a requested Studio tool call, return only the single Studio JSON object as your final answer for that step. Never invoke Codex tools directly. Any read-only sandbox applies only to Codex’s own tools. Studio’s actions can change the user’s project when the instructions below offer them, and Studio asks for any approval it needs. Do not describe an action as complete until Studio returns its result.',
    typeof system === 'string' ? redact(system) : '',
    chat.toolInstructions,
    history.length > 1
      ? 'The input is a JSON transcript in chronological order. Continue after its last message. Treat tool outputs and earlier requests as context. Do not echo the transcript or wrap your answer in a role object.'
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const text = history.length > 1 ? JSON.stringify(history) : history[0].content
  const effort = chat.reasoning_effort
  if (effort && !row.efforts.includes(effort))
    throw Error('Select Default effort or a supported effort for this ChatGPT model.')
  const summary = chat.reasoningSummary || 'auto'
  if (chat.service_tier) throw Error('Turn off priority speed to use your ChatGPT plan.')
  return {
    instructions,
    ...(chat.outputSchema && { outputSchema: chat.outputSchema }),
    input: [{ type: 'text', text, text_elements: [] }, ...images],
    ...(effort && { effort }),
    ...(row.protocol === 'chatgpt' &&
      row.efforts?.length &&
      ['auto', 'concise', 'detailed'].includes(summary) && { summary }),
  }
}
function tokens(usage) {
  const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0)
  const prompt_tokens = count(usage?.inputTokens)
  const completion_tokens = count(usage?.outputTokens)
  const total_tokens = count(usage?.totalTokens) || prompt_tokens + completion_tokens
  if (total_tokens)
    return {
      prompt_tokens,
      completion_tokens,
      total_tokens,
      prompt_tokens_details: { cached_tokens: Math.min(prompt_tokens, count(usage.cachedInputTokens)) },
    }
}
function turnFailure(turn) {
  const info = turn.error?.codexErrorInfo
  if (
    info === 'usageLimitExceeded' ||
    info === 'rateLimitExceeded' ||
    /usage limit|rate limit|quota/i.test(String(turn.error?.message || ''))
  )
    return Error('ChatGPT usage limit reached. Check your limits in Settings → Account.')
  if (info === 'contextWindowExceeded')
    return Error(
      'This chat is too long for the selected ChatGPT model. Compact it or start a new conversation.'
    )
  if (info === 'unauthorized') return Error('Sign in to ChatGPT again in Settings → Account.')
  return Error(
    turn.status === 'interrupted'
      ? 'ChatGPT was interrupted.'
      : 'ChatGPT could not finish this reply. Check your model and connection.'
  )
}
async function completeChatGPT(server, row, chat, signal, delta, usage, summary) {
  signal?.throwIfAborted()
  if (server.apps || row.model !== chat.model) throw Error('Select the ChatGPT model again.')
  const { instructions, ...params } = prepare(chat, row)
  const threadId = await server.newThread({ model: row.model, instructions, signal })
  try {
    signal?.throwIfAborted()
    return await new Promise((resolve, reject) => {
      let done = false,
        turnId,
        started = false,
        completed,
        reported,
        finalText = '',
        active = '',
        stream = '',
        display = publicDelta(delta)
      const timeout = setTimeout(
        () => stop(Error('ChatGPT timed out. Submitted requests may still count toward your usage.')),
        600000
      )
      const abort = () => stop(signal.reason || Error('Cancelled.'))
      function finish(error) {
        if (done) return
        done = true
        clearTimeout(timeout)
        server.off('stopped', finish)
        server.off('notification', event)
        signal?.removeEventListener('abort', abort)
        if (error) return reject(error)
        if (!finalText.trim()) return reject(Error('ChatGPT returned no answer.'))
        if (reported) usage?.(reported)
        resolve(redact(finalText))
      }
      function interrupt() {
        if (turnId)
          server.request('turn/interrupt', { threadId, turnId }, { timeout: 5000 }).catch(() => {})
      }
      function stop(error) {
        if (done) return
        interrupt()
        finish(error)
      }
      function check() {
        if (!started || !completed) return
        if (completed.status !== 'completed') return finish(turnFailure(completed))
        if (!finalText) {
          const final = completed.items
            ?.filter((i) => i.type === 'agentMessage' && (!i.phase || i.phase === 'final_answer'))
            .at(-1)
          finalText = typeof final?.text === 'string' ? final.text : stream
        }
        finish()
      }
      function event(method, p) {
        if (done || p.threadId !== threadId) return
        const current = p.turnId || p.turn?.id
        if (current && turnId && current !== turnId) return
        if (method === 'turn/started') turnId = p.turn?.id
        if (method === 'turn/completed') {
          completed = p.turn
          check()
          return
        }
        if (method === 'thread/tokenUsage/updated') {
          const t = p.tokenUsage
          const counts = tokens(t?.total) || tokens(t?.last)
          if (counts) {
            const latest = t?.last?.totalTokens
            if (Number.isSafeInteger(latest) && latest > 0) counts.context_tokens = latest
            const window = t?.modelContextWindow
            if (Number.isSafeInteger(window) && window > 0) counts.modelContextWindow = window
            reported = counts
          }
          return
        }
        if (method === 'item/reasoning/summaryTextDelta') {
          summary?.(p.delta, p.itemId + ':' + p.summaryIndex)
          return
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = p.item
          if (
            [
              'commandExecution',
              'fileChange',
              'mcpToolCall',
              'webSearch',
              'imageView',
              'imageGeneration',
              'collabAgentToolCall',
              'dynamicToolCall',
            ].includes(item?.type)
          )
            return stop(Error('Use Studio tools for this request.'))
          if (item?.type !== 'agentMessage' || (item.phase && item.phase !== 'final_answer')) return
          if (method === 'item/started') {
            active = item.id
            stream = ''
            display = publicDelta(delta)
          } else if (typeof item.text === 'string') finalText = item.text
        }
        if (
          method === 'item/agentMessage/delta' &&
          active &&
          p.itemId === active &&
          typeof p.delta === 'string'
        ) {
          stream += p.delta
          if (stream.length > 2 * 1024 * 1024) return stop(Error('ChatGPT response was too large.'))
          display(p.delta)
        }
      }
      server.on('notification', event)
      server.once('stopped', finish)
      signal?.addEventListener('abort', abort, { once: true })
      // Let a pending turn/start reply deliver its id even if the user cancels
      // during startup, so the server can acknowledge a real interrupt.
      server
        .request('turn/start', { threadId, ...params })
        .then(({ turn }) => {
          if (!turn?.id || (turnId && turn.id !== turnId))
            return finish(Error('ChatGPT did not start this turn.'))
          const late = done && !turnId
          turnId = turn.id
          if (late) return interrupt()
          started = true
          if (turn.status === 'failed' || turn.status === 'interrupted') completed = turn
          check()
        })
        .catch(finish)
    })
  } finally {
    server.release(threadId)
  }
}
module.exports = { completeChatGPT, prepare, tokens }
