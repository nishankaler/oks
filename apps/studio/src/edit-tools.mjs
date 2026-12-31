// UTF-16 offsets match textarea selectionStart and selectionEnd. Newlines are LF in memory.
export function lineStarts(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

export function position(starts, offset) {
  let low = 0
  let high = starts.length
  while (low + 1 < high) {
    const middle = (low + high) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle
  }
  return { line: low + 1, column: offset - starts[low] + 1 }
}

export function outline(text, starts, path, query) {
  const term = query.trim().toLowerCase()
  const target = /^(\d+)(?::(\d*))?$/.exec(term)
  if (target) {
    const line = Number(target[1])
    const column = Math.max(1, Number(target[2] || 1))
    if (line < 1 || line > starts.length) return []
    const offset = Math.min(starts[line - 1] + column - 1, (starts[line] ?? text.length + 1) - 1)
    return [{ name: 'Go to line ' + line, line, offset }]
  }
  const markdown = /\.(md|markdown|mdx)$/i.test(path)
  const declaration = /\.luau?$/i.test(path)
    ? /^(?:local\s+)?function\s+[\w.:]+|^(?:export\s+)?type\s+\w+|^local\s+\w+\s*=\s*function\b/
    :     /^(?:(?:export|default|static|public|private|protected|open|pub|async|final|abstract|override|declare|internal)\s+)*(?:class|struct|interface|enum|namespace|def|func|function\*?|fn|impl|type|trait|const|let|var|module|protocol|actor|record)\s+[\w$]+/
  const rows = []
  for (let i = 0; i < starts.length && rows.length < 300; i++) {
    const from = starts[i]
    const raw = text.slice(from, Math.min(from + 300, (starts[i + 1] ?? text.length + 1) - 1))
    const name = raw.trim()
    if (!(markdown ? /^#{1,6}\s+\S/.test(name) : declaration.test(name))) continue
    if (name.toLowerCase().includes(term)) {
      rows.push({ name, line: i + 1, offset: from + raw.indexOf(name) })
    }
  }
  return rows
}

export function findMatches(text, term, matchCase, whole) {
  if (!term) return []
  // Only interpolate escaped literals. Match source offsets directly, even for Unicode case pairs.
  const literal = term.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&')
  const word = '[\\p{L}\\p{N}\\p{M}_$]'
  const pattern = whole ? '(?<!' + word + ')' + literal + '(?!' + word + ')' : literal
  const regex = new RegExp(pattern, matchCase ? 'gu' : 'giu')
  const matches = []
  let hit
  while ((hit = regex.exec(text))) matches.push(hit.index)
  return matches
}

export function nextMatch(matches, offset, backwards = false) {
  if (!matches.length) return
  if (backwards) return matches.findLast((start) => start < offset) ?? matches.at(-1)
  return matches.find((start) => start >= offset) ?? matches[0]
}

function change(from, to, text, anchor = from + text.length, focus = anchor) {
  return { from, to, text, anchor, focus }
}

export function replaceAll(text, hits, term, replacement) {
  if (!hits.length) return
  // Bound the allocation before joining. The save path also enforces the encoded byte limit.
  if (text.length + hits.length * (replacement.length - term.length) > 512 * 1024)
    throw Error('Replacement would exceed the 512 KB file limit.')
  let previous = 0
  const chunks = []
  for (const hit of hits) {
    chunks.push(text.slice(previous, hit), replacement)
    previous = hit + term.length
  }
  chunks.push(text.slice(previous))
  return change(0, text.length, chunks.join(''), hits[0], hits[0] + replacement.length)
}

export function commentMarker(path) {
  if (
    /\.(py|pyi|rb|r|sh|bash|zsh|fish|yml|yaml|toml|pl|ps1|conf|tcl|ex|exs|jl|graphql|gql)$/i.test(path) ||
    /(?:^|\/)(?:Dockerfile|Makefile|Gemfile|\.gitignore)(?:\.|$)/i.test(path)
  )
    return '#'
  if (/\.(sql|luau?|hs|elm|adb|ads)$/i.test(path)) return '--'
  if (/\.(ini|asm|lisp|clj|scm)$/i.test(path)) return ';'
  if (/\.(tex|erl)$/i.test(path)) return '%'
  if (
    /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts|swift|c|cc|cpp|h|hpp|cs|java|go|rs|kt|kts|scala|dart|php|scss|less|jsonc|zig|proto|groovy)$/i.test(
      path
    )
  )
    return '//'
  return ''
}

export function preferredIndent(text) {
  const indent = text.match(/^(?:\t+| {2,})\S/m)?.[0]
  if (indent?.startsWith('\t')) return '\t'
  return indent?.length === 5 ? '    ' : '  '
}

const startOfLine = (text, index) => (index ? text.lastIndexOf('\n', index - 1) + 1 : 0)
const endOfLine = (text, index) => {
  const at = text.indexOf('\n', index)
  return at === -1 ? text.length : at
}

// Each command replaces a single range so the editor can make it one native undo operation.
export function lineEdit(text, start, end, action, indent, marker) {
  const from = startOfLine(text, start)
  // A selection ending at the next line's first character excludes that line.
  const to = endOfLine(text, Math.max(start, end - 1))
  const block = text.slice(from, to)
  if (action === 'tab' && start === end) {
    const width = indent.length
    return change(start, end, indent.slice((start - from) % width))
  }
  if (action === 'newline') {
    const before = text.slice(from, start)
    const leading = /^[ \t]*/.exec(before)[0]
    const opener = before.trimEnd().at(-1)
    const closing = { '{': '}', '[': ']', '(': ')' }[opener]
    const nested = closing || (marker === '#' && opener === ':')
    if (!leading && !nested) return
    const first = '\n' + leading + (nested ? indent : '')
    const last = closing && closing === text[end] ? '\n' + leading : ''
    return change(start, end, first + last, start + first.length)
  }
  if (action === 'duplicate') {
    const shift = block.length + 1
    return change(to, to, '\n' + block, start + shift, end + shift)
  }
  if (action === 'up') {
    if (!from) return
    const previous = startOfLine(text, from - 1)
    const shift = from - previous
    return change(previous, to, block + '\n' + text.slice(previous, from - 1), start - shift, end - shift)
  }
  if (action === 'down') {
    if (to >= text.length - 1) return
    const next = endOfLine(text, to + 1)
    const shift = next - to
    return change(
      from,
      next,
      text.slice(to + 1, next) + '\n' + block,
      start + shift,
      Math.min(text.length, end + shift)
    )
  }
  if (action === 'comment' && !marker) return
  const lines = block.split('\n')
  const uncomment =
    action === 'comment' && lines.every((s) => !s.trim() || s.trimStart().startsWith(marker))
  let anchor = start
  let focus = end
  let offset = from
  const updated = lines.map((line) => {
    let at = 0
    let removed = 0
    let insert = ''
    if (action === 'comment') {
      at = line.length - line.trimStart().length
      if (!line.trim() && lines.length > 1) {
        offset += line.length + 1
        return line
      }
      if (uncomment && line.trim()) {
        removed = marker.length + Number(line[at + marker.length] === ' ')
      } else insert = marker + ' '
    } else if (action === 'outdent') {
      removed = line.startsWith('\t')
        ? 1
        : Math.min(indent === '\t' ? 4 : indent.length, /^ */.exec(line)[0].length)
    } else insert = indent
    const shift = (n) => (n < offset + at ? 0 : insert.length - Math.min(removed, n - offset - at))
    anchor += shift(start)
    focus += shift(end)
    offset += line.length + 1
    return line.slice(0, at) + insert + line.slice(at + removed)
  })
  const result = updated.join('\n')
  if (result !== block) return change(from, to, result, anchor, focus)
}

export function wordPrefix(text, start, end) {
  if (start !== end) return ''
  return /[\p{ID_Continue}$]+$/u.exec(text.slice(Math.max(0, start - 128), start))?.[0] || ''
}

export function suggestions(text, snippets, query) {
  const term = query.trim().toLowerCase()
  const rows = snippets
    .filter(({ name, prefix }) => !term || [prefix, name].some((s) => s?.toLowerCase().includes(term)))
    .map((s) => ({ ...s, snippet: true }))
  const words = new Set()
  if (term) {
    for (const hit of text.matchAll(/[\p{ID_Start}_$][\p{ID_Continue}$]*/gu)) {
      const word = hit[0]
      if (word.length <= 128 && word !== query && word.toLowerCase().startsWith(term)) words.add(word)
      if (words.size === 80) break
    }
  }
  return [...Array.from(words, (name) => ({ name, body: name })), ...rows]
}

// Studio supplies plain, expanded bodies. Preserve code containing literal $1, $&, etc.
export function insertSuggestion(text, start, end, row, prefix) {
  const from = start - prefix.length
  if (!row.snippet) return change(from, end, row.body)
  const leading = /^[ \t]*/.exec(text.slice(startOfLine(text, from), from))[0]
  const body = row.body.replace(/\r\n?/g, '\n')
  const length =
    text.length - (end - from) + body.length + leading.length * (body.match(/\n/g)?.length || 0)
  if (length > 512 * 1024) throw Error('Snippet would exceed the 512 KB file limit.')
  return change(from, end, body.replaceAll('\n', '\n' + leading))
}

export function selectionPrompt(action, text, start, end, path, starts) {
  const tasks = {
    Explain: 'Explain the selected code, including any surprising behavior.',
    Refactor: 'Suggest a refactor of the selected code while preserving its behavior.',
    Test: 'Write focused tests for the selected code, including edge cases.',
  }
  if (!tasks[action] || end <= start) throw Error('Select code first.')
  if (end - start > 12000) throw Error('Select 12,000 characters or fewer to add to chat.')
  const first = position(starts, start).line
  const last = position(starts, end - 1).line
  const location = path + ':' + first + (first === last ? '' : '–' + last)
  const excerpt = text.slice(start, end)
  return tasks[action] + '\n\nEditor selection from ' + location + '\n\n' + excerpt + '\n'
}
