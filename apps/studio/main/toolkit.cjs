const { WorkspaceTools } = require('./workspace-tools.cjs')
const { Computer, Browsers, descriptions, browserURL, loopback } = require('./control.cjs')
const { redact } = require('./stream.cjs')
const { selectionCheck, inferred } = require('./phone-plugins.cjs')
const { connectionLabel } = require('./automatic-connections.cjs')
const { toolPage, reviewPolicy } = require('./mcp-tools.cjs')
const { publicApp } = require('./shared/apps.cjs')
const { fetchWebpage } = require('./webfetch.cjs')

function selected(tags, kind, id) {
  return tags.some((tag) => tag.kind === kind && tag.id === id)
}
function selectedControl(tags, id) {
  return selected(tags, 'builtin', id) || (id === 'browser' && selected(tags, 'builtin', 'computer'))
}
function cachedTools(connections, row) {
  const entry = row.chatgpt ? connections.chatgptApps?.links.get(row.id) : connections.active?.get(row.id)
  if (!entry?.stale && !entry?.updating) return entry?.tools
}
function currentNote(cached, row) {
  return (
    cached?.id === row.id &&
    cached.name === row.name &&
    cached.app === row.app &&
    cached.length === row.tools.length &&
    cached.names.every((name, i) => row.tools[i] === name)
  )
}
function connectionNote(row, native) {
  const id = row.id
  const action = row.app ? 'app' : 'mcp'
  const use = native
    ? 'Use studio_tools to discover, then studio_' + action + ' with server ' + id + ' for both.'
    : 'Call tools then ' +
      action +
      ' with server and tool from the result. First send ' +
      JSON.stringify({ studio: 'tools', server: id }) +
      ', then ' +
      JSON.stringify({ studio: action, server: id, tool: 'NAME', arguments: {} }) +
      ' using the returned schema.'
  return (
    (row.app ? 'Selected app ' : 'Selected connection ') +
    row.name +
    '. ' +
    use +
    ' Tools: ' +
    row.tools.slice(0, 16).join(', ') +
    (row.tools.length > 16 ? '… Search for additional tools by name.' : '')
  )
}

class Toolkit extends WorkspaceTools {
  notes = new WeakMap()
  search = new WeakMap()

  constructor(dir, connections, integrations) {
    super(dir)
    this.connections = connections
    this.integrations = integrations
    this.browsers = new Browsers()
    this.computer = new Computer()
    this.appGrants = new (require('./app-grants.cjs').AppGrants)(dir)
    this.siteGrants = new (require('./site-grants.cjs').SiteGrants)(dir)
  }
  // Only warm local metadata. get() may start a server or refresh a stale catalog.
  prepare(tags, mode, text = '') {
    if (!['read', 'edit', 'full'].includes(mode)) return
    const ids = new Set(tags.filter((t) => t.kind === 'connection').map((t) => t.id))
    if (!ids.size) return
    const terms =
      text
        .slice(-400)
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g)
        ?.slice(-8) || []
    const until = performance.now() + 2
    for (const row of this.connections?.list() || []) {
      if (row.disabled || !ids.has(row.id)) continue
      if (performance.now() >= until) return
      const tools = cachedTools(this.connections, row)
      if (!tools) continue
      if (!currentNote(this.notes.get(tools), row)) {
        this.notes.set(tools, {
          id: row.id,
          name: row.name,
          app: row.app,
          length: row.tools.length,
          names: row.tools.slice(0, 16),
          native: connectionNote(row, true),
          text: connectionNote(row, false),
        })
      }
      for (const [i, tool] of tools.entries()) {
        if (i >= 16 && !terms.length) break
        if (performance.now() >= until) return
        const cached = this.search.get(tool)
        if (cached?.name === tool.name && cached.description === tool.description) continue
        const name = tool.name.toLowerCase()
        if (i >= 16 && !terms.some((term) => name.includes(term))) continue
        if (tool.description?.length > 8192) continue
        this.search.set(tool, {
          name: tool.name,
          description: tool.description,
          label: [tool.name, tool.description].join(' ').toLowerCase(),
        })
      }
    }
  }
  async context(tags, root, mode, strict = false, native = false) {
    const fullAccess = mode === 'full'
    const notes = []
    if (root)
      notes.push(
        'A folder without Git is not initialized by diff or worktrees list/create. Use worktrees with action init only when the user asks to set up Git.'
      )
    if (selectedControl(tags, 'browser') && !selected(tags, 'builtin', 'browser'))
      tags = [...tags, { kind: 'builtin', id: 'browser' }]
    for (const { kind, id } of tags) {
      if (kind === 'builtin' && id === 'calendar') {
        notes.push(
          'Use the available Mac Calendar tool only for explicit calendar requests. Read with calendar_events or the Apple events action. Save only with Apple addEvent. If access is not connected, offer Connect Calendar on the Mac and never invent events.'
        )
        continue
      }
      if (kind === 'builtin' && id === 'websearch') {
        if (mode !== 'edit' && !fullAccess) {
          notes.push(
            'websearch is unavailable in read-only mode. Ask the user to switch to default permissions.'
          )
          continue
        }
        const search = native
          ? 'call studio_websearch'
          : 'use {"studio":"websearch","query":"search terms"}'
        notes.push(
          'You have live web access. ' +
            search +
            ' first, without asking, whenever the answer depends on current or changing information (news, prices, weather, scores, releases, people, companies, laws, schedules), when you are not certain of a fact, or when the user asks you to look something up. Then read the best sources with webfetch and answer with the facts and their URLs. Never say you lack internet access. Never scrape search engines with shell commands.'
        )
        continue
      }
      if (kind === 'builtin' && id === 'webfetch') {
        notes.push(
          'Use webfetch with a public HTTP or HTTPS URL to read a page. Default asks before each domain; allow it for this chat when appropriate. Never fetch private or local addresses.'
        )
        continue
      }
      if (kind === 'builtin' && Object.hasOwn(descriptions, id)) {
        if (mode !== 'edit' && !fullAccess) {
          notes.push(
            id + ' is unavailable in read-only mode. Ask the user to switch to default permissions.'
          )
          continue
        }
        const instruction = native
          ? 'Use the studio_' + id + ' function. '
          : 'Use {"studio":"' + id + '","action":"..."} with action fields at top level. '
        notes.push(instruction + descriptions[id])
        if (id === 'computer' && !native)
          notes.push(
            'Use the same computer tool regardless of model name. For a known target, start with ' +
              '{"studio":"computer","action":"inspect","app":"BUNDLE_ID"}. ' +
              'For a requested button press, wait for inspection, then use ' +
              '{"studio":"computer","action":"press","app":"BUNDLE_ID","ref":"CURRENT_REF"}. ' +
              'Replace placeholders with actual values. Send one JSON action at a time. ' +
              'Use accessibility text for verification. Only request screenshots if needed and supported.'
          )
        if (!fullAccess)
          notes.push(
            id === 'computer'
              ? 'The user can approve background actions for a whole app. Mouse, keyboard and display actions are approved one at a time.'
              : 'Each action requires approval.'
          )
      } else if (kind === 'web') {
        const search = native
          ? 'call studio_websearch'
          : 'use {"studio":"websearch","query":"search terms"}'
        const [server, tool] = JSON.parse(id)
        if (server === 'responses' && this.searchWeb) {
          notes.push(
            'For public web research, ' +
              search +
              '. Studio will ask before sending each query to the selected search provider. Use webfetch to read public result pages. Cite the returned URLs. Never send secrets.'
          )
          continue
        }
        const row = this.connections.list().find((r) => r.id === server)
        if (row?.disabled || !row?.tools.includes(tool) || !/search/i.test(tool))
          throw Error('Choose a connected web search tool.')
        notes.push(
          'For public web research, ' +
            search +
            '. Use webfetch to read public result pages. Cite the returned URLs. Never send secrets. Selected search tool: ' +
            row.name +
            ' / ' +
            tool
        )
      } else if (kind === 'connection') {
        const row = this.connections.list().find((r) => r.id === id)
        if (!row || row.disabled) throw Error('Connection unavailable. Select it again in Plugins.')
        const cached = this.notes.get(cachedTools(this.connections, row))
        notes.push(currentNote(cached, row) ? cached[native ? 'native' : 'text'] : connectionNote(row, native))
        const studio = tags.find(tag => tag.kind === 'connection' && tag.id === id)?.robloxStudio
        if (studio && /^[a-f0-9-]{36}$/i.test(studio) && row.tools.includes('list_roblox_studios')) {
          notes.push(
            'GameDev targets Roblox Studio studio_id ' + studio +
              '. First list_roblox_studios and verify this window. Stop if unavailable. Discover the live tool schemas. Inspect the hierarchy before editing. Use Edit for persistent changes and Client or Server for playtests. Check output after tests and stop only tests you started. Preserve unrelated work. Ask before publishing, purchasing, granting permissions or discarding changes.'
          )
        }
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
  async list(query, tags, mode, signal, approve, options = {}) {
    signal.throwIfAborted()
    const validate = selectionCheck(tags)
    validate?.()
    const rows = []
    const q = query.trim().toLowerCase()
    const terms = q.match(/[\p{L}\p{N}]+/gu) || []
    // The text adapter asks for selected tools before acting. Include native
    // controls here as well as in the prompt, without requiring an MCP server.
    if (!options.server && (mode === 'edit' || mode === 'full')) {
      for (const [tool, description] of [
        ['websearch', 'Search the web and cite sources.'],
        ['webfetch', 'Read a public HTTP or HTTPS web page.'],
      ]) {
        if (!selected(tags, 'builtin', tool)) continue
        if (tool === 'websearch' && !this.searchChatGPTAvailable?.() && !this.searchWebAvailable?.())
          continue
        if (q && ![tool, description].some((value) => value.toLowerCase().includes(q))) continue
        rows.push({ tool, builtin: true, description })
      }
      for (const [tool, description] of Object.entries(descriptions)) {
        if (!selectedControl(tags, tool)) continue
        const name = tool === 'browser' ? 'web browser' : 'computer use'
        const words = q.split(/[^a-z0-9]+/).filter(Boolean)
        const aliases = tool === 'computer' ? ['computer', 'mac', 'desktop'] : ['browser']
        const named = words.some((word) => aliases.includes(word))
        if (q && !named && !name.includes(q) && !description.toLowerCase().includes(q)) continue
        rows.push({ tool, builtin: true, description })
      }
    }
    const servers = (this.connections?.list() || []).filter((row) =>
      !row.disabled && selected(tags, 'connection', row.id) && (!options.server || options.server === row.id)
    )
    const unavailable = []
    for (const row of servers) {
      const all = !q || [row.id, row.name, row.app].some((s) => s?.toLowerCase().includes(q))
      // Match "Notes recent documents" against the selected Notes server
      // and find_recent_documents. Never infer an unselected connection.
      const identity = [row.name, row.app].join(' ').toLowerCase()
      const words = terms.filter((term) => !identity.includes(term))
      const matches = (label) => all || label.includes(q) ||
        (terms.length > 1 && terms.length <= 16 && words.every((word) => label.includes(word)))
      // Recheck live clients on each iteration. Another connection can close
      // while a previous one is waiting for review.
      // ChatGPT sessions keep only selected tool metadata here. Calls still go through direct().
      const reconnect = !row.chatgpt && !this.connections.active.has(row.id)
      if (reconnect) {
        if (inferred(tags, row.id)) throw Error('Reconnect this service in Plugins.')
        if (mode !== 'edit' && mode !== 'full') continue
        if (
          !options.server &&
          !all &&
          !publicApp(row) &&
          row.tools.length &&
          !row.tools.some((t) => matches(t.toLowerCase()))
        )
          continue
        await approve(
          redact('Connect to ' + row.name + ' to list tools\n' + this.connections.target(row.id)),
          false, false, !!validate
        )
        signal.throwIfAborted()
      }
      validate?.()
      let entry
      try {
        entry = await this.connections.get(row.id, false, signal, reconnect)
      } catch (error) {
        signal.throwIfAborted()
        if (servers.length === 1 || error.name === 'AbortError' || /cancelled|declined|stopped/i.test(error.message))
          throw error
        // Only isolate catalog reads. Approval failures above still stop the
        // search, and no action is redirected to another provider.
        unavailable.push({ server: row.id, unavailable: true, note: 'Check this connection in Plugins.' })
        continue
      }
      signal.throwIfAborted()
      validate?.()
      for (const t of entry.tools) {
        if (!all) {
          // Schemas and permission decisions are always live.
          const cached = this.search.get(t)
          const label =
            cached?.name === t.name && cached.description === t.description
              ? cached.label
              : [t.name, t.description].join(' ').toLowerCase()
          if (!matches(label)) continue
        }
        rows.push({
          server: row.id,
          tool: t.name,
          ...(q || options.server
            ? { description: t.description?.slice(0, 240), arguments: t.inputSchema }
            : {}),
        })
      }
    }
    return toolPage(rows.concat(unavailable), q, options.offset)
  }
  async direct(id, op, tags, mode, signal, approve, preview, progress, policy) {
    const fullAccess = mode === 'full'
    if (mode !== 'edit' && !fullAccess)
      throw Error('Read only. Enable default permissions to use this tool.')
    signal.throwIfAborted()
    const validate = selectionCheck(tags)
    validate?.()
    if (validate) policy = { ...policy, validate }
    const key = op.studio
    const review = (details, row) =>
      approve(
        redact(JSON.stringify(details, null, 2)), false, false, !!row?.chatgpt || !!(row && validate),
        undefined, connectionLabel(row, details.tool)
      )
    if (key === 'websearch') {
      const tag = tags.find((t) => t.kind === 'web')
      if (!tag && selectedControl(tags, 'websearch')) {
        const failures = []
        if (this.searchChatGPTAvailable?.() && this.searchChatGPT) {
          try {
            return await this.searchChatGPT(op.query, signal)
          } catch (error) {
            if (signal.aborted || error?.name === 'AbortError') throw signal.reason || error
            failures.push(redact(error?.message || String(error)))
          }
        }
        const provider = this.searchWebAvailable?.()
        if (provider && this.searchWeb) {
          try {
            return await this.searchWeb(provider, op.query, signal)
          } catch (error) {
            if (signal.aborted || error?.name === 'AbortError') throw signal.reason || error
            failures.push(redact(error?.message || String(error)))
          }
        }
        if (failures.length) throw Error('Web search failed: ' + failures.join(' · '))
        throw Error('No web search backend is configured.')
      }
      if (!tag || typeof op.query !== 'string' || !op.query.trim() || op.query.length > 1200)
        throw Error('Select a search provider with /web and enter a short query.')
      const [server, tool] = JSON.parse(tag.id)
      if (server === 'responses' && this.searchWeb) return this.searchWeb(tool, op.query, signal)
      const row = this.connections.list().find((r) => r.id === server)
      if (row?.disabled || !row?.tools.includes(tool) || !/search/i.test(tool))
        throw Error('Select an available search tool.')
      const query = redact(op.query)
      const checked = reviewPolicy(cachedTools(this.connections, row), tool, policy)
      await review({ connection: row.name, target: this.connections.target(server), tool, query }, row)
      signal.throwIfAborted()
      const { tools } = await this.connections.get(server, false, signal, true)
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
      return this.connections.call(server, tool, args, signal, progress, true, checked)
    }
    if (key === 'mcp' || key === 'app') {
      const row = this.connections.list().find((r) => r.id === op.server)
      if (!row || !selected(tags, 'connection', op.server))
        throw Error('Select this connection in the composer first.')
      if (row.chatgpt && (row.disabled || !row.tools.includes(op.tool)))
        throw Error('Choose an enabled ChatGPT app and a listed tool.')
      if (row.disabled) throw Error('Enable this server in Settings first.')
      if (key === 'app' && !row.app) throw Error('Use mcp for this selected server.')
      if (typeof op.tool !== 'string' || !op.tool) throw Error('Choose a listed tool.')
      const automatic = inferred(tags, row.id)
      if (automatic && (!row.connected || !row.tools.includes(op.tool)))
        throw Error('Connection changed. Check Plugins and try again.')
      const studio = tags.find(tag => tag.kind === 'connection' && tag.id === op.server)?.robloxStudio
      if (studio && row.tools.includes('list_roblox_studios') && op.tool !== 'list_roblox_studios' &&
          op.arguments?.studio_id !== studio)
        throw Error('Use the Studio window selected in GameDev.')
      const tool = op.tool
      const args = structuredClone(op.arguments ?? {})
      // Both review and the subsequent live client lookup can yield. Recheck
      // the selection at both boundaries, including phone and automatic grants.
      const check = () => {
        policy?.validate?.()
        if (!selected(tags, 'connection', row.id)) throw Error('Select this connection in the composer first.')
      }
      const checked = reviewPolicy(cachedTools(this.connections, row), tool, { ...policy, validate: check })
      await review(
        {
          connection: row.name,
          target: this.connections.target(row.id),
          tool,
          arguments: args,
        },
        row
      )
      signal.throwIfAborted()
      check()
      return this.connections.call(row.id, tool, args, signal, progress, !automatic, checked)
    }
    if (!Object.hasOwn(descriptions, key) || !selectedControl(tags, key))
      throw Error('Select this tool in the composer first.')
    const reviewControl = async (details) => {
      await review(details)
      signal.throwIfAborted()
      if (this.controlStop?.begin(id, signal)) this.controlActive?.(id)
    }
    if (key === 'computer') {
      const reviewComputer = async (details) => {
        const target = details.computer
        if (!fullAccess && !this.appGrants.has(target, signal)) {
          const app = this.appGrants.eligible(target) && {
            app: target.app,
            name: this.computer.names.get(target.app) || target.app,
          }
          const command = redact(JSON.stringify(details, null, 2))
          const answer = await approve(command, false, false, false, app || undefined)
          if (app) this.appGrants.add(answer, app, signal)
        }
        signal.throwIfAborted()
        if (this.controlStop?.begin(id, signal)) this.controlActive?.(id)
      }
      return JSON.stringify(await this.computer.run(op, signal, reviewComputer, preview, progress))
    }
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
  webfetch(url, signal) {
    return fetchWebpage(url, signal)
  }
}
module.exports = { Toolkit }
