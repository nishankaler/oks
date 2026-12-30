const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFile, spawn } = require('node:child_process')
const { promisify, stripVTControlCharacters } = require('node:util')
const { agentEnvironment, env } = require('./environment.cjs')
const { redact } = require('./stream.cjs')

const standard = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
function findProgram(name, dirs) {
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue
    const file = path.join(dir, name)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      if (fs.statSync(file).isFile()) return file
    } catch {}
  }
}
function installed() {
  const dirs = env.PATH.split(path.delimiter)
  return Object.fromEntries(
    ['claude', ...require('./acp-presets.cjs').presets.map((p) => p.id)].flatMap((name) => {
      const file = findProgram(name, dirs)
      return file ? [[name, file]] : []
    })
  )
}

// Discovery may only execute known status commands in standard installation
// directories. Custom executables elsewhere on PATH still need launch review.
function probe(id, args) {
  const program = findProgram(id, standard)
  if (!program) return
  return promisify(execFile)(program, args, {
    cwd: os.tmpdir(),
    env: { ...agentEnvironment(), PATH: [...standard, '/usr/bin', '/bin'].join(path.delimiter) },
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  })
}

async function localAgents() {
  const rows = await Promise.all(
    ['devin', 'claude'].map(async (id) => {
      const devin = id === 'devin'
      const result = probe(id, devin ? ['auth', 'status'] : ['auth', 'status', '--json'])
      if (!result) return
      const name = devin ? 'Devin' : 'Claude Code'
      const unknown = { id, name, connected: null }
      try {
        if (devin) {
          const text = stripVTControlCharacters((await result).stdout).trim()
          if (/^Not logged in\b/i.test(text)) return { id, name, connected: false }
          if (!/^Logged in\b/i.test(text)) return unknown
          const plan = /^\s*Plan:[ \t]+([\w -]{1,40})\s*$/im.exec(text)?.[1]?.trim()
          return { id, name, connected: true, plan }
        }
        // Claude returns 1 with a valid JSON status when signed out.
        const response = await result.catch((error) => error)
        const account = JSON.parse(response.stdout)
        if (
          typeof account.loggedIn !== 'boolean' ||
          (response.code && (response.code !== 1 || account.loggedIn))
        )
          return unknown
        return { id, name, connected: account.loggedIn }
      } catch {
        return unknown
      }
    })
  )
  return rows.filter(Boolean)
}

async function devinModels() {
  try {
    const response = await probe('devin', ['models', 'list', '--format', 'json'])
    if (!response) return []
    return JSON.parse(response.stdout).families.flatMap((family) =>
      family.variants.flatMap((variant) => {
        const id = variant.model_uid
        if (typeof id !== 'string' || !/^[\w][\w./:+-]{0,178}$/.test(id) || redact(id) !== id) return []
        return [{ id, label: redact(String(variant.label || id)).slice(0, 100) }]
      })
    )
  } catch {
    return []
  }
}

function options(provider, model = '', effort = 'default') {
  if (provider !== 'claude') throw Error('Unknown agent.')
  if (!['default', 'low', 'medium', 'high'].includes(effort)) throw Error('Choose a supported effort.')
  if (model && !/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,178}$/.test(model)) throw Error('Check the model ID.')
  const args = [
    '--print',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--setting-sources',
    'user',
    '--disable-slash-commands',
    '--permission-mode',
    'dontAsk',
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    'Read,Glob,Grep',
    '--allowedTools',
    'Read,Glob,Grep',
  ]
  if (model) args.push('--model', model)
  if (effort !== 'default') args.push('--effort', effort)
  return args
}

// Parse only public replies, tool labels, and usage. Never display raw event streams.
function configDirectory(dir) {
  if (!dir) return
  if (
    typeof dir !== 'string' ||
    !path.isAbsolute(dir) ||
    dir.length > 4096 ||
    /[\x00-\x1f]/.test(dir) ||
    redact(dir) !== dir ||
    !fs.statSync(dir).isDirectory()
  )
    throw Error('Choose an existing sign-in folder.')
  return fs.realpathSync(dir)
}
function runCLI({ program, args, cwd, prompt, signal, update, provider, config }) {
  signal.throwIfAborted()
  const clean = agentEnvironment()
  // Studio pins and replaces the copy it downloads. Never let a run install another one.
  clean.DISABLE_AUTOUPDATER = '1'
  if (provider !== 'claude') throw Error('Unknown agent.')
  if (config) clean.CLAUDE_CONFIG_DIR = configDirectory(config)
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, { cwd, env: clean, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = '',
      failure = '',
      reply = '',
      count = 0,
      usage,
      closed = false,
      grace
    const stop = () => {
      if (closed || !proc.pid || grace) return
      const kill = (s) => {
        try {
          process.kill(-proc.pid, s)
        } catch {}
      }
      kill('SIGTERM')
      grace = setTimeout(() => {
        if (!closed) kill('SIGKILL')
      }, 1500)
      grace.unref()
    }
    const timer = setTimeout(
      () => {
        failure = 'Agent timed out.'
        stop()
      },
      15 * 60 * 1000
    )
    signal.addEventListener('abort', stop, { once: true })
    function finish(err) {
      if (closed) return
      closed = true
      clearTimeout(grace)
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return resolve({ stopReason: 'cancelled' })
      if (err || failure || !reply)
        return reject(
          Error(
            failure ||
              'The agent did not return a response. Check its sign-in, project trust and CLI version in Terminal.'
          )
        )
      resolve({ stopReason: 'end_turn', usage })
    }
    function event(line) {
      if (!line.trim()) return
      let row
      try {
        row = JSON.parse(line)
      } catch {
        return
      }
      const message = (text) => {
        if (typeof text !== 'string' || !text.trim()) return
        const chunk = (reply ? '\n\n' : '') + text
        reply += chunk
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } })
      }
      const tool = (title) => update({ sessionUpdate: 'tool_call', title: String(title).slice(0, 200) })
      if (row.type === 'assistant' && Array.isArray(row.message?.content)) {
        for (const part of row.message.content) {
          if (part.type === 'text') message(part.text)
          if (part.type === 'tool_use') tool('Claude · ' + part.name)
        }
      }
      if (row.type === 'result') {
        if (row.is_error)
          failure = 'Claude Code could not finish the turn. Check the CLI and your model access.'
        else if (!reply) message(row.result)
      }
      if (row.usage) {
        const { input_tokens: inputTokens, output_tokens: outputTokens } = row.usage
        if (Number.isSafeInteger(inputTokens) && Number.isSafeInteger(outputTokens))
          usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }
      }
    }
    proc.once('error', finish)
    proc.once('close', (code) => {
      try {
        event(buffer)
      } catch {
        failure = 'Unable to display the final response.'
      }
      finish(code !== 0)
    })
    proc.stdin.on('error', () => stop())
    proc.stderr.resume()
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      if (closed || signal.aborted || failure) return
      count += chunk.length
      if (count > 16 * 1024 * 1024) {
        failure = 'Agent output exceeded the limit.'
        stop()
        return
      }
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()
      try {
        for (const line of lines) event(line)
      } catch (e) {
        failure = redact(e.message)
        stop()
      }
    })
    proc.stdin.end(prompt)
  })
}
module.exports = { configDirectory, installed, localAgents, devinModels, options, runCLI }
