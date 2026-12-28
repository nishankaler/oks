const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { stripVTControlCharacters } = require('node:util')
const { files, hidden, localPath } = require('./library.cjs')
const { digest, read } = require('./checkpoints.cjs')
const { env } = require('./environment.cjs')
const { redact } = require('./stream.cjs')

const helper = path
  .join(__dirname, 'debug-bootstrap.mjs')
  .replace('/app.asar/main/', '/app.asar.unpacked/main/')
const ignored = new Set(['dist', 'build', 'out', 'vendor', 'target', 'coverage'])
const clean = (text) =>
  redact(stripVTControlCharacters(text)).replace(
    /\b((?:api[_-]?key|password|access[_-]?token|authorization|secret|cookie)\s*[:=]\s*).+/gi,
    '$1[hidden]'
  )
function allowed(rel) {
  return (
    typeof rel === 'string' &&
    rel.length <= 500 &&
    /\.[cm]?js$/.test(rel) &&
    !path.isAbsolute(rel) &&
    path.normalize(rel) === rel &&
    !/[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/u.test(rel) &&
    !rel.split('/').some((part) => part.startsWith('.') || hidden.test(part)) &&
    redact(rel) === rel
  )
}
async function choices(root) {
  const paths = [],
    pending = ['']
  let count = 0
  while (pending.length && count++ < 200) {
    for (const row of await files(root, pending.shift()).catch(() => [])) {
      if (row.name.startsWith('.')) continue
      if (row.dir) {
        if (!ignored.has(row.name)) pending.push(row.path)
      } else if (allowed(row.path)) paths.push(row.path)
      if (paths.length >= 500) return { paths, limited: true }
    }
  }
  return { paths, limited: !!pending.length }
}
async function source(root, rel) {
  if (!allowed(rel) || (await localPath(root, rel)) !== path.join(root, rel))
    throw Error('Choose a JavaScript file inside this project.')
  const file = path.join(root, rel)
  const { text } = read(root, file)
  if (text === null || Buffer.byteLength(text) > 256 * 1024 || /[\0\ufffd]/.test(text))
    throw Error('Choose UTF-8 JavaScript up to 256 KB.')
  const lines = text.split(/\r\n?|\n/)
  if (lines.length > 4000) throw Error('Choose a script up to 4,000 lines.')
  return { path: rel, version: digest(text), lines: lines.map((s) => clean(s).slice(0, 500)) }
}

// Only the originating Studio window can inspect or control its child. No PID or protocol method
// is accepted through IPC, and entry files are rechecked between review and launch.
let current, pending
function projectDebugBusy(id) {
  return !!(
    (pending && (!id || pending.project === id)) ||
    (current?.active && (!id || current.project === id))
  )
}
function status(job) {
  const { id, path, version, lines, state, reason, stack, locals, sequence, command, active } = job
  return {
    id,
    path,
    version,
    lines,
    state,
    reason,
    stack,
    locals,
    sequence,
    command,
    active,
    output: clean(job.output),
  }
}
function stop(job, reason = '') {
  if (!job.active || job.state === 'stopping') return
  job.state = 'stopping'
  job.reason = reason
  job.command = ''
  const child = job.child
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  // A paused script cannot service a JS shutdown handler. Signal only the group we started.
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}
function closeProjectDebug(id) {
  if (pending && (!id || pending.project === id)) pending.cancelled = true
  if (!current || (id && current.project !== id)) return
  if (current.active) {
    current.discard = true
    stop(current)
  } else current = null
}

function receive(job, message) {
  if (job.state === 'stopping' || !job.active) return
  if (message.type === 'rejected') {
    job.command = ''
    job.reason = 'Step unavailable. Try Continue or Stop.'
    return
  }
  if (!['running', 'paused'].includes(message.type)) throw Error()
  clearTimeout(job.startup)
  job.command = ''
  job.state = message.type
  job.reason = ''
  job.stack = []
  job.locals = []
  if (job.state !== 'paused') return
  job.sequence++
  job.reason = message.breakpoint ? 'Breakpoint' : 'Paused'
  for (const row of message.stack.slice(0, 20)) {
    if (!allowed(row.path) || !Number.isInteger(row.line) || row.line < 1 || row.line > 1000000) continue
    job.stack.push({ path: row.path, name: clean(row.name.slice(0, 100)), line: row.line })
  }
  for (const row of message.locals.slice(0, 24)) {
    if (typeof row.name !== 'string' || !/^[\w$]{1,80}$/.test(row.name)) continue
    job.locals.push({ name: row.name, display: clean(row.display.slice(0, 100)) })
  }
}

function launch({ project, root, owner }, entry, lines) {
  const childEnv = Object.fromEntries(
    ['USER', 'HOME', 'PATH', 'TMPDIR', 'LANG', 'SHELL'].map((key) => [key, env[key]])
  )
  childEnv.PATH = childEnv.PATH.split(path.delimiter)
    .filter((p) => path.isAbsolute(p))
    .join(path.delimiter)
  childEnv.STUDIO_DEBUG_LINES = JSON.stringify(lines)
  fs.accessSync(helper, fs.constants.R_OK)
  const child = spawn(
    'node',
    ['--max-old-space-size=256', '--import', pathToFileURL(helper).href, '--', path.join(root, entry.path)],
    {
      cwd: root,
      env: childEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    }
  )
  const job = {
    id: randomUUID(),
    project: project.id,
    root,
    owner,
    child,
    path: entry.path,
    version: entry.version,
    lines,
    active: true,
    state: 'starting',
    command: '',
    sequence: 0,
    output: '',
    reason: '',
    locals: [],
    stack: [],
  }
  current = job
  const closed = () => {
    if (job === current) closeProjectDebug(project.id)
  }
  const renderer = owner.webContents
  owner.once('closed', closed)
  renderer?.once('render-process-gone', closed)
  job.startup = setTimeout(() => stop(job, 'Debugger startup timed out.'), 15000)
  job.timeout = setTimeout(() => stop(job, 'Reached the 10-minute debug limit.'), 600000)
  function finish(code, error) {
    if (!job.active) return
    clearTimeout(job.startup)
    clearTimeout(job.timeout)
    owner.removeListener('closed', closed)
    renderer?.removeListener('render-process-gone', closed)
    job.active = false
    job.command = ''
    job.stack = []
    job.locals = []
    if (job.state === 'stopping') job.state = job.reason ? 'failed' : 'stopped'
    else {
      job.state = code === 0 ? 'completed' : 'failed'
      job.reason = error || (code === null ? 'Process exited.' : 'Exit ' + code)
    }
    if (job.discard && job === current) current = null
  }
  child.once('error', (error) =>
    finish(
      null,
      error.code === 'ENOENT' ? 'Could not find Node.js. Use Node.js 22.12 or later.' : clean(error.message)
    )
  )
  child.once('exit', (code) => finish(code))
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8').on('data', (chunk) => {
      job.output = (job.output + chunk).slice(-16000)
    })
    stream?.on('error', () => {})
  }
  const channel = child.stdio[3]
  let buffer = ''
  channel?.setEncoding('utf8').on('data', (chunk) => {
    if (!job.active) return
    try {
      buffer += chunk
      if (buffer.length > 65536) throw Error()
      const messages = buffer.split('\n')
      buffer = messages.pop()
      for (const line of messages) receive(job, JSON.parse(line))
    } catch {
      stop(job, 'Invalid debugger response.')
    }
  })
  channel?.on('error', () => {})
  channel?.once('close', () => {
    // Normal process exit can close the pipe just before the exit event.
    setTimeout(() => stop(job, 'Debugger disconnected.'), 500).unref()
  })
  return status(job)
}

async function start(ctx, value) {
  const { project, root, ask, owner } = ctx
  if (projectDebugBusy()) throw Error('Stop the active debugger before starting another session.')
  pending = { project: project.id }
  try {
    const entry = await source(root, value?.path)
    if (entry.version !== value.version) throw Error('Entry changed. Reload the source before starting.')
    if (
      !Array.isArray(value.lines) ||
      value.lines.length > 20 ||
      value.lines.some((line) => !Number.isInteger(line) || line < 1 || line > entry.lines.length)
    )
      throw Error('Choose up to 20 line numbers from this script.')
    const lines = [...new Set(value.lines)].sort((a, b) => a - b)
    function check() {
      if (pending.cancelled || owner.isDestroyed() || (owner.view && owner.view.current !== project.id))
        throw Error('The project or window changed.')
    }
    check()
    if (
      !(await ask(
        'Debug ' + entry.path + '?',
        [
          root,
          'node ' + JSON.stringify(entry.path),
          'Breakpoints: ' + (lines.join(', ') || 'none'),
          'Run only trusted code. The script and its imports can modify files, access the network and run other programs with your Mac permissions. Stopping cannot undo changes.',
          'Studio shows local output, project stack frames and limited variable values. Stop ends the debug process group. Limit 10 minutes.',
        ].join('\n\n'),
        'Start debugging'
      ))
    )
      return null
    const fresh = await source(root, entry.path)
    check()
    if (fresh.version !== entry.version) throw Error('Entry changed during review. Reload and try again.')
    return launch(ctx, entry, lines)
  } finally {
    pending = null
  }
}
async function projectDebug(ctx, action, value) {
  const { project, root, owner } = ctx
  if (!project?.id || !root || root !== project.root || !owner || owner.isDestroyed())
    throw Error('Open a project in Studio.')
  if (action === 'files') return choices(root)
  if (action === 'source') return source(root, value)
  if (action === 'start') return start(ctx, value)
  const job = current
  const owns = job && job.owner === owner && job.project === project.id && job.root === root
  if (action === 'status') return owns ? status(job) : null
  if (!owns || job.id !== value || !job.active) throw Error('Debugger unavailable in this window.')
  if (action === 'stop') stop(job)
  else {
    const canPause = action === 'pause' && job.state === 'running'
    const canStep = ['continue', 'step', 'into', 'out'].includes(action) && job.state === 'paused'
    if ((!canPause && !canStep) || job.command) throw Error('Command unavailable in this debugger state.')
    const channel = job.child.stdio[3]
    if (!channel?.writable) throw Error('Debugger disconnected.')
    job.command = action
    channel.write(action + '\n')
  }
  return status(job)
}
module.exports = { projectDebug, closeProjectDebug, projectDebugBusy }
