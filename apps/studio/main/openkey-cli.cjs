#!/usr/bin/env node
const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const readline = require('node:readline')
// This file also runs by itself after Save client. Keep a session bound to
// one profile, including while a second copy of Studio starts or exits.
let endpoint
function studioSocket(optional = false) {
  // This resolver also runs on a paired Mac inside the fixed socket relay.
  const fs = require('node:fs')
  const path = require('node:path')
  const data = process.env.STUDIO_DATA_DIR
  const folders = data
    ? [path.resolve(data)]
    : ['OpenKey Studio (OpenCode)', 'OpenKey Studio Development', 'OpenKey Studio'].map((name) =>
        path.join(require('node:os').homedir(), 'Library', 'Application Support', name)
      )
  const sockets = folders.flatMap((folder) => {
    const dir = path.join(folder, 'cli')
    const file = path.join(dir, 'studio.sock')
    const info = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!info) return []
    const parent = fs.lstatSync(dir)
    if (
      !parent.isDirectory() ||
      parent.uid !== process.getuid() ||
      parent.mode & 0o077 ||
      !info.isSocket() ||
      info.uid !== process.getuid()
    )
      throw Error('Use a private Studio command directory and socket owned by your user.')
    return [file]
  })
  if (sockets.length > 1) throw Error('Multiple Studio profiles found. Set STUDIO_DATA_DIR to choose one.')
  if (!sockets.length && !optional)
    throw Error('Open Studio and enable Local commands in workspace preferences.')
  return sockets[0]
}
function request(args, signal) {
  return new Promise((resolve, reject) => {
    endpoint ??= studioSocket()
    const socket = net.createConnection({ path: endpoint, signal })
    let reply = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify(args) + '\n'))
    socket.on('data', (chunk) => (reply += chunk))
    socket.on('end', () => {
      try {
        const { error, result } = JSON.parse(reply)
        if (error) reject(Error(error))
        else resolve(result)
      } catch {
        reject(Error('Studio closed the connection.'))
      }
    })
    socket.on('error', () =>
      reject(Error('Open Studio and enable Local commands in workspace preferences.'))
    )
  })
}
async function mini(project, model) {
  const projects = await request(['projects']),
    models = await request(['models'])
  project ??= projects.find((p) => p.root === process.cwd())?.id || projects[0]?.id
  model ??= models[0]?.id
  if (!project || !model) throw Error('Open a project and connect a model first.')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '› ' })
  let chat
  console.log('OpenKey Studio · /new · /clear · /exit')
  rl.prompt()
  for await (const line of rl) {
    if (line === '/exit') break
    if (line === '/clear') console.clear()
    else if (line === '/new') chat = null
    else if (line.trim())
      try {
        const reply = await request(chat ? ['continue', chat, line] : ['run', project, model, line])
        chat = reply.id
        console.log(reply.text || reply.status)
      } catch (e) {
        console.error(e.message)
      }
    // The input may have closed while Studio was answering.
    if (!rl.closed) rl.prompt()
  }
  rl.close()
}
function acp(model) {
  const sessions = new Map(),
    running = new Map()
  const write = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  const message = (sessionId, text, role = 'agent') =>
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: role + '_message_chunk', content: { type: 'text', text } },
      },
    })
  async function options(row) {
    const models = await request(['models'])
    const current = models.find((m) => m.id === row.model) || models[0]
    if (!current) throw Error('Connect a model in Studio first.')
    row.model = current.id
    return {
      modes: {
        currentModeId: row.mode || 'explore',
        availableModes: [
          { id: 'explore', name: 'Explore', description: 'Read only' },
          { id: 'build', name: 'Build', description: 'Review actions in Studio' },
        ],
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          type: 'select',
          currentValue: row.model,
          options: models.map((m) => ({ value: m.id, name: m.model || m.id })),
        },
      ],
    }
  }
  async function handle({ method, params: p = {} }) {
    if (method === 'initialize')
      return {
        protocolVersion: 1,
        agentInfo: { name: 'OpenKey Studio', version: (await request(['status'])).version },
        authMethods: [{ id: 'studio', name: 'OpenKey browser sign-in' }],
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {}, delete: {} },
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
        },
      }
    if (method === 'authenticate') {
      if (p.methodId !== 'studio' || !(await request(['login']))) throw Error('Sign-in cancelled.')
      return {}
    }
    if (method === 'session/list') {
      const projects = await request(['projects'])
      const rows = await request(['sessions'])
      return {
        sessions: rows
          .map((c) => ({
            sessionId: c.id,
            cwd: projects.find((x) => x.id === c.project)?.root,
            title: c.title,
            updatedAt: new Date(c.updated || 0).toISOString(),
          }))
          .filter((c) => c.cwd && (!p.cwd || c.cwd === p.cwd)),
      }
    }
    if (method === 'session/new') {
      const project = (await request(['projects'])).find((x) => x.root === p.cwd)
      if (!project) throw Error('Open this directory in Studio first.')
      const row = { project: project.id, model, mode: 'explore' }
      const config = await options(row)
      const { id } = await request(['session', 'new', project.id, row.model])
      row.chat = id
      sessions.set(id, row)
      return { sessionId: id, ...config }
    }
    const id = p.sessionId
    if (method === 'session/cancel') {
      running.get(id)?.abort()
      return null
    }
    if (method === 'session/close') {
      running.get(id)?.abort()
      sessions.delete(id)
      return {}
    }
    if (method === 'session/delete') {
      const result = await request(['session', 'delete', id])
      if (!result.removed) throw Error('Deletion cancelled.')
      sessions.delete(id)
      return {}
    }
    if (['session/load', 'session/resume', 'session/fork'].includes(method)) {
      const listed = (await request(['sessions'])).find((x) => x.id === id)
      if (!listed) throw Error('Session unavailable.')
      if (p.cwd && !(await request(['projects'])).some((x) => x.root === p.cwd && x.id === listed.project))
        throw Error('Project does not match.')
      const chat = method === 'session/fork' ? (await request(['session', 'fork', id])).id : id
      const row = { chat, model: model || listed.model, mode: 'explore', project: listed.project }
      if (method === 'session/load') {
        const raw = JSON.parse(await request(['export', id, 'json']))
        for (const m of raw.turns.flat()) message(id, m.text, m.role === 'user' ? 'user' : 'agent')
      }
      sessions.set(chat, row)
      return { sessionId: chat, ...(await options(row)) }
    }
    const session = sessions.get(id)
    if (!session || running.has(id)) throw Error('Open an idle session first.')
    if (method === 'session/set_mode') {
      if (!['explore', 'build'].includes(p.modeId)) throw Error('Choose Explore or Build.')
      session.mode = p.modeId
      return {}
    }
    if (method === 'session/set_config_option') {
      if (p.configId !== 'model' || !(await request(['models'])).some((m) => m.id === p.value))
        throw Error('Unknown model.')
      session.model = p.value
      return { configOptions: (await options(session)).configOptions }
    }
    if (method !== 'session/prompt') throw Object.assign(Error('Unsupported method.'), { code: -32601 })
    const images = [],
      parts = []
    for (const item of p.prompt) {
      if (item.type === 'text') parts.push(item.text)
      else if (item.type === 'image') images.push({ data: item.data, mimeType: item.mimeType })
      else if (item.type === 'resource' && typeof item.resource?.text === 'string')
        parts.push('Attached context:\n' + item.resource.text)
      else if (item.type === 'resource_link') parts.push('Resource reference: ' + item.uri)
      else throw Error('Use text, images or text resources.')
    }
    const prompt = parts.join('\n') || (images.length ? 'Describe the attached images.' : '')
    const c = new AbortController()
    running.set(id, c)
    try {
      const reply = await request(
        ['acp-prompt', session.chat, session.model, session.mode, prompt, JSON.stringify(images)],
        c.signal
      )
      if (reply.text) message(id, reply.text)
      return { stopReason: reply.status === 'completed' ? 'end_turn' : 'cancelled' }
    } catch (e) {
      if (c.signal.aborted) return { stopReason: 'cancelled' }
      throw e
    } finally {
      running.delete(id)
    }
  }
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    let rpc
    try {
      rpc = JSON.parse(line)
      const result = await handle(rpc)
      if (rpc.id != null) write({ id: rpc.id, result })
    } catch (e) {
      if (!rpc || rpc.id != null)
        write({
          id: rpc?.id ?? null,
          error: { code: typeof e.code === 'number' ? e.code : rpc ? -32602 : -32700, message: e.message },
        })
    }
  })
}
function clientRequest(args, signal) {
  if (
    !Array.isArray(args) ||
    !args.every((v) => typeof v === 'string') ||
    ![
      'projects',
      'models',
      'sessions',
      'stats',
      'run',
      'build',
      'continue-build',
      'continue',
      'stop',
      'export',
      'agents',
      'status',
    ].includes(args[0])
  )
    throw Error('Unsupported arguments.')

  return request(args, signal)
}
async function stdio() {
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    try {
      if (line.length > 63000) throw Error('Too large.')
      const result = await clientRequest(JSON.parse(line))
      console.log(JSON.stringify({ result }))
    } catch (e) {
      console.log(JSON.stringify({ error: e.message }))
    }
  }
}
async function serve(options) {
  let port = '0'
  const origins = new Set()
  for (let i = 0; i < options.length; i++) {
    const value = options[i]
    if (value === '--port') port = options[++i]
    else if (value === '--hostname') {
      if (!['127.0.0.1', 'localhost'].includes(options[++i])) throw Error('Choose a loopback hostname.')
    } else if (value === '--cors') {
      const origin = options[++i],
        u = new URL(origin)
      if (
        !['http:', 'https:'].includes(u.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) ||
        origin !== u.origin
      )
        throw Error('Choose a local browser origin without a path.')
      origins.add(origin)
    } else if (i === 0 && /^\d+$/.test(value)) port = value
    else throw Error('Use serve [port], --port, --hostname, --cors, --service or --stdio.')
  }

  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw Error('Choose a local port.')
  await request(['status'])
  const token = require('node:crypto').randomBytes(32).toString('hex')
  const server = require('node:http').createServer(async (req, res) => {
    const end = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.origin) {
      if (!origins.has(req.headers.origin)) return end(401, { error: 'Origin not permitted.' })
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        return end(204)
      }
    }
    if (req.headers.authorization !== 'Bearer ' + token)
      return end(401, { error: 'Authorization required.' })
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      if (
        req.method === 'GET' &&
        ['/status', '/models', '/sessions', '/projects', '/stats', '/mcp'].includes(req.url)
      )
        return end(200, await request([req.url.slice(1)], controller.signal))
      const session = /^\/session\/([a-zA-Z0-9_-]+)(?:\/(prompt|abort|fork|messages))?$/.exec(req.url)
      if (req.method === 'GET' && req.url === '/session')
        return end(200, await request(['sessions'], controller.signal))
      if (req.method === 'GET' && session?.[2] === 'messages')
        return end(200, JSON.parse(await request(['export', session[1], 'json'], controller.signal)))
      if (req.method === 'GET' && session && !session[2]) {
        const row = (await request(['sessions'], controller.signal)).find((s) => s.id === session[1])
        return row ? end(200, row) : end(404, { error: 'Unknown chat.' })
      }
      if (req.method !== 'POST' || !(['/command', '/session'].includes(req.url) || session?.[2]))
        return end(404, { error: 'Unknown route.' })
      req.setEncoding('utf8')
      let input = ''
      for await (const chunk of req) {
        input += chunk
        if (input.length > 63000) return end(413, { error: 'Too large.' })
      }
      const data = JSON.parse(input || '{}')
      if (req.url === '/session') {
        if (typeof data.project !== 'string' || typeof data.model !== 'string')
          throw Error('Choose a project and model.')
        return end(201, await request(['session', 'new', data.project, data.model], controller.signal))
      }
      if (session) {
        if (session[2] === 'fork')
          return end(201, await request(['session', 'fork', session[1]], controller.signal))
        if (session[2] === 'abort') return end(200, await request(['stop', session[1]], controller.signal))
        if (session[2] !== 'prompt' || typeof data.text !== 'string' || !data.text.trim())
          throw Error('Send a text prompt.')
        return end(
          200,
          await request(
            [data.mode === 'build' ? 'continue-build' : 'continue', session[1], data.text],
            controller.signal
          )
        )
      }
      end(200, await clientRequest(data, controller.signal))
    } catch (e) {
      if (!res.destroyed) end(400, { error: e.message })
    }
  })
  server.maxConnections = 12
  server.on('error', (e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  server.listen(Number(port), '127.0.0.1', () =>
    console.log(JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port, token }))
  )
}
async function main() {
  if (!args.length || (args.length === 1 && /^(?:\.{1,2}(?:\/|$)|\/)/.test(args[0]))) {
    const project = fs.realpathSync(args[0] || '.')
    if (!fs.statSync(project).isDirectory()) throw Error('Choose a project directory.')
    require('node:child_process').execFileSync('/usr/bin/open', [
      '-n',
      '-a',
      'OpenKey Studio',
      '--args',
      '--project=' + project,
    ])
    return
  }
  if (['run', 'continue'].includes(args[0]) && args[1] === '--build')
    args.splice(0, 2, args[0] === 'run' ? 'build' : 'continue-build')
  if (['help', '--help', '-h'].includes(args[0]))
    return console.log(
      [
        'OpenKey Studio · launch in the current directory or pass ./folder',
        'status | projects | models | mcp | sessions [project] | agents project | stats [project] [days]',
        'panel [list|name] | project id codebase "question" | project id symbols|tests|problems',
        'action [list|name] · Studio asks before acting on the current desktop window',
        'project id knowledge|tasks|workflows|review-notes [action [JSON]] · reviewed in Studio',
        'run [--build] project model "prompt" | continue [--build] chat "text" | open chat | stop chat | export chat [json]',
        'serve [port | --stdio | --service] | api [command ...] | mini [project model] | acp [model] | upgrade | uninstall | debug heap-dump',
        'debug config | debug paths | debug logs | reload | auth list | auth login | auth logout | auth switch model',
        'auth export | auth import | plugin list | plugin add | plugin remove name | plugin check [name] | plugin update [name]',
        'mcp list | mcp add JSON | mcp auth name | mcp logout name | session import project | session delete chat',
        'service start | service restart | service stop | service get | service set maxClients|timeout number | service unset key',
        'pair sshAlias | machine [list] | machine add sshAlias | machine update id [alias] | machine remove id | machine exec id projects',
        'machine copy|move local:projectID/path host:projectID/path | machine forward host localPort remotePort | machine forwards | machine unforward id',
        'Enable Local commands in Studio preferences. Studio reviews model requests and transcript exports.',
        'Set STUDIO_DATA_DIR to the profile folder when more than one copy of Studio is running.',
      ].join('\n  ')
    )
  if (args[0] === 'serve') {
    if (args.length === 2 && args[1] === '--stdio') return stdio()
    if (args.length === 2 && args[1] === '--service') args.splice(0, 2, 'service', 'start')
    else return serve(args.slice(1))
  }
  if (args[0] === 'api') {
    console.log(JSON.stringify(await request(args.length > 1 ? args.slice(1) : ['status'])))
    return
  }
  if (args[0] === 'mini') return mini(...args.slice(1))
  if (args[0] === 'acp') return acp(args[1])
  if (args[0] === 'service' && args[1] === 'start' && !studioSocket(true)) {
    if (process.env.STUDIO_DATA_DIR) throw Error('Enable Local commands in the selected Studio profile.')
    require('node:child_process').execFileSync(
      '/usr/bin/open',
      ['-n', '-g', '-a', 'OpenKey Studio', '--args', '--studio-service'],
      { env: { HOME: require('node:os').homedir(), PATH: '/usr/bin:/bin' } }
    )
    for (let i = 0; i < 120; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (studioSocket(true)) break
    }
  }
  const result = await request(args)
  if (result != null) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2))
}
module.exports = { studioSocket }
if (require.main === module)
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
