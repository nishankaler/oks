// The official local Codex app server owns browser OAuth and Keychain storage.
// Only our child can reach this stdio channel. There is no HTTP listener or client-side token handling.
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

function findCodex(home = os.homedir(), search = process.env.PATH || '') {
  // GUI launches often have a minimal PATH. Prefer the regular package
  // locations, then consider Node installations within the user's home.
  const nodeBins = search.split(path.delimiter).filter((dir) => {
    const relative = path.relative(home, dir)
    return (
      path.isAbsolute(dir) &&
      /^(?:\.nvm\/versions\/node\/v[\d.]+|\.local\/share\/mise\/installs\/node\/[\d.]+|\.npm-global)\/bin$/.test(
        relative
      )
    )
  })
  for (const file of [
    path.join(home, '.local/bin/codex'),
    path.join(home, '.codex/packages/standalone/current/bin/codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    '/opt/codex/bin/codex',
    path.join(home, 'Applications/Codex.app/Contents/Resources/codex'),
    '/Applications/Codex.app/Contents/Resources/codex',
    ...[path.join(home, 'Applications'), '/Applications'].map((dir) =>
      path.join(dir, 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
    ),
    ...nodeBins.map((dir) => path.join(dir, 'codex')),
  ]) {
    try {
      fs.accessSync(file, fs.constants.X_OK)
      if (fs.statSync(file).isFile()) return file
    } catch {}
  }
}

// A local connection lets Codex resolve its own credentials. Only Studio-owned
// profiles configure credential storage or participate in browser login.
function launchOptions(dir, cwd, apps, program, sessionOnly = false, codexHome) {
  const profile = path.join(
    dir,
    codexHome ? 'chatgpt-local' : sessionOnly ? 'chatgpt-session' : 'chatgpt-profile'
  )
  fs.mkdirSync(profile, { mode: 0o700, recursive: true })
  if (!fs.lstatSync(profile).isDirectory()) throw Error('Invalid Studio sign-in directory.')
  const settings = {
    ...(!codexHome && {
      cli_auth_credentials_store: sessionOnly ? 'ephemeral' : 'keyring',
      forced_login_method: 'chatgpt',
    }),
    model_provider: 'openai',
    approval_policy: 'never',
    sandbox_mode: 'read-only',
    web_search: 'disabled',
    'history.persistence': 'none',
    'analytics.enabled': false,
    'feedback.enabled': false,
    project_doc_max_bytes: 0,
    // These describe Codex's own empty sandbox, not the project Studio's tools can edit.
    include_permissions_instructions: false,
    include_environment_context: false,
    check_for_update_on_startup: false,
    'features.apps': !!apps,
    'features.skip_host_skill_discovery': true,
  }
  for (const feature of [
    'shell_tool',
    'unified_exec',
    'view_image',
    'shell_snapshot',
    'multi_agent',
    'multi_agent_v2',
    'code_mode',
    'hooks',
    'plugins',
    'computer_use',
    'image_generation',
    'memories',
    'browser_use_external',
    'remote_plugin',
    'sleep_tool',
    'tool_suggest',
    'plugin_sharing',
  ])
    settings['features.' + feature] = false
  const args = [
    'app-server',
    // Versions before the --stdio alias also support this explicit transport.
    '--listen',
    'stdio://',
    ...Object.entries(settings).flatMap(([key, value]) => ['-c', key + '=' + JSON.stringify(value)]),
  ]
  const options = {
    cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      // macOS finds the login Keychain through HOME. CODEX_HOME keeps the profile separate.
      HOME: sessionOnly ? profile : os.homedir(),
      CODEX_HOME: codexHome || profile,
      // npm's Codex executable uses /usr/bin/env node. Only add the selected
      // executable's own bin directory, never the caller's entire PATH.
      PATH: [
        ...(program && path.isAbsolute(program) ? [path.dirname(program)] : []),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
      ].join(path.delimiter),
      LANG: 'en_US.UTF-8',
    },
  }
  return { args, options }
}

const stopped = 'ChatGPT disconnected. Reconnect in Settings → Account.'
const invalid = 'Could not read a response from Codex. Update the Codex CLI and retry.'
// Codex's callback errors can contain private URLs or provider messages.
// Only a fixed explanation, never the original text, may reach the renderer.
function loginFailure(detail) {
  const reason = typeof detail === 'string' ? detail : ''
  if (/keyring|keychain|credentials could not be saved|persist_failed/i.test(reason))
    return Object.assign(
      Error('Codex couldn’t access the Mac Keychain. Unlock it and allow access, then try again.'),
      { kind: 'keychain' }
    )
  if (
    /missing_codex_entitlement|codex is not enabled|workspace restriction|workspace_restriction/i.test(
      reason
    )
  )
    return Error(
      'Ask your workspace administrator to enable Codex, or choose a workspace with Codex access.'
    )
  if (/timed out|expired/i.test(reason))
    return Error('ChatGPT sign-in expired. Start again and use the new browser tab.')
  if (/cancelled|canceled|access_denied/i.test(reason))
    return Error('ChatGPT sign-in was cancelled. Start again when you’re ready.')
  if (/token exchange|token_exchange_failed|connect|network|dns/i.test(reason))
    return Error('Codex couldn’t complete sign-in with OpenAI. Check your connection and try again.')
  if (/account changed/i.test(reason))
    return Error('Your Codex account changed during sign-in. Start again with one account.')
  return Error('Codex could not finish ChatGPT sign-in. Update Codex and try again in a new browser tab.')
}
function rpcError(method, error) {
  // Raw server errors can include headers, requests or callback addresses.
  const detail = String(error?.message || '')
  if (error?.code === -32601) return Error('Update the Codex CLI to use this feature.')
  if (
    ['initialize', 'account/read', 'account/login/start'].includes(method) &&
    /keyring|keychain/i.test(detail)
  )
    return loginFailure(detail)
  if (
    /(?:usage limit|rate.limit|quota) (?:reached|exceeded)|exceeded.*limit|too many requests/i.test(detail)
  )
    return Error('ChatGPT usage limit reached. Check your plan in Settings → Account.')
  if (/unauthorized|sign in|unauthenticated|refresh token/i.test(detail))
    return Object.assign(Error('Sign in to ChatGPT again in Settings → Account.'), { kind: 'auth' })
  if (method === 'account/login/start')
    return Error('Could not start ChatGPT sign-in. Close any other sign-in and retry.')
  if (method === 'account/logout')
    return Error('Could not sign out of ChatGPT. Check Keychain access and retry.')
  if (method === 'mcpServer/tool/call')
    return Error('ChatGPT could not run this tool. Check the connection and your app permissions.')
  if (method.startsWith('app/') || method === 'mcpServerStatus/list')
    return Error('Could not load ChatGPT apps. Check your workspace access and retry.')
  return Error('ChatGPT could not complete the request. Check your access and the Codex CLI version.')
}

// Earlier app servers ignore unknown thread options, including isolatedDynamicTools.
function supportsIsolation(version) {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 180)
}

class ChatGPTServer extends EventEmitter {
  constructor({
    dir,
    apps = false,
    program = findCodex(),
    launch = spawn,
    sessionOnly = false,
    codexHome,
  }) {
    super()
    if (!program) throw Error('Install the Codex CLI to sign in with ChatGPT.')
    this.apps = apps
    this.local = !!codexHome
    this.next = 1
    this.pending = new Map()
    this.closed = false
    this.cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chatgpt-'))
    this.setMaxListeners(0)
    try {
      const { args, options } = launchOptions(dir, this.cwd, apps, program, sessionOnly, codexHome)
      const child = (this.child = launch(program, args, options))
      const stop = () => this.close()
      child.once('error', stop)
      child.once('close', () => {
        this.exited = true
        stop()
        this.cleanup()
      })
      child.stdin.on('error', stop)
      child.stdout.on('error', stop)
      child.stdout.setEncoding('utf8')
      let buffer = ''
      child.stdout.on('data', (part) => {
        if (this.closed) return
        buffer += part
        let end
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end)
          buffer = buffer.slice(end + 1)
          if (!line.trim()) continue
          try {
            if (line.length > 16 * 1024 * 1024) throw Error()
            this.dispatch(JSON.parse(line))
          } catch {
            this.close(invalid)
            return
          }
          if (this.closed) return
        }
        if (buffer.length > 16 * 1024 * 1024) this.close(invalid)
      })
      child.stdout.once('end', stop)
    } catch {
      this.cleanup()
      throw Error('Could not start the Codex CLI. Update it and try again.')
    }
  }
  cleanup() {
    // The scratch directory starts empty. Do not follow links or touch any other paths.
    try {
      fs.rmdirSync(this.cwd)
    } catch {}
  }
  async start() {
    try {
      const initialized = await this.request('initialize', {
        clientInfo: {
          name: 'openkey_studio',
          title: 'OpenKey Studio',
          version: require('../package.json').version,
        },
        capabilities: { experimentalApi: this.local },
      })
      // Only surface the version, never the rest of the host's user agent.
      this.version = /^openkey_studio\/(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:\.\d+)+)?)(?:\s|$)/.exec(
        initialized?.userAgent
      )?.[1]
      this.send({ method: 'initialized' })
      return this
    } catch (error) {
      this.close()
      throw error
    }
  }
  send(message) {
    if (this.closed) throw Error(stopped)
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }
  dispatch(frame) {
    if (typeof frame?.method === 'string') {
      if (frame.id != null) {
        // Reject all server-initiated requests, including commands, file changes,
        // elicitation and token refresh. Codex owns authentication.
        this.send({ id: frame.id, error: { code: -32601, message: 'Unsupported request' } })
      } else this.emit('notification', frame.method, frame.params || {})
    } else if (frame?.id != null) {
      const task = this.pending.get(frame.id)
      if (task)
        task.finish(
          frame.error ? rpcError(task.method, frame.error) : 'result' in frame ? null : Error(invalid),
          frame.result
        )
    }
  }
  request(method, params, { signal, timeout = 25000 } = {}) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      if (this.closed) return reject(Error(stopped))
      const id = this.next++
      const abort = () => finish(signal.reason || Error('Cancelled.'))
      const finish = (error, result) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(result)
      }
      const timer = setTimeout(
        () => finish(Error('ChatGPT timed out. Check your connection and retry.')),
        timeout
      )
      this.pending.set(id, { method, finish })
      signal?.addEventListener('abort', abort, { once: true })
      try {
        this.send({ id, method, params })
      } catch {
        finish(Error(stopped))
      }
    })
  }
  async newThread({ model, instructions, signal, serviceTier, webSearch } = {}) {
    if (this.local && webSearch !== 'live' && !supportsIsolation(this.version))
      throw Error('Update Codex to use this account for isolated Studio chats.')
    const result = await this.request(
      'thread/start',
      {
        model,
        modelProvider: 'openai',
        ...(serviceTier && { serviceTier }),
        ephemeral: true,
        ...(webSearch === 'live'
          ? {
              approvalPolicy: 'never',
              sandbox: 'read-only',
              cwd: this.cwd,
              config: { web_search: 'live', mcp_servers: {} },
            }
          : this.local
          ? {
              // Explicit isolation excludes the user's instructions, MCP servers and built-in tools.
              isolatedDynamicTools: true,
              dynamicTools: [],
              environments: [],
              developerInstructions: 'Respond in text only. Studio handles all tools.',
            }
          : { approvalPolicy: 'never', sandbox: 'read-only', cwd: this.cwd }),
        serviceName: 'openkey_studio',
        baseInstructions: instructions || 'Answer in text only.',
      },
      { signal }
    )
    const id = result?.thread?.id
    if (
      typeof id !== 'string' ||
      !id ||
      result.thread.ephemeral !== true ||
      result.modelProvider !== 'openai' ||
      (serviceTier === 'priority' && result.serviceTier !== serviceTier) ||
      (serviceTier === 'ultrafast' && result.serviceTier !== serviceTier) ||
      (serviceTier === 'default' && result.serviceTier && result.serviceTier !== serviceTier) ||
      result.approvalPolicy !== 'never' ||
      result.sandbox?.type !== 'readOnly' ||
      result.sandbox.networkAccess !== false ||
      (webSearch !== 'live' && result.instructionSources?.length) ||
      (model && result.model !== model)
    ) {
      if (typeof id === 'string') this.release(id)
      throw Error(
        'Codex could not start an isolated session with the selected model. Refresh your ChatGPT models.'
      )
    }
    return id
  }
  openThread() {
    if (!this.apps) throw Error('Apps require a separate connection.')
    this.appThread ??= this.newThread().catch((error) => {
      this.appThread = null
      throw error
    })
    return this.appThread
  }
  release(threadId) {
    this.request('thread/unsubscribe', { threadId }, { timeout: 5000 }).catch(() => {})
  }
  close(message = stopped) {
    if (this.closed) return
    this.closed = true
    const error = Error(message)
    for (const { finish } of this.pending.values()) finish(error)
    this.emit('stopped', error)
    if (this.exited) return
    this.child.stdin.end()
    setTimeout(() => {
      if (!this.exited) this.child.kill()
    }, 1500).unref()
  }
}

module.exports = { ChatGPTServer, findCodex, launchOptions, loginFailure, supportsIsolation }
