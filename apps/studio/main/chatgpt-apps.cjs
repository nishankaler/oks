const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { resolveTool } = require('./mcp-tools.cjs')
const { setTimeout: delay } = require('node:timers/promises')

// Use only the hosted connector registration on the dedicated, signed-in app server.
// A directory listing, runtime installation and Studio selection are separate decisions.
const hosted = 'codex_apps'
const unavailable = 'ChatGPT app unavailable. Refresh your apps in Plugins.'
const identifier = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,191}$/
const install = /^https:\/\/chatgpt\.com\/apps\/(?:[A-Za-z0-9_-]+\/)?[A-Za-z0-9_-]+\/?$/
function clean(value, limit) {
  if (typeof value !== 'string') return ''
  return value
    .slice(0, limit)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
// Keep protocol metadata, tokens and binary attachments out of chat and history.
function publicData(key, value) {
  if (
    /^(_meta|authorization|cookie|set-cookie|token|password|secret|(?:access|refresh|id)_?token|api_?key|client_?secret)$/i.test(
      key
    )
  )
    return undefined
  if (key === 'blob' || (key === 'data' && typeof value === 'string' && value.length > 8192))
    return '[binary omitted]'
  if (typeof value === 'string')
    return value
      .replace(/\b(?:Bearer\s+|sk-|ok_live_p1\.|openkey_p1\.)[\w./+=-]+/gi, '[hidden]')
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[hidden]')
  return value
}
async function request({ rpc, threadId, signal }, method, params) {
  signal.throwIfAborted()
  const invoke = method === 'mcpServer/tool/call'
  try {
    const result = await rpc.request(
      method,
      { threadId, ...params },
      {
        signal,
        timeout: invoke || (method === 'app/list' && !params.cursor) ? 90000 : 30000,
      }
    )
    signal.throwIfAborted()
    return result
  } catch {
    signal.throwIfAborted()
    // RPC error data can include provider diagnostics and sign-in details.
    throw Error(invoke ? 'ChatGPT app call failed. Check the app before retrying.' : unavailable)
  }
}
async function pages(context, method, params = {}) {
  const rows = []
  const seen = new Set()
  // The public app directory exceeds 5,000 entries. Keep discovery bounded
  // separately from per-connector tool inventories and discard heavy metadata.
  const directory = method === 'app/list'
  const limit = directory ? 20000 : 5000
  let cursor = null
  do {
    if (seen.has(cursor) || seen.size >= limit / 100) throw Error(unavailable)
    seen.add(cursor)
    const page = await request(context, method, {
      ...params,
      cursor,
      limit: 100,
      ...(method === 'app/list' && !cursor ? { forceRefetch: true } : {}),
    })
    if (!Array.isArray(page?.data) || rows.length + page.data.length > limit) throw Error(unavailable)
    for (const row of page.data) {
      if (!directory) rows.push(row)
      else {
        const { id, name, description, installUrl, isAccessible, isEnabled } = row || {}
        rows.push({ id, name, description, installUrl, isAccessible, isEnabled })
      }
    }
    cursor = page.nextCursor
    if (cursor != null && (typeof cursor !== 'string' || !cursor || cursor.length > 4096))
      throw Error(unavailable)
  } while (cursor)
  return rows
}
async function installed(context, selected) {
  const result = await request(context, 'app/installed', { forceRefresh: true })
  if (!Array.isArray(result?.apps) || result.apps.length > 5000) throw Error(unavailable)
  const callable = new Set()
  const seen = new Set()
  for (const app of result.apps) {
    if (typeof app?.id !== 'string' || seen.has(app.id)) throw Error(unavailable)
    seen.add(app.id)
    // A disabled app or a malformed status isn't an invitation to sign in.
    if (app.id === selected && (app.enabled !== true || typeof app.callable !== 'boolean'))
      throw Error(unavailable)
    if (app.enabled === true && app.callable === true) callable.add(app.id)
  }
  return callable
}
async function toolsFor(context, connectorId) {
  const servers = await pages(context, 'mcpServerStatus/list', {
    serverName: hosted,
    connectorId,
    detail: 'toolsAndAuthOnly',
  })
  const [server] = servers
  if (
    servers.length !== 1 ||
    server?.name !== hosted ||
    server.environmentId != null ||
    server.pluginId != null ||
    server.toolsError != null ||
    server.runtimeStatus !== 'connected' ||
    (server.httpOrigin != null && server.httpOrigin !== 'https://chatgpt.com')
  )
    throw Error(unavailable)
  const tools = []
  for (const [name, tool] of Object.entries(server.tools || {})) {
    const meta = tool?._meta
    const visibility = meta?.ui?.visibility
    // Repeat the server's filter locally. Reject missing or contradictory connector IDs,
    // and never dispatch a different wire name from the one the user reviewed.
    if (
      tool?.name !== name ||
      !/^[A-Za-z0-9_./:-]{1,256}$/.test(name) ||
      publicData('', name) !== name ||
      (meta?.connector_id ?? meta?.connectorId) !== connectorId ||
      (meta.connector_id !== undefined && meta.connector_id !== connectorId) ||
      (meta.connectorId !== undefined && meta.connectorId !== connectorId) ||
      (visibility != null && (!Array.isArray(visibility) || !visibility.includes('model'))) ||
      !tool.inputSchema ||
      typeof tool.inputSchema !== 'object' ||
      Array.isArray(tool.inputSchema)
    )
      continue
    tools.push({
      name,
      description: clean(publicData('', tool.description), 1000),
      inputSchema: JSON.parse(JSON.stringify(tool.inputSchema, publicData)),
    })
  }
  if (!tools.length || tools.length > 2500) throw Error(unavailable)
  return tools
}
class ChatGPTApps {
  constructor({ server, openExternal, changed, dir, owner }) {
    this.owner = owner
    this.file = dir && path.join(dir, 'linked-chatgpt-apps.json')
    this.server = server
    this.openExternal = openExternal
    this.changed = changed
    this.clear()
  }
  clear() {
    this.restored = false
    this.session?.abort()
    this.session = new AbortController()
    this.rpc = null
    this.directory = new Map()
    this.links = new Map()
    this.loading = null
  }
  async context(signal, refresh = false) {
    signal.throwIfAborted()
    let rpc, threadId
    try {
      rpc = await this.server()
      signal.throwIfAborted()
      threadId = await rpc.openThread()
      if (typeof threadId !== 'string' || !threadId) throw Error(unavailable)
    } catch {
      signal.throwIfAborted()
      this.clear()
      throw Error('Reconnect ChatGPT in Plugins.')
    }
    signal.throwIfAborted()
    if (this.rpc && rpc !== this.rpc) {
      this.clear()
      if (!refresh) throw Error(unavailable)
      signal = this.session.signal
    }
    this.rpc = rpc
    return { rpc, threadId, signal }
  }
  list() {
    return Array.from(this.directory.values(), ({ url, connectionId, ...app }) => ({
      ...app,
      canInstall: !!url,
      connected: !!connectionId,
      ...(connectionId ? { connectionId } : {}),
    }))
  }
  async refresh() {
    const loading = (this.loading ??= this.load())
    try {
      return await loading
    } finally {
      if (loading === this.loading) this.loading = null
    }
  }
  async load() {
    const context = await this.context(this.session.signal, true)
    const rows = await pages(context, 'app/list')
    const callable = await installed(context)
    context.signal.throwIfAborted()
    const directory = new Map()
    for (const row of rows) {
      const id = row?.id
      if (typeof id !== 'string' || !identifier.test(id) || publicData('', id) !== id) continue
      if (directory.has(id)) throw Error(unavailable)
      const url = row.installUrl
      directory.set(id, {
        id,
        name: clean(publicData('', row.name), 68) || id.slice(0, 68),
        description: clean(publicData('', row.description), 600),
        available: row.isAccessible === true && row.isEnabled === true && callable.has(id),
        url: typeof url === 'string' && url.length <= 512 && install.test(url) ? url : null,
      })
    }
    for (const { id, connectorId } of this.links.values()) {
      const app = directory.get(connectorId)
      if (app?.available) app.connectionId = id
      else this.remove(id)
    }
    this.directory = directory
    return this.list()
  }
  async open(id) {
    const url = this.directory.get(id)?.url
    if (!url) throw Error('Choose an app with a ChatGPT install link.')
    try {
      await this.openExternal(url)
    } catch {
      throw Error('Could not open the ChatGPT app directory.')
    }
  }
  async connect(id, signal) {
    const existing = this.directory.get(id)?.connectionId
    if (!existing) return this.link(id, signal, true)
    await this.get(existing, true, signal, true)
    return this.rows().find((row) => row.id === existing)
  }
  async ensureInstalled(context, id, interactive) {
    const app = this.directory.get(id)
    if (app?.available && (await installed(context, id)).has(id)) return false
    if (!interactive || !app?.url) throw Error(unavailable)
    const timeout = AbortSignal.timeout(180000)
    const pending = AbortSignal.any([context.signal, timeout])
    pending.throwIfAborted()
    await this.open(id)
    try {
      const setup = { ...context, signal: pending }
      for (;;) {
        // Check only installation status while the user signs in. The full
        // directory and the selected connector's tool scopes still need verification.
        if ((await installed(setup, id)).has(id)) {
          await this.refresh()
          pending.throwIfAborted()
          if (this.directory.get(id)?.available) return true
        }
        await delay(2500, undefined, { signal: pending })
      }
    } catch (error) {
      if (timeout.aborted) throw Error('Sign-in timed out. Check your ChatGPT account and try again.')
      throw error
    }
  }
  has(id) {
    return this.links.has(id)
  }
  rows() {
    return Array.from(this.links.values(), ({ id, connectorId, name, disabled, tools }) => ({
      id,
      connectorId,
      name,
      chatgpt: true,
      connected: !disabled,
      disabled,
      tools: tools.map((tool) => tool.name),
      apps: [],
      watch: false,
      events: [],
    }))
  }
  target(id) {
    const app = this.directory.get(this.links.get(id)?.connectorId)
    if (!app) throw Error(unavailable)
    return 'ChatGPT · ' + app.name + ' (' + app.id + ')'
  }
  // Only the explicit bulk action persists a selection. A saved reference is
  // never a grant. Recheck account, directory, installation and tools on launch.
  selection() {
    const owner = this.owner?.()
    if (!owner || !this.file) return new Map()
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (saved.owner !== owner) return new Map()
      return new Map(saved.apps.filter(([key, id]) =>
        typeof key === 'string' && identifier.test(key) &&
        typeof id === 'string' && /^chatgpt-[a-f0-9-]{36}$/.test(id)))
    } catch {
      return new Map()
    }
  }
  saveSelection(apps) {
    const owner = this.owner?.()
    if (!this.file || !owner) return
    if (!apps.size) return fs.rmSync(this.file, { force: true })
    const temp = this.file + '.' + randomUUID()
    try {
      fs.writeFileSync(temp, JSON.stringify({ owner, apps: [...apps] }), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, this.file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  forget(key) {
    const apps = this.selection()
    if (apps.delete(key)) this.saveSelection(apps)
  }
  async restore() {
    if (this.restored || !this.owner?.()) return
    this.restored = true
    const saved = this.selection()
    if (!saved.size) return
    const signal = this.session.signal
    await this.refresh()
    signal.throwIfAborted()
    await this.connectAvailable(signal, saved)
  }
  async linkAll(signal = this.session.signal) {
    const session = this.session.signal
    const result = await this.connectAvailable(signal)
    session.throwIfAborted()
    signal.throwIfAborted()
    this.saveSelection(new Map(this.rows().filter(row => row.connected).map(row => [row.connectorId, row.id])))
    return result
  }
  // The batch operates only on the current account's already enabled apps.
  // One installed inventory per batch, with no browser prompts or new grants.
  async connectAvailable(signal = this.session.signal, saved) {
    const pending = [...this.directory.values()].filter((app) => app.available && !app.connectionId && (!saved || saved.has(app.id)))
    if (!pending.length) return { connected: 0, skipped: 0 }
    const context = await this.context(AbortSignal.any([signal, this.session.signal]))
    const eligible = await installed(context)
    const ready = []
    let next = 0
    const worker = async () => {
      while (next < pending.length) {
        context.signal.throwIfAborted()
        const app = pending[next++]
        if (!eligible.has(app.id)) continue
        try {
          const tools = await toolsFor(context, app.id)
          ready.push({ app, tools })
        } catch {
          context.signal.throwIfAborted()
          // One provider going offline must not prevent the rest from linking.
        }
      }
    }
    await Promise.all([worker(), worker()])
    context.signal.throwIfAborted()
    let connected = 0
    for (const { app, tools } of ready) {
      if (this.directory.get(app.id) !== app || app.connectionId || !app.available) continue
      const id = saved?.get(app.id)
      if (saved && (this.selection().get(app.id) !== id || this.links.has(id))) continue
      this.attach(app, tools, id)
      connected++
    }
    if (connected) this.changed?.()
    return { connected, skipped: pending.length - connected }
  }
  attach(app, tools, id = 'chatgpt-' + randomUUID()) {
    const connectorId = app.id
    this.links.set(id, {
      id,
      connectorId,
      name: app.name + ' (ChatGPT)',
      disabled: false,
      controller: new AbortController(),
      tools,
    })
    app.connectionId = id
  }
  async link(connectorId, signal = this.session.signal, interactive = false) {
    signal.throwIfAborted()
    const selected = this.directory.get(connectorId)
    if (!selected || (!selected.available && !interactive)) throw Error(unavailable)
    if (!selected.connectionId) {
      const context = await this.context(AbortSignal.any([this.session.signal, signal]))
      await this.ensureInstalled(context, connectorId, interactive)
      const app = this.directory.get(connectorId)
      if (!app?.available) throw Error(unavailable)
      const tools = await toolsFor(context, connectorId)
      context.signal.throwIfAborted()
      if (app !== this.directory.get(connectorId) || !app.available) throw Error(unavailable)
      if (!app.connectionId) this.attach(app, tools)
    }
    return this.rows().find((row) => row.connectorId === connectorId)
  }
  remove(id) {
    const link = this.links.get(id)
    if (!link) return
    this.forget(link.connectorId)
    link.controller.abort()
    this.links.delete(id)
    delete this.directory.get(link.connectorId).connectionId
  }
  rename(id, name) {
    this.links.get(id).name = name
  }
  toggle(id) {
    const link = this.links.get(id)
    if (!link.disabled) this.forget(link.connectorId)
    link.controller.abort()
    link.controller = new AbortController()
    link.disabled = !link.disabled
  }
  async inspect(link, signal, interactive) {
    const combined = AbortSignal.any([this.session.signal, link.controller.signal, signal].filter(Boolean))
    const context = await this.context(combined)
    try {
      const restored = await this.ensureInstalled(context, link.connectorId, interactive)
      const tools = await toolsFor(context, link.connectorId)
      combined.throwIfAborted()
      link.tools = tools
      if (restored) this.changed?.()
      return context
    } catch (error) {
      combined.throwIfAborted()
      this.directory.get(link.connectorId).available = false
      this.remove(link.id)
      this.changed?.()
      throw error
    }
  }
  async get(id, refresh = false, signal, interactive = false) {
    const link = this.links.get(id)
    if (!link || link.disabled) throw Error(unavailable)
    if (refresh) await this.inspect(link, signal, interactive)
    return { tools: link.tools }
  }
  async call(id, tool, args, signal, interactive = false, policy) {
    const link = this.links.get(id)
    if (!link || link.disabled || !link.tools.some((t) => t.name === tool))
      throw Error('Choose a listed ChatGPT app tool.')
    if (args != null && (typeof args !== 'object' || Array.isArray(args)))
      throw Error('Invalid tool input.')
    const context = await this.inspect(link, signal, interactive)
    resolveTool(link.tools, tool, args, policy, unavailable)
    const result = await request(context, 'mcpServer/tool/call', {
      server: hosted,
      tool,
      arguments: args ?? {},
    })
    if (result?.isError || !Array.isArray(result?.content))
      throw Error('ChatGPT app call failed. Check the app before retrying.')
    return JSON.stringify(result.structuredContent ?? result.content, publicData)
  }
}
module.exports = { ChatGPTApps }
