// Operations return a replacement for one range, keeping native typing and undo behavior.
export function markdownEdit(value, start, end, { key, metaKey, ctrlKey, shiftKey, altKey }) {
  if (altKey) return
  const from = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1
  const prefix = value.slice(from, start)
  const line = value.slice(from, value.indexOf('\n', start) < 0 ? value.length : value.indexOf('\n', start))
  const selected = value.slice(start, end)
  const edit = (a, b, text, anchor = a + text.length, focus = anchor) => ({
    from: a,
    to: b,
    text,
    anchor,
    focus,
  })
  if (metaKey || ctrlKey) {
    const wrap =
      key.toLowerCase() === 'i'
        ? '*'
        : shiftKey && key.toLowerCase() === 'b'
          ? '**'
          : key === 'e'
            ? '`'
            : ''
    if (!wrap || !selected) return
    if (value.slice(0, start).endsWith(wrap) && value.slice(end).startsWith(wrap))
      return edit(start - wrap.length, end + wrap.length, selected, start - wrap.length, end - wrap.length)
    return edit(start, end, wrap + selected + wrap, start + wrap.length, end + wrap.length)
  }
  if (key !== 'Tab' && key !== 'Enter') return
  const markers = /^([ \t]*)(?:(>+)[ \t]+|(?:(\d{1,8})([.)])|([-+*]))[ \t]+(\[[ xX]\][ \t]+)?)/
  const list = markers.exec(line)
  const fenced = (value.slice(0, from).match(/^[ \t]*(?:\x60{3,}|~{3,})/gm)?.length || 0) % 2
  if (key === 'Tab') {
    if (!list && !fenced) return
    const last = value.indexOf('\n', Math.max(start, end - 1))
    const to = last < 0 ? value.length : last
    const old = value.slice(from, to)
    const text = shiftKey ? old.replace(/^(?: {1,2}|\t)/gm, '') : old.replace(/^/gm, '  ')
    const delta = text.length - old.length
    const firstDelta = text.split('\n', 1)[0].length - old.split('\n', 1)[0].length
    return edit(from, to, text, Math.max(from, start + firstDelta), Math.max(from, end + delta))
  }
  if (fenced || /^[ \t]*(?:\x60{3,}|~{3,})[^\s]*$/.test(prefix))
    return edit(start, end, '\n' + prefix.match(/^[ \t]*/)[0])
  if (!shiftKey || !list || start < from + list[0].length) return
  if (line.trimEnd() === list[0].trimEnd()) return edit(from, from + line.length, '')
  const [, indent, quote, num, separator, bullet, task] = list
  const marker = quote || bullet || String(Number(num) + 1) + separator
  return edit(start, end, '\n' + indent + marker + ' ' + (task ? '[ ] ' : ''))
}
export function quoteMessage(text) {
  return (
    text
      .trim()
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n') + '\n\n'
  )
}
