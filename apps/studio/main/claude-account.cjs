const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { env } = require('./environment.cjs')
const { installed } = require('./cli-provider.cjs')

const kept = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'SHELL',
  'TERM',
  'XDG_CONFIG_HOME',
]
const text = (value) => (typeof value === 'string' ? value.slice(0, 200) : '')

// Claude Code owns the sign-in. Studio runs the unmodified CLI and never reads its tokens.
class ClaudeAccount {
  constructor({
    runtimes,
    dir = path.join(os.homedir(), '.openkey-studio'),
    sharedHome = false,
    find = () => installed().claude || runtimes?.find('claude'),
    emit = () => {},
    loginTimeout = 5 * 60000,
  } = {}) {
    this.runtimes = runtimes
    this.home = path.join(dir, 'claude-home')
    this.sharedHome = sharedHome
    this.find = find
    this.emit = emit
    this.loginTimeout = loginTimeout
  }
  environment() {
    return {
      ...Object.fromEntries(kept.filter((key) => env[key]).map((key) => [key, env[key]])),
      CLAUDE_CONFIG_DIR: this.configHome(),
      DISABLE_AUTOUPDATER: '1',
    }
  }
  configHome() {
    if (this.sharedHome) return path.join(os.homedir(), '.claude')
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 })
    return this.home
  }
  async setSharedHome(sharedHome) {
    this.sharedHome = !!sharedHome
    const status = await this.status()
    this.emit(status)
    return status
  }
  async status() {
    const downloadSize = this.runtimes?.size('claude') || 0
    if (this.download)
      return {
        installed: false,
        connected: false,
        ...(this.sharedHome && { usingSharedSignIn: true }),
        state: 'downloading',
        progress: this.progress,
        downloadSize,
      }
    const program = this.find()
    if (!program)
      return {
        installed: false,
        connected: false,
        ...(this.sharedHome && { usingSharedSignIn: true }),
        state: 'idle',
        downloadSize,
      }
    const state = this.login ? 'browser' : 'idle'
    const output = await new Promise((resolve) =>
      // Signed out exits with status 1 and still prints JSON.
      execFile(
        program,
        ['auth', 'status', '--json'],
        { env: this.environment(), timeout: 15000, maxBuffer: 256 * 1024 },
        (_, stdout) => resolve(stdout)
      )
    )
    try {
      const row = JSON.parse(output)
      if (typeof row.loggedIn !== 'boolean') throw Error()
      return {
        installed: true,
        connected: row.loggedIn,
        ...(this.sharedHome && { usingSharedSignIn: true }),
        state,
        email: text(row.email),
        plan: text(row.subscriptionType),
        organization: text(row.orgName),
      }
    } catch {
      return {
        installed: true,
        connected: false,
        ...(this.sharedHome && { usingSharedSignIn: true }),
        state,
        message: 'Couldn’t read the Claude Code sign-in. Update Claude Code and retry.',
      }
    }
  }
  async install() {
    const controller = (this.download = new AbortController())
    const progress = async (percent) => {
      this.progress = percent
      this.emit(await this.status())
    }
    try {
      progress(0)
      return await this.runtimes.install('claude', { signal: controller.signal, progress })
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally {
      this.download = null
      this.emit(await this.status())
    }
  }
  async connect(onReturn, billing = 'plan') {
    if (this.download) throw Error('Claude Code is already downloading.')
    if (this.login) throw Error('Finish signing in to Claude in your browser.')
    let program = this.find()
    if (!program) {
      if (!this.runtimes?.size('claude')) throw Error('Install Claude Code first.')
      program = await this.install()
      if (!program) return this.status()
    }
    // Claude Code opens the browser and waits for its own local callback. Keep stdin open while it waits.
    const proc = spawn(program, ['auth', 'login', billing === 'console' ? '--console' : '--claudeai'], {
      env: this.environment(),
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    this.login = proc
    this.cancelled = false
    let expired = false
    proc.stdin.on('error', () => {})
    const exited = new Promise((resolve) => {
      proc.once('error', () => resolve(-1))
      proc.once('close', resolve)
    })
    const timer = setTimeout(() => {
      expired = true
      proc.kill('SIGTERM')
    }, this.loginTimeout)
    this.emit(await this.status())
    const code = await exited
    clearTimeout(timer)
    this.login = null
    const status = await this.status()
    this.emit(status)
    if (this.cancelled) return status
    if (expired) throw Error('Claude sign-in timed out. Try again.')
    if (code !== 0 || !status.connected)
      throw Error('Claude sign-in didn’t finish. Try again or run claude auth login in Terminal.')
    onReturn?.()
    return status
  }
  cancel() {
    this.download?.abort()
    if (!this.login) return
    this.cancelled = true
    this.login.kill('SIGTERM')
  }
  async disconnect() {
    const program = this.find()
    if (program)
      await new Promise((resolve, reject) =>
        execFile(program, ['auth', 'logout'], { env: this.environment(), timeout: 15000 }, (error) =>
          error
            ? reject(Error('Claude Code couldn’t sign out. Run claude auth logout in Terminal.'))
            : resolve()
        )
      )
    const status = await this.status()
    this.emit(status)
    return status
  }
}
module.exports = { ClaudeAccount }
