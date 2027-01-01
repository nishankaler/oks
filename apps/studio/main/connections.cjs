const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { validateServer } = require('./integrations.cjs')
const { appSetup } = require('./app-setup.cjs')
const { discover, toolText, resolveTool } = require('./mcp-tools.cjs')
const { env } = require('./environment.cjs')

function providerURL(url) {
  return !/(^|\.)chatgpt\.com\.?$/i.test(url.hostname)
}
const { providers, links, browserApps, appName, linkedApp, publicApp } = require('./shared/apps.cjs')
// Match the configured service, even after a rename. Never infer a logo from a user-supplied name.
const providerOrigins = new Map(Object.entries(providers).map(([name, url]) => [new URL(url).origin, name]))
const catalogURLs = new Set(Object.values(links).map((url) => new URL(url).href))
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
      .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(
        code ? 'OpenKey Studio is verifying your connection. You can close this tab.' : 'Sign-in cancelled.'
      )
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
    this.phoneRevisions = new Map()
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
          type: old.url ? (old.type === 'sse' ? 'sse' : 'http') : 'stdio',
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
          (existing.type === 'sse') === (config.type === 'sse') &&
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
      ({ id, name, app, account, source, url, type, command, tools = [], apps = [], disabled, watch }) => ({
        ...(type === 'sse' && { type }),
        disabled: !!disabled,
        watch: !!watch,
        events: this.events.get(id) || [],
        id,
        name,
        provider: app || (url ? providerOrigins.get(URL.parse(url)?.origin) : undefined),
        app,
        account,
        source,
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
  phoneRows() {
    return this.list().map(row => ({ ...row, phoneRevision: this.phoneRevisions.get(row.id) }))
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
      const url = new URL(links[name]).href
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
      // A saved client may have lost its provider session since the last tool call.
      const current = this.active.get(row.id)
      if (current?.client.signIn) await current.client.signIn(signal)
      if (current && !native && !browserApps[name]) {
        await this.refreshTools(row, current).catch(async () => {
          signal.throwIfAborted()
          if (this.active.get(row.id) !== current) return
          this.active.delete(row.id)
          await current.client.close().catch(() => {})
          this.changed?.()
        })
      }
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
      this.changed?.()
      return this.list().find((r) => r.id === row.id)
    } finally {
      this.linking.delete(name)
    }
  }
  importDisabled(configs) {
    const names = new Set(this.list().map((r) => r.name.toLowerCase()))
    let changed = false
    const rows = []
    for (const config of configs) {
      const name = config.name.toLowerCase()
      if (config.url && !providerURL(new URL(config.url))) continue
      if (names.has(name)) {
        const existing = this.rows.find((row) => row.name.toLowerCase() === name)
        const same =
          existing &&
          existing.url === config.url &&
          (existing.type || 'stdio') === (config.type || 'stdio') &&
          existing.command === config.command &&
          JSON.stringify(existing.args || []) === JSON.stringify(config.args || [])
        if (same && !existing.source && typeof config.source === 'string') {
          existing.source = config.source
          changed = true
        }
        continue
      }
      names.add(name)
      rows.push(config)
    }
    this.rows.push(
      ...rows.map(({ source, ...config }) => ({
        id: 'studio-' + randomUUID(),
        ...config,
        ...(typeof source === 'string' && source.length <= 100 && !/[\x00-\x1f]/.test(source) && { source }),
        tools: [],
        disabled: true,
      }))
    )
    if (rows.length || changed) this.save()
    return rows.length
  }
  async add(input, signal) {
    const name = input.name?.trim()
    if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) throw Error('Enter a connection name.')
    const { name: unused, ...config } = validateServer({ ...input, name: 'studio' })
    if (config.url && !providerURL(new URL(config.url))) throw Error('Use the provider’s MCP endpoint.')
    if (this.list().some((r) => r.name.toLowerCase() === name.toLowerCase()))
      throw Error('This connection already exists. Disconnect it first.')
    const row = { id: 'studio-' + randomUUID(), name, ...config }
    if (input.preset) {
      if (input.opRef || input.token || input.tokenEnv || !Array.isArray(input.values))
        throw Error('Use the fields provided for this app.')
      if (this.rows.some((saved) => saved.app === input.preset))
        throw Error('This app is already connected.')
      row.app = input.preset
      row.preset = true
      appSetup(row, input.values)
      if (input.values.length) row.secret = this.seal({ app: row.app, values: input.values })
    }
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
    const entry = await this.open(row, true, signal)
    try {
      signal?.throwIfAborted()
      this.save([...this.rows, row])
    } catch (error) {
      this.active.delete(row.id)
      await entry.client.close().catch(() => {})
      throw error
    }
    return this.list().find((r) => r.id === row.id)
  }
  async open(row, interactive = false, signal = new AbortController().signal, provider, challenge) {
    signal.throwIfAborted()
    if (this.unattended?.()) interactive = false
    if (this.pending.has(row.id)) return this.pending.get(row.id)
    const job = this.connect(row, interactive, signal, provider, challenge).finally(() =>
      this.pending.delete(row.id)
    )
    this.pending.set(row.id, job)
    return job
  }
  async connect(row, interactive, signal, provider, challenge) {
    const { Client, StreamableHTTPClientTransport, SSEClientTransport, StdioClientTransport } = this.sdk
    const access = interactive ? (operation) => operation() : require('./credentials.cjs').withoutPrompt
    const session = row.secret
      ? JSON.parse(access(() => this.storage.decryptString(Buffer.from(row.secret, 'base64'))))
      : {}
    const persist = () => {
      row.secret = access(() => this.seal(session))
      if (this.rows.includes(row)) this.save()
    }
    if (Object.hasOwn(browserApps, row.app)) {
      if (this.unattended?.()) throw Error('Open this app in Plugins to sign in through Chrome.')
      const old = this.active.get(row.id)
      if (old) await old.client.close()
      let entry
      entry = await require('./browser-app.cjs').connectBrowser({
        root: path.dirname(this.file),
        row,
        interactive,
        signal,
        onClose: () => {
          if (this.active.get(row.id) !== entry) return
          this.active.delete(row.id)
          this.changed?.()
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
    if (session.app && (session.app !== row.app || !row.preset))
      throw Error('Reconnect this app in Plugins.')
    const setup = row.preset ? appSetup(row, session.values) : null
    const anonymous = publicApp(row) && !row.secret && !row.tokenEnv
    let callback,
      verifier,
      transport,
      client,
      makeTransport,
      authorizing = false,
      stage = ''
    const opening = new AbortController()
    const cancel = () => {
      opening.abort()
      callback?.close()
      client?.close().catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (row.url) {
        if (interactive && !bearer && !anonymous && !setup) callback = await receiver()
        signal.throwIfAborted()
        if (callback) {
          // A dynamic registration is bound to the original loopback port.
          // Keep it for refresh only, then register the new callback on reauthorization.
          if (session.client) session.clientRedirect ??= session.redirect
          if (session.clientRedirect !== callback.url && !session.tokens?.refresh_token)
            delete session.client
          session.redirect = callback.url
        }
        let discovery
        const authProvider = {
          discoveryState: () => discovery,
          saveDiscoveryState: (state) => {
            discovery = state
          },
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
            session.clientRedirect = session.redirect
            // A new registration is only useful after the browser returns a grant.
            if (session.tokens) persist()
          },
          tokens: () => session.tokens,
          saveTokens: (value) => {
            session.tokens = value
            stage = 'saving the sign-in to this Mac'
            persist()
            stage = 'checking the available tools'
          },
          saveCodeVerifier: (v) => {
            verifier = v
          },
          codeVerifier: () => verifier,
          invalidateCredentials: (scope) => {
            if (['all', 'client'].includes(scope)) delete session.client
            if (['all', 'tokens'].includes(scope)) {
              delete session.tokens
              if (callback && session.clientRedirect !== callback.url) delete session.client
            }
            persist()
          },
          redirectToAuthorization: async (url) => {
            if (!callback) throw new this.sdk.UnauthorizedError()
            if (url.protocol !== 'https:' || !providerURL(url))
              throw Error('Unsupported authorization URL.')
            signal.throwIfAborted()
            stage = 'opening the sign-in page in your browser'
            await this.external(url.href, provider)
            authorizing = true
          },
        }
        const options = setup
          ? { requestInit: { headers: setup.headers } }
          : anonymous
            ? {}
            : bearer
              ? { requestInit: { headers: { Authorization: 'Bearer ' + bearer } } }
              : { authProvider }
        const Transport = row.type === 'sse' ? SSEClientTransport : StreamableHTTPClientTransport
        // Bound the wait for headers, not the lifetime of the event stream.
        const request = async (url, init) => {
          const pending = new AbortController()
          const timer = setTimeout(() => pending.abort(), init?.method === 'POST' ? 90000 : 30000)
          try {
            const response = await fetch(url, {
              ...init,
              ...(anonymous ? { credentials: 'omit', redirect: 'error' } : {}),
              ...(bearer || setup ? { redirect: 'error' } : {}),
              signal: AbortSignal.any([opening.signal, pending.signal, init?.signal].filter(Boolean)),
            })
            const entry = this.active.get(row.id)
            if (
              entry &&
              entry.client === client &&
              options.authProvider &&
              init?.method === 'POST' &&
              response.status === 401 &&
              new URL(url).origin === new URL(row.url).origin &&
              !session.tokens?.refresh_token
            ) {
              // A challenge may first appear on a write. Reauthorize separately so the
              // transport cannot repeat the original request after a browser round trip.
              entry.challenge = this.sdk.extractWWWAuthenticateParams(response)
              await response.body?.cancel()
              throw new this.sdk.UnauthorizedError()
            }
            return response
          } finally {
            clearTimeout(timer)
          }
        }
        makeTransport = () => new Transport(new URL(row.url), { ...options, fetch: request })
        transport = makeTransport()
        // Some providers reject unsigned initialization without an OAuth challenge.
        // Only pre-register when the provider explicitly advertises support. Otherwise
        // let the transport negotiate authentication during initialization or discovery.
        const serverUrl = new URL(row.url)
        if (callback && !challenge && !session.tokens?.access_token && catalogURLs.has(serverUrl.href)) {
          const timeout = AbortSignal.timeout(6000)
          const info = await this.sdk
            .discoverOAuthServerInfo(serverUrl, {
              fetchFn: (url, init) =>
                request(url, {
                  ...init,
                  signal: AbortSignal.any([timeout, init?.signal].filter(Boolean)),
                }),
            })
            .catch(() => undefined)
          signal.throwIfAborted()
          const metadata = info?.authorizationServerMetadata
          if (
            metadata?.authorization_endpoint?.startsWith('https://') &&
            metadata.registration_endpoint?.startsWith('https://') &&
            metadata.token_endpoint?.startsWith('https://')
          )
            discovery = info
        }
        if (callback && (discovery || challenge)) {
          stage = 'starting browser sign-in'
          await this.sdk.auth(authProvider, { serverUrl, fetchFn: request, ...challenge })
        }
      } else {
        transport = new StdioClientTransport({
          command: row.command,
          args: row.args,
          env: { PATH: env.PATH, ...setup?.env },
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
            if (notice.method === 'notifications/tools/list_changed') {
              const entry = this.active.get(row.id)
              if (entry?.client === client) {
                entry.stale = true
                this.refreshTools(row, entry).catch(() => {})
              }
            }
            if (row.watch) this.notify?.(row.name + ' · ' + notice.method)
            const rows = this.events.get(row.id) || []
            this.events.set(row.id, [{ method: notice.method, time: Date.now() }, ...rows].slice(0, 30))
          })
        await client.connect(transport, { timeout: 30000, signal })
        return discover(client, signal)
      }
      const finish = async () => {
        const code = await callback.promise
        signal.throwIfAborted()
        stage = 'verifying the browser sign-in'
        await transport.finishAuth(code)
        callback.close()
        callback = null
        authorizing = false
        await client?.close().catch(() => {})
        transport = makeTransport()
        return start()
      }
      // Only initialization and discovery can be resumed after authorization.
      // Never retry a dispatched tool call.
      const tools = authorizing
        ? await finish()
        : await start().catch((error) => {
            if (authorizing) return finish()
            throw error
          })
      signal.throwIfAborted()
      const old = this.active.get(row.id)
      client.onclose = () => {
        if (this.active.get(row.id)?.client !== client) return
        this.active.delete(row.id)
        this.changed?.()
      }
      // Expired sessions must be initialized again. Never replay a tool call
      // that may already have changed data at the provider.
      const entry = { client, tools }
      client.onerror = (error) => {
        if (error instanceof this.sdk.UnauthorizedError) entry.challenge ??= {}
        if (
          entry.challenge ||
          (error instanceof this.sdk.StreamableHTTPError &&
            (error.code === 401 || error.code === 403 || (transport.sessionId && error.code === 404)))
        ) {
          client.onclose()
          client.close().catch(() => {})
        }
      }
      this.active.set(row.id, entry)
      await old?.client.close().catch(() => {})
      this.storeTools(row, tools)
      return entry
    } catch (err) {
      await client?.close().catch(() => {})
      signal.throwIfAborted()
      if (['Sign-in cancelled.', 'Sign-in stopped.', 'Sign-in timed out.'].includes(err.message)) throw err
      if (stage)
        throw Object.assign(Error((provider || row.name) + ' could not connect while ' + stage + '.'), {
          retrySignIn: true,
        })
      if (anonymous)
        throw Error('Could not reach ' + row.app + '. Try again later or check your connection.')
      if (provider === 'Mobbin')
        throw Error(
          'Mobbin could not connect. Sign in to Mobbin in your browser, approve Studio access, then retry from Plugins.'
        )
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
      signal.removeEventListener('abort', cancel)
      callback?.close()
      callback = null
    }
  }
  storeTools(row, tools) {
    row.tools = tools.map((t) => t.name)
    row.apps = tools.filter((t) => t.ui).map((t) => t.name)
    if (!this.rows.includes(row)) return
    this.save()
    this.changed?.()
  }
  async refreshTools(row, entry) {
    if (entry.updating) return entry.updating
    entry.updating = (async () => {
      do {
        entry.stale = false
        const tools = await discover(entry.client)
        if (this.active.get(row.id) !== entry) throw Error('Reconnect this service in Plugins.')
        entry.tools = tools
      } while (entry.stale)
      this.storeTools(row, entry.tools)
      return entry
    })()
    try {
      return await entry.updating
    } catch (error) {
      entry.stale = true
      throw error
    } finally {
      entry.updating = null
    }
  }
  async get(id, refresh = false, signal, interactive = refresh) {
    signal?.throwIfAborted()
    if (this.unattended?.()) interactive = false
    if (this.chatgptApps?.has(id)) return this.chatgptApps.get(id, refresh, signal, interactive)
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Reconnect this service in Plugins.')
    if (row.disabled) throw Error('Enable this server in Settings first.')
    const entry = this.active.get(id)
    if (entry?.client.signIn && interactive) {
      await entry.client.signIn(signal || new AbortController().signal)
      return entry
    }
    if (!refresh && entry) return entry.stale || entry.updating ? this.refreshTools(row, entry) : entry
    return this.open(row, interactive, signal, row.app)
  }
  async call(id, tool, args, signal, onprogress, interactive = false, policy) {
    if (this.unattended?.()) interactive = false
    if (this.chatgptApps?.has(id)) return this.chatgptApps.call(id, tool, args, signal, interactive, policy)
    const entry = await this.get(id, false, signal, interactive)
    signal.throwIfAborted()
    if (this.active.get(id) !== entry || entry.stale || entry.updating)
      throw Error('The connection changed. Review its tools again.')
    const { client, tools } = entry
    const selected = resolveTool(tools, tool, args, policy)
    if (client.invoke) return client.invoke(tool, args || {}, signal)
    if (selected.method) {
      const result = await client[selected.method](args || {}, { signal, timeout: 30000 })
      // Never forward binary blobs as chat context.
      return JSON.stringify(result, (key, value) =>
        key === 'blob' || (key === 'data' && typeof value === 'string') ? '[binary omitted]' : value
      )
    }
    const result = await client
      .callTool({ name: tool, arguments: args || {} }, undefined, {
        signal,
        onprogress,
        timeout: 90000,
      })
      .catch(async (error) => {
        if (!interactive || !entry.challenge) throw error
        const row = this.rows.find((item) => item.id === id && !item.disabled)
        if (!row) throw error
        await this.open(row, true, signal, row.app, entry.challenge)
        throw Error(
          'Reconnected to ' +
            row.name +
            '. The previous action was not repeated. Check its status before trying again.'
        )
      })
    const content = toolText(result)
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
      this.phoneRevisions.set(id, randomUUID())
      return this.list()
    }
    const row = this.rows.find((r) => r.id === id)
    if (!row || this.pending.has(id)) throw Error('Connection unavailable or busy.')
    row.disabled = !row.disabled
    this.phoneRevisions.set(id, randomUUID())
    this.save()
    if (row.disabled) {
      const entry = this.active.get(id)
      this.active.delete(id)
      await entry?.client.close().catch(() => {})
    }
    return this.list()
  }
  async remove(id) {
    this.phoneRevisions.delete(id)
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
