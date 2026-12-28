// Manual data refresh. Studio itself never uploads a model ID or contacts
// a provider registry on launch. Review changed entries before committing.
const fs = require('node:fs')
const path = require('node:path')

const publishers = {
  openai: /^(?:gpt-|o[1-9]|text-embedding-|codex-)/,
  anthropic: /^claude-/,
  google: /^(gemini-|gemma-)/,
  deepseek: /^deepseek-/,
  zai: /^glm-/,
  xai: /^grok-/,
  moonshotai: /^kimi-/,
  alibaba: /^qwen/,
  minimax: /^minimax-/,
  cohere: /^(command-|embed-|rerank-)/,
  mistral: /^(mistral-|devstral-|ministral-|codestral-|pixtral-)/,
  meta: /^(muse-|llama-)/,
  xiaomi: /^mimo-/,
  'tencent-tokenhub': /^hy\d/,
  stepfun: /^step-/,
  longcat: /^longcat-/,
}
function snapshot(registry, market) {
  const data = new Map()
  const allowed = new Set(market.models.map((m) => m.id.toLowerCase()))
  const textModels = new Set(market.models.filter((m) => m.type === 'Text').map((m) => m.id.toLowerCase()))
  const number = (n) => (Number.isSafeInteger(n) && n > 0 && n <= 1000000000 ? n : null)
  const modes = (a) =>
    Array.isArray(a)
      ? [
          ...new Set(a.filter((x) => ['text', 'image', 'audio', 'video', 'pdf', 'embedding'].includes(x))),
        ].join(',')
      : ''
  for (const provider of [
    ...Object.keys(publishers),
    'openrouter',
    'ollama-cloud',
    'vercel',
    'opencode',
    'huggingface',
    'helicone',
  ]) {
    for (const [name, m] of Object.entries(registry[provider]?.models || {})) {
      const [first, last, extra] = name.toLowerCase().split('/')
      if (
        extra !== undefined ||
        !/^[a-z0-9][a-z0-9._+-]{0,159}$/.test(first) ||
        (last !== undefined && !/^[a-z0-9][a-z0-9._+-]{0,159}$/.test(last))
      )
        continue
      // Keep nonstandard organizations attached to their exact repository slug.
      const known =
        Object.keys(publishers).includes(first) ||
        ['qwen', 'x-ai', 'meta-llama', 'deepseek-ai', 'z-ai', 'mistralai'].includes(first)
      const id = last && !known ? name.toLowerCase() : last || first
      if (data.has(id)) continue
      const original = publishers[provider]?.test(id) && !name.includes('/')
      if (!original && !allowed.has(id) && !['openrouter', 'ollama-cloud'].includes(provider)) continue
      // An entry from the original provider always takes precedence over
      // a gateway. Do not strip dates, fine-tune suffixes or model versions.
      if (publishers[provider] && !original && !['alibaba', 'tencent-tokenhub'].includes(provider)) continue
      if (
        !original &&
        Object.entries(publishers).some(
          ([other, pattern]) =>
            pattern.test(id) &&
            Object.keys(registry[other]?.models || {}).some((k) => k.toLowerCase() === id)
        )
      )
        continue
      const { context, input, output } = m.limit || {}
      if (!number(context) && !number(input) && !number(output)) continue
      const options = []
      if (m.reasoning === true) options.push('reasoning')
      if (m.tool_call === true) options.push('tools')
      if (m.temperature === true) options.push('temperature')
      data.set(id, [
        provider,
        number(context),
        number(input),
        number(output),
        modes(m.modalities?.input),
        modes(m.modalities?.output),
        options.join(','),
      ])
    }
  }
  // Other hosts sometimes advertise different capacities for the same ID.
  // Preserve the range for comparison. Never turn it into a request limit.
  const ranges = new Map()
  for (const [provider, providerData] of Object.entries(registry)) {
    for (const [name, m] of Object.entries(providerData?.models || {})) {
      const id = name.toLowerCase().split('/').at(-1)
      if (data.has(id) || !textModels.has(id) || !/^[a-z0-9][a-z0-9._+-]{0,159}$/.test(id)) continue
      const context = number(m.limit?.context)
      if (!context) continue
      const range = ranges.get(id) || { windows: [], outputs: [], sources: new Set() }
      range.windows.push(context)
      range.sources.add(provider)
      const output = number(m.limit?.output)
      if (output) range.outputs.push(output)
      ranges.set(id, range)
    }
  }
  const ends = (values) => (values.length ? [Math.min(...values), Math.max(...values)] : null)
  for (const [id, { windows, outputs, sources }] of ranges)
    data.set(id, [null, null, null, null, '', '', '', [ends(windows), ends(outputs), sources.size]])
  if (data.size < 100) throw Error('Model reference is unexpectedly small.')
  const entries = [...data]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, values]) => '  ' + JSON.stringify(key) + ': ' + JSON.stringify(values))
  return '{\n' + entries.join(',\n') + '\n}\n'
}
function catalogLimits(market) {
  const result = new Map()
  for (const m of market.models) {
    if (typeof m.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_+./:-]{0,199}$/.test(m.id)) continue
    const limits = {}
    for (const key of ['context', 'maxInput', 'maxOutput']) {
      if (Number.isSafeInteger(m[key]) && m[key] > 0 && m[key] <= 1e9) limits[key] = m[key]
    }
    if (Object.keys(limits).length) result.set(m.id, limits)
  }
  return (
    JSON.stringify(
      Object.fromEntries([...result].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      null,
      2
    ) + '\n'
  )
}
async function fetchJSON(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw Error('Could not refresh the public reference dataset.')
  return response.json()
}
if (require.main === module) {
  Promise.all([
    fetchJSON('https://models.dev/api.json'),
    fetchJSON('https://openkey.site/api/openkey/prices?view=browse'),
  ])
    .then(([registry, market]) => {
      fs.writeFileSync(
        path.join(__dirname, '../main/shared/model-reference.json'),
        snapshot(registry, market)
      )
      fs.writeFileSync(
        path.join(__dirname, '../main/shared/openkey-model-limits.json'),
        catalogLimits(market)
      )
    })
    .catch((e) => {
      console.error(e.message)
      process.exitCode = 1
    })
}
module.exports = { snapshot, catalogLimits }
