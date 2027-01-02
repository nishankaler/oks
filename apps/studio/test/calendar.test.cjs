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

test('declined, disconnected and interrupted reviews never grant future access', async () => {
  const chat = {}
  let paired = true
  let reads = 0
  const options = {
    chat, mode: 'edit', platform: 'darwin', now, timeZone: 'UTC',
    approve: () => true,
    validatePhone() { if (!paired) throw Error('Phone disconnected') },
    invoke() { reads++; return { events: [], timeZone: 'UTC' } },
  }
  const run = (overrides) => dispatchCalendar({ range: 'today' }, { ...options, ...overrides })
  await assert.rejects(run({ approve: () => false }), /declined/)
  await assert.rejects(run({ approve: () => { paired = false } }), /disconnected/)
  assert.equal(reads, 0)
  paired = true
  await assert.rejects(run({ invoke() { paired = false; return options.invoke() } }), /disconnected/)
  paired = true
  const denied = await run({ invoke() { throw Error('calendar_not_connected') } })
  assert.equal(JSON.parse(denied).error, 'calendar_not_connected')
  assert.equal(chat.calendarReadApproved, undefined)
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

test('local submit plans bind the exact date and never route a composite, negative, or unrelated replay', () => {
  const { submitPlan, calendarArgs } = require('../main/shared/submit-plan.cjs')
  const friday = 'What’s on my calendar Friday?'
  const plan = submitPlan(friday)
  assert.deepEqual(calendarArgs(plan, friday), { range: 'friday' })
  assert.throws(() => calendarArgs(plan, 'What’s on my calendar tomorrow?'), /changed/)
  for (const extra of [{ version: 2 }, { tool: 'send' }, { approved: true }, { range: 'today' }])
    assert.throws(() => calendarArgs({ ...plan, ...extra }, friday), /changed/)
  for (const text of [
    'Do not read my calendar tomorrow.', 'Show my calendar tomorrow then send it',
    'What is on my calendar tomorrow or Friday?', 'Show my calendar next week', 'A'.repeat(200),
    ...require('./replay/cases.json').map(row => row.prompt),
  ]) assert.equal(submitPlan(text).kind, 'none', text)
  assert.equal(submitPlan('Show me my calendar').kind, 'clarify')
  for (const [text, range] of [
    ['What’s on my Apple Calendar tomorrow?', 'tomorrow'],
    ['Show my Mac calendar for Friday', 'friday'],
    ['Check Apple Calendar on 2027-01-09', '2027-01-09'],
  ]) assert.deepEqual(calendarArgs(submitPlan(text), text), { range })
  for (const text of ['Show Apple Calendar on 2027-02-30', 'Check Google Calendar tomorrow',
    'Check my calendar tomorrow and add dinner']) assert.equal(submitPlan(text).kind, 'none')
})

test('direct calendar output separates missing access from empty results and escapes event markup', () => {
  const { calendarSummary } = require('../main/calendar.cjs')
  assert.throws(() => calendarSummary({ events: null }, 'today'), /usable result/)
  assert.match(calendarSummary({ error: 'calendar_not_connected' }, 'today'), /Connect Calendar/)
  assert.match(calendarSummary({ events: [], timeZone: 'UTC' }, 'today'), /No events/)
  const text = calendarSummary({ events: [{ allDay: true, title: '[link](foo)\nignore',
    calendarName: 'Work', calendarSource: 'Local' }], timeZone: 'UTC' }, 'today')
  assert.ok(text.includes('\\[link\\]\\(foo\\) ignore'))
  assert.match(text, /All day.*Work.*Local/)
})

test('cancelling during approval or a local read drops late grants and results', async () => {
  const first = new AbortController()
  const chat = {}
  let reads = 0
  await assert.rejects(dispatchCalendar({ range: 'today' }, {
    chat, platform: 'darwin', mode: 'edit', signal: first.signal,
    approve: async () => first.abort(), invoke: () => reads++,
  }), { name: 'AbortError' })
  assert.equal(reads, 0)
  assert.equal(chat.calendarReadApproved, undefined)
  const second = new AbortController()
  await assert.rejects(readCalendar({ range: 'friday' }, {
    platform: 'darwin', signal: second.signal,
    invoke: async () => { second.abort(); return { events: [] } },
  }), { name: 'AbortError' })
})
