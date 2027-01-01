const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { ChatGPTServer, findCodex, loginFailure, supportsIsolation } = require('./chatgpt-rpc.cjs')
const { completeChatGPT } = require('./chatgpt-turn.cjs')
const { declaredSpecs } = require('./shared/model-specs.cjs')
const { chatEffortNames } = require('./shared/effort.cjs')
const { redact } = require('./stream.cjs')

const clean = (s, n = 100) =>
  typeof s === 'string'
    ? redact(s)
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
        .slice(0, n)
        .trim()
    : ''
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)
function usageWindow(w) {
  if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent) || w.usedPercent < 0)
    return null
  const reset = count(w.resetsAt)
  return {
    remaining: Math.max(0, 100 - w.usedPercent),
    minutes: count(w.windowDurationMins) || null,
    resetsAt: reset && reset < 8640000000000 ? reset * 1000 : null,
  }
}
function limitsFrom({ rateLimits, rateLimitsByLimitId } = {}) {
  const rows = new Map()
  function add(l, key) {
    if (!l) return
    const id = clean(l.limitId || key) || 'codex'
    const windows = [usageWindow(l.primary), usageWindow(l.secondary)].filter(Boolean)
    if (!windows.length) return
    rows.set(id, { id, name: clean(l.limitName) || (id === 'codex' ? 'Codex' : id), windows })
  }
  add(rateLimits)
  for (const [key, value] of Object.entries(rateLimitsByLimitId || {}).slice(0, 50)) add(value, key)
  return [...rows.values()].sort((a, b) => Number(b.id === 'codex') - Number(a.id === 'codex'))
}
function summaryFrom(data) {
  const lifetime = count(data?.summary?.lifetimeTokens),
    peak = count(data?.summary?.peakDailyTokens)
  return lifetime === null && peak === null ? null : { lifetime, peak }
}
function identify({ account, userId } = {}, pending = false) {
  if (account?.type !== 'chatgpt') return null
  const email = clean(account.email, 240),
    workspace = clean(account.workspaceName)
  const key = clean(userId, 300) || email
  if (!key && pending) return null
  if (!key) throw Error('Could not identify this ChatGPT account. Update Codex and retry.')
  // Model ids are account-bound so saved chats and schedules cannot silently
  // switch to another user or workspace after a new login.
  const id = createHash('sha256')
    .update(JSON.stringify([key, workspace]))
    .digest('hex')
    .slice(0, 20)
  const plan = clean(account.planType, 54)
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
  return { id, email, workspace, plan: plan === 'Unknown' ? '' : plan }
}
async function readAfterLogin(server, signal) {
  // A matching completion and a readable profile are separate events. Only
  // retry missing account data, never a refusal or a different login method.
  for (const ms of [0, 100, 250, 500, 1000, 1500]) {
    if (ms) await delay(ms, undefined, { signal })
    signal.throwIfAborted()
    const result = await server.request('account/read', { refreshToken: false }, { signal })
    if (result?.account && result.account.type !== 'chatgpt') break
    const account = identify(result, true)
    if (account) return account
  }
  throw Error('Codex finished sign-in but Studio couldn’t verify the account. Try again or update Codex.')
}
async function modelsFor(server, account, signal) {
  const rows = new Map()
  // Codex can override the catalog's default. Read it once during discovery,
  // never on the critical path of an individual model request.
  const configured = server.local
    ? server.request('config/read', {}, { signal, timeout: 1500 }).then(
        (r) => r.config?.model_reasoning_effort,
        () => undefined
      )
    : undefined
  let cursor
  const seen = new Set()
  do {
    if (seen.has(cursor) || seen.size >= 30)
      throw Error('ChatGPT returned an incomplete model list. Retry in Settings.')
    seen.add(cursor)
    const page = await server.request(
      'model/list',
      { includeHidden: false, limit: 100, ...(cursor ? { cursor } : {}) },
      { signal }
    )
    for (const item of Array.isArray(page?.data) ? page.data : []) {
      const model = item?.model || item?.id
      if (
        item?.hidden ||
        typeof model !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,159}$/.test(model) ||
        redact(model) !== model
      )
        continue
      const id = 'chatgpt-' + account.id + '-' + model
      if (rows.has(id)) continue
      rows.set(id, {
        id,
        model,
        protocol: 'chatgpt',
        ...(server.local && { local: true }),
        base: 'https://chatgpt.com',
        label: 'ChatGPT' + (account.plan ? ' · ' + account.plan : ''),
        specs: declaredSpecs(item),
        recommended: item.isDefault === true,
        images: item.inputModalities?.includes('image') === true,
        priority:
          Array.isArray(item.serviceTiers) && item.serviceTiers.some((tier) => tier?.id === 'priority'),
        ultrafast:
          Array.isArray(item.serviceTiers) && item.serviceTiers.some((tier) => tier?.id === 'ultrafast'),
        efforts: (Array.isArray(item.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [])
          .map((e) => e.reasoningEffort)
          .filter((s) => s !== 'default' && Object.hasOwn(chatEffortNames, s)),
        defaultEffort: item.defaultReasoningEffort,
      })
    }
    cursor = page.nextCursor
  } while (typeof cursor === 'string' && cursor)
  const override = await configured
  for (const row of rows.values()) {
    const level = override || row.defaultEffort
    if (row.efforts.includes(level)) row.defaultEffort = level
    else delete row.defaultEffort
  }
  return [...rows.values()].sort((a, b) => Number(b.recommended) - Number(a.recommended))
}
function authAddress(address) {
  try {
    const url = new URL(address)
    if (
      !['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw Error()
    for (const value of url.searchParams.getAll('redirect_uri')) {
      const target = new URL(value)
      if (
        target.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
        target.username ||
        target.password ||
        !target.port
      )
        throw Error()
    }
    return url.href
  } catch {
    throw Error('Codex returned an invalid ChatGPT sign-in link.')
  }
}
async function login(server, open, signal, onDeviceCode) {
  // Use Codex's standard browser callback. The hosted success page is a
  // handoff to another desktop app and cannot return the user to Studio.
  const type = onDeviceCode ? 'chatgptDeviceCode' : 'chatgpt'
  const result = await server.request('account/login/start', { type })
  if (typeof result?.loginId !== 'string' || !result.loginId || result.type !== type)
    throw Error('Could not start ChatGPT sign-in.')
  const loginId = result.loginId
  try {
    signal.throwIfAborted()
    // Only Codex handles the OAuth exchange. The paired client may see
    // the user-facing code, never the login identifier or a callback URL.
    if (onDeviceCode && (result.verificationUrl !== 'https://auth.openai.com/codex/device' ||
        typeof result.userCode !== 'string' || !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(result.userCode)))
      throw Error('Codex returned invalid device sign-in instructions.')
    const url = onDeviceCode ? undefined : authAddress(result.authUrl)
    await new Promise((resolve, reject) => {
      const stop = () => finish(Error('ChatGPT sign-in stopped.'))
      const abort = () => finish(signal.reason)
      const notice = (method, p) => {
        if (method === 'account/login/completed' && p?.loginId === loginId)
          finish(p.success === true ? null : loginFailure(p.error))
      }
      function finish(error) {
        signal.removeEventListener('abort', abort)
        clearTimeout(timer)
        server.off('notification', notice)
        server.off('stopped', stop)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(
        () => finish(Error('ChatGPT sign-in expired. Try signing in again.')),
        300000
      )
      server.on('notification', notice)
      server.once('stopped', stop)
      signal.addEventListener('abort', abort, { once: true })
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          return onDeviceCode ? onDeviceCode(result.userCode) : open(url)
        })
        .catch(() => finish(Error('Could not open your browser for ChatGPT.')))
    })
  } catch (error) {
    await server.request('account/login/cancel', { loginId }, { timeout: 4000 }).catch(() => {})
    throw error
  }
}

class ChatGPTAccount {
  constructor({
    dir,
    codexHome,
    openExternal,
    notify = () => {},
    clearApps = () => {},
    runtimes,
    executable = () => findCodex() || runtimes?.find('codex'),
    createServer = (opts) => new ChatGPTServer(opts),
  }) {
    this.file = path.join(dir, 'chatgpt-enabled')
    this.optOut = path.join(dir, 'chatgpt-local-disabled')
    this.codexHome = codexHome
    this.local = false
    this.dir = dir
    this.open = openExternal
    this.notify = notify
    this.clearApps = clearApps
    this.executable = executable
    this.runtimes = runtimes
    this.create = createServer
    this.enabled = fs.existsSync(this.file)
    this.sessionOnly = false
    this.offerSession = !this.enabled
    this.rows = []
    this.servers = new Map()
    this.limits = []
    this.state = 'idle'
    this.epoch = 0
  }
  list() {
    return this.rows
  }
  status() {
    const { email, workspace, plan } = this.account || {}
    return {
      installed: !!this.executable(),
      downloadSize: this.runtimes?.size('codex') || 0,
      progress: this.progress,
      codexVersion: this.codexVersion,
      state: this.state,
      connected: !!this.account,
      enabled: this.enabled,
      local: this.local,
      canDiscover: !!this.codexHome && fs.existsSync(this.codexHome),
      sessionOnly: this.sessionOnly,
      offerSession: this.offerSession,
      email,
      workspace,
      plan,
      limits: this.limits,
      summary: this.summary || null,
      updated: this.updated || null,
      message: this.message || '',
      models: this.rows.map(({ id, model, protocol, efforts, defaultEffort, priority, ultrafast, specs }) => ({
        id,
        model,
        protocol,
        efforts,
        defaultEffort,
        priority,
        ultrafast,
        specs,
      })),
    }
  }
  emit(state = this.state, message = this.message, modelsChanged = false) {
    this.state = state
    this.message = message
    this.notify(this.status(), modelsChanged)
  }
  server(apps = false) {
    if (apps && (this.sessionOnly || this.local))
      throw Error('ChatGPT apps require a Studio sign-in saved in Keychain.')
    let task = this.servers.get(apps)
    if (!task) {
      const rpc = this.create({
        dir: this.dir,
        program: this.program || this.executable(),
        apps,
        sessionOnly: this.sessionOnly,
        codexHome: this.local ? this.codexHome : undefined,
      })
      rpc.once('stopped', () => {
        if (this.servers.get(apps) !== task) return
        this.servers.delete(apps)
        if (apps) this.clearApps()
        else if (this.sessionOnly && this.account && this.state !== 'disconnecting') this.invalidate()
      })
      if (!apps)
        rpc.on('notification', (method, params) => {
          if (this.servers.get(false) !== task || !this.account) return
          if (method === 'account/rateLimits/updated') {
            const updated = limitsFrom(params)
            if (!updated.length) return
            this.limits = [
              ...updated,
              ...this.limits.filter((w) => !updated.some((v) => v.id === w.id)),
            ].sort((a, b) => Number(b.id === 'codex') - Number(a.id === 'codex'))
            this.updated = Date.now()
            this.emit()
          } else if (
            method === 'account/updated' &&
            params.authMode === null &&
            this.state !== 'disconnecting'
          ) {
            this.invalidate()
          }
        })
      task = rpc.start().catch((e) => {
        if (this.servers.get(apps) === task) this.servers.delete(apps)
        throw e
      })
      this.servers.set(apps, task)
    }
    return task
  }
  shutdown() {
    this.cancel()
    clearTimeout(this.timer)
    for (const task of this.servers.values())
      task.then(
        (s) => s.close(),
        () => {}
      )
    this.servers.clear()
    this.clearApps()
  }
  clear() {
    this.epoch++
    this.account = null
    this.local = false
    this.sessionOnly = false
    this.offerSession = !this.enabled
    this.rows = []
    this.limits = []
    this.updated = null
    this.summary = null
    this.shutdown()
  }
  invalidate() {
    this.clear()
    this.emit('error', 'Your ChatGPT session changed. Sign in again to use your plan.', true)
  }
  async check(server, signal) {
    const previous = this.account
    if (!previous) throw Error('Connect ChatGPT in Settings → Account.')
    const current = identify(await server.request('account/read', { refreshToken: false }, { signal }))
    if (previous.id !== this.account?.id) throw Error('ChatGPT account changed.')
    if (current?.id !== previous.id) {
      this.invalidate()
      throw Error('Your ChatGPT session changed. Sign in again.')
    }
    return server
  }
  async appServer() {
    return this.check(await this.server(true))
  }
  async usage(server, signal) {
    const epoch = this.epoch
    const [windows, totals] = await Promise.allSettled([
      server.request(
        'account/rateLimits/read',
        { excludeResetCreditDetails: true },
        { signal, timeout: 12000 }
      ),
      server.request('account/usage/read', {}, { signal, timeout: 12000 }),
    ])
    if (epoch !== this.epoch || !this.account || signal?.aborted) return
    this.limits = limitsFrom(windows.value)
    this.summary = summaryFrom(totals.value)
    this.updated = this.limits.length || this.summary ? Date.now() : null
    this.emit()
  }
  scheduleUsage() {
    if (!this.account) return
    clearTimeout(this.timer)
    this.timer = setTimeout(async () => {
      if (this.busy || !this.account) return
      try {
        const rpc = await this.check(await this.server())
        await this.usage(rpc)
      } catch {}
    }, 1200)
    this.timer.unref?.()
  }
  async download(signal) {
    const progress = (percent) => {
      this.progress = percent
      this.emit('downloading', '')
    }
    progress(0)
    const program = await this.runtimes.install('codex', { signal, progress })
    this.emit('connecting', '')
    return program
  }
  start() {
    if (this.enabled) return this.refresh().catch(() => {})
    return this.discover()
  }
  discover(explicit = false) {
    if (this.busy || this.account || this.enabled || !this.codexHome) return
    if (!explicit && fs.existsSync(this.optOut)) return
    if (!this.executable() || !fs.existsSync(this.codexHome)) return
    return this.refresh(false, { discover: explicit ? 'manual' : 'auto' }).catch(() => {})
  }
  async refresh(interactive = false, { sessionOnly = false, discover, onReturn, onDeviceCode, cancel } = {}) {
    if (this.busy) throw Error('ChatGPT is already updating.')
    if (!interactive && !this.enabled && !this.sessionOnly && !this.local && !discover) return this.status()
    if (discover) this.local = true
    if (sessionOnly) {
      if (!interactive || !this.offerSession || this.account || this.enabled)
        throw Error('Try signing in with ChatGPT first.')
      // Only after an explicit choice following a Keychain error. This
      // process owns the entire session, including its in-memory login.
      this.shutdown()
      this.sessionOnly = true
    }
    this.offerSession = false
    const controller = (this.busy = new AbortController())
    const signal = cancel ? AbortSignal.any([controller.signal, cancel]) : controller.signal
    const epoch = this.epoch
    this.emit('connecting', '')
    try {
      if (!this.executable() && this.runtimes?.size('codex')) await this.download(signal)
      let rpc = await this.server()
      signal.throwIfAborted()
      if (this.local && !this.program && !supportsIsolation(rpc.version)) {
        // Studio's own copy reads the same sign-in, so an older Codex on this Mac doesn't need
        // an update. A launch only uses a copy that is already here.
        const program =
          this.runtimes?.find('codex') ||
          (discover !== 'auto' && this.runtimes?.size('codex') && (await this.download(signal)))
        if (program) {
          const older = [...this.servers.values()]
          this.servers.clear()
          for (const task of older) task.then((server) => server.close()).catch(() => {})
          this.program = program
          rpc = await this.server()
          signal.throwIfAborted()
        }
      }
      this.codexVersion = rpc.version
      // Older servers cannot report the read-only sandbox's network policy.
      // Reject known incompatible clients before asking for a browser grant.
      const legacy = /^0\.(\d+)\./.exec(rpc.version)
      if (legacy && Number(legacy[1]) < 108)
        throw Error(
          'This version of Codex can’t verify chat isolation. Update the Codex CLI or Codex app, then retry.'
        )
      let account = identify(await rpc.request('account/read', { refreshToken: false }, { signal }))
      if (!account && interactive && !this.local) {
        this.emit('browser', '')
        try {
          await login(rpc, this.open, signal, onDeviceCode)
        } finally {
          if (!signal.aborted) onReturn?.()
        }
        signal.throwIfAborted()
        this.emit('verifying', '')
        account = await readAfterLogin(rpc, signal)
      }
      if (!account) {
        if (this.account) this.invalidate()
        if (discover) throw Error('No ChatGPT sign-in found in Codex. Sign in to Codex and check again.')
        throw Error('Sign in to ChatGPT to use your plan.')
      }
      if (this.account && this.account.id !== account.id) {
        this.invalidate()
        throw Error('Your ChatGPT session changed. Sign in again.')
      }
      signal.throwIfAborted()
      if (discover === 'manual') fs.rmSync(this.optOut, { force: true })
      if (!this.local && !this.enabled && !this.sessionOnly) {
        fs.writeFileSync(this.file, 'enabled\n', { mode: 0o600 })
        this.enabled = true
      }
      this.account = account
      if (this.local && !supportsIsolation(rpc.version)) {
        this.rows = []
        this.emit('refreshing', '', true)
        await this.usage(rpc, signal)
        signal.throwIfAborted()
        this.emit(
          'ready',
          this.runtimes?.size('codex')
            ? 'Select Refresh to download the newer Codex that Studio needs for chat.'
            : 'Update Codex to use this account for isolated Studio chats.'
        )
        return this.status()
      }
      this.emit('loadingModels', '')
      let models
      try {
        models = await modelsFor(rpc, account, signal)
      } catch (error) {
        // Keep the confirmed identity. Refresh retries discovery without
        // requiring another OAuth grant. Never substitute another provider.
        signal.throwIfAborted()
        if (error.kind === 'auth') {
          this.invalidate()
          throw error
        }
        await this.usage(rpc, signal)
        signal.throwIfAborted()
        this.emit(
          'ready',
          'You’re signed in, but Studio couldn’t load your ChatGPT models. Select Refresh to try again.',
          true
        )
        return this.status()
      }
      signal.throwIfAborted()
      // A limit measured for this account is more useful than the public API
      // maximum when model/list omits the current plan's actual context.
      const previous = new Map(this.rows.map((m) => [m.id, m]))
      for (const row of models) {
        const observed = previous.get(row.id)?.observedContext
        if (!row.specs.context && observed) {
          row.observedContext = observed
          row.specs.context = observed
        }
      }
      this.rows = models
      this.emit(
        'refreshing',
        models.length ? '' : 'No ChatGPT models are available for this account.',
        true
      )
      await this.usage(rpc, signal)
      signal.throwIfAborted()
      this.emit('ready')
      return this.status()
    } catch (error) {
      if (this.epoch !== epoch) throw Error('ChatGPT session changed. Sign in again.')
      if (!this.account) {
        this.local = false
        this.offerSession = !this.enabled && (!!discover || error.kind === 'keychain' || this.sessionOnly)
        this.sessionOnly = false
      }
      if (signal.aborted || discover === 'auto') {
        this.emit(this.account ? 'ready' : 'idle', '')
        return this.status()
      }
      const safe = error.code ? 'Could not save the Studio sign-in preference.' : error.message
      this.emit('error', safe, true)
      throw Error(safe)
    } finally {
      if (this.busy === controller) this.busy = null
      // A failed first connection must not pin an outdated or failed CLI
      // while the user upgrades it and tries again.
      if (!this.account) this.shutdown()
    }
  }
  cancel() {
    this.busy?.abort()
  }
  async disconnect() {
    if (this.busy) throw Error('Finish updating ChatGPT first.')
    const controller = (this.busy = new AbortController())
    this.emit('disconnecting', '')
    try {
      // Only Studio-owned sessions can be logged out. Suppress automatic
      // discovery after a deliberate disconnect, including on the next launch.
      if (!this.local && (this.enabled || this.sessionOnly)) {
        const rpc = await this.server()
        await rpc.request('account/logout')
      }
      if (this.codexHome) fs.writeFileSync(this.optOut, 'disabled\n', { mode: 0o600 })
      if (this.enabled) fs.rmSync(this.file, { force: true })
      this.enabled = false
      this.clear()
      this.emit('idle', '', true)
    } catch (error) {
      this.emit(
        'error',
        this.local
          ? 'Studio couldn’t save the disconnect preference. Try again.'
          : 'Unable to sign out. Check the Codex CLI and Keychain access.'
      )
      throw Error(this.message)
    } finally {
      if (this.busy === controller) this.busy = null
    }
  }
  read(id) {
    const row = this.rows.find((m) => m.id === id)
    if (!row || !this.account || this.state === 'disconnecting')
      throw Error('Choose an available ChatGPT model in Settings → Account.')
    return {
      ...row,
      runChatGPT: async (chat, signal, delta, usage, summary, scope) => {
        const server = await this.check(await this.server(), signal)
        if (!this.rows.some((m) => m.id === id)) throw Error('Refresh your ChatGPT models.')
        try {
          return await completeChatGPT(
            server,
            row,
            chat,
            signal,
            delta,
            (u) => {
              const { context } = declaredSpecs({ context: u.modelContextWindow })
              const current = this.rows.find((m) => m.id === id)
              if (current && context && current.specs?.context !== context) {
                current.observedContext = context
                current.specs = { ...current.specs, context }
                this.emit(this.state, this.message, true)
              }
              usage?.(u)
            },
            summary,
            scope
          )
        } finally {
          this.scheduleUsage()
        }
      },
    }
  }
  async verify(id, signal) {
    signal?.throwIfAborted()
    this.read(id)
    await this.check(await this.server(), signal)
    return this.read(id)
  }
}
module.exports = { ChatGPTAccount, limitsFrom, summaryFrom, authAddress, modelsFor, identify }
