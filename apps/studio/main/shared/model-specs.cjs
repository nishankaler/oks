// Shared by Electron and the renderer. Provider responses may contain keys and
// arbitrary text. Retain only numeric limits and a vocabulary of public features.
const reference = require('./model-reference.json')
const catalog = require('./openkey-model-limits.json')
const facts = require('./model-facts.json')
const compactAt = 80
const modes = new Set(['text', 'image', 'audio', 'video', 'pdf', 'embedding', 'file', 'speech'])
const options = new Set([
  'temperature',
  'top_p',
  'top_k',
  'min_p',
  'stop',
  'seed',
  'reasoning',
  'reasoning_effort',
  'tools',
  'tool_choice',
  'max_tokens',
  'max_output_tokens',
  'max_completion_tokens',
  'repetition_penalty',
  'frequency_penalty',
  'presence_penalty',
  'response_format',
  'structured_outputs',
  'logit_bias',
  'logprobs',
  'top_logprobs',
  'stream',
  'stream_options',
  'parallel_tool_calls',
  'web_search_options',
  'include_reasoning',
  'verbosity',
  'json_schema',
  'thinking',
  'system',
  'vision',
  'completion',
  'insert',
  'embedding',
  'chat',
  'function_calling',
  'image',
  'audio',
  'n',
  'predict',
  'candidate_count',
  'stop_sequences',
])
function words(value, allowed) {
  if (!Array.isArray(value)) return []
  const normalized = value
    .slice(0, 100)
    .filter((v) => typeof v === 'string')
    .map((v) => v.toLowerCase())
  return [...new Set(normalized.filter((v) => allowed.has(v)))]
}
function amount(value, max = 1e9) {
  let n = value
  if (typeof n === 'string') {
    const match = n.trim().match(/^(\d{1,16}(?:\.\d{1,5})?)\s*([kmbt]?)$/i)
    if (!match) return
    n = Number(match[1]) * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[match[2].toLowerCase()] || 1)
  }
  if (Number.isSafeInteger(n) && n > 0 && n <= max) return n
}
function declaredSpecs(m = {}) {
  if (!m || typeof m !== 'object') return {}
  const parameters = amount(
    m.parameter_count ?? m.parameterCount ?? m.parameters ?? m.num_parameters ?? m.details?.parameter_size,
    1e15
  )
  const active = amount(m.active_parameters ?? m.activeParameters ?? m.activated_parameters, 1e15)
  // Some compatible providers publish named flags instead of a parameter array.
  const capabilities = m.capabilities
  const optionsList = words(m.options ?? m.supported_parameters ?? m.supportedParameters ?? capabilities, options)
  if (capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
    for (const key of ['tools', 'function_calling', 'tool_choice'])
      if (capabilities[key] === true && !optionsList.includes(key)) optionsList.push(key)
  }
  const values = {
    parameters,
    activeParameters: !parameters || active <= parameters ? active : undefined,
    context: amount(
      m.context ??
        m.context_length ??
        m.contextLength ??
        m.context_window ??
        m.contextWindow ??
        m.modelContextWindow ??
        m.max_context_length ??
        m.max_model_len ??
        m.top_provider?.context_length ??
        m.limit?.context
    ),
    maxInput: amount(
      m.maxInput ?? m.max_input_tokens ?? m.inputTokenLimit ?? m.maxInputTokens ?? m.limit?.input
    ),
    maxOutput: amount(
      m.maxOutput ??
        m.max_output_tokens ??
        m.outputTokenLimit ??
        m.maxOutputTokens ??
        m.top_provider?.max_completion_tokens ??
        m.max_completion_tokens ??
        m.max_tokens ??
        m.limit?.output
    ),
    inputs: words(
      m.inputs ??
        m.inputModalities ??
        m.input_modalities ??
        m.architecture?.input_modalities ??
        m.modalities?.input,
      modes
    ),
    outputs: words(
      m.outputs ??
        m.outputModalities ??
        m.output_modalities ??
        m.architecture?.output_modalities ??
        m.modalities?.output,
      modes
    ),
    options: optionsList,
  }
  return Object.fromEntries(Object.entries(values).filter(([, v]) => (Array.isArray(v) ? v.length : v)))
}
const namespaces = new Set([
  'openai',
  'anthropic',
  'google',
  'google-ai-studio',
  'google-vertex',
  'x-ai',
  'xai',
  'meta',
  'meta-llama',
  'meta-models',
  'deepseek',
  'deepseek-ai',
  'qwen',
  'moonshotai',
  'z-ai',
  'zai-org',
  'zai',
  'minimax',
  'mistral',
  'mistralai',
  'cohere',
  'tencent',
  'stepfun',
  'xiaomi',
  'alibaba',
  'models',
  'longcat',
])
function identifier(row) {
  const raw = typeof row.model === 'string' ? row.model : row.id
  if (typeof raw !== 'string') return ''
  const parts = raw.trim().toLowerCase().split('/')
  return parts.length === 2 && namespaces.has(parts[0]) ? parts[1] : parts.join('/')
}
function modelSpecs(raw = {}) {
  const row = typeof raw === 'string' ? { model: raw } : raw || {}
  const id = identifier(row)
  const openkey =
    !!row.brand || (!row.base && !row.protocol && typeof row.id === 'string' && row.id.startsWith('key-'))
  const listed =
    openkey && typeof row.model === 'string' && Object.hasOwn(catalog, row.model)
      ? catalog[row.model]
      : null
  const live = { ...listed, ...declaredSpecs(row.specs || row) }
  const fact = Object.hasOwn(facts, id) ? facts[id] : {}
  const cached = Object.hasOwn(reference, id) ? reference[id] : []
  const [provider, window, input, output, incoming, outgoing, settings, hostRange] = cached
  const type = ['Image', 'Video', 'Embedding', 'Audio'].includes(row.type)
    ? row.type
    : /^(?:text-embedding-|gemini-embedding-|embed-)/.test(id)
      ? 'Embedding'
      : 'Text'
  const embedding = type === 'Embedding'
  const context = live.context || fact.context || (!embedding ? window : undefined) || undefined
  const within = (n) => (n && (!context || n <= context) ? n : undefined)
  const maxInput = live.maxInput || within(fact.maxInput || input || (embedding ? window : undefined))
  const maxOutput = embedding ? undefined : live.maxOutput || within(fact.maxOutput || output)
  const named = id.match(/(?:^|[.\-_:\/])(\d{1,4}(?:\.\d+)?)b(?:-a(\d{1,4}(?:\.\d+)?)b)?(?=$|[-_:\/])/i)
  const fromName = named && amount(named[1] + 'B', 1e15)
  const parameters = live.parameters || fact.parameters || fromName || undefined
  const active =
    live.activeParameters ||
    (!live.parameters && (fact.activeParameters || (named?.[2] && amount(named[2] + 'B', 1e15))))
  const source = []
  if (Object.keys(live).length)
    source.push(row.protocol === 'chatgpt' ? 'Codex' : openkey ? 'OpenKey catalog' : 'Provider')
  if (fact.url) source.push('Publisher specifications')
  if (!live.parameters && !fact.parameters && fromName) source.push('Model ID')
  if (provider) source.push('Models.dev · ' + provider)
  const alternatives = !context && type === 'Text' ? hostRange : undefined
  if (alternatives)
    source.push(
      'Models.dev · ' + hostRange[2] + (hostRange[2] === 1 ? ' other provider' : ' other providers')
    )
  const advertised = live.options || words(settings?.split(','), options)
  const chatgpt = row.protocol === 'chatgpt'
  const inputs = live.inputs || words(incoming?.split(','), modes)
  const outputs = embedding ? ['embedding'] : live.outputs || words(outgoing?.split(','), modes)
  return {
    type,
    alternatives,
    parameters,
    activeParameters: active && (!parameters || active <= parameters) ? active : undefined,
    context,
    maxInput,
    maxOutput,
    inputs: chatgpt ? inputs.filter((i) => i === 'text' || i === 'image') : inputs,
    outputs: chatgpt ? ['text'] : outputs.length ? outputs : type === 'Text' ? [] : [type.toLowerCase()],
    options: chatgpt ? (row.efforts?.length ? ['reasoning_effort'] : []) : advertised,
    source: source.join(' · '),
    note: live.parameters ? undefined : fact.note,
    publisher: fact.url,
  }
}
function compactNumber(n) {
  for (const [unit, scale] of [
    ['T', 1e12],
    ['B', 1e9],
    ['M', 1e6],
    ['K', 1000],
  ]) {
    if (n >= scale) {
      const v = n / scale
      return Number(v.toFixed(unit === 'K' ? 1 : v < 10 ? 2 : 1)) + unit
    }
  }
  return String(n)
}
function rangeText(pair, format) {
  return pair[0] === pair[1] ? format(pair[0]) : pair.map(format).join('–')
}
function specLine(s) {
  const parts = [
    s.parameters
      ? compactNumber(s.parameters) + ' params'
      : s.activeParameters && !s.note
        ? compactNumber(s.activeParameters) + ' active'
        : null,
    s.context
      ? compactNumber(s.context) + ' context'
      : s.maxInput
        ? compactNumber(s.maxInput) + ' input'
        : null,
    s.maxOutput ? compactNumber(s.maxOutput) + ' output' : null,
  ].filter(Boolean)
  if (s.alternatives && !s.maxInput)
    parts.push(rangeText(s.alternatives[0], compactNumber) + ' context elsewhere')
  if (!parts.length && s.type !== 'Text' && s.type) parts.push(s.type + ' output')
  return parts.join(' · ') || 'Specs unavailable'
}
const tokens = (n) => n.toLocaleString('en-US') + ' tokens'
const title = (word) => (word === 'pdf' ? 'PDF' : word[0].toUpperCase() + word.slice(1))
function specFields(s) {
  const items = []
  const add = (name, value) => {
    if (value) items.push([name, value])
  }
  add(
    'Parameters',
    s.parameters
      ? compactNumber(s.parameters) +
          (s.activeParameters ? ' total · ' + compactNumber(s.activeParameters) + ' active' : '')
      : s.activeParameters && !s.note
        ? compactNumber(s.activeParameters) + ' active'
        : 'Not reported'
  )
  if (s.note) add('Details', s.note)
  add('Context window', s.context ? tokens(s.context) : s.type === 'Text' ? 'Not reported' : '')
  add('Max input', s.maxInput && tokens(s.maxInput))
  add('Max output', s.maxOutput ? tokens(s.maxOutput) : s.type === 'Text' ? 'Not reported' : '')
  if (s.alternatives) {
    const [windows, outputs] = s.alternatives
    add('Context on other providers', rangeText(windows, (n) => n.toLocaleString('en-US')) + ' tokens')
    if (outputs && !s.maxOutput)
      add('Max output on other providers', rangeText(outputs, (n) => n.toLocaleString('en-US')) + ' tokens')
  }
  add('Input', s.inputs?.map(title).join(', '))
  add('Output', s.outputs?.map(title).join(', '))
  add('Supported settings', s.options?.join(', '))
  add('Source', s.source)
  return items
}

// Use a single request for the context gauge. Total token accounting for a
// multi-step Studio turn is intentionally separate and includes repeated inputs.
function usageContext(model, usage) {
  const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined)
  const used =
    count(usage.context_tokens) ??
    count(usage.total_tokens) ??
    (count(usage.prompt_tokens) != null
      ? usage.prompt_tokens + (count(usage.completion_tokens) || 0)
      : undefined)
  if (used == null) return
  const reported = amount(usage.modelContextWindow ?? usage.context_window ?? usage.context_length)
  const size = reported || modelSpecs(model).context
  return { model: model.id, used, ...(size ? { size } : {}), reported: !!reported }
}
module.exports = { declaredSpecs, modelSpecs, specFields, specLine, compactNumber, usageContext, compactAt }
