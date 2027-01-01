// Match OpenKeyKit AnswerCardHint. No caller-supplied prompts, UI actions or executable content.
const formats = Object.freeze({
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
const prefix = "If compatible with the instructions and requested format, put real answer data in one fenced block labeled openkey-card, using this JSON shape and replacing examples: "

function cardGuidance(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(formats, kind)) return ''
  return kind === 'table' || kind === 'checklist' ? formats[kind] : prefix + formats[kind]
}

module.exports = { cardGuidance }
