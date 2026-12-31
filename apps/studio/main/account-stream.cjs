// Acknowledgements and text are temporary. Only the final validated server
// record can replace a conversation. A disconnected send is never replayed.
const interrupted = () => Error('Reply interrupted. Check the conversation before sending again.')

async function consumeTurn(stream, command, progress, now = () => performance.now()) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let start
  let answer
  let text = ''
  let last
  function publish() {
    progress({ ...start, answer, text })
  }
  function consume(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      throw interrupted()
    }
    const row = event?.record
    switch (event?.event) {
      case 'accepted': {
        const first = row?.items?.[0]
        if (
          start ||
          !row?.busy ||
          row.id !== command.id ||
          row.version !== command.version + 1 ||
          !row.running ||
          row.running !== first?.id ||
          first.type !== 'user' ||
          !Array.isArray(row.items) ||
          (row.items.length !== 1 && (row.items.length !== 2 || row.items[1]?.type !== 'tool'))
        )
          throw interrupted()
        start = { id: row.id, version: row.version, running: row.running }
        publish()
        return
      }
      case 'delta': {
        if (
          !start ||
          !event.id ||
          typeof event.id !== 'string' ||
          (answer && answer !== event.id) ||
          typeof event.text !== 'string' ||
          !event.text ||
          text.length + event.text.length > 128000
        )
          throw interrupted()
        answer = event.id
        text += event.text
        const time = now()
        if (last === undefined || time - last >= 40) {
          last = time
          publish()
        }
        return
      }
      case 'done': {
        const final = Array.isArray(row?.items) && row.items.at(-1)
        if (
          !answer ||
          !start ||
          !row ||
          row.id !== start.id ||
          row.busy !== false ||
          row.running ||
          !(row.version > start.version) ||
          final?.id !== answer ||
          final.type !== 'assistant' ||
          final.text !== text ||
          !row.items.some((item) => item?.type === 'user' && item.id === start.running)
        )
          throw interrupted()
        return row
      }
      case 'error': {
        const message = event.error?.message
        throw Object.assign(typeof message === 'string' && message ? Error(message) : interrupted(), {
          status: event.status,
        })
      }
      default:
        throw interrupted()
    }
  }

  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    let offset = 0
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n', offset)) {
      if (index - offset > 4000000) throw interrupted()
      const line = buffer.slice(offset, index).trim()
      offset = index + 1
      if (!line) continue
      const row = consume(line)
      if (row) return row
    }
    buffer = buffer.slice(offset)
    if (buffer.length > 4000000) throw interrupted()
  }
  const final = (buffer + decoder.decode()).trim()
  if (final) {
    const row = consume(final)
    if (row) return row
  }
  throw interrupted()
}

module.exports = { consumeTurn }
