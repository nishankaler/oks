const { endpoint } = require('./models.cjs')
const { headers } = require('./protocols.cjs')
const { redact } = require('./stream.cjs')
const { limited } = require('./media.cjs')

async function searchWeb(models, ask, id, query, signal) {
  if (typeof id !== 'string' || !id.startsWith('provider-')) throw Error('Choose a direct search provider.')
  const pair = models.read(id)
  if (pair?.protocol !== 'responses' || !pair.base) throw Error('Select a Responses provider in /web.')
  const url = endpoint(pair.base) + '/responses'
  const text = redact(query.trim())
  signal.throwIfAborted()
  if (
    !(await ask(
      'Search the web?',
      pair.model +
        ' · ' +
        url +
        '\nThis sends the search query to the chosen provider. Search and model fees may apply. Results will return to this chat.\n\n' +
        text,
      'Search'
    ))
  )
    throw Error('Action declined.')
  signal.throwIfAborted()
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...headers('responses', pair.key) },
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
    body: JSON.stringify({
      model: pair.model,
      input: text,
      tools: [{ type: 'web_search' }],
      tool_choice: 'required',
      store: false,
    }),
  })
  const { output } = await limited(response, 2 * 1024 * 1024)
  if (
    !Array.isArray(output) ||
    !output.some((r) => r.type === 'web_search_call' && r.status === 'completed')
  )
    throw Error('No completed search. Select a provider that supports web search.')
  const parts = output
    .filter((r) => r.type === 'message')
    .flatMap((r) => r.content || [])
    .filter((r) => r.type === 'output_text')
  const links = [
    ...new Set(
      parts
        .flatMap((r) => r.annotations || [])
        .filter((a) => a.type === 'url_citation' && /^https?:\/\//i.test(a.url))
        .map((a) => a.url)
    ),
  ].slice(0, 20)
  let answer = links.join('\n') + '\n' + parts.map((p) => p.text).join('\n')
  if (!answer.trim()) throw Error('No search results returned.')
  if (pair.key) answer = answer.replaceAll(pair.key, '[redacted]')
  return redact(answer).slice(0, 16000)
}
module.exports = { searchWeb }
