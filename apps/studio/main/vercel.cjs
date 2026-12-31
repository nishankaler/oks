const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { stripVTControlCharacters } = require('node:util')

function executable() {
  if (__dirname.includes('app.asar' + path.sep)) return path.resolve(__dirname, '../../vercel')
  return require.resolve('@vercel/vc-native-darwin-' + process.arch + '/bin/vercel')
}

// Accept only the official CLI's device link. Never put the URL, output or code in chat.
function deviceLink(output) {
  const match = stripVTControlCharacters(output).match(
    /https:\/\/vercel\.com\/oauth\/device\?user_code=([a-z0-9-]{6,32})(?=\s)/i
  )
  return match && 'https://vercel.com/oauth/device?user_code=' + match[1]
}
function runCLI(dir, args, signal, open) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(executable(), [...args, '--global-config', dir, '--no-color'], {
      cwd: dir,
      env: { HOME: dir, PATH: '/usr/bin:/bin', CI: '1', NO_COLOR: '1', VERCEL_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      timeout: open ? 300000 : 35000,
    })
    let stdout = '',
      stderr = '',
      opened = false,
      failed = false
    const collect = (chunk, err) => {
      if (err) stderr += chunk
      else stdout += chunk
      if (stdout.length + stderr.length > 8 * 1024 * 1024) {
        failed = true
        child.kill()
        return
      }
      if (open && !opened) {
        const link = deviceLink(stderr) || deviceLink(stdout)
        if (link) {
          opened = true
          Promise.resolve()
            .then(() => {
              signal.throwIfAborted()
              return open(link)
            })
            .catch(() => {
              failed = true
              child.kill()
            })
        }
      }
    }
    child.stdout.setEncoding('utf8').on('data', (v) => collect(v, false))
    child.stderr.setEncoding('utf8').on('data', (v) => collect(v, true))
    child.on('error', () => {
      failed = true
    })
    child.on('close', (code) => {
      if (signal.aborted) return reject(signal.reason)
      if (!failed && code === 0 && (!open || opened)) {
        if (open) return resolve()
        try {
          return resolve(JSON.parse(stdout))
        } catch {}
      }
      reject(
        Error(
          open
            ? 'Vercel sign-in was cancelled, timed out or could not open in your browser.'
            : 'Vercel could not verify this request. Check access or reconnect Vercel.'
        )
      )
    })
  })
}
const endpoints = {
  list_teams: ['/v2/teams', 'teams', ['id', 'name', 'slug']],
  list_projects: ['/v9/projects', 'projects', ['id', 'name', 'framework', 'updatedAt']],
  list_deployments: [
    '/v6/deployments',
    'deployments',
    ['uid', 'name', 'url', 'state', 'target', 'created'],
  ],
}
const tools = Object.keys(endpoints).map((name) => ({
  name,
  description: 'Vercel · ' + name.replace('_', ' '),
  inputSchema: {
    type: 'object',
    properties: {
      ...(name !== 'list_teams' && { teamId: { type: 'string' } }),
      ...(name === 'list_deployments' && { projectId: { type: 'string' } }),
    },
    additionalProperties: false,
  },
}))

// The CLI owns device approval and token refresh. Give it a private, temporary
// profile per operation, independent of the user's global CLI and the project.
async function connectVercel({ session, persist, interactive, open, signal, run = runCLI }) {
  const lifetime = new AbortController()
  let tail = Promise.resolve()
  function request(endpoint, args, operationSignal, login = false) {
    const task = tail.then(async () => {
      const current = AbortSignal.any([operationSignal, lifetime.signal])
      current.throwIfAborted()
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oks-vercel-'))
      const auth = path.join(dir, 'auth.json')
      const config = path.join(dir, 'config.json')
      try {
        if (login) await run(dir, ['login'], current, open)
        else {
          if (!session.auth) throw Error('Connect Vercel from chat first.')
          fs.writeFileSync(auth, session.auth, { mode: 0o600 })
          if (session.config) fs.writeFileSync(config, session.config, { mode: 0o600 })
        }
        const data = await run(dir, ['api', endpoint, '--raw', '--non-interactive', ...args], current)
        current.throwIfAborted()
        if (endpoint === '/v2/user' && (!data?.user?.id || !data.user.username))
          throw Error('Vercel did not confirm your account.')
        const next = fs.readFileSync(auth, 'utf8')
        let valid
        try {
          valid = !!JSON.parse(next).token
        } catch {}
        if (!valid) throw Error('Vercel did not save a usable session.')
        const settings = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : undefined
        if (next !== session.auth || settings !== session.config) {
          session.auth = next
          session.config = settings
          persist()
        }
        return data
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
    tail = task.catch(() => {})
    return task
  }
  let account
  if (session.auth) {
    try {
      account = await request('/v2/user', [], signal)
    } catch (error) {
      if (!interactive || signal.aborted) throw error
    }
  }
  if (!account) {
    if (!interactive) throw Error('Connect Vercel from chat first.')
    account = await request('/v2/user', [], signal, true)
  }
  return {
    account: account.user.username,
    tools,
    client: {
      async close() {
        lifetime.abort()
        await tail
      },
      async invoke(name, input, signal) {
        const tool = tools.find((item) => item.name === name)
        if (!tool || !input || typeof input !== 'object' || Array.isArray(input))
          throw Error('Choose an available Vercel tool.')
        const args = []
        for (const [key, value] of Object.entries(input)) {
          if (
            !Object.hasOwn(tool.inputSchema.properties, key) ||
            typeof value !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,120}$/.test(value)
          )
            throw Error('Use a valid Vercel team or project ID.')
          args.push('--query', key + '=' + value)
        }
        const [endpoint, field, keys] = endpoints[name]
        const result = await request(endpoint, args, signal)
        if (!Array.isArray(result?.[field])) throw Error('Unexpected Vercel response.')
        return JSON.stringify(result[field].map((row) => Object.fromEntries(keys.map((k) => [k, row[k]]))))
      },
    },
  }
}
module.exports = { connectVercel, deviceLink, runCLI }
