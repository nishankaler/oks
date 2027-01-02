// Match OpenKeyKit AnswerCardHint. No caller-supplied prompts, UI actions or executable content.
const formats = Object.freeze({
  comparison: "{\"type\":\"comparison\",\"title\":\"…\",\"columns\":[\"Option\",\"Cost\"],\"rows\":[[\"A\",4],[\"B\",5]]}",
  stats: "{\"type\":\"stats\",\"title\":\"…\",\"rows\":[[\"Orders\",21]]}",
  tabs: "{\"type\":\"tabs\",\"title\":\"…\",\"rows\":[[\"Section\",\"Text\"]]}",
  choices: "{\"type\":\"choices\",\"title\":\"…\",\"rows\":[[\"Label\",\"Draft reply\"]]}",
  quiz: "{\"type\":\"quiz\",\"title\":\"…\",\"rows\":[[\"Question\",\"Correct answer\",\"Other choice\",\"Another choice\"]]} Put the correct answer first. The app reorders the choices.",
  diagram: "{\"type\":\"diagram\",\"title\":\"…\",\"rows\":[[\"From\",\"Action\",\"To\"]]}",
  calc: "{\"type\":\"calc\",\"title\":\"…\",\"items\":[\"9 + 3\"]} Use one basic operation or unit conversion. The phone computes it.",
  callout: "{\"type\":\"callout\",\"title\":\"…\",\"items\":[\"Key point\"]}",
  writing: "{\"type\":\"writing\",\"title\":\"…\",\"items\":[\"Paragraph\"]}",
  widget: "{\"type\":\"widget\",\"title\":\"…\",\"rows\":[[\"Section\",\"Content\"]]} This is a page the user can save.",
  places: "{\"type\":\"places\",\"title\":\"…\",\"rows\":[[\"Name\",\"Address\"]]} If verified, append latitude and longitude to each row.",
  sports: "{\"type\":\"sports\",\"title\":\"…\",\"subtitle\":\"Source and time\",\"columns\":[\"Team\",\"Score\"],\"rows\":[[\"A\",1],[\"B\",2]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  finance: "{\"type\":\"finance\",\"title\":\"…\",\"subtitle\":\"Source and time\",\"columns\":[\"Symbol\",\"Price\"],\"rows\":[[\"ABC\",4]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  translation: "{\"type\":\"translation\",\"title\":\"…\",\"rows\":[[\"Language\",\"Text\"]]}",
  output: "{\"type\":\"output\",\"title\":\"…\",\"items\":[\"Output line\"]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  reminder: "{\"type\":\"reminder\",\"title\":\"…\",\"rows\":[[\"When\",\"Reminder\"]]} Proposal only. Never claim an action was taken.",
  schedule: "{\"type\":\"schedule\",\"title\":\"…\",\"rows\":[[\"When\",\"Event\"]]} Proposal only. Never claim an action was taken.",
  memory: "{\"type\":\"memory\",\"title\":\"…\",\"items\":[\"Note\"]} Draft only. Users can save a copy.",
  search: "{\"type\":\"search\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  gallery: "{\"type\":\"gallery\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  files: "{\"type\":\"files\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  song: "{\"type\":\"song\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  video: "{\"type\":\"video\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  image: "{\"type\":\"image\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  edit: "{\"type\":\"edit\",\"title\":\"…\",\"rows\":[[\"Before\",\"HTTPS URL\"],[\"After\",\"HTTPS URL\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  app: "{\"type\":\"app\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  site: "{\"type\":\"site\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  game: "{\"type\":\"game\",\"title\":\"…\",\"rows\":[[\"Label\",\"HTTPS URL\",\"Description\"]]} Only with real tool results or user-provided data. Never invent sources, output or URLs.",
  table: "Use a compact Markdown table with a header and --- separators when useful. Keep units consistent within columns.",
  checklist: "Use Markdown checklist items (- [ ] task), one per line, when useful.",
  bar: "{\"type\":\"bar\",\"title\":\"…\",\"columns\":[\"label\",\"value\"],\"rows\":[[\"A\",1],[\"B\",2]]}",
  line: "{\"type\":\"line\",\"title\":\"…\",\"columns\":[\"label\",\"value\"],\"rows\":[[\"A\",1],[\"B\",2]]}",
  donut: "{\"type\":\"donut\",\"title\":\"…\",\"columns\":[\"part\",\"value\"],\"rows\":[[\"A\",1],[\"B\",2]]} for up to 12 positive shares",
  recipe: "{\"type\":\"recipe\",\"title\":\"…\",\"servings\":2,\"rows\":[[1.5,\"cup\",\"rice\"]],\"items\":[\"step\"]}. Use decimal ingredient amounts or \"\" for unmeasured amounts",
  weather: "{\"type\":\"weather\",\"title\":\"Place\",\"subtitle\":\"Source and date\",\"rows\":[[\"Day\",\"12°C\",\"Cloudy\"]]}. Require actual sourced or user-provided readings. Without data, skip the card and explain",
  flashcards: "{\"type\":\"flashcards\",\"title\":\"…\",\"rows\":[[\"Question\",\"Answer\"]]}",
  timeline: "{\"type\":\"timeline\",\"title\":\"…\",\"rows\":[[\"When\",\"Event\"]]}",
  facts: "{\"type\":\"facts\",\"title\":\"…\",\"rows\":[[\"Label\",\"Value\"]]}",
  steps: "{\"type\":\"steps\",\"title\":\"…\",\"items\":[\"Step\"]}",
  clock: "{\"type\":\"clock\",\"title\":\"…\",\"rows\":[[\"City\",\"Area/City\"]]}. Use real IANA zone IDs for live local times",
})
const prefix = "If compatible with the instructions and requested format, start with one fenced block labeled openkey-card. Use a single line of valid JSON between the opening and closing fences on their own lines. Replace examples with real data. Keep cells plain text or numbers, omit extra fields and avoid repeating the card in prose. If data is missing, answer normally. Shape: "

// Prompt hints are presentation only. They never request a tool or override
// an explicit phone choice, text-only mode, or a requested output format.
function suggestedCard(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 500 || /[\n`]/.test(prompt)) return
  const text = prompt.trim().toLowerCase().replaceAll('’', "'")
  if (/\b(?:text only|plain text|no (?:cards?|tables?)|json|csv|code|markdown|yaml|xml|html|app|widget|api|script|component|schema|format|design|debug|implement|refactor|fix|revenue|sales|profit|earnings|stocks?|cpu|gpu)\b/.test(text)) return
  const ask = text.replace(/^(?:(?:please|can you|could you|give me|show me|find me|get me|tell me|i need|i want|i'd like|what's|what is|how's|how is|check|look up|make me|write)\s+)+/, '')
  const request = ask.replace(/^(?:(?:create|make|draw|build|show|give|prepare|generate|plot)(?: me)? )?(?:a |an |the )?/, '')
  if (/\b(?:no|without|don't use|do not use|instead of|avoid) (?:a |any )?(?:cards?|embeds?|tables?)\b/.test(request)) return
  const kind = /^(flashcards|quiz|timeline|checklist|comparison table|bar chart|line chart|donut chart) (?:of|on|about|for|with|showing|comparing) .+/.exec(request)?.[1]
  if (kind && !/\b(?:only|explain|example|template)\b/.test(request)) return kind.split(' ')[0]
  if (/^(?:(?:the|current|local|hourly|today's|tomorrow's|weekly|7-day) )*(?:weather(?: forecast)?|forecast|temperature)(?:[?!.]*$| (?:like|in|for|at|near|today|tomorrow|tonight|this|now|right|outside|here)\b)/.test(ask)) return 'weather'
  if (/^(?:a |an |the )?(?:[\p{L}'-]+ ){0,6}recipe(?:s)?(?:[?!.]*$| (?:for|with|using|to|without|please)\b)/u.test(ask)) return 'recipe'
}

function cardGuidance(kind, prompt) {
  if (kind === undefined) kind = suggestedCard(prompt)
  if (typeof kind !== 'string' || !Object.hasOwn(formats, kind)) return ''
  return kind === 'table' || kind === 'checklist' ? formats[kind] : prefix + formats[kind]
}

module.exports = { cardGuidance }
