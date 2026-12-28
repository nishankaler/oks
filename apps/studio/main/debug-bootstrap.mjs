// Loaded with --import in Studio's own Node child. No inspector endpoint is opened.
// A separate worker services the inherited pipe while the project's main thread is paused.
import { isMainThread, Worker, workerData, parentPort } from 'node:worker_threads'
import { Session } from 'node:inspector/promises'
import { Socket } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const privateName = /(?:key|secret|auth|pass|token|cookie|credential|bearer|session|env|private)/i

if (isMainThread && process.env.STUDIO_DEBUG_LINES) {
  const lines = JSON.parse(process.env.STUDIO_DEBUG_LINES)
  delete process.env.STUDIO_DEBUG_LINES
  const worker = new Worker(new URL(import.meta.url), {
    execArgv: [],
    workerData: { studioDebugger: true, lines, entry: process.argv[1], root: process.cwd() },
  })
  // Let Node run the original entry point only after the breakpoints are registered.
  await new Promise((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(Error('Debugger stopped during startup.')))
  })
  worker.unref()
  process.once('beforeExit', () => worker.postMessage('finish'))
} else if (!isMainThread && workerData?.studioDebugger === true) {
  await attach(workerData)
}

async function locals(session, frame) {
  const rows = []
  const names = new Set()
  const scopes = frame.scopeChain.filter((s) =>
    ['local', 'block', 'catch', 'module', 'script'].includes(s.type)
  )
  for (const scope of scopes.slice(0, 3)) {
    if (!scope.object.objectId) continue
    const { result } = await session.post('Runtime.getProperties', {
      objectId: scope.object.objectId,
      ownProperties: true,
      generatePreview: false,
    })
    for (const { name, value } of result.slice(0, 80)) {
      if (!value || names.has(name) || privateName.test(name) || !/^[\w$]{1,80}$/.test(name)) continue
      if (['require', 'module', 'exports', '__filename', '__dirname', 'arguments'].includes(name)) continue
      names.add(name)
      // Never call getters, expand objects, read environment entries or send string contents.
      let display = value.subtype || value.type
      if (value.type === 'number' || value.type === 'boolean')
        display = String(value.unserializableValue ?? value.value)
      if (value.type === 'string') display = 'string (' + (value.value?.length || 0) + ')'
      rows.push({ name, display })
      if (rows.length === 24) return rows
    }
  }
  return rows
}

async function attach({ root, entry, lines }) {
  const channel = new Socket({ fd: 3, readable: true, writable: true })
  const session = new Session()
  const scripts = new Map()
  let finishing = false
  const send = (event) => {
    if (!finishing) channel.write(JSON.stringify(event) + '\n')
  }
  function lost() {
    if (!finishing) process.kill(process.pid, 'SIGKILL')
  }
  channel.on('error', lost)
  channel.on('close', lost)
  parentPort.once('message', () => {
    finishing = true
    session.disconnect()
    channel.end()
  })
  session.connectToMainThread()
  session.on('Debugger.scriptParsed', ({ params }) => {
    if (!params.url.startsWith('file:') || scripts.size >= 4000) return
    try {
      const file = path.relative(root, fileURLToPath(params.url))
      if (
        !path.isAbsolute(file) &&
        !file.split(path.sep).some((part) => part.startsWith('.') || part === 'node_modules')
      )
        scripts.set(params.scriptId, file)
    } catch {}
  })
  session.on('Debugger.resumed', () => send({ type: 'running' }))
  session.on('Debugger.paused', async ({ params }) => {
    const stack = []
    const { callFrames, hitBreakpoints } = params
    for (const frame of callFrames) {
      const { scriptId, lineNumber, columnNumber } = frame.location
      const file = scripts.get(scriptId)
      if (!file || file.length > 500) continue
      stack.push({
        path: file,
        line: lineNumber + 1,
        column: columnNumber + 1,
        name: frame.functionName.slice(0, 100) || '(anonymous)',
      })
      if (stack.length === 20) break
    }
    const frame = callFrames[0]
    const values =
      frame && scripts.has(frame.location.scriptId) ? await locals(session, frame).catch(() => []) : []
    send({ type: 'paused', stack, locals: values, breakpoint: !!hitBreakpoints?.length })
  })
  const commands = new Map([
    ['pause', 'Debugger.pause'],
    ['continue', 'Debugger.resume'],
    ['step', 'Debugger.stepOver'],
    ['into', 'Debugger.stepInto'],
    ['out', 'Debugger.stepOut'],
  ])
  let pending = ''
  channel.setEncoding('utf8').on('data', (chunk) => {
    pending += chunk
    if (pending.length > 256) return lost()
    const parts = pending.split('\n')
    pending = parts.pop()
    for (const part of parts) {
      const method = commands.get(part)
      if (!method) return lost()
      session.post(method).catch(() => send({ type: 'rejected' }))
    }
  })
  await session.post('Debugger.enable')
  await session
    .post('Debugger.setBlackboxPatterns', { patterns: ['^node:', '/node_modules/'] })
    .catch(() => {})
  for (const line of lines) {
    await session.post('Debugger.setBreakpointByUrl', {
      url: pathToFileURL(entry).href,
      lineNumber: line - 1,
    })
  }
  send({ type: 'running' })
  parentPort.postMessage('ready')
}
