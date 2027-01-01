const { modelSpecs } = require('./model-specs.cjs')

const effortNames = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High' }
const chatEffortNames = {
  default: effortNames.default,
  none: 'None',
  minimal: 'Minimal',
  low: effortNames.low,
  medium: effortNames.medium,
  high: effortNames.high,
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}

function supportsEffort(model, level) {
  if (level === 'default') return true
  if (model?.protocol !== 'chatgpt') return Object.hasOwn(effortNames, level)
  return Object.hasOwn(chatEffortNames, level) && !!model.efforts?.includes(level)
}

// The prepaid endpoint has an ID-only catalog for some allocations. Keep
// this fallback to the common Chat Completions levels on those exact models.
const effortModels = new Set([
  'o1', 'o3', 'o3-mini', 'o4-mini', 'gpt-oss-20b', 'gpt-oss-120b',
  'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5.1', 'gpt-5.2', 'gpt-5.2-2025-12-11',
  'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.5', 'gpt-5.6',
])

function modelEfforts(row, specs = modelSpecs(row)) {
  const protocol = row.protocol || 'chat'
  if (specs.type !== 'Text' || !['chatgpt', 'chat', 'responses'].includes(protocol)) return []
  if (Array.isArray(row.efforts)) {
    const levels = row.efforts.filter((level) =>
      typeof level === 'string' && level !== 'default' && supportsEffort(row, level))
    return levels.length ? ['default', ...new Set(levels)] : []
  }
  if (protocol === 'chatgpt' || row.local) return []
  const known = typeof row.model === 'string' && effortModels.has(row.model.replace(/^openai\//, ''))
  // Never infer custom provider support solely from a familiar model name.
  const standard = !row.base || row.base === 'https://api.openai.com/v1'
  if (specs.options.includes('reasoning_effort') ||
      (standard && known && (!row.specs?.options || (protocol === 'responses' && specs.options.includes('reasoning')))))
    return ['default', 'low', 'medium', 'high']
  return []
}

function effortLabel(model, level) {
  const inherited = level === 'default' && chatEffortNames[model?.defaultEffort]
  return inherited ? 'Default (' + inherited + ')' : chatEffortNames[level]
}

function supportsPriority(model) {
  return model?.protocol === 'chatgpt'
    ? model.priority === true
    : !!model && ['chat', 'responses'].includes(model.protocol || 'chat')
}

module.exports = { effortNames, chatEffortNames, supportsEffort, modelEfforts, effortLabel, supportsPriority }
