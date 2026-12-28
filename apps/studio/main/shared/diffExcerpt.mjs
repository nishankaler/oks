// Adapted from packages/shared/src/diffExcerpt.ts, T3 Tools Inc. (MIT). See licenses/T3-Code.txt.

export const DIFF_EXCERPT_TRUNCATION_MARKER = '\n… truncated …'

export function diffChangeMarker(change) {
  if (change === 'add') return '+'
  if (change === 'delete') return '-'
  return ' '
}

function diffRange(lines, side) {
  const [numberKey, positionKey] =
    side === 'old' ? ['oldLineNumber', 'oldPosition'] : ['newLineNumber', 'newPosition']
  const count = lines.filter((line) => line[numberKey] !== null).length
  const position = lines[0]?.[positionKey] ?? 1
  // A side with no lines names the line before the change, as unified diffs do.
  return { start: count === 0 ? position - 1 : position, count }
}

/**
 * Formats selected diff rows as a unified diff. A selection can span hunks whose gap is not
 * loaded, so each run of consecutive lines gets its own header to keep the line numbers.
 */
export function formatDiffExcerpt(lines) {
  const runs = []
  let previous
  for (const line of lines) {
    const run = runs.at(-1)
    if (
      !run ||
      !previous ||
      line.oldPosition !== previous.oldPosition + (previous.oldLineNumber === null ? 0 : 1) ||
      line.newPosition !== previous.newPosition + (previous.newLineNumber === null ? 0 : 1)
    ) {
      runs.push([line])
    } else {
      run.push(line)
    }
    previous = line
  }
  return runs
    .flatMap((run) => {
      const oldRange = diffRange(run, 'old')
      const newRange = diffRange(run, 'new')
      return [
        `@@ -${oldRange.start},${oldRange.count} +${newRange.start},${newRange.count} @@`,
        ...run.map((line) => `${diffChangeMarker(line.change)}${line.content}`),
      ]
    })
    .join('\n')
}
