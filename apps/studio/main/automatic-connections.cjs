const { cloudRequest } = require('./turn-controls.cjs')
const { isDraftOnly } = require('./shared/draft-only.cjs')

// Resolve from the submitted user text and live local inventory only. Never
// search plugin descriptions, prior turns, attachments or provider output.
const aliases = new Map([
  ['microsoft outlook email', ['outlook', 'outlook mail', 'outlook email']],
  ['google drive', ['gdrive']],
  ['google calendar', ['gcal']],
  ['google mail', ['gmail']],
  ['atlassian', ['jira', 'confluence']],
])
const intents = [
  [/\b(?:inbox|unread (?:mail|e-?mails?)|my e-?mails?|e-?mails? from|send (?:an? )?e-?mail)\b/, /^(?:gmail|google mail|(?:microsoft )?outlook(?: email)?|apple mail)$/],
  [/\b(?:pull requests?|my prs)\b/, /^(?:github|gitlab|bitbucket)$/],
  [/\b(?:my drive|docs\.google\.com|drive\.google\.com)\b/, /^google drive$/],
  [/\b(?:figma\.com|figma designs?)\b/, /^figma$/],
  [/\b(?:forecast|weather)\b/, /^(?:apple weather|weather|weatherkit|open meteo)$/],
]

function name(value) {
  return value.toLowerCase().replace(/\s+\(chatgpt\)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function suggestConnections(options, chat, bot, inventory) {
  if (
    options.mode !== 'edit' || options.plan || options.shell || options.limited || options.goal ||
    options.temporary || options.memoryOff || chat?.temporary || chat?.memoryOff || chat?.goal ||
    (options.profile && options.profile !== 'build') || options.tags?.length || bot?.tags?.length ||
    typeof options.text !== 'string' || options.text.length > 2048
  ) return []
  const text = options.text.trim().toLowerCase()
  if (
    !text || /[\r\n`]/.test(text) || cloudRequest(text) || isDraftOnly(text) ||
    /^(?:what(?:'s| is) (?:a |an )?[a-z0-9 ]{2,32}\??|what does .+ do\??)$/.test(text) && !/\b(?:my|in|on|the|weather|forecast|unread|new|today)\b/.test(text) ||
    /\b(?:without|not using|don['’]?t|do not|never|avoid|skip|no (?:external|plugins?|tools?|apps?|connections?)|local only|offline|private chat|temporary chat|text only|browser only|computer use)\b/.test(text) ||
    !/^(?:(?:please|hey|can you|could you|would you|will you)\s+)*(?:use|check|look|list|search|find|get|give me|fetch|read|review|show|pull|browse|open|scan|summari[sz]e|send|post|create|update|schedule|share|save|what|when|where|which|who|how many|did|do i|any|is there|are there|weather|forecast|unread)\b/.test(text)
  ) return []
  if (require('./agent-tools.cjs').projectScope(text)) return []
  const words = ' ' + name(text) + ' '
  const rows = inventory().filter(row =>
    row.connected && !row.disabled && row.tools?.length && row.name && row.id
  ).map(row => {
    const service = name(row.app || row.provider || row.name)
    const labels = new Set([service, name(row.name), ...(aliases.get(service) || [])])
    const match = Array.from(labels).find(label =>
      label.length >= 3 && label.length <= 80 && words.includes(' ' + label + ' ')
    )
    return { row, service, match }
  })
  const named = rows.filter(item => item.match)
  if (named.length) {
    if (named.length > 3 || new Set(named.map(item => item.service)).size !== named.length ||
        new Set(named.map(item => item.match)).size !== named.length) return []
    return named.map(item => item.row)
  }
  // A named but disconnected account must not fall through to a different
  // provider simply because they both handle the same kind of task.
  if (/\b(?:gmail|google mail|outlook|apple mail|icloud|github|gitlab|bitbucket|yahoo|proton(?:mail)?|dropbox|onedrive)\b/.test(text)) return []
  const matches = rows.filter(item =>
    intents.some(([intent, provider]) => intent.test(text) && provider.test(item.service))
  )
  // If more than one account could answer, leave the choice to the user.
  return matches.length === 1 ? [matches[0].row] : []
}

// Approval metadata comes from the verified inventory. No model-supplied
// arguments, server targets or account identifiers go to the phone.
function connectionLabel(row, tool) {
  if (!row?.tools.includes(tool) || !/^[a-z0-9_.-]{1,96}$/i.test(tool)) return
  const app = (row.app || row.provider || row.name).replace(/\s+\(ChatGPT\)$/i, '')
  const action = tool.split('.').at(-1).replace(/[_-]+/g, ' ').trim()
  if (!action || !/^[\p{L}\p{N} +_-]{1,38}$/u.test(app)) return
  return { title: 'Use ' + app + '?', summary: action[0].toUpperCase() + action.slice(1, 59) }
}

module.exports = { suggestConnections, connectionLabel }
