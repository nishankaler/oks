const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { validateServer } = require('./integrations.cjs')
const { env } = require('./environment.cjs')

function providerURL(url) {
  return !/(^|\.)chatgpt\.com\.?$/i.test(url.hostname)
}
const { providers, browserApps, appName, linkedApp, publicApp } = require('./shared/apps.cjs')
// Match the configured service, even after a rename. Never infer a logo from a user-supplied name.
const providerOrigins = new Map(Object.entries(providers).map(([name, url]) => [new URL(url).origin, name]))
// One short-lived loopback receiver per interactive sign-in. Never pass codes to the renderer.
async function receiver() {
  const state = randomUUID()
  const { promise, resolve, reject } = Promise.withResolvers()
  promise.catch(() => {})
  const server = http.createServer((req, res) => {
    const url = URL.parse(req.url, 'http://127.0.0.1')
    if (
      req.method !== 'GET' ||
      url?.pathname !== '/callback' ||
      url.searchParams.get('state') !== state ||
      req.headers.host !== '127.0.0.1:' + server.address()?.port
    ) {
      res.writeHead(400).end('Invalid sign-in request.')
      return
    }
    const code = url.searchParams.get('code')
    res
      .writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
      .end('Return to OpenKey Studio to finish connecting.')
    if (code) resolve(code)
    else reject(Error('Sign-in cancelled.'))
    server.close()
  })
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
  const timeout = setTimeout(() => reject(Error('Sign-in timed out.')), 180000)
  return {
    state,
    url: 'http://127.0.0.1:' + server.address().port + '/callback',
    promise,
    close() {
      clearTimeout(timeout)
      server.close()
      reject(Error('Sign-in stopped.'))
    },
  }
}
class Connections {
  constructor(dir, storage, external, sdk) {
    this.file = path.join(dir, 'studio-connections.json')
    this.storage = storage
    this.external = external
    this.sdk = sdk || require('../build/mcp.cjs')
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
    this.events = new Map()
    this.active = new Map()
    this.pending = new Map()
    this.linking = new Map()
  }
  save(rows = this.rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.rows = rows
  }
  // Import only definitions explicitly saved in this workspace. Starting a
  // server or opening provider sign-in always requires a later user action.
  migrate(library) {
    if (!library.data.servers.length) return
    const skipped = []
    for (const old of library.data.servers) {
      let config
      try {
        config = validateServer({
          ...old,
          type: old.url ? 'http' : 'stdio',
          args: JSON.stringify(old.args || []),
        })
        if (config.url && !providerURL(new URL(config.url))) throw Error('Use a direct endpoint.')
      } catch {
        skipped.push(old)
        continue
      }
      const original = config.name
      let count = 1,
        existing
      while ((existing = this.rows.find((r) => r.name.toLowerCase() === config.name.toLowerCase()))) {
        if (
          existing.url === config.url &&
          existing.command === config.command &&
          existing.tokenEnv === config.tokenEnv &&
          JSON.stringify(existing.args) === JSON.stringify(config.args)
        )
          break
        config.name = original + ' (' + ++count + ')'
      }
      if (existing) continue
      this.rows.push({ id: 'studio-' + randomUUID(), ...config, tools: [] })
    }
    if (skipped.length === library.data.servers.length) return
    this.save()
    library.data.servers = skipped
    library.save()
  }
  list() {
    const rows = this.rows.map(
      ({ id, name, app, account, url, command, tools = [], apps = [], disabled, watch }) => ({
        disabled: !!disabled,
        watch: !!watch,
        events: this.events.get(id) || [],
        id,
        name,
        provider: app || (url ? providerOrigins.get(URL.parse(url)?.origin) : undefined),
        app,
        account,
        url,
        command,
        tools,
        apps: disabled ? [] : apps.filter((tool) => tools.includes(tool)),
        connected: this.active.has(id),
      })
    )
    // ChatGPT selections are scoped to a signed-in session, never to the saved MCP file.
    return this.chatgptApps ? rows.concat(this.chatgptApps.rows()) : rows
  }
  target(id) {
    if (this.chatgptApps?.has(id)) return this.chatgptApps.target(id)
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Unknown connection.')
    return row.url || JSON.stringify([row.command, ...row.args])
  }
  seal(value) {
    if (
      !this.storage.isEncryptionAvailable() ||
      this.storage.getSelectedStorageBackend?.() === 'basic_text'
    )
      throw Error('Secure credential storage unavailable.')
    return this.storage.encryptString(JSON.stringify(value)).toString('base64')
  }
  async link(value, signal = new AbortController().signal) {
    const name = appName(value)
    if (!name) throw Error('Choose a supported app in Plugins.')
    if (this.linking.has(name)) throw Error(name + ' sign-in is already in progress.')
    signal.throwIfAborted()
    const controller = new AbortController()
    this.linking.set(name, controller)
    signal = AbortSignal.any([signal, controller.signal])
    try {
      const native = name === 'Vercel'
      const url = new URL(providers[name]).href
      const saved = this.rows.find((r) => linkedApp(r, name, url))
      if (saved?.disabled) throw Error('Enable ' + name + ' in Plugins first.')
      if (saved && this.pending.has(saved.id)) throw Error('Connection in progress.')
      const row = saved || {
        id: 'studio-' + randomUUID(),
        name: this.rows.some((r) => r.name.toLowerCase() === name.toLowerCase()) ? name + ' (app)' : name,
        app: name,
        url: native ? 'https://vercel.com/' : browserApps[name] || url,
      }
      if (!saved && this.rows.some((r) => r.name.toLowerCase() === row.name.toLowerCase()))
        throw Error('Rename the existing connection in Plugins first.')
      if (native || !this.active.has(row.id)) {
        try {
          await this.open(row, true, signal, name)
        } catch (error) {
          if (!saved && browserApps[name])
            await require('./browser-app.cjs').forget(path.dirname(this.file), row.id)
          throw error
        }
        if (!saved) {
          this.rows.push(row)
          try {
            this.save()
          } catch (error) {
            this.rows.pop()
            const entry = this.active.get(row.id)
            this.active.delete(row.id)
            await entry.client.close()
            if (browserApps[name])
              await require('./browser-app.cjs').forget(path.dirname(this.file), row.id)
            throw error
          }
        }
      }
      return this.list().find((r) => r.id === row.id)
    } finally {
      this.linking.delete(name)
    }
  }
  async add(input) {
    const name = input.name?.trim()
    if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) throw Error('Enter a connection name.')
    const { name: unused, ...config } = validateServer({ ...input, name: 'studio' })
    if (config.url && !providerURL(new URL(config.url))) throw Error('Use the provider’s MCP endpoint.')
    if (this.list().some((r) => r.name.toLowerCase() === name.toLowerCase()))
      throw Error('This connection already exists. Disconnect it first.')
    const row = { id: 'studio-' + randomUUID(), name, ...config }
    const vaultField = require('./one-password.cjs').reference(input, row.url)
    if (vaultField) row.secret = this.seal({ vaultField })
    if (input.token?.trim()) {
      if (
        !row.url?.startsWith('https://') ||
        input.tokenEnv ||
        /[\r\n]/.test(input.token) ||
        /^(openkey_p1|ok_live_p1)\./.test(input.token.trim())
      )
        throw Error('Use a provider token and an HTTPS endpoint.')
      row.secret = this.seal({ bearer: input.token.trim() })
    }
    await this.open(row, true)
    this.rows.push(row)
    this.save()
    return this.list().find((r) => r.id === row.id)
  }
  async open(row, interactive = false, signal = new AbortController().signal, provider) {
    if (this.pending.has(row.id)) return this.pending.get(row.id)
    const job = this.connect(row, interactive, signal, provider).finally(() => this.pending.delete(row.id))
    this.pending.set(row.id, job)
    return job
  }
  async connect(row, interactive, signal, provider) {
    const { Client, StreamableHTTPClientTransport, StdioClientTransport } = this.sdk
    const access = interactive ? (operation) => operation() : require('./credentials.cjs').withoutPrompt
    const session = row.secret
      ? JSON.parse(access(() => this.storage.decryptString(Buffer.from(row.secret, 'base64'))))
      : {}
    const persist = () => {
      row.secret = access(() => this.seal(session))
      if (this.rows.includes(row)) this.save()
    }
    if (Object.hasOwn(browserApps, row.app)) {
      const old = this.active.get(row.id)
      if (old) await old.client.close()
      let entry
      entry = await require('./browser-app.cjs').connectBrowser({
        root: path.dirname(this.file),
        row,
        interactive,
        signal,
        onClose: () => {
          if (this.active.get(row.id) === entry) this.active.delete(row.id)
        },
      })
      this.active.set(row.id, entry)
      row.tools = entry.tools.map((t) => t.name)
      if (this.rows.includes(row)) this.save()
      return entry
    }
    if (row.app === 'Vercel') {
      const { connectVercel } = require('./vercel.cjs')
      const entry = await connectVercel({
        session,
        persist,
        interactive,
        signal,
        open: (url) => this.external(url, 'Vercel'),
      })
      const old = this.active.get(row.id)
      this.active.set(row.id, entry)
      row.tools = entry.tools.map((t) => t.name)
      row.account = entry.account
      if (this.rows.includes(row)) this.save()
      await old?.client.close()
      return entry
    }
    const bearer = session.vaultField
      ? await require('./one-password.cjs').resolve(session.vaultField, row.url, signal)
      : session.bearer || (row.tokenEnv && env[row.tokenEnv])
    if (bearer && /^(openkey_p1|ok_live_p1)\./.test(bearer.trim()))
      throw Error('Use the service provider’s access token.')
    if (row.tokenEnv && !bearer) throw Error('Set ' + row.tokenEnv + ' before launching OpenKey Studio.')
    const anonymous = publicApp(row) && !row.secret && !row.tokenEnv
    let callback,
      verifier,
      transport,
      client,
      makeTransport,
      authorizing = false
    let signInSignal = signal
    const cancel = () => callback?.close()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (row.url) {
        if (interactive && !bearer && !anonymous) callback = await receiver()
        signal.throwIfAborted()
        if (callback) {
          if (session.redirect !== callback.url && !session.tokens) delete session.client
          session.redirect = callback.url
        }
        const authProvider = {
          redirectUrl: session.redirect,
          clientMetadata: {
            client_name: 'OpenKey Studio',
            redirect_uris: [session.redirect],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          },
          state: () => callback?.state,
          clientInformation: () => session.client,
          saveClientInformation: (value) => {
            session.client = value
            persist()
          },
          tokens: () => session.tokens,
          saveTokens: (value) => {
            session.tokens = value
            persist()
          },
          saveCodeVerifier: (v) => {
            verifier = v
          },
          codeVerifier: () => verifier,
          invalidateCredentials: (scope) => {
            if (['all', 'client'].includes(scope)) delete session.client
            if (['all', 'tokens'].includes(scope)) delete session.tokens
            persist()
          },
          redirectToAuthorization: async (url) => {
            if (!callback || url.protocol !== 'https:' || !providerURL(url))
              throw Error('Reconnect through the provider.')
            signal.throwIfAborted()
            await this.external(url.href, provider)
            authorizing = true
          },
        }
        const options = anonymous
          ? {}
          : bearer
            ? { requestInit: { headers: { Authorization: 'Bearer ' + bearer } } }
            : { authProvider }
        makeTransport = () =>
          new StreamableHTTPClientTransport(new URL(row.url), {
            ...options,
            fetch: (url, init) =>
              fetch(url, {
                ...init,
                ...(anonymous ? { credentials: 'omit', redirect: 'error' } : {}),
                ...(session.vaultField ? { redirect: 'error' } : {}),
                signal: AbortSignal.any(
                  [signInSignal, AbortSignal.timeout(30000), init?.signal].filter(Boolean)
                ),
              }),
          })
        transport = makeTransport()
      } else {
        transport = new StdioClientTransport({
          command: row.command,
          args: row.args,
          env: { PATH: env.PATH },
          stderr: 'ignore',
        })
      }
      const start = async () => {
        client = new Client(
          { name: 'openkey_studio', version: require('../package.json').version },
          {
            capabilities: {
              extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
            },
          }
        )
        for (const schema of this.sdk.events || [])
          client.setNotificationHandler(schema, (notice) => {
            if (row.watch) this.notify?.(row.name + ' · ' + notice.method)
            const rows = this.events.get(row.id) || []
            this.events.set(row.id, [{ method: notice.method, time: Date.now() }, ...rows].slice(0, 30))
          })
        await client.connect(transport, { timeout: 30000 })
      }
      try {
        await start()
      } catch (err) {
        if (!authorizing) throw err
        await transport.finishAuth(await callback.promise)
        authorizing = false
        transport = makeTransport()
        await start()
      }
      const tools = []
      let cursor
      const seen = new Set()
      const capabilities = client.getServerCapabilities?.()
      if (!capabilities || capabilities.tools)
        do {
          if (seen.has(cursor) || seen.size >= 100) throw Error('Invalid tool pagination.')
          seen.add(cursor)
          const page = await client.listTools({ cursor })
          tools.push(
            ...page.tools.map(({ name, description, inputSchema, _meta }) => ({
              name,
              description,
              inputSchema,
              ui: [
                _meta?.ui?.resourceUri,
                _meta?.['ui/resourceUri'],
                _meta?.['openai/outputTemplate'],
              ].find((uri) => typeof uri === 'string' && uri.startsWith('ui://') && uri.length <= 3000),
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
        expose(
          'readResource',
          'Read the text of a resource from this server',
          { uri: { type: 'string' } },
          ['uri']
        )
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
      if (!tools.length) throw Error('No tools returned.')
      signal.throwIfAborted()
      const old = this.active.get(row.id)
      client.onclose = () => {
        if (this.active.get(row.id)?.client === client) this.active.delete(row.id)
      }
      this.active.set(row.id, { client, tools })
      await old?.client.close().catch(() => {})
      row.tools = tools.map((t) => t.name)
      // Cache only names for discovery after restart. Reconnect and validate
      // the actual resource against a live tool when the user opens it.
      row.apps = tools.filter((t) => t.ui).map((t) => t.name)
      if (this.rows.includes(row)) this.save()
      return { client, tools }
    } catch (err) {
      await client?.close().catch(() => {})
      signal.throwIfAborted()
      if (['Sign-in cancelled.', 'Sign-in stopped.', 'Sign-in timed out.'].includes(err.message)) throw err
      if (anonymous)
        throw Error('Could not reach ' + row.app + '. Try again later or check your connection.')
      if (provider)
        throw Error(
          provider +
            ' could not authorize Studio. Retry or use Settings → MCP servers if this provider requires a registered client or token.'
        )
      throw Error(
        'Could not connect to ' +
          row.name +
          '. ' +
          (row.url
            ? 'Check the MCP URL and provider sign-in. If registration is restricted, use a provider access token.'
            : 'Check the executable, arguments and server output.')
      )
    } finally {
      // Stopping a later step in the chat must not disable the saved transport.
      signInSignal = undefined
      signal.removeEventListener('abort', cancel)
      callback?.close()
      callback = null
    }
  }
  async get(id, refresh = false) {
    if (this.chatgptApps?.has(id)) return this.chatgptApps.get(id, refresh)
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Reconnect this service in Plugins.')
    if (row.disabled) throw Error('Enable this server in Settings first.')
    if (!refresh && this.active.has(id)) return this.active.get(id)
    return this.open(row, refresh, undefined, row.app)
  }
  async call(id, tool, args, signal, onprogress) {
    if (this.chatgptApps?.has(id)) return this.chatgptApps.call(id, tool, args, signal)
    const { client, tools } = await this.get(id)
    const selected = tools.find((t) => t.name === tool)
    if (!selected) throw Error('Choose a listed tool.')
    if (client.invoke) return client.invoke(tool, args || {}, signal)
    if (selected.method) {
      signal.throwIfAborted()
      const result = await client[selected.method](args || {}, { signal, timeout: 30000 })
      // Never forward binary blobs as chat context.
      return JSON.stringify(result, (key, value) =>
        key === 'blob' || (key === 'data' && typeof value === 'string') ? '[binary omitted]' : value
      )
    }
    signal.throwIfAborted()
    const result = await client.callTool({ name: tool, arguments: args || {} }, undefined, {
      signal,
      onprogress,
      timeout: 90000,
    })
    const content = JSON.stringify(result.structuredContent ?? result.content)
    if (result.isError) throw Error(content.slice(0, 1200))
    return content
  }
  rename(id, name) {
    const row = this.rows.find((r) => r.id === id)
    const chatgpt = this.chatgptApps?.has(id)
    if (
      (!row && !chatgpt) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 80 ||
      /[\x00-\x1f]/.test(name)
    )
      throw Error('Enter a connection name.')
    if (this.list().some((r) => r.id !== id && r.name.toLowerCase() === name.trim().toLowerCase()))
      throw Error('Choose a unique name.')
    if (chatgpt) return this.chatgptApps.rename(id, name.trim())
    row.name = name.trim()
    this.save()
  }
  async toggle(id) {
    if (this.chatgptApps?.has(id)) {
      this.chatgptApps.toggle(id)
      return this.list()
    }
    const row = this.rows.find((r) => r.id === id)
    if (!row || this.pending.has(id)) throw Error('Connection unavailable or busy.')
    row.disabled = !row.disabled
    this.save()
    if (row.disabled) {
      const entry = this.active.get(id)
      this.active.delete(id)
      await entry?.client.close().catch(() => {})
    }
    return this.list()
  }
  async remove(id) {
    if (this.chatgptApps?.has(id)) return this.chatgptApps.remove(id)
    if (this.pending.has(id)) throw Error('Connection in progress.')
    if (!this.rows.some((row) => row.id === id)) return
    const entry = this.active.get(id)
    this.active.delete(id)
    this.events.delete(id)
    const row = this.rows.find((r) => r.id === id)
    await entry?.client.close().catch(() => {})
    if (Object.hasOwn(browserApps, row?.app))
      await require('./browser-app.cjs').forget(path.dirname(this.file), id)
    this.rows = this.rows.filter((r) => r.id !== id)
    this.save()
  }
  close() {
    this.chatgptApps?.clear()
    for (const controller of this.linking.values()) controller.abort()
    for (const { client } of this.active.values()) client.close().catch(() => {})
    this.active.clear()
  }
}
module.exports = { Connections, providers, receiver }
