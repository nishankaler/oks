const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { request } = require('./predict-prompts.cjs')

// Both workers run from the signed package, without a network or inherited credentials.
function worker(root, script, ...args) {
  const source = fs.readFileSync(path.join(__dirname, script), 'utf8')
  return spawn(
    '/usr/bin/sandbox-exec',
    [
      '-p',
      '(version 1)(allow default)(deny network*)',
      path.join(root, 'runtime/bin/python3'),
      '-I',
      '-u',
      '-c',
      source,
      path.join(root, 'model'),
      ...args,
    ],
    {
      env: {
        HOME: process.env.HOME,
        PATH: '/usr/bin:/bin',
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        TOKENIZERS_PARALLELISM: 'false',
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    }
  )
}

function hasAdapter(dir) {
  return ['adapter_config.json', 'adapters.safetensors'].every(
    (file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.size > 0
  )
}

async function train(root, source, signal, progress) {
  const stage = fs.mkdtempSync(path.join(root, 'trained-'))
  try {
    const child = worker(root, 'predict-train.py', stage, source)
    const stop = () => child.kill()
    signal.addEventListener('abort', stop, { once: true })
    const { messages } = request('predict', { context: '{context}' }, { context: true, short: true })
    let state
    const exit = new Promise((resolve) => {
      child.on('error', () => resolve(-1))
      child.on('close', resolve)
      child.stdin.on('error', stop)
      createInterface({ input: child.stdout }).on('line', (line) => {
        // Keep training examples and subprocess diagnostics out of IPC and logs.
        try {
          const { phase, step, total, examples, code } = JSON.parse(line)
          state = { phase, step, total, examples, code }
          if (['reading', 'training', 'validating'].includes(phase))
            progress({ phase, step, total, examples })
        } catch {
          stop()
        }
      })
    })
    child.stdin.end(JSON.stringify({ system: messages[0].content, user: messages[1].content }) + '\n')
    const result = await exit
    signal.removeEventListener('abort', stop)
    signal.throwIfAborted()
    if (state?.code === 'insufficient')
      throw Error(
        'Found too few usable follow-ups. Try a source with at least 24 follow-ups across two or more chats.'
      )
    if (state?.code === 'no_improvement')
      throw Error('Training didn’t improve predictions on held-out chats. Your current model is unchanged.')
    if (result !== 0 || state?.phase !== 'done' || !hasAdapter(stage))
      throw Error('Local training failed. Your current model is unchanged.')
    return { adapterId: path.basename(stage), source, examples: state.examples }
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw error
  }
}

module.exports = { worker, train, hasAdapter }
