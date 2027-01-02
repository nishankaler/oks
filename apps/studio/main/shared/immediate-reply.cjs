// Only standalone, exact intents. Context, tools and provider-specific settings
// are checked by Agent before using this result. Never interpret source code.
function immediateReply(raw, { followUp = false, personalized = false } = {}) {
  if (typeof raw !== 'string' || raw.length > 96 || /[\r\n\u2028\u2029]/.test(raw)) return
  // The iPhone prefixes plain-text requests before passing them to Studio.
  const text = raw.trim().replace(/^Text only: +/, '')
  // Only literal calculator inputs are independent of personal instructions.
  if (personalized && !/^[+*/×÷−=.0-9 -]+$/.test(text)) return
  if (!followUp && /^(?:(?:hi|hello|hey)(?:,? (?:there|openkey))?|good (?:morning|afternoon|evening)|👋)[!.]?$/i.test(text))
    return 'Hi! How can I help?'
  if (/^(?:thanks|thank you)(?: so much)?[!.]?$/i.test(text)) return 'You’re welcome!'

  const expression =
    /^(?:(?:what is|what['’]s|how much is|calculate) +)?(-?\d{1,16}(?:\.\d{1,8})?)( *[+*/×÷−-] *| +(?:plus|minus|times|divided by) +)(-?\d{1,16}(?:\.\d{1,8})?)(?: *[?=])?$/i.exec(
      text
    )
  if (!expression) {
    if (personalized || !/\d/.test(text)) return
    if (/%|percent/i.test(text)) return percentage(text)
    if (/^split /i.test(text)) return split(text)
    return convert(text)
  }
  const [, a, operation, b] = expression
  const [left, x] = fraction(a)
  const [right, y] = fraction(b)
  switch (operation.trim().toLowerCase()) {
    case 'plus':
    case '+':
      return decimal(left * y + right * x, x * y)
    case 'minus':
    case '-':
    case '−':
      return decimal(left * y - right * x, x * y)
    case 'times':
    case '×':
    case '*':
      return decimal(left * right, x * y)
    case 'divided by':
    case '÷':
    case '/':
      return decimal(left * y, right * x)
  }
}

function fraction(text) {
  return [BigInt(text.replace('.', '')), 10n ** BigInt(text.split('.')[1]?.length || 0)]
}

// Never round a recurring fraction or decide how to allocate a spare cent.
function decimal(numerator, denominator, currency = '') {
  if (!denominator) return
  if (currency) {
    const cents = numerator * 100n
    if (cents % denominator) return
    const value = String(cents / denominator).padStart(3, '0')
    return currency + value.slice(0, -2) + '.' + value.slice(-2)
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

// Fixed grammars only. Never build a pattern from user input.
const number = '(\\d{1,16}(?:\\.\\d{1,8})?)'
const ask = "(?:what is|what['’]s|how much is|calculate) +"
const rate = new RegExp(
  '^(' + ask + ')?(a +)?' + number + '( *%| +percent) +(of|off|tip on|tip for) +([$£€]?)' + number + '( *\\?)?$',
  'i'
)
const share = new RegExp('^' + number + ' +is +what +percent(?:age)? +of +' + number + ' *\\??$', 'i')
const inverse = new RegExp('^what +percent(?:age)? +of +' + number + ' +is +' + number + ' *\\??$', 'i')

function percentage(text) {
  const match = rate.exec(text)
  if (!match) {
    const part = share.exec(text)
    const whole = part ? undefined : inverse.exec(text)
    if (!part && !whole) return
    const [left, x] = fraction(part ? part[1] : whole[2])
    const [right, y] = fraction(part ? part[2] : whole[1])
    const result = decimal(100n * left * y, right * x)
    return result && result + '%'
  }
  const [, prefix, article, percent, unit, operation, currency, amount, question] = match
  const kind = operation.toLowerCase()
  if (article && !kind.startsWith('tip')) return
  // Keep a bare symbolic fragment such as "8% of 5" on the conversation path.
  if (kind === 'of' && !prefix && !question && unit.endsWith('%')) return
  const [p, x] = fraction(percent)
  const [value, y] = fraction(amount)
  const scale = 100n * x
  const base = value * scale
  const portion = value * p
  const denominator = y * scale
  if (kind === 'off') {
    if (p > scale) return
    return decimal(base - portion, denominator, currency)
  }
  const result = decimal(portion, denominator, currency)
  if (kind === 'of' || !result) return result
  const total = decimal(base + portion, denominator, currency)
  if (total) return result + ' tip, ' + total + ' total'
}

const division = new RegExp(
  '^split +([$£€]?)' + number + ' +(?:equally +)?(?:(?:between|among) +([1-9]\\d{0,5})(?: +people)?|([1-9]\\d{0,5}) +ways) *\\??$',
  'i'
)

function split(text) {
  const match = division.exec(text)
  if (!match) return
  const [, currency, amount, people, ways] = match
  const [value, scale] = fraction(amount)
  const result = decimal(value, scale * BigInt(people || ways), currency)
  return result && result + ' each'
}

// Symbols are case-sensitive (mL and ML differ), while full words may be
// capitalized or plural. Use integer ratios within each dimension.
const symbols = new Map()
const names = new Map()
function unit(group, factor, abbreviations, ...words) {
  for (const symbol of abbreviations.split(' ')) {
    symbols.set(symbol, { group, factor, one: symbol, many: symbol })
  }
  for (const word of words) {
    const [one, many = word + 's'] = word.split('/')
    const entry = { group, factor, one, many }
    names.set(one, entry)
    names.set(many, entry)
  }
}

unit('time', 1n, 'ms', 'millisecond')
unit('time', 1000n, 's sec secs', 'second')
unit('time', 60000n, 'min mins', 'minute')
unit('time', 3600000n, 'h hr hrs', 'hour')
unit('time', 86400000n, 'd', 'day')
unit('time', 604800000n, 'wk', 'week')

unit('length', 10n, 'mm', 'millimeter', 'millimetre')
unit('length', 100n, 'cm', 'centimeter', 'centimetre')
unit('length', 10000n, 'm', 'meter', 'metre')
unit('length', 10000000n, 'km', 'kilometer', 'kilometre')
unit('length', 254n, 'in', 'inch/inches')
unit('length', 3048n, 'ft', 'foot/feet')
unit('length', 9144n, 'yd', 'yard')
unit('length', 16093440n, 'mi', 'mile')

unit('volume', 1n, 'ml mL', 'milliliter', 'millilitre')
unit('volume', 10n, 'cl cL', 'centiliter', 'centilitre')
unit('volume', 100n, 'dl dL', 'deciliter', 'decilitre')
unit('volume', 1000n, 'l L', 'liter', 'litre')

unit('weight', 1000000n, 'mg', 'milligram')
unit('weight', 1000000000n, 'g', 'gram')
unit('weight', 1000000000000n, 'kg', 'kilogram')
unit('weight', 28349523125n, 'oz', 'ounce')
unit('weight', 453592370000n, 'lb lbs', 'pound')

const conversion = new RegExp('^(?:' + ask + '|convert +)?' + number + ' *([a-z]+) +(?:to|in) +([a-z]+) *\\??$', 'i')
const count = new RegExp('^how many +([a-z]+) +(?:are +)?in +' + number + ' *([a-z]+) *\\??$', 'i')

function convert(text) {
  const direct = conversion.exec(text)
  const reverse = direct ? undefined : count.exec(text)
  if (!direct && !reverse) return
  const source = direct ? direct[2] : reverse[3]
  const target = direct ? direct[3] : reverse[1]
  const from = symbols.get(source) || names.get(source.toLowerCase())
  const to = symbols.get(target) || names.get(target.toLowerCase())
  if (!from || !to || from.group !== to.group || from.factor === to.factor) return
  const [value, scale] = fraction(direct ? direct[1] : reverse[2])
  const result = decimal(value * from.factor, scale * to.factor)
  if (result) return result + ' ' + (result === '1' ? to.one : to.many)
}

module.exports = { immediateReply }
