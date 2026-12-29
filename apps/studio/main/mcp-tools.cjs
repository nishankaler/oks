async function discover(client, signal) {
  const tools = []
  let cursor
  const seen = new Set()
  const capabilities = client.getServerCapabilities?.()
  if (!capabilities || capabilities.tools)
    do {
      if (seen.has(cursor) || seen.size >= 100) throw Error('Invalid tool pagination.')
      seen.add(cursor)
      const page = await client.listTools({ cursor }, { signal, timeout: 30000 })
      tools.push(
        ...page.tools.map(({ name, description, inputSchema, _meta }) => ({
          name,
          description,
          inputSchema,
          ui: [_meta?.ui?.resourceUri, _meta?.['ui/resourceUri'], _meta?.['openai/outputTemplate']].find(
            (uri) => typeof uri === 'string' && uri.startsWith('ui://') && uri.length <= 3000
          ),
        }))
      )
      cursor = page.nextCursor
    } while (cursor && tools.length < 2500)
  // Keep resources and prompt templates under the same explicit connection and approval policy as tools.
  const expose = (method, description, properties = {}, required = []) => {
    const name = 'studio.' + method
    if (!tools.some((t) => t.name === name))
      tools.push({ name, description, inputSchema: { type: 'object', properties, required }, method })
  }
  if (capabilities?.resources) {
    expose('listResources', 'List resources from this server', { cursor: { type: 'string' } })
    expose('listResourceTemplates', 'List resource URI templates from this server', {
      cursor: { type: 'string' },
    })
    expose('readResource', 'Read the text of a resource from this server', { uri: { type: 'string' } }, [
      'uri',
    ])
  }
  if (capabilities?.prompts) {
    expose('listPrompts', 'List available prompt templates', { cursor: { type: 'string' } })
    expose(
      'getPrompt',
      'Expand a prompt template from this server',
      {
        name: { type: 'string' },
        arguments: { type: 'object', additionalProperties: { type: 'string' } },
      },
      ['name']
    )
  }
  if (!tools.length && !capabilities?.tools?.listChanged) throw Error('No tools returned.')
  return tools
}

// Keep text and structured fields even when an image or audio block precedes them.
function toolText(result) {
  const content = result.structuredContent ?? result.content
  return JSON.stringify(content, function (key, value) {
    if (key === 'blob' && this.uri) return '[binary omitted]'
    if (key === 'data' && (this.type === 'audio' || this.type === 'image')) return '[binary omitted]'
    return value
  })
}

// Chat clips tool results at 16k characters. Keep complete schemas and a
// continuation point together, even on servers with hundreds of tools.
function toolPage(rows, query, offset = 0) {
  const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
  if (query) {
    const rank = (row) => {
      const name = row.tool.toLowerCase()
      return name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3
    }
    rows.sort((a, b) => rank(a) - rank(b))
  }
  const page = []
  let size = 0
  for (const row of rows.slice(start, start + (query ? 12 : 100))) {
    let item = JSON.stringify(row)
    if (item.length > 15000 && row.arguments) {
      item = JSON.stringify(row, (name, value) =>
        name === 'description' && typeof value === 'string' ? value.slice(0, 160) : value
      )
      if (item.length > 15000) {
        const schema = row.arguments
        item = JSON.stringify({
          server: row.server,
          tool: row.tool,
          arguments: {
            required: schema.required,
            properties: Object.fromEntries(
              Object.entries(schema.properties || {}).map(([key, field]) => [key, { type: field?.type }])
            ),
          },
          note: 'Large schema. Showing parameter names, types and required fields.',
        })
      }
      if (item.length > 15000)
        item = JSON.stringify({ server: row.server, tool: row.tool, note: 'Schema exceeds chat limits.' })
    }
    if (page.length && size + item.length > 15000) break
    page.push(item)
    size += item.length
  }
  if (start + page.length < rows.length)
    page.push(
      JSON.stringify({
        nextOffset: start + page.length,
        more: 'Repeat the same discovery query with this offset.',
      })
    )
  return '[' + page.join(',') + ']'
}

module.exports = { discover, toolText, toolPage }
