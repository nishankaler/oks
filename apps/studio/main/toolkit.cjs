const { WorkspaceTools } = require('./workspace-tools.cjs')
const { Computer, Browsers, descriptions, browserURL, loopback } = require('./control.cjs')
const { redact } = require('./stream.cjs')

function selected(tags, kind, id) {
  return tags.some((tag) => tag.kind === kind && tag.id === id)
}
class Toolkit extends WorkspaceTools {
  constructor(dir, connections, integrations) {
    super(dir)
    this.connections = connections
    this.integrations = integrations
    this.browsers = new Browsers()
    this.computer = new Computer()
  }
  async context(tags, root, mode, strict = false, native = false) {
    const fullAccess = mode === 'full'
    const notes = []
    if (selected(tags, 'builtin', 'computer') && !selected(tags, 'builtin', 'browser'))
      tags = [...tags, { kind: 'builtin', id: 'browser' }]
    for (const { kind, id } of tags) {
      if (kind === 'builtin' && Object.hasOwn(descriptions, id)) {
        const instruction = native
          ? 'Use the studio_' + id + ' function. '
          : 'Use {"studio":"' + id + '","action":"..."} with action fields at top level. '
        notes.push(instruction + descriptions[id])
        if (!fullAccess) notes.push('Each action requires approval.')
      } else if (kind === 'web') {
        const search = native
          ? 'call studio_websearch'
          : 'use {"studio":"websearch","query":"search terms"}'
        const [server, tool] = JSON.parse(id)
        if (server === 'responses' && this.searchWeb) {
          notes.push(
            'For public web research, ' +
              search +
              '. Studio will ask before sending each query to the selected search provider. Cite the returned URLs. Never send secrets.'
          )
          continue
        }
        const row = this.connections.list().find((r) => r.id === server)
        if (row?.disabled || !row?.tools.includes(tool) || !/search/i.test(tool))
          throw Error('Choose a connected web search tool.')
        notes.push(
          'For public web research, ' +
            search +
            '. Cite the returned URLs. Never send secrets. Selected search tool: ' +
            row.name +
            ' / ' +
            tool
        )
      } else if (kind === 'connection') {
        const row = this.connections.list().find((r) => r.id === id)
        if (!row || row.disabled) throw Error('Connection unavailable. Select it again in Plugins.')
        notes.push(
          (row.app ? 'Selected app ' : 'Selected connection ') +
            row.name +
            (native ? '. Use studio_tools with query ' : '. Use tools with query ') +
            id +
            ' then ' +
            (native ? 'studio_' : '') +
            (row.app ? 'app' : 'mcp') +
            ' with server ' +
            id +
            '. Tools: ' +
            row.tools.slice(0, 90).join(', ')
        )
      } else if (kind === 'skill') {
        notes.push(await this.skill(root, id))
      } else if (kind === 'plugin') {
        notes.push(this.integrations.instructions(id))
      } else throw Error('Unknown selection. Choose a tool from Studio.')
    }
    const combined = notes.join('\n')
    const bundled = tags.some((t) => t.kind === 'plugin' && /^(?:oc|t3)-/.test(t.id))
    const limit = bundled ? 64000 : 36000
    if (combined.length > limit && (strict || tags.some((t) => t.kind === 'plugin')))
      throw Error(
        'Selected plugin and tool context exceeds ' +
          limit.toLocaleString('en-US') +
          ' characters. Choose fewer skills or tools.'
      )
    return redact(combined.slice(0, limit))
  }
  async list(query, tags, mode, signal, approve) {
    const rows = []
    const q = query.toLowerCase()
    for (const row of this.connections.list()) {
      if (row.disabled || !selected(tags, 'connection', row.id)) continue
      const all = !q || [row.id, row.name].some((s) => s.toLowerCase().includes(q))
      // Recheck live clients on each iteration. Another connection can close
      // while a previous one is waiting for review.
      // ChatGPT sessions keep only selected tool metadata here. Calls still go through direct().
      let entry = row.chatgpt ? await this.connections.get(row.id) : this.connections.active.get(row.id)
      if (!entry) {
        if (mode !== 'edit' && mode !== 'full') continue
        if (!all && !row.tools.some((t) => t.toLowerCase().includes(q))) continue
        await approve(
          redact('Connect to ' + row.name + ' to list tools\n' + this.connections.target(row.id))
        )
        signal.throwIfAborted()
        entry = await this.connections.get(row.id)
      }
      signal.throwIfAborted()
      for (const t of entry.tools) {
        if (all || [t.name, t.description].join(' ').toLowerCase().includes(q))
          rows.push({
            server: row.id,
            tool: t.name,
            ...(q ? { description: t.description?.slice(0, 240), arguments: t.inputSchema } : {}),
          })
      }
    }
    return JSON.stringify(rows.slice(0, q ? 12 : 100))
  }
  async direct(id, op, tags, mode, signal, approve, preview, progress) {
    const fullAccess = mode === 'full'
    if (mode !== 'edit' && !fullAccess)
      throw Error('Read only. Enable default permissions to use this tool.')
    signal.throwIfAborted()
    const key = op.studio
    const review = (details, row) =>
      approve(redact(JSON.stringify(details, null, 2)), false, false, !!row?.chatgpt)
    if (key === 'websearch') {
      const tag = tags.find((t) => t.kind === 'web')
      if (!tag || typeof op.query !== 'string' || !op.query.trim() || op.query.length > 1200)
        throw Error('Select a search provider with /web and enter a short query.')
      const [server, tool] = JSON.parse(tag.id)
      if (server === 'responses' && this.searchWeb) return this.searchWeb(tool, op.query, signal)
      const row = this.connections.list().find((r) => r.id === server)
      if (row?.disabled || !row?.tools.includes(tool) || !/search/i.test(tool))
        throw Error('Select an available search tool.')
      const query = redact(op.query)
      await review({ connection: row.name, target: this.connections.target(server), tool, query }, row)
      signal.throwIfAborted()
      const { tools } = await this.connections.get(server)
      const schema = tools.find((t) => t.name === tool)?.inputSchema
      const field = ['query', 'q', 'search_query', 'searchQuery', 'term', 'text'].find((k) =>
        Object.hasOwn(schema?.properties || {}, k)
      )
      // Some search servers require the objective separately. Only reuse the reviewed query.
      const args = {}
      if (field) args[field] = query
      else if (schema?.properties?.search_queries?.type === 'array') args.search_queries = [query]
      else throw Error('This tool requires custom arguments. Select its connection with @ instead.')
      if (schema.required?.includes('objective') && schema.properties.objective?.type === 'string')
        args.objective = query
      if (schema.required?.some((k) => !Object.hasOwn(args, k)))
        throw Error('This tool requires custom arguments. Select its connection with @ instead.')
      return this.connections.call(server, tool, args, signal, progress)
    }
    if (key === 'mcp' || key === 'app') {
      const row = this.connections.list().find((r) => r.id === op.server)
      if (!row || !selected(tags, 'connection', op.server))
        throw Error('Select this connection in the composer first.')
      if (row.chatgpt && (row.disabled || !row.tools.includes(op.tool)))
        throw Error('Choose an enabled ChatGPT app and a listed tool.')
      if (key === 'app' && !row.app) throw Error('Use mcp for this selected server.')
      if (typeof op.tool !== 'string' || !op.tool) throw Error('Choose a listed tool.')
      await review(
        {
          connection: row.name,
          target: this.connections.target(row.id),
          tool: op.tool,
          arguments: op.arguments || {},
        },
        row
      )
      signal.throwIfAborted()
      return this.connections.call(row.id, op.tool, op.arguments, signal, progress)
    }
    const enabled =
      selected(tags, 'builtin', key) || (key === 'browser' && selected(tags, 'builtin', 'computer'))
    if (!Object.hasOwn(descriptions, key) || !enabled)
      throw Error('Select this tool in the composer first.')
    const reviewControl = async (details) => {
      await review(details)
      signal.throwIfAborted()
      if (this.controlStop?.begin(id, signal)) this.controlActive?.(id)
    }
    if (key === 'computer')
      return JSON.stringify(await this.computer.run(op, signal, reviewControl, preview))
    // Full access stays turn-scoped. A normal chat can open a public site with
    // approval, while a local development page stays locked to its own origin.
    const browserId = fullAccess ? signal : id
    if (op.newTab !== undefined && (op.action !== 'open' || typeof op.newTab !== 'boolean'))
      throw Error('Use newTab only when opening a URL.')
    const tab = this.browsers.tabFor(browserId, op.tab)
    const url = op.action === 'open' ? browserURL(op.url, true) : null
    const destination = url || (tab?.origin?.startsWith('http') ? new URL(tab.origin) : null)
    if (this.browsing === 'off') throw Error('Browser control is off in Settings.')
    if (this.browsing === 'local' && (!destination || !loopback(destination)))
      throw Error('Browser control is limited to local development sites in Settings.')
    if (
      destination &&
      this.blockedSites &&
      [...this.blockedSites].some(
        (host) => destination.hostname === host || destination.hostname.endsWith('.' + host)
      )
    )
      throw Error('This site is blocked in Browser settings.')
    const internet = this.browsing !== 'local' && (fullAccess || (url ? !loopback(url) : !!tab?.internet))
    if (url) op = { ...op, url: url.href }
    if (!internet && op.action === 'inspect' && tab && tab.loaded !== tab.version)
      op = { ...op, action: 'reload' }
    const origin = tab?.origin
    const target = tab?.input?.refs.get(op.ref)?.row
    if (op.ref !== undefined && !target) throw Error('Stale control ref. Inspect the page again.')
    const location = tab?.win?.webContents.getURL()
    await reviewControl({
      browser: op,
      ...(tab?.id && !op.newTab ? { tab: tab.id, title: tab.title } : {}),
      ...(target ? { control: target } : {}),
      origin,
      ...(internet && url
        ? { access: 'Internet browsing in an isolated session, including redirects.' }
        : {}),
      ...(op.action === 'screenshot'
        ? { share: 'Send the visible browser viewport to the selected model.' }
        : {}),
    })
    signal.throwIfAborted()
    if (
      !(url && op.newTab === true) &&
      (tab !== this.browsers.tabFor(browserId, op.tab) ||
        origin !== tab?.origin ||
        location !== tab?.win?.webContents.getURL())
    )
      throw Error('The browser changed during approval. Inspect the page again.')
    return this.browsers.run(browserId, op, signal, preview, internet, id)
  }
}
module.exports = { Toolkit }
