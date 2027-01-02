// Only standalone, exact intents. Context, tools and provider-specific settings
// are checked by Agent before using this result. Never interpret source code.
function immediateReply(raw) {
  if (typeof raw !== 'string' || raw.length > 96 || /[\r\n]/.test(raw)) return
  const text = raw.trim()
  if (/^(?:hi|hello|hey|hi there|hello there|hey there|hey openkey|hello openkey|👋)[!.]?$/i.test(text))
    return 'Hi! How can I help?'

  const expression =
    /^(?:(?:what is|what['’]s|calculate) +)?(-?\d{1,16}(?:\.\d{1,8})?) *([+*/×÷−-]) *(-?\d{1,16}(?:\.\d{1,8})?)(?:\?| *=)?$/i.exec(
      text
    )
  if (!expression) return
  const [, a, operation, b] = expression
  // Scale both operands to exact integers. Leave recurring fractions and
  // results needing rounding to the normal conversation path.
  const left = BigInt(a.replace('.', ''))
  const right = BigInt(b.replace('.', ''))
  const x = 10n ** BigInt(a.split('.')[1]?.length || 0)
  const y = 10n ** BigInt(b.split('.')[1]?.length || 0)
  let numerator
  let denominator = x * y
  switch (operation) {
    case '+':
      numerator = left * y + right * x
      break
    case '-':
    case '−':
      numerator = left * y - right * x
      break
    case '×':
    case '*':
      numerator = left * right
      break
    case '÷':
    case '/':
      if (!right) return
      numerator = left * y
      denominator = right * x
      break
  }
  let digits = 0
  while (numerator % denominator && digits < 16) {
    numerator *= 10n
    digits++
  }
  if (numerator % denominator) return
  const value = numerator / denominator
  if (!digits) return String(value)
  const decimal = String(value < 0n ? -value : value).padStart(digits + 1, '0')
  return (value < 0n ? '-' : '') + decimal.slice(0, -digits) + '.' + decimal.slice(-digits)
}

module.exports = { immediateReply }
