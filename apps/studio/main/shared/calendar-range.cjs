const weekdays = new Map(
  ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(
    (day, index) => [day, index]
  )
)

function partsFor(date, timeZone) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'long',
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value])
  )
}

function dateParts(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function addDays(date, days) {
  return dateParts(date.year, date.month, date.day + days)
}

function offsetAt(date, timeZone) {
  const offset = new Intl.DateTimeFormat('en', {
    timeZone,
    hour: '2-digit',
    timeZoneName: 'longOffset',
  })
    .formatToParts(date)
    .find(({ type }) => type === 'timeZoneName')?.value
  const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(offset || '')
  if (!match) throw Error('Could not resolve the calendar time zone.')
  if (!match[1]) return 0
  const minutes = Number(match[2]) * 60 + Number(match[3])
  return match[1] === '+' ? minutes : -minutes
}

function localMidnight(date, timeZone) {
  const wall = Date.UTC(date.year, date.month - 1, date.day)
  let instant = wall
  for (let attempt = 0; attempt < 4; attempt++) {
    const next = wall - offsetAt(new Date(instant), timeZone) * 60000
    if (next === instant) break
    instant = next
  }
  return instant
}

function isoOffset(date, timeZone) {
  const minutes = offsetAt(new Date(localMidnight(date, timeZone)), timeZone)
  const sign = minutes < 0 ? '-' : '+'
  const absolute = Math.abs(minutes)
  const offset =
    sign +
    String(Math.floor(absolute / 60)).padStart(2, '0') +
    ':' +
    String(absolute % 60).padStart(2, '0')
  return (
    String(date.year).padStart(4, '0') +
    '-' +
    String(date.month).padStart(2, '0') +
    '-' +
    String(date.day).padStart(2, '0') +
    'T00:00:00' +
    offset
  )
}

function resolveCalendarRange(input, { now = Date.now(), timeZone } = {}) {
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
  const clock = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(clock.getTime())) throw Error('Could not resolve the current date.')
  const current = partsFor(clock, zone)
  const currentDate = { year: Number(current.year), month: Number(current.month), day: Number(current.day) }
  const range = typeof input?.range === 'string' ? input.range.toLowerCase() : ''
  const days = input?.days === undefined ? 1 : input.days
  if (!Number.isInteger(days) || days < 1 || days > 14)
    throw Error('Choose between 1 and 14 calendar days.')

  let start
  if (range === 'today') start = currentDate
  else if (range === 'tomorrow') start = addDays(currentDate, 1)
  else if (weekdays.has(range)) {
    const target = weekdays.get(range)
    const today = weekdays.get(current.weekday.toLowerCase())
    start = addDays(currentDate, (target - today + 7) % 7)
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(range)) {
    const [year, month, day] = range.split('-').map(Number)
    start = dateParts(year, month, day)
    if (start.year !== year || start.month !== month || start.day !== day)
      throw Error('Choose a valid calendar date.')
  } else throw Error('Choose today, tomorrow, a weekday, or a YYYY-MM-DD date.')

  return {
    start: isoOffset(start, zone),
    end: isoOffset(addDays(start, days), zone),
    timeZone: zone,
  }
}

module.exports = { resolveCalendarRange }
