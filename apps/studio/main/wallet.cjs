// Match OpenKey's wallet reservation rules, including partial at-cost spends
// and spending a sub-$5 standard balance in full. The server checks again.
const maximumCents = 700000
function amountError(cents, profile) {
  const available = profile?.walletCents
  if (available == null) return 'Sync your wallet balance first.'
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > maximumCents)
    return 'Enter an amount from $0.01 to $7,000.00.'
  if (cents > available) return 'Insufficient wallet credit.'
  if (!profile.atCost && cents < 500 && cents !== available)
    return available < 500 ? 'Use the full remaining balance.' : 'The minimum purchase is $5.00.'
  return ''
}

function parseCents(value) {
  const parts = /^(\d{1,4})(?:\.(\d{0,2}))?$/.exec(value.trim())
  if (!parts) return null
  return Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'))
}
module.exports = { amountError, parseCents, maximumCents }
