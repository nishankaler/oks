const { randomBytes } = require('node:crypto')
const { createServer } = require('node:http')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { read } = require('./engine/gateway.cjs')
const { apiFetch, base, requestError } = require('./openkey.cjs')
const { keyPattern } = require('./configured-key.cjs')
const { modelSpecs } = require('./shared/model-specs.cjs')
const { modelLabel } = require('./model-label.cjs')
const { asStream } = require('./protocols.cjs')

function catalog(models) {
  const rows = models.list().filter((row) => /^(key|cli)-/.test(row.id) && !row.needsSync)
  const counts = new Map()
  for (const row of rows) counts.set(row.model, (counts.get(row.model) || 0) + 1)
  return rows.flatMap((row) => {
    const spec = modelSpecs(row)
    if (spec.type !== 'Text' || (spec.outputs.length && !spec.outputs.includes('text'))) return []
    const duplicate = counts.get(row.model) > 1
    const name = modelLabel(row.model) + (duplicate ? ' · ' + row.label : '')
    return [
      {
        id: row.id,
        name: name.slice(0, 160),
        ...(spec.context >= 1024 && spec.context <= 100000000 ? { contextWindow: spec.context } : {}),
        ...(spec.maxOutput >= 256 && spec.maxOutput <= 1000000 ? { maxOutput: spec.maxOutput } : {}),
        ...(spec.inputs.includes('image') ? { inputs: ['image'] } : {}),
      },
    ]
  })
}

// OpenBot's OpenCode provider gets a per-launch loopback credential. Only Studio
// resolves the selected saved row and sends its key to the fixed OpenKey origin.
async function openBotModels(models, tools, approve) {
  const plugins = tools && require('./openbot-plugins.cjs').studioPlugins(tools, approve)
  const token = randomBytes(32).toString('base64url')
  // The provider catalog changes on sync. Resolve the selected credential
  // live at dispatch, without rebuilding every model and its specs per step.
  let rows = catalog(models)
  let ids = new Set(rows.map((row) => row.id))
  const server = createServer(async (req, res) => {
    if (plugins && req.url === '/studio/mcp')
      return plugins.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    if (req.headers.origin || req.headers.authorization !== 'Bearer ' + token)
      return res.writeHead(403).end()
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(
        JSON.stringify({ object: 'list', data: rows.map(({ id }) => ({ id, object: 'model' })) })
      )
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return res.writeHead(404).end()
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)])
    let message = 'Select an available OpenKey model in Studio.'
    try {
      const body = await read(req)
      if (!ids.has(body.model) || !Array.isArray(body.messages)) throw Error(message)
      message = 'Sync or unlock this model in Studio’s OpenKey settings.'
      const pair = await models.forRequest(body.model, signal)
      if (pair.base || !keyPattern.test(pair.key)) throw Error(message)
      message = 'Could not reach OpenKey. Check your connection.'
      const response = await apiFetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pair.key },
        body: JSON.stringify({ ...body, model: pair.model }),
        signal,
        redirect: 'error',
        cache: 'no-store',
      })
      if (!response.ok) {
        message = requestError(response.status).message
        await response.body?.cancel()
        throw Error(message)
      }
      const result = body.stream ? await asStream('chat', response) : response
      res.writeHead(200, {
        'Content-Type': body.stream ? 'text/event-stream' : 'application/json',
        'Cache-Control': 'no-store',
      })
      await pipeline(Readable.fromWeb(result.body), res, { signal })
    } catch (error) {
      if (error.status === 413) message = requestError(413).message
      if (res.headersSent) return res.destroy()
      // Do not retry a potentially billed request or expose raw upstream errors.
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message } }))
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  let refresh
  return {
    mcpServers: () => (plugins ? [plugins.config(new URL(baseUrl).origin)] : []),
    provider: () =>
      rows.length
        ? {
            id: 'openkey-studio',
            name: 'OpenKey',
            baseUrl,
            apiKey: token,
            models: rows,
          }
        : null,
    onModelsChanged(handler) {
      refresh = handler
    },
    async sync() {
      const next = catalog(models)
      if (JSON.stringify(rows) === JSON.stringify(next)) return
      rows = next
      ids = new Set(rows.map((row) => row.id))
      await refresh?.()
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

module.exports = { openBotModels }
