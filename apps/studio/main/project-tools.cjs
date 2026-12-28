const path = require('node:path')
const { createHash } = require('node:crypto')
const { stripVTControlCharacters } = require('node:util')
const { fileURLToPath } = require('node:url')
const { files, localPath, preview } = require('./library.cjs')
const { symbols } = require('./project.cjs')
const { launchers } = require('./launchers.cjs')
const { Jobs } = require('./jobs.cjs')
const { redact } = require('./stream.cjs')

const generated = new Set(['build', 'dist', 'out', 'coverage', 'vendor', 'target', '__pycache__', 'venv'])
const unsafe = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u
const containers = /\b(?:docker(?:-compose)?|podman|nerdctl|containerd|colima|testcontainers)\b/i
const fingerprint = (input) => createHash('sha256').update(input).digest('hex')

// Keep a file allowlist for jump targets. Do not treat paths printed by the project as authority.
async function inventory(root) {
  const paths = new Set()
  const pending = ['']
  let count = 0
  while (pending.length && count++ < 400) {
    const folder = pending.shift()
    const entries = folder ? await files(root, folder).catch(() => []) : await files(root, '')
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.path.length > 512 || unsafe.test(entry.path)) continue
      if (entry.dir) {
        if (!generated.has(entry.name)) pending.push(entry.path)
      } else paths.add(entry.path)
      if (paths.size + pending.length >= 5000) return { paths, truncated: true }
    }
  }
  return { paths, truncated: !!pending.length }
}

async function indexSymbols(root) {
  const { paths, truncated } = await inventory(root)
  const rows = []
  let scanned = 0
  for (const file of paths) {
    if (!/\.(?:[cm]?[jt]sx?|py|swift|go|rs|java|rb|cs|kt|scala|php|cpp|h|vue|svelte)$/i.test(file)) continue
    if (file.endsWith('.min.js')) continue
    if (++scanned > 400) return { rows, truncated: true }
    const declarations = await symbols(root, file).catch(() => '')
    for (const row of declarations.split('\n')) {
      const match =
        /^(\d+)  .*?\b(class|struct|interface|enum|namespace|def|func|function|fn|impl|type|trait|const|let|var|module|protocol|actor|record)\s+([\w$]+)/.exec(
          row
        )
      if (!match) continue
      const [, line, kind, name] = match
      rows.push({ path: file, line: Number(line), kind, name })
      if (rows.length === 6000) return { rows, truncated: true }
    }
  }
  return { rows, truncated }
}

function testCommand(file, deps) {
  if (/(?:^|\/)test_[^/]*\.py$|_test\.py$|(?:^|\/)tests?\/test[^/]*\.py$/i.test(file))
    return ['python3', '-m', 'pytest', '-q', './' + file]
  if (file.endsWith('_test.go'))
    return ['go', 'test', '-p', '2', path.dirname(file) === '.' ? '.' : './' + path.dirname(file)]
  if (/Tests?\.swift$/.test(file)) return []
  if (!/(?:^|[./])(?:spec|test)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/[^/]+\.[cm]?[jt]sx?$/i.test(file)) return
  if (deps.vitest) return ['./node_modules/.bin/vitest', 'run', '--maxWorkers=2', './' + file]
  if (deps.jest) return ['./node_modules/.bin/jest', '--runInBand', '--runTestsByPath', './' + file]
  if (/\.[cm]?[jt]s$/i.test(file)) return ['node', '--test', '--test-concurrency=2', './' + file]
  return []
}

async function tasks(project) {
  const { root } = project
  const { paths, truncated } = await inventory(root)
  const rows = []
  let deps = {},
    skipped = 0
  function add(name, file, argv, body = '') {
    if (
      containers.test(body + '\n' + argv.join(' ')) ||
      clean(body) !== body ||
      unsafe.test(body) ||
      redact(file) !== file
    ) {
      skipped++
      return
    }
    const id = fingerprint(JSON.stringify([name, file, argv, body]))
    rows.push({ id, name, path: file, argv, body })
  }
  if (paths.has('package.json')) {
    try {
      const pkg = JSON.parse(await preview(root, 'package.json'))
      deps = { ...pkg.dependencies, ...pkg.devDependencies }
      for (const row of (await launchers(project)).rows) {
        if (row.source !== 'package.json' || !/^(npm|pnpm|yarn|bun) run [\w.:-]+$/.test(row.command))
          continue
        // Show npm lifecycle hooks in the same review as the requested script.
        const hooks = ['pre' + row.name, row.name, 'post' + row.name]
          .filter((key) => typeof pkg.scripts?.[key] === 'string')
          .map((key) => key + ' = ' + pkg.scripts[key])
          .join('  •  ')
        if (row.body !== pkg.scripts?.[row.name] || hooks.length > 6000) {
          skipped++
          continue
        }
        add(row.name, 'package.json', row.command.split(' '), hooks)
      }
    } catch {
      skipped++
    }
  }
  if (paths.has('Cargo.toml'))
    add('Rust tests', 'Cargo.toml', ['cargo', 'test', '-j', '2', '--', '--test-threads=2'])
  if (paths.has('go.mod')) add('Go tests', 'go.mod', ['go', 'test', '-p', '2', './...'])
  if (paths.has('Package.swift')) add('Swift tests', 'Package.swift', ['swift', 'test', '--jobs', '2'])
  if (paths.has('pytest.ini') || paths.has('pyproject.toml'))
    add('Python tests', paths.has('pytest.ini') ? 'pytest.ini' : 'pyproject.toml', [
      'python3',
      '-m',
      'pytest',
      '-q',
    ])
  let limited = truncated
  for (const file of paths) {
    const argv = testCommand(file, deps)
    if (!argv) continue
    if (/[?*\[\]{}]/.test(file)) argv.length = 0
    if (rows.length >= 600) {
      limited = true
      break
    }
    add(path.basename(file), file, argv)
  }
  return { rows, paths, truncated: limited, skipped }
}

const clean = (text) =>
  redact(stripVTControlCharacters(text.slice(-24000))).replace(
    /\b((?:api[_-]?key|password|access[_-]?token|authorization)\s*[:=]\s*).+/gi,
    '$1[hidden]'
  )

// Only link diagnostics that reference a known source. Raw logs stay local, outside the transcript.
function problems(root, paths, output) {
  const rows = []
  const seen = new Set()
  let previous = ''
  for (const raw of clean(output).split(/\r?\n/)) {
    const line = raw.trim().replace(/^#\s+/, '').slice(0, 1800)
    const match =
      /^(.+?)\((\d+),(\d+)\)\s*:\s*(.+)$/.exec(line) ||
      /^File "([^"]+)", line (\d+)()(?:(?:, )(.+))?/.exec(line) ||
      /^(?:at .*? \(|at |-->\s*)?((?:file:\/\/)?[^:]+):(\d+)(?::(\d+))?\)?(?:[:\s]+(.*))?$/.exec(line)
    if (!match) {
      if (line) previous = line
      continue
    }
    let [, file, number, column, description] = match
    if (file.startsWith('file://')) {
      try {
        file = fileURLToPath(file)
      } catch {
        continue
      }
    }
    const relative = path.relative(root, path.resolve(root, file))
    if (!paths.has(relative) || +number < 1 || +number > 1000000) continue
    const message = (description || previous || 'Source location').slice(0, 700)
    const key = JSON.stringify([relative, number, column, message])
    if (seen.has(key)) continue
    seen.add(key)
    const level = /\bwarning\b/i.test(message)
      ? 'warning'
      : /\b(?:note|info)\b/i.test(message) || message === 'Source location'
        ? 'note'
        : 'error'
    rows.push({ path: relative, line: +number, column: Number(column) || 0, message, level })
    if (rows.length >= 100) break
  }
  return rows
}

// Values from the renderer identify a freshly rediscovered task, never an executable or argv.
async function resolveTask(project, id) {
  const { paths, rows } = await tasks(project)
  const task = rows.find((row) => row.id === id && row.argv.length)
  if (!task || (await localPath(project.root, task.path)) !== path.join(project.root, task.path))
    throw Error('Task changed or unavailable. Refresh the task list.')
  return { task, paths, version: fingerprint(await preview(project.root, task.path)) }
}

const latest = new Map()
let pending
function projectToolsBusy(projectId) {
  if (pending && (!projectId || pending.id === projectId)) return true
  for (const [id, state] of latest)
    if ((!projectId || id === projectId) && state.jobs.list()[0]?.status === 'running') return true
  return false
}
function closeProjectTools(projectId) {
  if (pending && (!projectId || pending.id === projectId)) pending.controller.abort()
  for (const [id, state] of latest)
    if (!projectId || projectId === id) {
      state.jobs.close()
      latest.delete(id)
    }
}
function status(project) {
  const state = latest.get(project.id)
  if (!state || state.root !== project.root) return null
  const { id, status, output } = state.jobs.list()[0]
  return {
    id,
    status,
    task: state.task.id,
    name: state.task.name,
    command: state.task.argv.join(' '),
    output: clean(output),
    problems: problems(state.root, state.paths, output),
  }
}
async function runTask(project, ask, id) {
  if (projectToolsBusy()) throw Error('Finish or stop the current project task first.')
  const controller = new AbortController()
  pending = { id: project.id, controller }
  try {
    const { task, paths, version } = await resolveTask(project, id)
    controller.signal.throwIfAborted()
    const jobs = new Jobs(async () => {
      const detail = [
        project.root,
        JSON.stringify(task.argv),
        task.body,
        'Only run trusted projects. Scripts and hooks run with your Mac permissions. Changes cannot be undone.',
        'This can run for up to 15 minutes. Return to Tests & tasks to stop it.',
      ]
      if (!(await ask('Run ' + task.name + '?', detail.filter(Boolean).join('\n\n'), 'Run task')))
        return false
      controller.signal.throwIfAborted()
      const current = await resolveTask(project, id)
      if (version !== current.version) throw Error('Task changed during review. Refresh and try again.')
      return true
    })
    await jobs.start(project.id, project.root, task.argv, controller.signal)
    latest.delete(project.id)
    latest.set(project.id, { root: project.root, task, paths, jobs })
    if (latest.size > 8) latest.delete(latest.keys().next().value)
    return status(project)
  } finally {
    pending = null
  }
}
async function projectTools({ root, project, ask }, action, value) {
  if (!project?.id || !root || root !== project.root) throw Error('Open a project first.')
  if (action === 'symbols') return indexSymbols(root)
  if (action === 'tests') {
    const { rows, skipped, truncated } = await tasks(project)
    return {
      rows: rows.map(({ id, name, path, argv }) => ({ id, name, path, command: argv.join(' ') })),
      skipped,
      truncated,
    }
  }
  if (action === 'status') return status(project)
  if (action === 'run') return runTask(project, ask, value)
  if (action === 'stop') {
    const current = status(project)
    if (current?.id !== value || current?.status !== 'running')
      throw Error('Choose a running task in this project.')
    await latest.get(project.id).jobs.inspect(project.id, value, 'cancel')
    return status(project)
  }
  throw Error('Unknown project tool.')
}
module.exports = { projectTools, closeProjectTools, projectToolsBusy, problems }
