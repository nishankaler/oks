const { isAbliteratedModel } = require('./model-access.cjs')

function clampHandoffAt(value) {
  const amount = value == null || value === '' ? 150000 : Number(value)
  return Number.isFinite(amount) ? Math.min(200000, Math.max(100000, Math.round(amount))) : 150000
}

function normalizeLimitlessHandoff(value) {
  return {
    model:
      value?.model === 'auto' ||
      (typeof value?.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/.test(value.model))
        ? value.model
        : 'auto',
    at: clampHandoffAt(value?.at),
  }
}

function modelContext(row) {
  return Number.isFinite(row?.context) && row.context > 0 ? row.context : 0
}

function largestContext(rows) {
  return [...rows].sort((a, b) => modelContext(b) - modelContext(a))
}

function chooseHandoffModel(rows, preferred = 'auto') {
  const eligible = rows.filter((row) => row?.id && !isAbliteratedModel(row))
  if (preferred !== 'auto') return eligible.find((row) => row.id === preferred) || null

  const largest = largestContext(eligible)
  const chatgpt = largestContext(eligible.filter((row) => row.protocol === 'chatgpt'))
  if (chatgpt.length) return chatgpt[0]
  const claude = largestContext(
    eligible.filter(
      (row) =>
        ['claude', 'anthropic'].includes(row.protocol) ||
        /claude/i.test(row.model || row.id)
    )
  )
  if (claude.length) return claude[0]
  const openkeyAuto = eligible.find(
    (row) => row.payAsYouGo === true && (row.model === 'openkey/auto' || row.id === 'openkey/auto')
  )
  return openkeyAuto || largest[0] || null
}

module.exports = { clampHandoffAt, normalizeLimitlessHandoff, chooseHandoffModel }
