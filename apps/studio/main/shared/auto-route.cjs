const { isAbliteratedModel } = require('./model-access.cjs')
const { chatEffortNames, modelEfforts, supportsPriority } = require('./effort.cjs')
const { modelSpecs } = require('./model-specs.cjs')

const deepPrompt =
  /\b(debug|refactor|architect\w*|prove|proof|optimi[sz]e|migrat\w*|security|vulnerab\w*|algorithm|step[- ]by[- ]step|implement|design a|root cause)\b/i
const deepFamilies = [
  'gpt-5',
  'claude-opus',
  'claude-sonnet-4',
  'gemini-2.5-pro',
  'gemini-3-pro',
  'grok-4',
  'deepseek-r1',
  'qwen3-max',
]
const quickFamilies = ['-mini', '-nano', 'flash', 'haiku', 'gpt-oss-20b', '-lite']

function textContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .join('')
}

function hasLongCode(text) {
  return [...text.matchAll(/```[^\r\n]*\r?\n([\s\S]*?)```/g)].some(
    (match) => match[1].replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length > 40
  )
}

function routeDifficulty(messages, tools = 0, effort = 'default', priorUsage = 0) {
  const rows = Array.isArray(messages) ? messages : []
  const texts = rows.map((message) => textContent(message?.content ?? message?.text))
  const lastUser = rows.findLastIndex((message) => message?.role === 'user')
  const lastUserText = lastUser < 0 ? '' : texts[lastUser]
  const count = Number.isFinite(tools) ? Math.max(0, Math.floor(tools)) : 0
  // The live engine also retains tool results and instructions missing from the chat transcript.
  const observed = Number.isSafeInteger(priorUsage) && priorUsage > 0 ? priorUsage : 0
  const tokens = Math.max(
    Math.ceil(texts.reduce((total, text) => total + text.length, 0) / 3),
    observed + Math.ceil(lastUserText.length / 3)
  )
  const deep =
    tokens > 24000 ||
    count >= 8 ||
    ['high', 'xhigh', 'max', 'ultra', 'persistent'].includes(String(effort).toLowerCase()) ||
    deepPrompt.test(lastUserText) ||
    hasLongCode(lastUserText)
  return {
    tier: deep
      ? 'deep'
      : !count && tokens <= 1500 && lastUserText.length <= 280
        ? 'quick'
        : 'standard',
    tokens,
    tools: count,
  }
}

function family(row) {
  const name = String(row.model || row.id).toLowerCase()
  if (name === 'openkey/auto') return 'standard'
  if (
    (name.includes('gpt-5') && !name.includes('mini') && !name.includes('nano')) ||
    deepFamilies.slice(1).some((part) => name.includes(part))
  )
    return 'deep'
  return quickFamilies.some((part) => name.includes(part)) ? 'quick' : 'standard'
}

function price(row, tokens) {
  if (String(row.model || row.id).toLowerCase() === 'openkey/auto') return null
  const input = Number(row.input)
  const output = Number(row.output)
  return Number.isFinite(input) && input >= 0 && Number.isFinite(output) && output >= 0
    ? input * tokens + output * 1024
    : null
}

function supportsTurn(row, specs, request = {}, effort = 'default') {
  if (!row?.id || row.id === 'studio:auto' || row.disabled || row.needsSync || isAbliteratedModel(row)) return false
  if (specs.type !== 'Text' || (specs.inputs.length && !specs.inputs.includes('text'))) return false
  if (request.tools && (row.supportsTools === false || row.capabilities?.tools === false)) return false
  if (request.images && specs.inputs.length && !specs.inputs.includes('image')) return false
  if (request.ultrafast && !row.ultrafast) return false
  if (request.fast && !supportsPriority(row)) return false
  return effort === 'default' || modelEfforts(row, specs).includes(effort)
}

function fitsInput(specs, context, tokens) {
  if (specs.maxInput && tokens > specs.maxInput) return false
  const minimum = tokens + 4096
  return Number.isFinite(context) ? context >= minimum : minimum <= 32000
}

// "local" can also mean a cloud account discovered on this Mac. Only prioritize a
// connected loopback endpoint for a short, tool-free request with no speed override.
function quickEndpoint(row) {
  if (!row.base || row.protocol === 'chatgpt' || row.payAsYouGo) return false
  const url = URL.parse(row.base)
  return !!url && ['http:', 'https:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

// Before Send, consider only public catalog capabilities. Never probe a
// local endpoint or open credentials to decide whether to warm a fallback.
function localCandidate(row) {
  if (!quickEndpoint(row)) return false
  const specs = modelSpecs(row)
  return supportsTurn(row, specs) && fitsInput(specs, specs.context, 1)
}

// A catalog cannot know the size of the next turn. Offer a level only if a
// real candidate can handle at least one input token, then check the actual
// transcript and current capabilities again when selecting the model.
function autoEfforts(rows, specifications) {
  const offered = new Set()
  for (const [index, row] of rows.entries()) {
    if (!row?.id) continue
    const specs = specifications?.[index] || modelSpecs(row)
    if (!supportsTurn(row, specs) || !fitsInput(specs, specs.context, 1)) continue
    offered.add('default')
    for (const level of modelEfforts(row, specs)) offered.add(level)
  }
  return Object.keys(chatEffortNames).filter((level) => offered.has(level))
}

function* rankAutoRows(rows, route, effort = 'default') {
  const groups = { loopback: [], quick: [], standard: [], deep: [] }
  for (const row of rows || []) {
    if (!row?.id) continue
    const specs = row.routeSpecs || modelSpecs(row)
    if (!supportsTurn(row, specs, route, effort)) continue
    if (!fitsInput(specs, row.context ?? row.specs?.context, route.tokens)) continue
    const local = route.tier === 'quick' && !route.tools && !route.images && !route.fast && !route.ultrafast &&
      effort === 'default' && quickEndpoint(row)
    groups[local ? 'loopback' : family(row)].push(row)
  }
  const order =
    route.tier === 'quick'
      ? ['loopback', 'quick', 'standard', 'deep']
      : route.tier === 'deep'
        ? ['deep', 'standard', 'quick']
        : ['standard', 'deep', 'quick']
  for (const tier of order) {
    if (!groups[tier].length) continue
    yield* groups[tier].sort((left, right) => {
      const leftKnownContext = Number.isFinite(left.context)
      const rightKnownContext = Number.isFinite(right.context)
      if (leftKnownContext !== rightKnownContext) return leftKnownContext ? -1 : 1
      if (left.protocol === 'chatgpt' || right.protocol === 'chatgpt') {
        const paid = Number(right.protocol === 'chatgpt') - Number(left.protocol === 'chatgpt')
        if (paid) return paid
      }
      const a = price(left, route.tokens)
      const b = price(right, route.tokens)
      if (a === null || b === null) {
        if (a === null && b !== null) return 1
        if (a !== null && b === null) return -1
      } else if (a !== b) return tier === 'deep' ? b - a : a - b
      return tier === 'deep' ? (right.context || 0) - (left.context || 0) : 0
    })
  }
}

function chooseAutoRow(rows, route, effort) {
  return rankAutoRows(rows, route, effort).next().value ?? null
}

module.exports = { routeDifficulty, rankAutoRows, chooseAutoRow, autoEfforts, supportsTurn, localCandidate }
