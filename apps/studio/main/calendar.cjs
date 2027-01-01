const { resolveCalendarRange } = require('./shared/calendar-range.cjs')

async function readCalendar(input, options = {}) {
  const platform = options.platform || process.platform
  if (platform !== 'darwin') throw Error('Calendar events are available only on macOS.')
  const now = typeof options.now === 'function' ? options.now() : options.now
  const timeZone =
    typeof options.timeZone === 'function' ? options.timeZone() : options.timeZone
  const range = resolveCalendarRange(input, { now, timeZone })
  const invoke = options.invoke || require('./control.cjs').computer
  options.signal?.throwIfAborted()
  try {
    const result = await invoke({ action: 'calendar', start: range.start, end: range.end }, options.signal)
    options.signal?.throwIfAborted()
    return { ...result, source: 'EventKit' }
  } catch (error) {
    if (error?.message !== 'calendar_not_connected') throw error
    return {
      error: 'calendar_not_connected',
      message: 'Calendar access is not connected. Offer Connect Calendar and do not invent events.',
    }
  }
}

async function dispatchCalendar(input, options) {
  const {
    chat,
    mode,
    fullAccess = false,
    limitless = false,
    approve,
    persist,
    ...readOptions
  } = options
  if ((readOptions.platform || process.platform) !== 'darwin')
    throw Error('Calendar events are available only on macOS.')
  if (mode !== 'read' && !fullAccess && !limitless && !chat.calendarReadApproved) {
    await approve('Read your personal calendar for the requested date range?')
    readOptions.signal?.throwIfAborted()
    chat.calendarReadApproved = true
    persist?.()
  }
  return JSON.stringify(await readCalendar(input, readOptions))
}

function calendarSummary(data, range) {
  if (data.error === 'calendar_not_connected')
    return 'Connect Calendar to read your Mac calendar, then ask again.'
  if (data.error || !Array.isArray(data.events) || !data.timeZone)
    throw Error('Calendar did not return a usable result.')
  const time = new Intl.DateTimeFormat('en', {
    timeZone: data.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
  const label = (value) => String(value || '').slice(0, 256).replace(/\s+/g, ' ')
    .replace(/[\\`*_{}[\]()<>#|!~]/g, '\\$&')
  const lines = ['Mac Calendar (EventKit) · ' + range + ' · ' + data.timeZone]
  if (!data.events.length) lines.push('No events scheduled.')
  for (const event of data.events.slice(0, 50)) {
    const when = event.allDay ? 'All day' :
      time.format(new Date(event.start)) + ' – ' + time.format(new Date(event.end))
    const source = [event.calendarName, event.calendarSource].filter(Boolean).map(label).join(' / ')
    lines.push('- ' + [when, label(event.title) || 'Untitled event', source].filter(Boolean).join(' · '))
  }
  if (data.events.length > 50) lines.push('Showing the first 50 of ' + data.events.length + ' events.')
  return lines.join('\n')
}

module.exports = { dispatchCalendar, readCalendar, calendarSummary }
