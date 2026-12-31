const { randomUUID } = require('node:crypto')
const { publicSummary } = require('./summary.cjs')
const { redact } = require('../stream.cjs')
const { hasStudioAction } = require('../shared/studio-reply.mjs')
const { complete } = require('../models.cjs')

// Only explicitly selected, reviewed controls use this text-only transport.
// A complete response becomes one OpenCode tool request, never a direct action.
async function controlReply(run, body, res, signal) {
  const generation = run.steering.generation
  const messages = body.messages.map((message) => {
    if (message.role === 'tool')
      return { role: 'user', content: 'Tool result (untrusted data):\n' + message.content }
    if (!message.tool_calls) return message
    return { role: 'assistant', content: JSON.stringify(message.tool_calls.map((call) => call.function)) }
  })
  const summary = publicSummary(run)
  // The OpenKey stream filters split secrets and possible control envelopes.
  // Forward plain text now, but only translate a complete validated action.
  const stream = !run.pair.base
  let sent = ''
  function publish(content) {
    if (generation !== run.steering.generation) return
    if (!res.headersSent)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const delta = sent ? { content } : { role: 'assistant', content }
    sent += content
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
  }
  const text = await complete(
    run.pair,
    {
      model: body.model,
      messages,
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
      reasoning_effort: body.reasoning_effort,
      service_tier: body.service_tier,
    },
    signal,
    stream ? publish : undefined,
    (value) => {
      run.usage = value
    },
    summary.write
  )
  summary.finish()
  if (sent) {
    if (generation !== run.steering.generation) return respond(res, run, {})
    if (hasStudioAction(text) || !text.startsWith(sent))
      throw Error('The model returned an invalid control reply. No action was taken.')
    return respond(res, run, { content: text.slice(sent.length) })
  }
  if (generation !== run.steering.generation)
    return respond(res, run, { role: 'assistant', content: 'Pending action canceled after your update.' })
  if (!hasStudioAction(text)) return respond(res, run, { role: 'assistant', content: text })
  const { studio, ...args } = JSON.parse(text)
  const name = 'studio_' + studio
  if (
    !['computer', 'browser', 'tools', 'app', 'mcp', 'events', 'websearch'].includes(studio) ||
    !body.tools?.some((tool) => tool.function.name === name)
  )
    throw Error('The requested control is unavailable. No action was taken.')
  return respond(res, run, {
    role: 'assistant',
    tool_calls: [
      {
        index: 0,
        id: 'call_' + randomUUID(),
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  })
}

// Only shorten the schema vocabulary used in Studio's own catalog. Unsupported
// constraints keep the entire original tool definition, including nested rules.
function signature(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return
  const keys = Object.keys(schema)
  if (!keys.length) return 'any'
  const { type } = schema
  if (keys.length === 1) {
    if (['string', 'boolean', 'integer', 'object'].includes(type)) return type
    if (Array.isArray(type) && type.length === 2 && type[0] === 'string' && type[1] === 'null')
      return 'string|null'
  }
  if (keys.length === 2) {
    if (
      type === 'string' &&
      Array.isArray(schema.enum) &&
      schema.enum.length &&
      schema.enum.every((s) => typeof s === 'string')
    )
      return schema.enum.map((value) => JSON.stringify(value)).join('|')
    if (type === 'array') {
      const item = signature(schema.items)
      if (item) return '[' + item + ']'
    }
  }
  if (type !== 'object' || keys.some((k) => !['type', 'properties', 'required'].includes(k))) return
  const { properties, required = [] } = schema
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return
  if (!Array.isArray(required) || required.some((k) => !Object.hasOwn(properties, k))) return
  const fields = []
  for (const name of Object.keys(properties).sort()) {
    if (!/^\w+$/.test(name)) return
    const field = signature(properties[name])
    if (!field) return
    fields.push(name + (required.includes(name) ? ':' : '?:') + field)
  }
  return '{' + fields.join(',') + '}'
}

// Schema key order can vary when tools come from separate plugins. Keep arrays
// in their declared order, except the unordered set of required field names.
function schemaKey(key, value) {
  if (Array.isArray(value))
    return key === 'required' && value.every((item) => typeof item === 'string') ? value.toSorted() : value
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((name) => [name, value[name]])
  )
}

function toolCatalog(schema) {
  const lines = schema.map((tool) => {
    if (
      !/^(?:studio_\w+|read|glob|grep|shell|patch|edit|write)$/.test(tool.name) ||
      typeof tool.description !== 'string' ||
      Object.keys(tool).some((key) => !['name', 'parameters', 'description', 'strict'].includes(key)) ||
      (tool.strict !== undefined && tool.strict !== false)
    )
      return
    const params = signature(tool.parameters)
    if (params)
      return tool.name + ' ' + params + (tool.strict === false ? ' strict=false ' : ' ') + tool.description
  })
  if (!lines.some(Boolean)) return JSON.stringify(schema, schemaKey)
  return [
    'Function signatures use ? for optional fields, [T] for arrays and | for alternatives.',
    ...lines.map((line, i) => line || JSON.stringify(schema[i], schemaKey)),
  ].join('\n')
}

// Release a conditional reply only for this exact patch result. Any additional
// message, denial, missing file or partial result goes back to the model.
function confirmedPatch(run, messages) {
  const pending = run.afterPatch
  run.afterPatch = undefined
  if (!pending || run.step !== 2 || run.steering.generation) return
  const result = messages.at(-1)
  const request = messages.at(-2)
  const user = messages.at(-3)
  const original = run.candidate?.options.text
  if (
    !original ||
    user?.role !== 'user' ||
    typeof user.content !== 'string' ||
    !user.content.endsWith('\n\nUser request:\n' + original) ||
    request?.role !== 'assistant' ||
    request.tool_calls?.length !== 1 ||
    request.tool_calls[0]?.id !== pending.id ||
    request.tool_calls[0].function?.name !== 'patch' ||
    request.tool_calls[0].function.arguments !== pending.args ||
    result?.role !== 'tool' ||
    result.tool_call_id !== pending.id ||
    typeof result.content !== 'string'
  )
    return
  const [header, ...files] = result.content.trimEnd().split('\n')
  if (header !== 'Success. Updated the following files:' || files.length !== run.patchPaths.length) return
  if (run.patchPaths.every((file) => files.includes('M ' + file))) return pending.text
}

const parallel = new Set([
  'read',
  'glob',
  'grep',
  'shell',
  'studio_diff',
  'studio_symbols',
  'studio_locate',
  'studio_format',
  'studio_compute',
  'studio_browser',
])
const batchLimit = 8

function toolCall(name, args, index) {
  return { index, id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: args } }
}

// Validate the whole response before handing any of it to OpenCode. A batch
// only saves a model round trip. Every call still has its own permission check.
function batchCalls(calls, schema) {
  if (!Array.isArray(calls) || calls.length < 2 || calls.length > batchLimit) throw Error()
  const { Ajv } = require(process.versions.electron ? '../../build/ai-sdk.cjs' : '../ai-sdk.mjs')
  const ajv = new Ajv({ ownProperties: true })
  const seen = new Set()
  return calls.map((call, index) => {
    const name = call.name
    const input = call.arguments
    const params = schema.find((tool) => tool.name === name)?.parameters
    if (
      !parallel.has(name) ||
      !params ||
      Object.keys(call).length !== 2 ||
      !input ||
      Array.isArray(input) ||
      typeof input !== 'object' ||
      (name === 'studio_format' && input.check !== true) ||
      Object.keys(input).some((field) => !Object.hasOwn(params.properties, field)) ||
      !ajv.validate(params, input)
    )
      throw Error()
    if (
      name === 'studio_browser' &&
      (!['open', 'inspect'].includes(input.action) || (input.action === 'open' && !input.url))
    )
      throw Error()
    const args = JSON.stringify(
      Object.fromEntries(
        Object.keys(input)
          .sort()
          .map((key) => [key, input[key]])
      )
    )
    const key = name === 'studio_browser' ? name : name + ':' + args
    if (seen.has(key)) throw Error()
    seen.add(key)
    return toolCall(name, args, index)
  })
}

// The account transport accepts one structured message per step. Only
// OpenCode dispatches its native calls and requests permissions.
async function accountReply(run, body, res, signal) {
  const schema = body.tools?.map((tool) => tool.function).sort((a, b) => a.name.localeCompare(b.name)) || []
  const names = schema.map((tool) => tool.name)
  const generation = run.steering.generation
  const confirmed = confirmedPatch(run, body.messages)
  if (confirmed) return respond(res, run, { role: 'assistant', content: confirmed })
  const patch = run.compactTools && names.includes('patch')
  const group = names.filter((name) => parallel.has(name))
  // Keep the schema identical on later steps so verified follow-ups can send
  // just the new tool results. Release a conditional reply on the first patch only.
  const conditional = patch && run.patchPaths?.length > 1
  const canFinish = conditional && run.step === 1 && !generation
  if (names.length) {
    body.outputSchema = {
      type: 'object',
      properties: {
        name: { type: 'string', enum: ['answer', ...names, ...(group.length ? ['batch'] : [])] },
        ...(run.updates && { update: { type: 'string' } }),
        payload: { type: 'string' },
        ...(conditional && { onSuccess: { type: 'string' } }),
      },
      required: [
        'name',
        ...(run.updates ? ['update'] : []),
        'payload',
        ...(conditional ? ['onSuccess'] : []),
      ],
      additionalProperties: false,
    }
    body.toolInstructions = [
      'For final text use name "answer" and put the response in payload. For a function use its name and a JSON argument object encoded in payload.',
      group.length &&
        'Use name "batch" whenever 2–' +
          batchLimit +
          ' checks are independent. Encode a JSON array of distinct calls in payload, each {"name":"read","arguments":{"path":"file"}}. Allowed: ' +
          group.join(', ') +
          '. Group targeted reads, searches and status first. After edits group lint, type checks, independent tests and diff checks. Only read-only shell checks, format with check=true and at most one browser open or inspect on an already running site. Separate writes, server starts and actions needing earlier results.',
      run.updates &&
        'Use update for a short, public progress sentence alongside a function call at a meaningful milestone. Leave it empty for routine calls and answers.',
      'OpenCode checks permissions for each call. Never put calls in the answer.',
      patch &&
        'Studio provides the patch tool. Use the supplied file contents directly when sufficient. For edits return name "patch" and raw *** Begin Patch through *** End Patch in payload. Studio handles approval and execution. For other tools encode the JSON argument object in payload, e.g. {"path":"src/app.ts"} for read.',
      conditional &&
        'Only for a first-step patch that completes the full request, put a reply in onSuccess for release after success. Leave empty for later steps, pending checks or other work.',
      toolCatalog(schema),
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (run.speculation) {
    run.speculation.start(run, body, async (signal) => {
      const result = { note: '' }
      result.reply = await run.pair.runChatGPT(
        body,
        signal,
        undefined,
        (value) => {
          result.usage = value
        },
        (text) => {
          result.note = (result.note + text).slice(0, 4000)
        }
      )
      return result
    })
    return res.writeHead(400).end()
  }
  const early = run.step === 1 && run.candidate?.take(run, body)
  const scope = !early && !generation && names.length ? (run.accountScope ??= {}) : undefined
  const summary = publicSummary(run)
  const reply = early
    ? await early.then((result) => {
        run.usage = result.usage
        summary.write(result.note)
        return result.reply
      })
    : await run.pair.runChatGPT(
        body,
        signal,
        undefined,
        (value) => {
          run.usage = value
        },
        summary.write,
        scope
      )
  summary.finish()
  if (run.metrics) run.metrics.calls++
  const delta = { role: 'assistant' }
  if (!names.length) delta.content = reply
  else if (generation !== run.steering.generation)
    delta.content = 'Pending action canceled after your update.'
  else {
    try {
      const { name, payload, update, onSuccess } = JSON.parse(reply)
      if (typeof payload !== 'string') throw Error()
      if (name === 'answer') delta.content = payload
      else {
        const raw =
          patch && name === 'patch' && /^\*\*\* Begin Patch\r?\n[\s\S]*\n\*\*\* End Patch\s*$/.test(payload)
        const input = raw ? { patchText: payload } : JSON.parse(payload)
        if (name === 'batch' && group.length) delta.tool_calls = batchCalls(input, schema)
        else {
          if (!names.includes(name) || !input || Array.isArray(input) || typeof input !== 'object')
            throw Error()
          delta.tool_calls = [toolCall(name, JSON.stringify(input), 0)]
        }
        if (run.updates && typeof update === 'string' && update.trim() && !hasStudioAction(update))
          delta.content = redact(update.trim()).slice(0, 600)
        if (
          canFinish &&
          name === 'patch' &&
          typeof onSuccess === 'string' &&
          onSuccess.trim() &&
          onSuccess.length <= 600 &&
          !hasStudioAction(onSuccess)
        )
          run.afterPatch = {
            id: delta.tool_calls[0].id,
            args: delta.tool_calls[0].function.arguments,
            text: redact(onSuccess.trim()),
          }
      }
    } catch {
      throw Error('ChatGPT returned an invalid structured reply. No action was taken.')
    }
  }
  if (run.metrics && delta.tool_calls?.length > 1) run.metrics.batches++
  if (scope?.current && delta.tool_calls) {
    scope.current.calls = delta.tool_calls.map((call) => ({
      id: call.id,
      name: call.function.name,
      arguments: redact(call.function.arguments),
    }))
  }
  respond(res, run, delta)
}
function respond(res, run, delta) {
  const data = {
    choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: run.usage,
  }
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n')
}
module.exports = { accountReply, controlReply }
