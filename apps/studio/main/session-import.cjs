// Text-only provider import. The Studio restore path creates fresh IDs and applies redaction again.
const { redact } = require('./stream.cjs')
const { graphemePrefix } = require('./shared/graphemes.mjs')
function visible(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((p) => ['input_text', 'output_text', 'text'].includes(p?.type) && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
}
function branch(records) {
  const entries = new Map(
    records.filter((r) => typeof r.id === 'string' && r.type !== 'session').map((r) => [r.id, r])
  )
  let record = records.findLast((r) => entries.has(r.id) && Object.hasOwn(r, 'parentId'))
  if (!record) return records
  const result = []
  while (record) {
    result.push(record)
    entries.delete(record.id)
    record = entries.get(record.parentId)
  }
  return result.reverse()
}
function agentTranscript(raw) {
  const rows = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    if (rows.length >= 100000) throw Error('Choose a session under 100,000 records.')
    let row
    try {
      row = JSON.parse(line)
    } catch {
      throw Error('Incomplete JSON Lines file. Choose a saved session.')
    }
    if (row && typeof row.type === 'string') rows.push(row)
  }
  const pi = rows.some((r) => r.type === 'session') && rows.some((r) => r.type === 'message')
  const codex = rows.some((r) => ['session_meta', 'response_item', 'event_msg'].includes(r.type))
  const name = pi ? 'Pi' : codex ? 'Codex' : 'Claude Code'
  const turns = []
  let title = ''
  // Codex may emit both a user event and a response copy. Match pairs within a request.
  const pending = new Map()
  for (const row of pi ? branch(rows) : rows) {
    if (row.isMeta || row.isSidechain || row.isCompactSummary || row.attachment?.isMeta) continue
    let message,
      event = false
    if (pi) {
      if (row.type !== 'message') continue
      message = row.message
    } else if (codex) {
      if (row.type === 'event_msg' && row.payload?.type === 'user_message') {
        event = true
        message = { role: 'user', content: row.payload.message }
      } else if (row.type === 'response_item' && row.payload?.type === 'message') message = row.payload
    } else if (['assistant', 'user'].includes(row.type) && row.message?.role === row.type)
      message = row.message
    const role = message?.role
    if (!['user', 'assistant'].includes(role) || message.model === '<synthetic>') continue
    const text = redact(visible(message.content))
    if (!text.trim()) continue
    if (role === 'user') {
      if (
        !event &&
        /^\s*(?:<(?:environment_context|user_instructions|INSTRUCTIONS|system-reminder|local-command-stdout|command-name)\b|# AGENTS\.md instructions\b)/i.test(
          text
        )
      )
        continue
      if (codex) {
        const key = text.trim(),
          old = pending.get(key) || 0,
          delta = event ? 1 : -1
        pending.set(key, old + delta)
        if (old * delta < 0) continue
      }
      if (!title) title = graphemePrefix(name + ' · ' + text.trim().replace(/\s+/g, ' '), 86)
    } else pending.clear()
    if (role === 'user' || !turns.length || turns.at(-1).length >= 100) turns.push([])
    turns.at(-1).push({ role, text })
  }
  if (!title) throw Error('No conversation found. Choose a Codex, Claude Code or Pi JSONL session.')
  return { format: 'openkey/1', title, turns }
}
module.exports = { agentTranscript }
