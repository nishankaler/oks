// All prices are local, explicitly entered USD per million tokens.
export function estimate(row, rates) {
  if (!rates || (!row.input && !row.output)) return null
  const { input, output, cached = 0 } = row
  const valid = (v) => v != null && String(v).trim() !== '' && Number.isFinite(+v) && +v >= 0 && +v <= 1e6
  const cacheRate = rates.cached == null || rates.cached === '' ? rates.input : rates.cached
  if (
    (input > cached && !valid(rates.input)) ||
    (output && !valid(rates.output)) ||
    (cached && !valid(cacheRate))
  )
    return null
  return (
    ((input - cached) * (+rates.input || 0) + cached * (+cacheRate || 0) + output * (+rates.output || 0)) /
    1e6
  )
}

// Count savings only where both the ordinary and cached input prices are known.
export function cacheSavings(row, rates) {
  if (!row.cached) return 0
  if (!rates || rates.cached == null || String(rates.cached).trim() === '') return null
  const block = { input: row.cached, cached: 0, output: 0 }
  const full = estimate(block, rates)
  const reduced = estimate(block, { input: rates.cached })
  return full === null || reduced === null ? null : full - reduced
}
export function pricedDay(day, prices, key = '') {
  const rows = (day.parts || []).filter((r) => !key || r.rateKey === key)
  const result = { date: day.date, turns: 0, tokens: 0, cost: null, partial: false }
  for (const row of rows) {
    result.turns += row.turns
    result.tokens += row.tokens
    const amount = estimate(row, prices[row.rateKey])
    if (amount !== null) result.cost = (result.cost ?? 0) + amount
    if (row.tokens && (amount === null || row.tokens > row.input + row.output)) result.partial = true
  }
  return result
}
