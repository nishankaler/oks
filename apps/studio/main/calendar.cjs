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
    chat.calendarReadApproved = true
    persist?.()
  }
  return JSON.stringify(await readCalendar(input, readOptions))
}

module.exports = { dispatchCalendar, readCalendar }
