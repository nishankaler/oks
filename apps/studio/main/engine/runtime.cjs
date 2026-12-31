const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { randomBytes } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { env } = require('../environment.cjs')

const localFetch = globalThis.fetch
const version = require('../../package.json').openCodeVersion
const appRoot = path.resolve(__dirname, '../..')
const resources = path.basename(appRoot) === 'app.asar' ? path.dirname(appRoot) : undefined
const root = path.resolve(__dirname, '../../../..')
const compiled = path.join(
  root,
  'packages/cli/dist',
  'cli-' + process.platform + '-' + process.arch,
  'bin/opencode'
)

function runtime() {
  if (resources) return { file: path.join(resources, 'opencode-cli'), args: [], source: 'Bundled' }
  if (process.env.STUDIO_OPENCODE_BIN)
    return { file: path.resolve(process.env.STUDIO_OPENCODE_BIN), args: [], source: 'Custom' }
  if (fs.existsSync(compiled)) return { file: compiled, args: [], source: 'Local build' }
  if (
    fs.existsSync(path.join(root, 'node_modules/.bun')) &&
    fs.existsSync(path.join(root, 'packages/cli/node_modules'))
  ) {
    const bun = env.PATH.split(path.delimiter)
      .map((dir) => path.join(dir, 'bun'))
      .find((file) => fs.existsSync(file))
    if (bun)
      return { file: bun, args: ['run', path.join(root, 'packages/cli/src/index.ts')], source: 'Workspace' }
  }
  throw Error(
    'Build the OpenCode CLI with npm run build:engine or set STUDIO_OPENCODE_BIN to a compatible executable.'
  )
}

const adapters = {
  chat: 'openai-compatible',
  responses: 'openai-compatible/responses',
  messages: 'anthropic-compatible',
  gemini: 'google',
}
const limits = [8192, 16384, 32768, 65536, 128000, 200000, 262144, 400000, 524288, 1048576, 2097152]
// The engine treats any ID containing "gpt-4" as a legacy model.
// Keep the context size (including 400000) separate from the family.
const patchID = (size) => 'studio-gpt-patch-' + size
function modelRef(pair, context, multiEdit) {
  const format = pair.protocol === 'chatgpt' ? 'chat' : pair.protocol || 'chat'
  if (!Object.hasOwn(adapters, format)) throw Error('Unsupported provider format.')
  const size = limits.findLast((n) => n <= (context || 128000)) || limits[0]
  // OpenCode selects its native multi-file patch tool by model family. The
  // gateway still supplies the exact user-selected model on every request.
  const patch =
    multiEdit &&
    ['chat', 'responses'].includes(format) &&
    /^gpt-(?:[5-9]|[1-9]\d)(?:[.-]|$)/i.test(pair.model)
  return { providerID: 'studio-' + format, id: patch ? patchID(size) : 'studio-' + size }
}
function configuration(origin, token, tools) {
  const plugin = resources ? path.join(resources, 'studio-bridge') : path.join(__dirname, '../../bridge')
  const models = Object.fromEntries(
    limits.map((context) => [
      'studio-' + context,
      {
        name: 'OpenKey Studio',
        capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
        limit: { context, output: Math.min(16384, context / 4) },
      },
    ])
  )
  const gpt = Object.fromEntries(limits.map((size) => [patchID(size), models['studio-' + size]]))
  const providers = Object.fromEntries(
    Object.entries(adapters).map(([protocol, adapter]) => [
      'studio-' + protocol,
      {
        name: 'OpenKey Studio',
        package: '@opencode/ai/providers/' + adapter,
        settings: { baseURL: origin + '/v1', apiKey: 'studio' },
        models: ['chat', 'responses'].includes(protocol) ? { ...models, ...gpt } : models,
      },
    ])
  )
  return {
    // Studio supplies the complete provider map above. Its private engine
    // does not need a second model catalog or native provider discovery.
    // Keep the SDK loader, built-in tools and guarded policy plugins.
    plugins: [
      // Studio forks only disposable draft snapshots. A fork notice would
      // change the model input compared to the live session at Send.
      '-opencode.fork-notice',
      '-opencode.models.dev',
      '-opencode.provider.*',
      'opencode.provider.dynamic',
      { package: pathToFileURL(plugin).href, options: { origin, token, tools } },
    ],
    providers,
    model: 'studio-chat/studio-128000',
    // The Studio queue owns the user's compaction setting. A second summary
    // here would spend tokens even when the user turned it off.
    compaction: { auto: false, background: false },
    update: 'disable',
    share: 'disabled',
    automations: false,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
  }
}

// The stdio lease closes the private server when Studio exits, including crashes.
// Keep the normal OpenCode service, credentials and project plugins independent.
async function launch(dir, origin, token, tools, onClose) {
  const source = runtime()
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const config = path.join(dir, 'opencode.json')
  fs.writeFileSync(config, JSON.stringify(configuration(origin, token, tools)), { mode: 0o600 })
  const password = randomBytes(32).toString('base64url')
  const proc = spawn(
    source.file,
    [...source.args, 'serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'],
    {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...Object.fromEntries(
          ['HOME', 'PATH', 'LANG', 'LC_ALL', 'USER', 'SHELL', 'TMPDIR', 'TERM', 'LOGNAME']
            .filter((key) => env[key])
            .map((key) => [key, env[key]])
        ),
        XDG_DATA_HOME: path.join(dir, 'data'),
        XDG_CONFIG_HOME: path.join(dir, 'config'),
        XDG_CACHE_HOME: path.join(dir, 'cache'),
        XDG_STATE_HOME: path.join(dir, 'state'),
        OPENCODE_PASSWORD: password,
        OPENCODE_CLIENT: 'openkey-studio',
        OPENCODE_CONFIG: config,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_DISABLE_CLAUDE_CODE: '1',
        OPENCODE_DISABLE_MODELS_FETCH: '1',
        OPENCODE_DISABLE_FILEWATCHER: '1',
        // Studio owns the durable transcript, including delete, undo and memory-off.
        OPENCODE_DB: ':memory:',
      },
    }
  )
  proc.stderr.resume()
  proc.stdin.on('error', () => {})
  const ready = Promise.withResolvers()
  proc.once('error', () => ready.reject(Error('OpenCode could not start. Check the engine in Settings.')))
  proc.once('close', () => {
    ready.reject(Error('OpenCode stopped during startup. Check the engine in Settings.'))
    onClose()
  })
  const timer = setTimeout(() => ready.reject(Error('Timed out starting OpenCode.')), 20000)
  createInterface({ input: proc.stdout }).on('line', (line) => {
    if (!line.startsWith('{')) return
    try {
      const { url } = JSON.parse(line)
      if (/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) ready.resolve(url)
    } catch {}
  })
  try {
    const url = await ready.promise
    const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64')
    return {
      close: () => proc.stdin.end(),
      async api(route, body, signal, method = body ? 'POST' : 'GET') {
        const response = await localFetch(url + '/api/' + route, {
          method,
          headers: { authorization, 'content-type': 'application/json' },
          redirect: 'error',
          body: JSON.stringify(body),
          signal,
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw Error(
            'OpenCode could not process ' +
              route.split('/').at(-1).split('?')[0] +
              ' (HTTP ' +
              response.status +
              ').'
          )
        }
        if (route === 'event') return response.body
        if (response.status !== 204) return (await response.json()).data
      },
    }
  } catch (error) {
    proc.kill()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
module.exports = { runtime, launch, modelRef, version, compiled }
