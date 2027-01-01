const { redact } = require('./stream.cjs')

async function searchWithChatGPT(server, query, signal) {
  if (typeof query !== 'string' || !query.trim() || query.length > 1200)
    throw Error('Enter a short web search query.')
  signal?.throwIfAborted()
  const threadId = await server.newThread({
    signal,
    webSearch: 'live',
    instructions: 'Search the web. Reply with a concise answer and list every source URL.',
  })
  try {
    return await new Promise((resolve, reject) => {
      let done = false
      let turnId
      let finalText = ''
      let stream = ''
      let webSearchCount = 0
      const searches = new Set()
      let active
      let started = false
      let completed
      const timeout = setTimeout(
        () => finish(Error('ChatGPT web search timed out.')),
        90000
      )
      const abort = () => finish(signal.reason || Error('Cancelled.'))
      function finish(error) {
        if (done) return
        done = true
        clearTimeout(timeout)
        server.off('notification', event)
        server.off('stopped', stopped)
        signal?.removeEventListener('abort', abort)
        if (error) return reject(error)
        if (completed?.status !== 'completed') return reject(Error('ChatGPT web search failed.'))
        if (!webSearchCount) return reject(Error('ChatGPT answered without searching the web.'))
        const text = finalText || stream
        if (!text.trim()) return reject(Error('ChatGPT returned no search results.'))
        const evidence = [...searches].slice(0, 10)
        if (!evidence.length) evidence.push(query.trim())
        resolve(
          redact(text + '\n\nSearched:\n' + evidence.map((value) => '- ' + value).join('\n')).slice(
            0,
            16000
          )
        )
      }
      function stopped(error) {
        finish(error || Error('ChatGPT stopped.'))
      }
      function check() {
        if (started && completed) finish()
      }
      function event(method, params) {
        if (done || params.threadId !== threadId) return
        const current = params.turnId || params.turn?.id
        if (current && turnId && current !== turnId) return
        if (method === 'turn/started') turnId = params.turn?.id
        if (method === 'turn/completed') {
          completed = params.turn
          check()
          return
        }
        const item = params.item
        if (method === 'item/started' && item?.type === 'agentMessage')
          active = !item.phase || item.phase === 'final_answer' ? item.id : undefined
        if (method === 'item/completed' && item?.type === 'webSearch') {
          webSearchCount++
          for (const value of [item.query, item.action?.url]) {
            if (typeof value === 'string' && value.trim()) searches.add(redact(value.trim()).slice(0, 1000))
          }
          return
        }
        if (method === 'item/completed' && item?.type === 'agentMessage') {
          if (!item.phase || item.phase === 'final_answer') finalText = item.text || finalText
          if (active === item.id) active = undefined
          return
        }
        if (
          method === 'item/agentMessage/delta' &&
          active === params.itemId &&
          typeof params.delta === 'string' &&
          active
        )
          stream += params.delta
      }
      server.on('notification', event)
      server.once('stopped', stopped)
      signal?.addEventListener('abort', abort, { once: true })
      server
        .request('turn/start', {
          threadId,
          input: [
            {
              type: 'text',
              text: 'Search the web for: ' + query.trim() + '\nReply with a concise answer and list every source URL.',
              text_elements: [],
            },
          ],
        })
        .then(({ turn }) => {
          if (!turn?.id || (turnId && turn.id !== turnId))
            return finish(Error('ChatGPT did not start the web search.'))
          turnId = turn.id
          started = true
          if (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted')
            completed = turn
          check()
        })
        .catch(finish)
    })
  } finally {
    server.release(threadId)
  }
}

module.exports = { searchWithChatGPT }
