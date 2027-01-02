const { cloudRequest } = require('./turn-controls.cjs')
const { isDraftOnly } = require('./shared/draft-only.cjs')
const { writingRequest } = require('./shared/writing.cjs')

// Match the submitted request against live account names only. Descriptions,
// prior turns, provider payloads and attachment contents never supply intent.
const aliases = new Map([
  ['microsoft outlook email', ['outlook', 'outlook mail', 'outlook email']],
  ['outlook email', ['outlook', 'outlook mail']],
  ['microsoft outlook calendar', ['outlook calendar']],
  ['microsoft onedrive', ['onedrive', 'one drive']],
  ['microsoft teams', ['teams chat', 'teams channel']],
  ['google drive', ['gdrive']],
  ['google calendar', ['gcal']],
  ['gmail', ['google mail']],
  ['google mail', ['gmail']],
  ['atlassian', ['jira', 'confluence']],
  ['github', ['git hub']],
  ['figma', ['figjam']],
  ['hugging face', ['huggingface']],
  ['context7', ['context 7']],
  ['coingecko', ['coin gecko']],
  ['aws knowledge', ['aws documentation', 'aws docs']],
  ['twilio docs', ['twilio documentation', 'twilio api docs']],
])

// Generic requests require exactly one eligible provider in the relevant
// family. Use only product capabilities, never tool-name substring matches.
const intents = [
  [/\b(?:inboxes|inbox|(?:my|new|unread|recent|latest|flagged|important|sent) (?:mail|e ?mails?)|e ?mails? (?:from|about|since|today)|send (?:an? )?e ?mail)\b/, /^(?:gmail|google mail|(?:microsoft )?outlook(?: email)?|fastmail|superhuman mail)$/],
  [/\b(?:pull requests?|merge requests?|(?:open|pending|my|review|latest|recent|assigned) prs?|my (?:repos|repositories))\b/, /^(?:github|gitlab|bitbucket)$/],
  [/\b(?:my drive|drive files?|shared drives?|drive google com)\b/, /^google drive$/],
  [/\b(?:files shared with me|my cloud files|cloud storage|shared folders?)\b/, /^(?:(?:google )?drive|dropbox|(?:microsoft )?onedrive|box)$/],
  [/\b(?:my|shared|latest|recent|last) (?:documents?|docs?)\b/, /^(?:google docs|google drive|dropbox|(?:microsoft )?onedrive|box)$/],
  [/\b(?:spreadsheets?|sheets google com)\b/, /^(?:google sheets|(?:microsoft )?excel)$/],
  [/\b(?:my slides|slide decks?|presentations?)\b/, /^(?:google slides|(?:microsoft )?powerpoint|canva)$/],
  [/\b(?:my designs?|design files?|design prototypes?|wireframes?)\b/, /^(?:figma|canva|miro)$/],
  [/\b(?:channel messages?|team chat|messages? in the .{1,40} channel|my mentions)\b/, /^(?:slack|(?:microsoft )?teams|lark|feishu)$/],
  [/\b(?:my tickets?|assigned tickets?|sprint backlog|our sprint|my assigned issues)\b/, /^(?:atlassian|jira|linear|github|gitlab)$/],
  [/\b(?:my tasks|overdue tasks|tasks due|my to do list|my todo list)\b/, /^(?:todoist|ticktick|asana|trello|clickup|monday com|linear|basecamp)$/],
  [/\b(?:meeting (?:transcripts?|recordings?|notes)|transcripts? of my meetings?)\b/, /^(?:fireflies ai|granola|otter ai|zoom|fathom|circleback|krisp|fellow)$/],
  [/\b(?:crm (?:leads?|deals?|contacts?)|sales pipeline|open deals)\b/, /^(?:hubspot|salesforce|pipedrive|attio|close)$/],
  [/\b(?:my|recent|failed|latest|preview|production) (?:deploys?|deployments?)\b/, /^(?:vercel|netlify|render|railway|cloudflare)$/],
  [/\b(?:forecast|weather|will it rain|will it snow)\b/, /^(?:apple weather|weather|weatherkit|open meteo)$/],
  [/\b(?:web search|search (?:the )?web|search online|look up .{1,60} online)\b/, /^(?:exa|parallel|tavily|brave search|firecrawl|you com)$/],
  [/\b(?:scrape (?:this |the )?(?:site|page|website|https?)|extract (?:the )?webpage)\b/, /^(?:firecrawl|apify|bright data|browserless)$/],
  [/\b(?:domain (?:name )?availability|available domain names?|is .{1,45} domain available)\b/, /^godaddy$/],
  [/\b(?:library|framework|package) (?:docs|documentation)\b/, /^context7$/],
  [/\b(?:crypto prices?|(?:btc|eth|bitcoin|ethereum) (?:price|market cap))\b/, /^(?:coingecko|coinmarketcap)$/],
]

function name(value) {
  return value.toLowerCase().replace(/\s+\(chatgpt\)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Some actual catalog labels are ordinary English words. Do not offer a
// service called "Make" or "Public" just because the user used that word.
const common = new Set('make close public bird paper parallel linear square click zoom kit search files notes drive calendar mail messages tasks read weather render craft affinity buffer sentry slack notion'.split(' '))
function mentions(words, label) {
  if (!label || label.length > 80 || !words.includes(' ' + label + ' ')) return false
  if (!common.has(label) && label.length >= 3) return true
  if (words.trim() === label || words.includes(' ' + label + ' app ') || words.includes(' ' + label + ' plugin ')) return true
  if (['slack', 'zoom', 'notion', 'linear'].includes(label) &&
    ['messages', 'channels', 'meetings', 'recordings', 'pages', 'issues', 'tickets'].some(noun =>
      words.includes(' ' + label + ' ' + noun + ' ')
    )) return true
  return ['use', 'using', 'via', 'with', 'on', 'from', 'in'].some(prefix => {
    const phrase = ' ' + prefix + ' ' + label + ' '
    return words.endsWith(phrase) || words.includes(phrase + 'to ')
  })
}

const unavailableName = /\b(?:gmail|google mail|outlook|icloud|fastmail|superhuman mail|yahoo|proton(?:mail)?|github|gitlab|bitbucket|google (?:drive|docs|sheets|slides)|dropbox|onedrive|jira|confluence|asana|trello|slack|figma|vercel|netlify|cloudflare|brave search|tavily|firecrawl|exa)\b/
const request = /^(?:(?:please|hey|hi|can you|could you|would you|will you|i need you to|i want you to)\s+)*(?:use|check|look|list|search|find|get|give me|tell me|fetch|read|review|show|pull|browse|open|scan|summari[sz]e|send|post|create|update|schedule|share|save|scrape|extract|compare|bring up|catch me up|what|when|where|which|who|how many|how much|did|do i|have i|any|is there|are there|is my|will it|weather|forecast|unread|recent|latest|new|pending|overdue|my)\b/
function suggestConnections(options, chat, bot, inventory) {
  if (
    options.mode !== 'edit' || options.plan || options.shell || options.limited || options.goal ||
    options.temporary || options.memoryOff || chat?.temporary || chat?.memoryOff || chat?.goal ||
    (options.profile && options.profile !== 'build') || options.tags?.length || bot?.tags?.length ||
    typeof options.text !== 'string' || options.text.length > 2048 || writingRequest(options)
  ) return []
  const text = options.text.trim().toLowerCase().replace(/’/g, "'")
  if (
    !text || /[\r\n`]/.test(text) || cloudRequest(text) || isDraftOnly(text) || !request.test(text) ||
    /\b(?:without|not|don'?t|never|avoid|skip|except|no (?:external|plugins?|tools?|apps?|connections?)|local only|offline|private chat|temporary chat|text only|browser only|computer use)\b/.test(text) ||
    /\b(?:apple mail|mac mail|icloud mail|in mail|mail app)\b/.test(text) ||
    /^(?:what(?:'s| is) (?:a |an )?[a-z0-9 ]{2,32}\??|what does .+ do\??)$/.test(text) &&
      !/\b(?:my|in|on|the|weather|forecast|unread|new|today|price)\b/.test(text) ||
    require('./agent-tools.cjs').projectScope(text)
  ) return []
  const rows = inventory().filter(row => row.name && row.id).map(row => {
    const service = name(row.app || row.provider || row.name).replace(/ (?:local|mcp)$/, '')
    const labels = new Set([service, name(row.name), ...(aliases.get(service) || [])])
    return {
      row, service, labels: Array.from(labels).sort((a, b) => b.length - a.length),
      ready: row.connected && !row.disabled && row.tools?.length,
    }
  })
  const chosen = new Set()
  // Distinct requests can use distinct apps. A search *about* a pull
  // request in an inbox must not silently give the model access to both.
  const requestText = text.replace(/\S+@\S+\.\S+|"[^"]*"|“[^”]*”/g, ' ')
    .replace(/\b(gmail|outlook|inbox|emails?|slack|google drive) (?:for|about|regarding|mentioning|containing) .+?(?=,|\band (?:check|use|find|review|search|show|open)\b|$)/g, '$1 ')
  for (const clause of requestText.split(/(?:,|\band\b|\bthen\b)\s+/)) {
    const words = ' ' + name(clause) + ' '
    // A service named inside a native search is a query, not a selection.
    if (/\b(?:apple|mac|my) (?:calendar|notes|reminders)\b/.test(words)) continue
    const named = []
    for (const item of rows) {
      if (item.service.endsWith('outlook email') && words.includes(' outlook calendar ')) continue
      const label = item.labels.find(term => mentions(words, term))
      if (label) named.push({ ...item, label })
    }
    if (named.length) {
      // Keep the explicit variant, e.g. “Datadog EU”. Never substitute
      // Datadog if the EU connection is offline or has been disabled.
      const active = named.filter(item => item.ready && !named.some(other =>
        other.label !== item.label && (' ' + other.label + ' ').includes(' ' + item.label + ' ')
      ))
      if (new Set(active.map(item => item.service)).size !== active.length ||
          new Set(active.map(item => item.label)).size !== active.length) return []
      for (const item of active) chosen.add(item.row)
      continue
    }
    if (unavailableName.test(words)) continue
    const route = intents.find(([intent]) => intent.test(words))
    if (!route) continue
    const matches = rows.filter(item => item.ready && route[1].test(item.service))
    if (matches.length === 1) chosen.add(matches[0].row)
  }
  return chosen.size <= 3 ? Array.from(chosen) : []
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
