const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { redact } = require('./stream.cjs')
const { env } = require('./environment.cjs')
// Labels are for the review UI. They never grant permissions.
function classify(argv) {
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    !argv[0] ||
    argv.some((a) => typeof a !== 'string' || a.includes('\0'))
  )
    throw Error('Specify a command and arguments.')
  const bin = path.basename(argv[0])
  if (['bash', 'zsh', 'sh', 'fish', 'node', 'ruby', 'python', 'python3', 'osascript'].includes(bin))
    return 'Script'
  if (['rm', 'unlink', 'rmdir', 'trash'].includes(bin)) return 'Delete'
  if (['mv', 'cp', 'install', 'touch', 'mkdir', 'chmod', 'chown', 'tee', 'patch'].includes(bin))
    return 'File change'
  if (['curl', 'wget', 'ssh', 'scp', 'rsync', 'gh'].includes(bin)) return 'Network'
  if (['git', 'svn', 'hg'].includes(bin)) return 'Version control'
  if (['npm', 'pnpm', 'yarn', 'cargo', 'make', 'bun', 'swift', 'xcodebuild'].includes(bin))
    return 'Build or package'
  if (['ls', 'cat', 'head', 'tail', 'rg', 'grep', 'pwd', 'wc', 'stat'].includes(bin)) return 'Inspection'
  return 'Command'
}
class Jobs {
  rows = new Map()
  constructor(ask) {
    this.ask = ask
  }
  list(thread) {
    return [...this.rows.values()]
      .filter((r) => !thread || r.thread === thread)
      .map(({ id, label, status, output, thread }) => ({ id, label, status, output, thread }))
  }
  close(thread) {
    for (const row of this.rows.values())
      if (!thread || thread === row.thread) {
        row.cancel()
        this.rows.delete(row.id)
      }
  }
  async start(thread, cwd, argv, signal) {
    const label = classify(argv) + ' · ' + redact(JSON.stringify(argv))
    if (label.length > 4000 || redact(JSON.stringify(argv)) !== JSON.stringify(argv))
      throw Error('Use a shorter command without credentials.')
    if (
      !(await this.ask(
        'Run a background command?',
        cwd +
          '\n\n' +
          label +
          '\n\nThis process can continue after the reply for up to 15 minutes. Stop it from /activity. Background edits have no undo checkpoint.',
        'Run'
      ))
    )
      throw Error('Declined.')
    signal.throwIfAborted()
    if (this.list().filter((j) => j.status === 'running').length >= 6)
      throw Error('Stop an active job first.')
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.fromEntries(['USER', 'HOME', 'PATH', 'TMPDIR', 'LANG', 'SHELL'].map((k) => [k, env[k]])),
    })
    const id = randomUUID()
    let killed = false
    const cancel = () => {
      if (row.status !== 'running' || killed || !child.pid) return
      killed = true
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
      const force = setTimeout(() => {
        if (row.status === 'running')
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {}
      }, 1500)
      force.unref()
    }
    const row = { thread, id, label, status: 'running', output: '', cancel }
    this.rows.set(id, row)
    const timeout = setTimeout(cancel, 900000)
    timeout.unref()
    const append = (data) => {
      row.output = redact((row.output + data).slice(-24000))
    }
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', append)
    child.on('error', (e) => append(e.message))
    child.on('close', (code) => {
      clearTimeout(timeout)
      row.status = killed ? 'stopped' : code === 0 ? 'completed' : 'failed'
      const finished = this.list().filter((j) => j.status !== 'running')
      for (const old of finished.slice(0, -24)) this.rows.delete(old.id)
    })
    return { id, label }
  }
  async inspect(thread, id, action, signal) {
    const row = this.rows.get(id)
    if (!row || row.thread !== thread) throw Error('Choose a command from this chat.')
    if (action === 'cancel') row.cancel()
    if (action === 'wait')
      for (let i = 0; i < 300 && row.status === 'running'; i++) {
        signal.throwIfAborted()
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    return this.list(thread).find((j) => j.id === id)
  }
}
module.exports = { Jobs, classify }
