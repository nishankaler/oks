const assert = require('node:assert/strict')
const test = require('node:test')
const { dispatchCalendar, readCalendar } = require('../main/calendar.cjs')
const { resolveCalendarRange } = require('../main/shared/calendar-range.cjs')
const { agentTools } = require('../main/agent-tools.cjs')

const now = new Date('2027-03-12T19:30:00.000Z')

test('calendar ranges resolve in local time and weekdays include today', () => {
  const today = resolveCalendarRange(
    { range: 'today' },
    { now, timeZone: 'America/Vancouver' }
  )
  const tomorrow = resolveCalendarRange(
    { range: 'tomorrow' },
    { now, timeZone: 'America/Vancouver' }
  )
  const friday = resolveCalendarRange(
    { range: 'Friday' },
    { now, timeZone: 'America/Vancouver' }
  )
  assert.equal(today.timeZone, 'America/Vancouver')
  assert.match(today.start, /^2027-03-12T00:00:00[+-]\d{2}:\d{2}$/)
  assert.match(tomorrow.start, /^2027-03-13T00:00:00[+-]\d{2}:\d{2}$/)
  assert.equal(friday.start, today.start)
})

test('calendar date ranges honor offsets across the 2027 daylight-saving boundary', () => {
  const vancouver = resolveCalendarRange(
    { range: '2027-03-14' },
    { now, timeZone: 'America/Vancouver' }
  )
  assert.match(vancouver.start, /^2027-03-14T00:00:00[+-]\d{2}:\d{2}$/)
  assert.match(vancouver.end, /^2027-03-15T00:00:00[+-]\d{2}:\d{2}$/)

  const losAngeles = resolveCalendarRange(
    { range: '2027-03-14' },
    { now, timeZone: 'America/Los_Angeles' }
  )
  assert.equal(losAngeles.start, '2027-03-14T00:00:00-08:00')
  assert.equal(losAngeles.end, '2027-03-15T00:00:00-07:00')
  assert.equal(Date.parse(losAngeles.end) - Date.parse(losAngeles.start), 23 * 60 * 60 * 1000)
})

test('calendar range length is limited to one through fourteen days', () => {
  assert.equal(
    Date.parse(resolveCalendarRange({ range: 'today', days: 14 }, { now, timeZone: 'UTC' }).end) -
      Date.parse(resolveCalendarRange({ range: 'today' }, { now, timeZone: 'UTC' }).start),
    14 * 24 * 60 * 60 * 1000
  )
  for (const days of [0, 15, 1.5, '2']) {
    assert.throws(
      () => resolveCalendarRange({ range: 'today', days }, { now, timeZone: 'UTC' }),
      /1 and 14/
    )
  }
  assert.throws(
    () => resolveCalendarRange({ range: '2027-02-30' }, { now, timeZone: 'UTC' }),
    /valid calendar date/
  )
})

test('unconnected calendar results ask the model to offer Connect Calendar', async () => {
  const invoked = []
  const result = await readCalendar(
    { range: 'tomorrow' },
    {
      platform: 'darwin',
      now,
      timeZone: 'America/Vancouver',
      invoke: async (operation) => {
        invoked.push(operation)
        throw Error('calendar_not_connected')
      },
    }
  )
  assert.equal(invoked.length, 1)
  assert.equal(invoked[0].action, 'calendar')
  assert.match(invoked[0].start, /^2027-03-13T00:00:00/)
  assert.match(invoked[0].end, /^2027-03-14T00:00:00/)
  assert.deepEqual(result, {
    error: 'calendar_not_connected',
    message: 'Calendar access is not connected. Offer Connect Calendar and do not invent events.',
  })
})

test('Default asks once per chat and persists the calendar approval', async () => {
  const chat = {}
  let approvals = 0
  let persisted = 0
  const invoke = async () => ({
    events: [{ title: 'Review', start: '2027-03-12T20:00:00Z' }],
    timeZone: 'UTC',
  })
  const options = {
    chat,
    mode: 'default',
    platform: 'darwin',
    now,
    timeZone: 'UTC',
    invoke,
    approve: async (message) => {
      approvals++
      assert.match(message, /personal calendar/)
    },
    persist: () => persisted++,
  }
  const first = JSON.parse(await dispatchCalendar({ range: 'today' }, options))
  const second = JSON.parse(await dispatchCalendar({ range: 'today' }, options))
  assert.equal(approvals, 1)
  assert.equal(persisted, 1)
  assert.equal(first.source, 'EventKit')
  assert.equal(first.timeZone, 'UTC')
  assert.deepEqual(second.events, first.events)
})

test('Read Only, Full Access, and Limitless can read without per-chat approval', async () => {
  for (const permission of [
    { mode: 'read' },
    { mode: 'default', fullAccess: true },
    { mode: 'default', limitless: true },
  ]) {
    let approvals = 0
    const chat = {}
    await dispatchCalendar(
      { range: 'today' },
      {
        ...permission,
        chat,
        platform: 'darwin',
        now,
        timeZone: 'UTC',
        invoke: async () => ({ events: [], timeZone: 'UTC' }),
        approve: async () => approvals++,
      }
    )
    assert.equal(approvals, 0)
    assert.equal(chat.calendarReadApproved, undefined)
  }
})

test('calendar tools are visible on macOS and hidden elsewhere', () => {
  const macTools = agentTools('default', false, [], false, false, 'darwin')
  const otherTools = agentTools('default', false, [], false, false, 'linux')
  assert.equal(macTools.filter((tool) => tool.name === 'calendar_events').length, 1)
  assert.equal(otherTools.some((tool) => tool.name === 'calendar_events'), false)
})
