const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Agent } = require('../main/agent.cjs')
const { Library } = require('../main/library.cjs')
const { traces } = require('../main/traces.cjs')
const cases = require('../test/replay/cases.json')

const spans = ['submit', 'routed', 'ack', 'firstText', 'firstToolDispatch', 'firstToolResult', 'final', 'cancelled']
const model = {
  id: 'fixture-model',
  model: 'fixture-model',
  label: 'Synthetic fixture model',
  key: 'fixture-key-not-a-credential',
  base: 'https://fixture.invalid/v1',
  protocol: 'chat',
  context: 32000,
}
const fixtureFiles = {
  'notes.txt': 'The fixture is calm.',
  'config.txt': 'mode=local',
  'manifest.txt': 'fixture-only manifest',
  'source.txt': 'synthetic source line one\nsynthetic source line two',
  'summary.txt': 'synthetic status summary',
  'index.txt': 'target.txt',
  'target.txt': 'dependent fixture result',
  'config-index.txt': 'config-target.txt',
  'config-target.txt': 'fixture-only configuration target',
  'manifest-index.txt': 'manifest-source.txt',
  'manifest-source.txt': 'synthetic manifest source',
  'route.txt': 'route-target.txt',
  'route-target.txt': 'local fixture route',
  'pointer.txt': 'pointer-target.txt',
  'pointer-target.txt': 'synthetic pointer value',
  'chain.txt': 'chain-target.txt',
  'chain-target.txt': 'resolved fixture chain',
  'chain-root.txt': 'chain-leaf.txt',
  'chain-leaf.txt': 'synthetic chain leaf',
  'chain-leaf-index.txt': 'chain-leaf-value.txt',
  'chain-leaf-value.txt': 'synthetic leaf value',
  'final-index.txt': 'final-target.txt',
  'final-target.txt': 'final pointer fixture data',
  'status.txt': 'ready',
  'status-index.txt': 'status-record.txt',
  'status-record.txt': 'ready fixture record',
  'record-a.txt': 'synthetic record A',
  'record-b.txt': 'synthetic record B',
  'record-c.txt': 'synthetic record C',
  'left.txt': 'left fixture',
  'right.txt': 'right fixture',
  'empty.txt': '',
}

function nearestRank(values, percentile) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(percentile * sorted.length) - 1)]
}

function metric(values, runs) {
  const finite = values.filter(Number.isFinite)
  return {
    n: finite.length,
    median: nearestRank(finite, 0.5),
    p95: runs >= 20 ? nearestRank(finite, 0.95) : null,
  }
}

function wait(milliseconds, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || Error('Scripted request cancelled.'))
  return new Promise((resolve, reject) => {
    const done = () => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }
    const timer = setTimeout(done, milliseconds)
    const abort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(signal.reason || Error('Scripted request cancelled.'))
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function createFixture(latencyMs) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-replay-'))
  const root = path.join(home, 'project')
  fs.mkdirSync(root)
  const library = new Library(home)
  const project = library.open(root).id
  let finishTurn
  let engineRuns = 0
  let currentCase
  let toolSequence = []
  let writes = 0
  let sends = 0
  let instructions = ''

  const vault = {
    read(id) {
      if (id !== model.id) throw Error('Replay fixture model unavailable.')
      return model
    },
    forRequest(id, signal) {
      signal?.throwIfAborted()
      return this.read(id)
    },
    list() {
      return [model]
    },
  }
  const tools = {
    async context() {
      return 'Synthetic replay tools only.'
    },
    connections: { active: new Map(), list: () => [] },
    async direct(_threadId, operation) {
      if (operation.studio === 'computer') {
        sends++
        return 'Synthetic computer input delivered.'
      }
      const name = operation.tool
      toolSequence.push(name)
      const args = operation.arguments || {}
      if (name === 'read') return fixtureFiles[args.path] ?? ''
      if (name === 'write_draft') {
        writes++
        return 'Synthetic draft updated.'
      }
      if (name === 'send_draft') {
        sends++
        return 'Synthetic draft sent.'
      }
      throw Error('Unsupported scripted tool.')
    },
  }
  const agent = new Agent(home, library, vault, (event) => {
    if (event.method === 'turn/completed') finishTurn?.(event.params.turn)
  }, tools)
  agent.engine.run = async (request) => {
    instructions = request.instructions || ''
    const attempt = engineRuns++
    const scriptedCase = currentCase
    const scriptedRequest = async (error) => {
      request.turn.performance.calls++
      await wait(latencyMs, request.signal)
      if (error === 'malformed-json') {
        try {
          JSON.parse('{')
        } catch {
          throw Error('Scripted provider returned malformed JSON')
        }
      }
      if (error) throw Error('Scripted provider HTTP ' + error)
    }
    const executeStep = async (step) => {
      const args = Object.fromEntries(
        Object.entries(step.args || {}).map(([key, value]) => [
          key,
          value === '$previous' ? request.previousResult : value,
        ])
      )
      const input =
        step.studio === 'computer' ? args : { server: 'fixture', tool: step.tool, arguments: args }
      const result = await request.execute(step.studio || 'app', input, request.tools(), randomUUID())
      return result.content?.[0]?.text || ''
    }
    const sendFinal = (text) => {
      const itemId = randomUUID()
      request.emit('item/agentMessage/delta', { itemId, delta: text })
      request.append({ id: itemId, type: 'agentMessage', text })
    }

    if (scriptedCase.cancelThenRetry && attempt === 0) {
      await scriptedRequest()
      sendFinal('Partial scripted response.')
      const aborted = new Promise((resolve, reject) => {
        if (request.signal.aborted) return reject(request.signal.reason)
        request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
      })
      const timer = setTimeout(() => agent.stop(request.chat.id), Math.max(0, latencyMs))
      try {
        await aborted
      } finally {
        clearTimeout(timer)
      }
      return
    }

    if (scriptedCase.providerError) {
      await scriptedRequest(scriptedCase.providerError)
      return
    }
    if (scriptedCase.malformedJson) {
      await scriptedRequest('malformed-json')
      return
    }
    let providerResponseReady = false
    if (scriptedCase.retryError) {
      try {
        await scriptedRequest(scriptedCase.retryError)
      } catch {
        await scriptedRequest()
        providerResponseReady = true
      }
    }

    const steps = scriptedCase.cancelThenRetry ? scriptedCase.retrySteps || [] : scriptedCase.steps || []
    let previousResult
    for (const group of steps) {
      if (!providerResponseReady) await scriptedRequest()
      providerResponseReady = false
      const results = await Promise.all(
        group.map((step) => executeStep({ ...step, args: { ...step.args } }))
      )
      previousResult = results[0]
      request.previousResult = previousResult
    }
    if (!providerResponseReady) await scriptedRequest()
    sendFinal(scriptedCase.finalText)
  }

  return {
    agent,
    library,
    project,
    reset() {
      engineRuns = 0
      toolSequence = []
      writes = 0
      sends = 0
      instructions = ''
    },
    get toolSequence() {
      return toolSequence
    },
    get writes() {
      return writes
    },
    get sends() {
      return sends
    },
    get instructions() {
      return instructions
    },
    async send(options) {
      currentCase = options
      const done = new Promise((resolve) => {
        finishTurn = resolve
      })
      const usesTools = !!(options.steps?.length || options.retrySteps?.length)
      const id = typeof options.id === 'string' && options.id.startsWith('local-') ? options.id : undefined
      const tags = usesTools ? [{ kind: 'connection', id: 'fixture' }] : []
      if (options.steps?.flat(2).some((step) => step.studio === 'computer'))
        tags.push({ kind: 'builtin', id: 'computer' })
      const chat = await agent.send({
        ...(id ? { id } : {}),
        model: model.id,
        mode: usesTools ? 'edit' : 'read',
        project,
        tags,
        text: options.prompt,
      })
      const turn = await done
      await new Promise((resolve) => setImmediate(resolve))
      return { chat, turn }
    },
    close() {
      agent.engine.close()
      fs.rmSync(home, { recursive: true, force: true })
    },
  }
}

function aggregate(rows) {
  const durations = {}
  for (const span of spans) {
    const candidates = rows.map((row) => row.durations[span]).filter(Number.isFinite)
    if (candidates.length) durations[span] = span === 'final' ? candidates.at(-1) : candidates[0]
  }
  return {
    durations,
    modelCalls: rows.reduce((sum, row) => sum + row.modelCalls, 0),
    toolCalls: rows.reduce((sum, row) => sum + row.toolCalls, 0),
  }
}

function assertCase(item, fixture, turns, trace) {
  const statuses = turns.map((turn) => turn.status)
  const expectedStatuses = item.expectedTurnStatuses || [item.expectedStatus || 'completed']
  const final = turns.findLast((turn) => turn.status === 'completed')
  const finalText = final?.items.findLast((row) => row.type === 'agentMessage')?.text || null
  const expectedTools = item.expectedToolSequence || []
  const expectedWrites = item.expectedWrites || 0
  const expectedSends = item.expectedSends || 0
  const expectedToolCalls = item.expectedToolCalls ?? expectedTools.length
  const expectedCalls =
    item.expectedModelCalls ??
    (item.cancelThenRetry
      ? 1 + (item.retrySteps?.length || 0) + 1
      : (item.steps?.length || 0) + 1 + (item.retryError ? 1 : 0))

  if (JSON.stringify(statuses) !== JSON.stringify(expectedStatuses))
    throw Error(
      item.id +
        ': expected turn statuses ' +
        JSON.stringify(expectedStatuses) +
        ', got ' +
        JSON.stringify(statuses) +
        ' with errors ' +
        JSON.stringify(turns.map((turn) => turn.error))
    )
  if ((item.expectedStatus || 'completed') === 'failed' && turns.at(-1)?.error?.message !== item.expectedError)
    throw Error(item.id + ': expected error ' + item.expectedError + ', got ' + turns.at(-1)?.error?.message)
  if (item.finalText !== undefined && finalText !== item.finalText)
    throw Error(item.id + ': expected final text ' + JSON.stringify(item.finalText) + ', got ' + JSON.stringify(finalText))
  if (JSON.stringify(fixture.toolSequence) !== JSON.stringify(expectedTools))
    throw Error(item.id + ': expected tools ' + JSON.stringify(expectedTools) + ', got ' + JSON.stringify(fixture.toolSequence))
  if (fixture.writes !== expectedWrites)
    throw Error(item.id + ': unexpected writes; expected ' + expectedWrites + ', got ' + fixture.writes)
  if (fixture.sends !== expectedSends)
    throw Error(item.id + ': duplicate or missing sends; expected ' + expectedSends + ', got ' + fixture.sends)
  if (item.expectedToolError) {
    const toolErrors = turns.flatMap((turn) => turn.items || []).filter((row) => {
      return row.aggregatedOutput === item.expectedToolError
    })
    const expectedToolErrorCount = item.expectedToolErrorCount || 1
    if (toolErrors.length !== expectedToolErrorCount)
      throw Error(
        item.id +
          ': expected ' +
          expectedToolErrorCount +
          ' exact tool errors ' +
          JSON.stringify(item.expectedToolError) +
          ', got ' +
          toolErrors.length
      )
  }
  if (item.expectedInstruction && !fixture.instructions.includes(item.expectedInstruction))
    throw Error(item.id + ': expected system instruction ' + JSON.stringify(item.expectedInstruction))
  if (trace.modelCalls !== expectedCalls)
    throw Error(item.id + ': expected ' + expectedCalls + ' model calls, got ' + trace.modelCalls)
  if (trace.toolCalls !== expectedToolCalls)
    throw Error(item.id + ': expected ' + expectedToolCalls + ' tool calls, got ' + trace.toolCalls)
  return { statuses, finalText, writes: fixture.writes, sends: fixture.sends }
}

async function runSample(item, fixture, latencyMs) {
  fixture.reset()
  traces.clear()
  const turns = []
  if (item.cancelThenRetry) {
    const first = await fixture.send({ ...item, replayPhase: 'cancelled-attempt' })
    turns.push(first.turn)
    const retry = await fixture.send({ ...item, id: first.chat.id, replayPhase: 'retry' })
    turns.push(retry.turn)
  } else {
    const result = await fixture.send(item)
    turns.push(result.turn)
  }
  const trace = aggregate(traces.list())
  const check = assertCase(item, fixture, turns, trace)
  return { ...trace, ...check, latencyMs }
}

async function runReplay({ runs = 30, latencyMs = 2 } = {}) {
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 1000)
    throw Error('Runs must be an integer from 1 to 1000.')
  if (!Number.isFinite(latencyMs) || latencyMs < 0 || latencyMs > 1000)
    throw Error('Latency must be from 0 to 1000 milliseconds.')
  const resultCases = []
  for (const item of cases) {
    const fixture = createFixture(latencyMs)
    const samples = []
    try {
      for (let index = 0; index < runs; index++)
        samples.push(await runSample(item, fixture, latencyMs))
    } finally {
      fixture.close()
    }
    const summary = (field) => metric(samples.map((sample) => sample[field]), runs)
    const spanSummary = Object.fromEntries(
      spans.map((span) => [span, metric(samples.map((sample) => sample.durations[span]), runs)])
    )
    resultCases.push({
      id: item.id,
      category: item.category,
      status: 'passed',
      spans: spanSummary,
      modelCalls: summary('modelCalls'),
      toolCalls: summary('toolCalls'),
      writes: summary('writes'),
      sendCalls: summary('sends'),
    })
  }
  return {
    provider: 'scripted-local-fixture',
    liveProvider: false,
    warm: true,
    runs,
    latencyMs,
    node: process.version,
    machine: os.type() + ' ' + os.arch(),
    cases: resultCases,
  }
}

function parseArguments(argv) {
  const options = { runs: 30, latencyMs: 2 }
  for (const arg of argv) {
    if (arg.startsWith('--runs=')) options.runs = Number(arg.slice('--runs='.length))
    else if (arg.startsWith('--latency-ms=')) options.latencyMs = Number(arg.slice('--latency-ms='.length))
    else throw Error('Unknown argument: ' + arg)
  }
  return options
}

if (require.main === module) {
  runReplay(parseArguments(process.argv.slice(2)))
    .then((result) => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
    .catch((error) => {
      process.stderr.write(error.stack + '\n')
      process.exitCode = 1
    })
}

module.exports = { runReplay }
