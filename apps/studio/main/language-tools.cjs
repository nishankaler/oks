const path = require('node:path')
const fs = require('node:fs/promises')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { stripVTControlCharacters } = require('node:util')
const { localPath, preview } = require('./library.cjs')
const { redact } = require('./stream.cjs')
const { connect } = require('./language-rpc.cjs')
const { digest } = require('./checkpoints.cjs')
const { matchingLanguageServers, validLanguageId } = require('./plugin-lsp.cjs')
const { previewRename, applyRename } = require('./language-rename.cjs')

const unsafe = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u
const safe = (s, limit) =>
  typeof s === 'string' && s.length > 0 && s.length <= limit && !unsafe.test(s) && redact(s) === s
const plain = (s) =>
  typeof s !== 'string'
    ? ''
    : redact(stripVTControlCharacters(s))
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
        .replace(/\b((?:api[_-]?key|password|access[_-]?token|authorization)\s*[:=]\s*).+/gi, '$1[hidden]')
const languages = {
  js: 'javascript',
  cjs: 'javascript',
  mjs: 'javascript',
  jsx: 'javascriptreact',
  ts: 'typescript',
  cts: 'typescript',
  mts: 'typescript',
  tsx: 'typescriptreact',
  py: 'python',
  rs: 'rust',
  rb: 'ruby',
  kt: 'kotlin',
  cs: 'csharp',
  md: 'markdown',
  yml: 'yaml',
  sh: 'shellscript',
  h: 'c',
  hpp: 'cpp',
  cc: 'cpp',
}
function language(file) {
  const ext = path.extname(file).slice(1).toLowerCase()
  return Object.hasOwn(languages, ext) ? languages[ext] : ext || 'plaintext'
}

async function source(root, file) {
  if (!safe(file, 512) || file.split(/[\\/]/).some((part) => !part || part.startsWith('.'))) return null
  try {
    const full = await localPath(root, file)
    if (full !== path.join(root, file)) return null
    const stat = await fs.stat(full)
    if (stat.isFile() && stat.size <= 256 * 1024) return { full, version: stamp(stat) }
  } catch {}
  return null
}
const stamp = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
async function executable(selected) {
  try {
    if (safe(selected, 1024) && path.isAbsolute(selected)) {
      const bin = await fs.realpath(selected)
      const stat = await fs.stat(bin)
      if (
        safe(bin, 1024) &&
        stat.isFile() &&
        stat.mode & 0o111 &&
        !/^(?:sh|bash|zsh|fish|docker|podman|colima)$/i.test(path.basename(bin))
      )
        return { bin, version: stamp(stat) }
    }
  } catch {}
  throw Error('Choose a trusted, executable language server.')
}
function point(start) {
  if (![start?.line, start?.character].every((n) => Number.isInteger(n) && n >= 0 && n < 1000000))
    return null
  return { line: start.line + 1, column: start.character + 1 }
}
function diagnostics(path, items) {
  if (!Array.isArray(items)) return null
  return items.slice(0, 100).flatMap((item) => {
    const pos = point(item?.range?.start)
    const message = plain(item?.message).slice(0, 700)
    const severity = Number.isInteger(item?.severity) ? item.severity : 0
    const level = ['note', 'error', 'warning', 'info', 'hint'][severity] || 'note'
    return pos && message ? [{ path, ...pos, message, level }] : []
  })
}
async function locations(root, result) {
  const rows = []
  for (const item of (Array.isArray(result) ? result : [result]).slice(0, 100)) {
    const uri = item?.targetUri ?? item?.uri
    const pos = point((item?.targetSelectionRange ?? item?.targetRange ?? item?.range)?.start)
    if (!pos || !safe(uri, 4096) || !uri.startsWith('file:///') || /[?#]/.test(uri)) continue
    try {
      const file = path.relative(root, fileURLToPath(uri))
      // Check metadata only. The user decides whether to open the file.
      if (await source(root, file)) rows.push({ path: file, ...pos })
    } catch {}
  }
  return rows
}

let active
function languageToolsBusy(id) {
  return !!active && (!id || id === active.project)
}
function closeLanguageTools(id) {
  if (languageToolsBusy(id)) active.stop()
}
function status(session) {
  return { server: session.server, diagnostics: session.diagnostics, pull: session.pull }
}

async function start({ project, root, owner, ask, choose, languageServers }, input) {
  const { id, path: file, args = [], languageId } = input
  if (active) throw Error('Stop the current language server first.')
  if (
    !Array.isArray(args) ||
    args.length > 8 ||
    [...args].some((arg) => !safe(arg, 128)) ||
    /(?:api[_-]?key|password|access[_-]?token|authorization)\b/i.test(args.join(' '))
  )
    throw Error('Use up to eight short arguments without credentials.')
  if (!safe(root, 1024) || !path.isAbsolute(root)) throw Error('Choose a local project folder.')
  const contents = owner.webContents
  const session = { id, root, project: project.id, owner, stop, check, diagnostics: null }
  function stop() {
    if (active !== session) return
    active = null
    session.plan = null
    owner.removeListener('closed', stop)
    contents?.removeListener('render-process-gone', stop)
    contents?.removeListener('did-start-navigation', navigate)
    session.rpc?.close()
  }
  function navigate(event) {
    if (event.isMainFrame && !event.isSameDocument) stop()
  }
  function check() {
    if (
      active !== session ||
      owner.isDestroyed() ||
      project.root !== root ||
      (owner.view && owner.view.current !== project.id)
    )
      throw Error('Language server launch cancelled.')
  }
  async function checkLanguage() {
    if (languageId === undefined) return
    if (!validLanguageId(languageId) || typeof languageServers !== 'function')
      throw Error('Choose a valid imported language ID.')
    const matches = matchingLanguageServers(await languageServers(), file)
    if (!matches.some((row) => row.languageId === languageId))
      throw Error('Language suggestion changed. Reopen Language tools and choose again.')
  }
  active = session
  owner.once('closed', stop)
  contents?.once('render-process-gone', stop)
  contents?.on('did-start-navigation', navigate)
  try {
    const target = await source(root, file)
    if (!target)
      throw Error('Choose a saved project text file up to 256 KB without links or hidden folders.')
    await checkLanguage()
    check()
    const selected = await choose().catch(() => null)
    if (!selected) return null
    const { bin, version } = await executable(selected)
    check()
    const detail = [
      'Project  ' + root,
      'Command  ' + JSON.stringify([bin, ...args]),
      ...(languageId === undefined ? [] : ['Language ID  ' + languageId]),
      'Send the saved text of ' + file + ' to this server for up to 15 minutes.',
      'Only start trusted software in trusted projects. This process runs with your Mac permissions. It can read and change other files, run project code and use the network.',
    ].join('\n\n')
    const approved = await ask('Start a local language server?', detail, 'Start server').catch(() => false)
    if (approved !== true) return null
    check()
    if ((await source(root, file))?.version !== target.version)
      throw Error('The file changed during review. Try again.')
    const text = await preview(root, file).catch(() => null)
    if (text === null || Buffer.byteLength(text) > 256 * 1024 || redact(text) !== text)
      throw Error('Choose a text file up to 256 KB without OpenKey credentials.')
    await checkLanguage()
    if (
      (await source(root, file))?.version !== target.version ||
      (await executable(bin)).version !== version
    )
      throw Error('The executable or file changed during review. Try again.')
    check()
    const uri = pathToFileURL(target.full).href
    const rootUri = pathToFileURL(root).href
    session.uri = uri
    session.file = file
    session.version = target.version
    session.digest = digest(text)
    session.lengths = text.split(/\r\n?|\n/).map((line) => line.length)
    const rpc = connect(
      bin,
      args,
      root,
      (params) => {
        if (params?.uri === uri && (params.version == null || params.version === 1))
          session.diagnostics = diagnostics(file, params.diagnostics)
      },
      stop
    )
    session.rpc = rpc
    const result = await rpc.request(
      'initialize',
      {
        processId: process.pid,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: path.basename(root) }],
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          workspace: { workspaceEdit: { documentChanges: true } },
          textDocument: {
            definition: { linkSupport: true },
            hover: { contentFormat: ['plaintext'] },
            publishDiagnostics: { versionSupport: true },
            diagnostic: {},
            rename: {},
          },
        },
      },
      15000
    )
    check()
    const caps = result?.capabilities
    if (
      !caps ||
      typeof caps !== 'object' ||
      Array.isArray(caps) ||
      (caps.positionEncoding && caps.positionEncoding !== 'utf-16')
    )
      throw Error('Choose a language server with UTF-16 position support.')
    rpc.notify('initialized', {})
    rpc.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: languageId ?? language(file), version: 1, text },
    })
    session.server = path.basename(bin)
    session.pull = !!caps.diagnosticProvider
    return status(session)
  } finally {
    if (!session.server) stop()
  }
}

async function query(session, action, value, ask) {
  if (session.busy) throw Error('Wait for the current language request.')
  session.busy = true
  try {
    const { line, column, newName } = value
    if (action === 'applyRename') return await applyRename(session, value, ask)
    session.plan = null
    if ((await source(session.root, session.file))?.version !== session.version)
      throw Error('Saved file changed. Stop and start the server again.')
    const params = { textDocument: { uri: session.uri } }
    if (action !== 'diagnostic') {
      if (
        !Number.isInteger(line) ||
        line < 1 ||
        line > session.lengths.length ||
        !Number.isInteger(column) ||
        column < 1 ||
        column > session.lengths[line - 1] + 1
      )
        throw Error('Choose a line and column inside the saved file.')
      params.position = { line: line - 1, character: column - 1 }
    }
    if (action === 'rename') return await previewRename(session, params, newName)
    if (action === 'references') params.context = { includeDeclaration: true }
    const result = await session.rpc.request('textDocument/' + action, params)
    if (action === 'diagnostic') {
      if (result?.kind === 'full') session.diagnostics = diagnostics(session.file, result.items)
      return status(session)
    }
    if (action === 'hover') {
      const values = [result?.contents].flat().slice(0, 20)
      return {
        text: values
          .map((v) => plain(v?.value ?? v))
          .join('\n\n')
          .slice(0, 12000),
      }
    }
    if (action === 'completion') {
      const items = Array.isArray(result) ? result : result?.items
      return {
        text: Array.isArray(items)
          ? items
              .slice(0, 100)
              .map((v) => plain(v?.label).slice(0, 120))
              .filter(Boolean)
              .join('\n')
          : '',
      }
    }
    return { rows: await locations(session.root, result) }
  } finally {
    session.busy = false
  }
}

async function languageTools(ctx, action, value) {
  const { project, root, owner } = ctx
  if (!project?.id || project.noFolder || !root || root !== project.root || !owner || !safe(value?.id, 64))
    throw Error('Open language tools in a project first.')
  if (action === 'start') return start(ctx, value)
  const session = active
  if (
    !session ||
    session.id !== value.id ||
    session.owner !== owner ||
    session.project !== project.id ||
    session.root !== root
  ) {
    if (action === 'status' || action === 'stop') return null
    throw Error('Start a language server in this window first.')
  }
  if (action === 'stop') {
    if (session.server && !session.busy) {
      session.busy = true
      await session.rpc.shutdown(session.uri)
    }
    session.stop()
    return null
  }
  if (action === 'status' || (action === 'diagnostic' && !session.pull))
    return session.server ? status(session) : null
  if (
    !session.server ||
    !['definition', 'references', 'hover', 'completion', 'diagnostic', 'rename', 'applyRename'].includes(
      action
    )
  )
    throw Error('Unknown language request.')
  return query(session, action, value, ctx.ask)
}

module.exports = { languageTools, closeLanguageTools, languageToolsBusy }
