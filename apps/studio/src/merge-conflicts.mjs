// Offsets are UTF-16 positions in the current editor draft. Keep the original
// line endings inside each side, including intentional leading/trailing blanks.
export function scanConflicts(draft) {
  const blocks = []
  if (draft.length > 512 * 1024) return { blocks, warning: 'Draft too large for conflict previews.' }
  if (!draft.includes('<<<<<<<')) return { blocks }
  let active, warning
  let depth = 0
  let line = 0
  for (let from = 0; from < draft.length;) {
    line++
    const newline = draft.indexOf('\n', from)
    const to = newline < 0 ? draft.length : newline + 1
    const row = draft.slice(from, newline < 0 ? to : newline).replace(/\r$/, '')
    const marker = /^(?:<{7,}|\|{7,}|={7,}|>{7,})/.exec(row)
    const at = from
    from = to
    if (!marker) continue
    const width = marker[0].length
    const kind = row[0]
    const tail = row.slice(width)
    const label = tail.trim()
    const invalidLabel = tail && !/^[ \t]/.test(tail)
    if (!depth && invalidLabel) continue
    if (kind === '<') {
      if (depth++ === 0) active = { from: at, line, width, next: to, label }
      else active = null
    }
    if (!depth) continue
    if (
      !active ||
      width !== active.width ||
      invalidLabel ||
      (kind === '|' && active.current) ||
      (kind === '=' && (label || active.divided)) ||
      (kind === '>' && !active.divided)
    ) {
      active = null
      warning = 'Some markers need manual review.'
    }
    if (kind === '>') depth--
    if (!active || kind === '<') continue
    const side = { label: active.label, text: draft.slice(active.next, at) }
    if (kind === '>') {
      if (blocks.length === 256) return { blocks: [], warning: 'Too many conflicts for previews.' }
      blocks.push({
        from: active.from,
        to,
        line: active.line,
        current: active.current,
        base: active.base,
        incoming: { ...side, label },
        source: draft.slice(active.from, to),
      })
      active = null
    } else {
      if (active.current) active.base = side
      else active.current = side
      active.divided = kind === '='
      active.label = label
      active.next = to
    }
  }
  return { blocks, warning: depth ? 'Unclosed conflict markers need manual review.' : warning }
}

export function resolveConflict(draft, block, choice) {
  if (!block || draft.slice(block.from, block.to) !== block.source) return
  if (!['current', 'incoming', 'base', 'both'].includes(choice)) return
  let text = choice === 'both' ? block.current.text + block.incoming.text : block[choice]?.text
  if (text === undefined) return
  if (block.to === draft.length && !draft.endsWith('\n')) text = text.replace(/\r?\n$/, '')
  const offset = block.from + text.length
  return { from: block.from, to: block.to, text, anchor: offset, focus: offset }
}
