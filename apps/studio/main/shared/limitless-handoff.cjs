const { supportsTurn } = require('./auto-route.cjs')
const { modelSpecs } = require('./model-specs.cjs')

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

function fitsHandoff(row, limits) {
  return modelContext(row) >= limits.context && (!row.maxInput || row.maxInput >= limits.input)
}

function chooseHandoffModel(rows, preferred = 'auto', limits = {}) {
  const candidates = rows.filter((row) => {
    if (!row?.id || (preferred !== 'auto' && row.id !== preferred)) return false
    return supportsTurn(row, row.routeSpecs || modelSpecs(row), limits, limits.effort)
  })
  if (preferred !== 'auto') return candidates[0] || null

  // Prefer keeping the full transcript to making a separate summary request.
  // Do not introduce a metered fallback just to avoid compaction.
  const fitting = candidates.filter((row) => !row.payAsYouGo && fitsHandoff(row, limits))
  const eligible = fitting.length ? fitting : candidates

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

module.exports = { clampHandoffAt, normalizeLimitlessHandoff, chooseHandoffModel, fitsHandoff }
