const effortNames = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High' }
const chatEffortNames = {
  ...effortNames,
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

function effortLabel(model, level) {
  const inherited = level === 'default' && chatEffortNames[model?.defaultEffort]
  return inherited ? 'Default (' + inherited + ')' : chatEffortNames[level]
}

function supportsPriority(model) {
  return model?.protocol === 'chatgpt'
    ? model.priority === true
    : !!model && ['chat', 'responses'].includes(model.protocol || 'chat')
}

module.exports = { effortNames, chatEffortNames, supportsEffort, effortLabel, supportsPriority }
