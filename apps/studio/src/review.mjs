import { formatDiffExcerpt } from '../main/shared/diffExcerpt.mjs'

// Track both positions because deletions consume only the left side and additions only the right.
export function excerptFor(lines, first, last) {
  let oldPos, newPos
  const selected = []
  for (let n = 1; n <= last; n++) {
    const row = lines[n - 1]
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row)
    if (header) {
      oldPos = Number(header[1]) + Number(header[2] === '0')
      newPos = Number(header[3]) + Number(header[4] === '0')
      continue
    }
    if (oldPos === undefined || !/^[-+ ]/.test(row)) continue
    const change = row[0] === '+' ? 'add' : row[0] === '-' ? 'delete' : 'context'
    if (n >= first)
      selected.push({
        change,
        oldPosition: oldPos,
        newPosition: newPos,
        oldLineNumber: change === 'add' ? null : oldPos,
        newLineNumber: change === 'delete' ? null : newPos,
        content: row.slice(1),
      })
    if (change !== 'add') oldPos++
    if (change !== 'delete') newPos++
  }
  return selected.length ? formatDiffExcerpt(selected) : lines.slice(first - 1, last).join('\n')
}
