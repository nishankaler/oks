const { resolveCalendarRange } = require('./shared/calendar-range.cjs')
const { isDraftOnly } = require('./shared/draft-only.cjs')
const { cloudRequest } = require('./turn-controls.cjs')

const apps = [
  'Books', 'Calculator', 'Calendar', 'Clock', 'Contacts', 'FaceTime', 'Freeform', 'Home', 'Mail',
  'Maps', 'Messages', 'Music', 'Notes', 'Photos', 'Podcasts', 'Reminders', 'Shortcuts', 'TV', 'Weather',
]
const folders = ['Desktop', 'Documents', 'Downloads', 'Movies', 'Music', 'Pictures']
const finder = /^(?:(?:please|can you|could you|would you) )*(?:show|reveal|select) (?:me )?(?:(?:my|the) )?(Desktop|Documents|Downloads|Movies|Music|Pictures)(?: folder)? in Finder[?!., ]*$/i
const labels = {
  events: ['Check Calendar?', 'Read this date range'],
  addEvent: ['Add calendar event?', 'Save to your default calendar'],
  reminders: ['Check Reminders?', 'Read upcoming titles and due dates'],
  addReminder: ['Add reminder?', 'Save to your default list'],
  contact: ['Check Contacts?', 'Look up one person'],
  noteTitles: ['Search Notes?', 'Up to five private, unlocked titles'],
  newNote: ['Create note?', 'Save in your default Notes folder'],
  shortcuts: ['List Shortcuts?', 'Up to 20 names. Nothing will run.'],
  reveal: ['Show folder?', 'Select the folder in Finder'],
  dictionary: ['Check Dictionary?', 'Look up a word on your Mac'],
  mailSubjects: ['Search Apple Mail?', 'Up to five matching inbox subjects'],
  mailDraft: ['Draft in Mail?', 'Finish in Mail on your Mac'],
  messageDraft: ['Draft in Messages?', 'Finish in Messages on your Mac'],
  maps: ['Search Maps?', 'Open results on your Mac'],
  open: ['Open app?', 'On your Mac'],
}
const fields = {
  noteTitles: ['query'], newNote: ['title', 'body'], shortcuts: [], reveal: ['folder'], dictionary: ['query'],
  events: ['range', 'days'], reminders: ['range', 'days'],
  addEvent: ['title', 'start', 'end'], addReminder: ['title', 'due'],
  contact: ['name', 'field'], mailSubjects: ['query'], mailDraft: ['recipient', 'subject', 'body'],
  messageDraft: ['recipient', 'body'], maps: ['query'], open: ['app'],
}

function calendarAction(intent, selected) {
  if (/\b(?:remind me|reminders?|apple mail|mac mail|gcal|icloud calendar)\b/i.test(intent)) return
  const request = intent.replace(/^(?:use (?:my |the )?(?:apple |mac )?calendar to |(?:apple |mac )?calendar:\s*)/i, '')
  const named = /\bcalendar\b(?!\.\w| (?:app|widget|plugin|code|file)\b)/i.test(intent)
  if (/^(?:create|add|make|set|book|put|schedule)\b/i.test(request)) {
    if (named || /^(?:schedule|book) (?:a |an |my )?(?:meeting|event|appointment)\b/i.test(request) ||
        (selected && /\b(?:meeting|event|appointment)\b/i.test(request))) return 'addEvent'
    return
  }
  if (/^what (?:is|are) (?:the )?(?:apple |mac )?calendar[?!. ]*$/i.test(request)) return
  if (named && /^(?:show|list|check|look|find|view|read|search|review|summari[sz]e|what|when|which|any|am i|do i|is there|is my|are there|(?:my |apple |mac )?calendar)\b/i.test(request))
    return 'events'
  if (!selected) return
  if (/^(?:what(?:['’]s| is) on|am i (?:free|busy)) (?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(request) ||
      /^(?:what|when|which|show|list|check|do i have|any)\b.*\b(?:events?|appointments?|meetings?|schedule|agenda)\b/i.test(request))
    return 'events'
}

// Derive eligible actions only from the current submitted question. A model,
// old chat, or tool result cannot turn a lookup into an unrelated action.
function appleActions(text, calendarSelected = false) {
  const actions = new Set()
  if (typeof text !== 'string' || text.length > 4096 || isDraftOnly(text) || cloudRequest(text) ||
      /^(?:text only:|explain\b|how (?:do|can|to)\b)|\b(?:do not|never|don't|don’t|without|no tools|google calendar|outlook|gmail)\b/i.test(text.trim()))
    return actions
  if (/\b(?:open|launch|start)\b/i.test(text) && apps.some(app => appMentioned(text, app))) {
    actions.add('open')
    if (/^(?:(?:please|can you|could you|would you) )*(?:open|launch|start) (?:the )?(?:apple )?\w+(?: app)?[?!., ]*$/i.test(text.trim()))
      return actions
  }
  if (finder.test(text.trim())) actions.add('reveal')
  if (/^(?:(?:please|can you|could you|would you) )*(?:list|show|check) (?:me )?(?:my |the )?(?:apple |mac )?shortcuts(?: on (?:this |my )?mac)?[?!., ]*$/i.test(text.trim()))
    actions.add('shortcuts')
  if (/\b(?:dictionary|apple dictionary)\b/i.test(text) && /\b(?:define|find|look up|check|search)\b/i.test(text))
    actions.add('dictionary')
  if (/\b(?:apple notes|mac notes|my notes|in notes|in the notes app)\b/i.test(text) &&
      /\b(?:search|check|look up|list|find|show)\b/i.test(text)) actions.add('noteTitles')
  if (/\b(?:create|make|add|save|write) (?:me )?(?:a |an )?(?:new )?(?:apple |mac )?note\b|\b(?:save|add|put)\b.{1,60}\b(?:in|to) (?:apple |mac )?notes\b/i.test(text))
    actions.add('newNote')
  // A title or search phrase can mention another app. Only the requested
  // operation determines whether a read or a save is available.
  const intent = text.trim().replace(/^(?:(?:please|can you|could you|would you|will you) )+/i, '')
  const calendar = calendarAction(intent, calendarSelected)
  if (calendar && !actions.has('newNote') && !actions.has('noteTitles')) actions.add(calendar)
  const write = /^(?:create|add|make|set|book|put|schedule)\b/i.test(intent)
  if (/\bremind me\b/i.test(text)) actions.add('addReminder')
  else if (/\breminders?\b/i.test(text)) actions.add(write ? 'addReminder' : 'reminders')
  if (/\b(?:contacts?|phone number|email address)\b/i.test(text)) actions.add('contact')
  if (/\b(?:apple mail|mac mail|in mail|in the mail app)\b/i.test(text) &&
      /\b(?:search|check|look up|list|find|show)\b/i.test(text)) actions.add('mailSubjects')
  if (/\b(?:draft|compose|write|prepare|send)\b/i.test(text)) {
    if (/\b(?:apple mail|mac mail|in mail|in the mail app)\b/i.test(text)) actions.add('mailDraft')
    if (/\b(?:messages|imessage|sms|text message)\b/i.test(text)) actions.add('messageDraft')
  }
  if (/\b(?:apple maps|in maps|on maps|mac maps)\b/i.test(text)) actions.add('maps')
  return actions
}
function appMentioned(text, app) {
  return new RegExp('\\b(?:open|launch|start) (?:the )?(?:Apple )?' + app + '\\b', 'i').test(text)
}
function clean(value, limit, multiline = false) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value) || (!multiline && /[\n\u2028\u2029]/u.test(value)))
    throw Error('Check the text for this Apple action.')
  return value.trim()
}
function instant(value) {
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(clean(value, 32))
  if (!match || !Number.isFinite(Date.parse(value)) || !Number.isFinite(Date.parse(match[1])) ||
      new Date(match[1]).toISOString().slice(0, 10) !== match[1])
    throw Error('Use a valid ISO timestamp with a time zone offset.')
  return new Date(value).toISOString()
}

async function dispatchApple(op, {
  text, mode, child, unattendedEdits, draftOnlyTurn, signal, approve, validatePhone, calendarSelected,
  platform = process.platform, invoke = require('./control.cjs').computer,
}) {
  const action = op.action
  if (platform !== 'darwin' || !['full', 'edit'].includes(mode) || child || unattendedEdits ||
      draftOnlyTurn || !appleActions(text, calendarSelected).has(action)) throw Error('Ask explicitly for this Mac action.')
  if (Object.keys(op).some(key => !['studio', 'action', 'progress', ...fields[action]].includes(key)))
    throw Error('Unexpected argument for this Apple action.')
  let [title, summary] = labels[action]
  const request = { action: 'apple', operation: action }
  if (action === 'events' || action === 'reminders') {
    Object.assign(request, resolveCalendarRange(op))
    if (action === 'events') request.action = 'calendar'
  } else if (action === 'addEvent') {
    request.title = clean(op.title, 256)
    request.start = instant(op.start)
    request.end = instant(op.end)
    if (request.start >= request.end) throw Error('The event must end after it starts.')
  } else if (action === 'addReminder') {
    request.title = clean(op.title, 256)
    if (op.due !== undefined) request.due = instant(op.due)
  } else if (action === 'contact') {
    request.name = clean(op.name, 128)
    if (!/\p{L}.*\p{L}/u.test(request.name) || !['email', 'phone'].includes(op.field))
      throw Error('Specify a contact name and either email or phone.')
    request.field = op.field
    summary = op.field === 'phone' ? 'Look up one phone number' : 'Look up one email address'
  } else if (action === 'newNote') {
    request.title = clean(op.title, 256)
    request.body = clean(op.body, 4000, true)
  } else if (action === 'reveal') {
    if (!folders.includes(op.folder) || finder.exec(text.trim())?.[1].toLowerCase() !== op.folder.toLowerCase())
      throw Error('Name one standard Finder folder.')
    request.folder = op.folder
    title = 'Reveal ' + op.folder + '?'
  } else if (action === 'dictionary') {
    request.query = clean(op.query, 96)
    if (!text.toLowerCase().includes(request.query.toLowerCase())) throw Error('Name the term to look up.')
  } else if (action === 'mailSubjects' || action === 'noteTitles') {
    request.query = clean(op.query, 96)
    if ((request.query.match(/[\p{L}\p{N}]/gu)?.length || 0) < 3 ||
        !text.toLowerCase().includes(request.query.toLowerCase()) ||
        !request.query.replace(/\b(?:apple|mail|inbox|subjects?|notes?|titles?|the|and|for|check|search|find|show|list)\b/gi, '').trim())
      throw Error('Give a specific phrase from your request.')
  } else if (action === 'mailDraft' || action === 'messageDraft') {
    request.body = clean(op.body, 4000, true)
    if (op.recipient !== undefined) {
      request.recipient = clean(op.recipient, 254)
      if (!/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(request.recipient) &&
          !(action === 'messageDraft' && /^\+?\d[\d ()-]{3,24}\d$/.test(request.recipient)))
        throw Error('Provide one email address or Messages phone number.')
    }
    if (op.subject !== undefined) request.subject = clean(op.subject, 256)
  } else if (action === 'maps') {
    request.query = clean(op.query, 256)
  } else if (action === 'open') {
    if (!apps.includes(op.app) || !appMentioned(text, op.app)) throw Error('Name an Apple app to open.')
    request.app = op.app
    title = 'Open ' + op.app + '?'
  }
  const check = () => {
    signal.throwIfAborted()
    validatePhone?.()
  }
  check()
  // Mandatory once-only review, including in Full Access and Limitless.
  const accepted = await approve(title + '\n' + JSON.stringify(request, null, 2), false, false, true, undefined, { title, summary })
  if (accepted === false) throw Error('Action declined.')
  check()
  const result = await invoke(request, signal)
  check()
  return JSON.stringify(result)
}

module.exports = { appleActions, dispatchApple, apps, folders, actions: Object.keys(fields) }
