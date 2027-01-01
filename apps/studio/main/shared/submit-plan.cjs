// No permissions, account identifiers, or resolved dates are stored in a plan.
// Only exact single-intent requests can bypass normal provider discovery.
const day = /^(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/
const prompt = /^(?:please )?(?:what(?:['’]s| is) on my calendar|(?:show|list)(?: me)? my calendar(?: events)?)(?: (?:for |on )?([a-z]+))?[?.!]?$/i
const noTool = Object.freeze({ version: 1, kind: 'none' })
const clarify = Object.freeze({ version: 1, kind: 'clarify', missing: 'range' })

function submitPlan(text) {
  if (typeof text !== 'string' || text.length > 160) return noTool
  const match = prompt.exec(text.trim().replace(/[ \t]+/g, ' '))
  if (!match) return noTool
  const range = match[1]?.toLowerCase()
  if (!range) return clarify
  if (!day.test(range)) return noTool
  return { version: 1, kind: 'read', tool: 'calendar_events', range }
}

// Re-parse at dispatch. A stale or extended prediction grants no authority.
function calendarArgs(plan, text) {
  const current = submitPlan(text)
  if (current.kind !== 'read' || plan?.version !== 1 || plan.kind !== current.kind ||
      plan.tool !== current.tool || plan.range !== current.range || Object.keys(plan).length !== 4)
    throw Error('Calendar request changed. Send it again.')
  return { range: current.range }
}

module.exports = { submitPlan, calendarArgs }
