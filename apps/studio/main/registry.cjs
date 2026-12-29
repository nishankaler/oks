// Discovery only. Never execute package instructions or import arbitrary headers from listings.
const { validateServer } = require('./integrations.cjs')
function listings(data) {
  const rows = new Map()
  for (const { server } of data.servers || []) {
    if (
      typeof server?.name !== 'string' ||
      !Array.isArray(server.remotes) ||
      server.status === 'deprecated'
    )
      continue
    for (const remote of server.remotes) {
      if (
        !['streamable-http', 'sse'].includes(remote?.type) ||
        typeof remote.url !== 'string' ||
        /[{}]/.test(remote.url)
      )
        continue
      if (remote.headers?.some?.((h) => h.isRequired && !/^authorization$/i.test(h.name))) continue
      try {
        const type = remote.type === 'sse' ? 'sse' : 'http'
        const { url } = validateServer({ type, name: 'registry', url: remote.url })
        const host = new URL(url).hostname
        if (!url.startsWith('https://') || /(^|\.)(localhost|chatgpt\.com)$|^\[|^\d+(\.\d+){3}$/.test(host))
          continue
        if (!rows.has(url) || (rows.get(url).type === 'sse' && type === 'http'))
          rows.set(url, {
            url,
            type,
            publisher: server.name.slice(0, 150),
            name: (server.title || server.name).slice(0, 80),
            description: String(server.description || '').slice(0, 220),
          })
      } catch {}
    }
  }
  return [...rows.values()]
}
async function searchRegistry(query, cursor) {
  if (typeof query !== 'string' || query.length > 100 || typeof cursor !== 'string' || cursor.length > 500)
    throw Error('Use a shorter registry search.')
  const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers')
  url.search = new URLSearchParams({
    search: query.trim(),
    version: 'latest',
    limit: '100',
    ...(cursor ? { cursor } : {}),
  })
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) })
  if (!response.ok) throw Error('The registry is unavailable. Try again later.')
  const data = await response.json()
  return { rows: listings(data), cursor: data.metadata?.nextCursor || '' }
}
module.exports = { listings, searchRegistry }
