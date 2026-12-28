// Keep user prompts, attachment references and artifacts searchable while the
// inactive part of the timeline releases large model replies and tool results.
export async function cool(items, limit) {
  const start = items.findIndex(
    (m, i) =>
      i < limit &&
      !m.cold &&
      !m.live &&
      !m.artifact &&
      m.type !== 'userMessage' &&
      ((m.detail || m.text || '').length > 400 || m.view)
  )
  if (start < 0) return null
  const page = []
  for (let i = start; i < Math.min(start + 48, limit); i++) {
    const row = items[i]
    if (row.cold || row.live || row.artifact || row.type === 'userMessage') continue
    page.push([i, row])
  }
  const stream = new Blob([JSON.stringify(page)]).stream().pipeThrough(new CompressionStream('gzip'))
  const cold = await new Response(stream).blob()
  const next = items.slice()
  for (const [i, row] of page) next[i] = { id: row.id, type: row.type, turn: row.turn, cold }
  return next
}
export async function warm(items, start = 0) {
  const pages = new Set(
    items
      .slice(start)
      .map((i) => i.cold)
      .filter(Boolean)
  )
  if (!pages.size) return items
  const next = items.slice()
  for (const blob of pages) {
    const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'))
    for (const [i, row] of await new Response(stream).json()) {
      if (next[i]?.id === row.id && next[i].cold === blob) next[i] = row
    }
  }
  return next
}
