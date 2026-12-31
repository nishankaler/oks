// A bounded lexical pass for decoration only. The textarea remains the source of truth.
const languages = {
  JavaScript: 'js jsx mjs cjs',
  TypeScript: 'ts tsx mts cts',
  JSON: 'json jsonc json5',
  Swift: 'swift',
  Python: 'py pyi',
  Ruby: 'rb',
  Shell: 'sh zsh bash',
  Go: 'go',
  Rust: 'rs',
  Kotlin: 'kt kts',
  Java: 'java',
  'C family': 'c h cpp cc hpp m mm cs',
  CSS: 'css scss less',
  SQL: 'sql',
  Luau: 'lua luau',
  HTML: 'html htm xml svg',
  YAML: 'yaml yml toml',
}
const extensions = new Map(
  Object.entries(languages).flatMap(([name, list]) => list.split(' ').map((ext) => [ext, name]))
)
const words = (s) => new Set(s.split(/\s+/))
const keyword = words(
  'abstract actor as assert async await break case catch class const continue default defer delete do else enum export extends extern false final finally for from func function get if implements import in instanceof interface is let match namespace new nil null of operator override private protocol protected public return self set static struct super switch this throw throws true try type typeof undefined var void while with yield'
)
const extra = {
  Python: words('and def del elif except False global lambda None nonlocal not or pass raise True'),
  Ruby: words('alias and begin def elsif end ensure module next not or require rescue unless until when'),
  Swift: words('associatedtype extension fileprivate guard inout internal mutating open some where weak'),
  TypeScript: words('declare infer keyof readonly satisfies unknown never any number string boolean'),
  Rust: words('crate dyn extern fn impl mod move mut pub ref trait unsafe use where'),
  Kotlin: words('fun val when object companion suspend data'),
  Go: words('chan fallthrough go goto map package range select'),
  Java: words('package synchronized transient volatile boolean char double int long float short'),
  'C family': words('bool char double float int long short signed typedef union unsigned using virtual'),
  Shell: words('cd done echo esac fi local read source then until'),
  Luau: words('and break continue do else elseif end export false for function if in local nil not or repeat return then true type until while'),
  SQL: words(
    'all alter and asc as by create delete desc distinct drop false from group having in inner insert into is join left like limit not null on or order outer right select set table true union update values where'
  ),
}
const closing = { '(': ')', '{': '}', '[': ']' }

function stringEnd(text, index, quote, multiline, sql) {
  let i = index + quote.length
  while (i < text.length) {
    if (text[i] === '\\' && !sql) i += 2
    else if (!multiline && text[i] === '\n') break
    else if (text.startsWith(quote, i)) {
      if (sql && text[i + 1] === quote) i += 2
      else return i + quote.length
    } else i++
  }
  return Math.min(i, text.length)
}

function regexEnd(text, start) {
  let inSet = false
  for (let i = start + 1; i < text.length && text[i] !== '\n'; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '[') inSet = true
    else if (text[i] === ']') inSet = false
    else if (text[i] === '/' && !inSet) return i + 1
  }
}

export function lexCode(path, text) {
  const language = extensions.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase())
  if (!language) return { reason: 'Plain text for this file type' }
  // Bound scan and rendering work independently. Avoid splitting shaped glyphs across spans.
  const tooLarge = { reason: 'Plain text for large or dense files' }
  if (text.length > 65536) return tooLarge
  if (/[^\t\n\x20-\x7e]/.test(text)) return { reason: 'Native text for non-ASCII characters' }
  let last = -1
  let lines = 1
  for (let at = 0; at <= text.length; at++) {
    if (at - last > 2049) return tooLarge
    if (text[at] === '\n') {
      last = at
      if (++lines > 2000) return tooLarge
    }
  }

  const hash = ['Python', 'Ruby', 'Shell', 'YAML'].includes(language)
  const sql = language === 'SQL'
  const markup = language === 'HTML'
  const css = language === 'CSS'
  const script = language === 'JavaScript' || language === 'TypeScript'
  const json = language === 'JSON'
  const luau = language === 'Luau'
  const lineComment = hash ? '#' : sql || luau ? '--' : css ? null : '//'
  const identifier = /[A-Za-z_$][\w$]*/y
  const numeric = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][-+]?\d+)?)/y
  const tokens = []
  const pairs = new Map()
  const stack = []
  let inTag = false
  let expectValue = true
  let i = 0
  function emit(kind, end) {
    tokens.push({ start: i, end, kind })
    i = end
  }
  while (i < text.length) {
    if (tokens.length > 1500 || pairs.size + stack.length > 8192) return tooLarge
    const c = text[i]
    if (markup) {
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4)
        emit('comment', end < 0 ? text.length : end + 3)
        continue
      }
      if (c === '<') inTag = true
      if (c === '>') inTag = false
      if (!inTag) {
        i++
        continue
      }
    } else if (luau && (c === '[' || text.startsWith('--[', i))) {
      const open = /^(--)?\[(=*)\[/.exec(text.slice(i))
      if (open) {
        const close = ']' + open[2] + ']'
        const end = text.indexOf(close, i + open[0].length)
        emit(open[1] ? 'comment' : 'string', end < 0 ? text.length : end + close.length)
        continue
      }
      if (c === '-') {
        const end = text.indexOf('\n', i)
        emit('comment', end < 0 ? text.length : end)
        continue
      }
    } else if (lineComment && text.startsWith(lineComment, i)) {
      const end = text.indexOf('\n', i)
      emit('comment', end < 0 ? text.length : end)
      continue
    } else if (!hash && !luau && text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      emit('comment', end < 0 ? text.length : end + 2)
      continue
    } else if (script && c === '/' && expectValue) {
      const end = regexEnd(text, i)
      if (end) {
        emit('string', end)
        expectValue = false
        continue
      }
    }
    if (c === '"' || c === "'" || c === '\x60') {
      const triple = language === 'Python' && text.startsWith(c.repeat(3), i)
      const end = stringEnd(text, i, triple ? c.repeat(3) : c, triple || c === '\x60' || sql, sql)
      let next = end
      while (text[next] === ' ' || text[next] === '\t') next++
      emit((json || hash) && text[next] === ':' ? 'name' : 'string', end)
      expectValue = false
      continue
    }
    identifier.lastIndex = i
    const name = identifier.exec(text)?.[0]
    if (name) {
      const end = identifier.lastIndex
      let next = end
      while (text[next] === ' ' || text[next] === '\t') next++
      const reserved = luau ? extra.Luau.has(name) : sql
        ? extra.SQL.has(name.toLowerCase())
        : !css && (keyword.has(name) || extra[language]?.has(name))
      if (markup) emit(text[i - 1] === '<' || text[i - 1] === '/' ? 'keyword' : 'name', end)
      else if (reserved) emit('keyword', end)
      else if (text[next] === '(' || (text[next] === ':' && (hash || css || json))) emit('name', end)
      else i = end
      expectValue = reserved && ['return', 'case', 'throw', 'yield', 'await'].includes(name)
      continue
    }
    numeric.lastIndex = i
    if (numeric.test(text)) {
      emit('number', numeric.lastIndex)
      expectValue = false
      continue
    }
    if (closing[c]) stack.push(i)
    else if (')]}'.includes(c)) {
      const left = stack.pop()
      if (left !== undefined && closing[text[left]] === c) {
        pairs.set(i, left)
        pairs.set(left, i)
      } else stack.length = 0
    }
    if (!/\s/.test(c)) expectValue = '([{:;,=!?&|>'.includes(c)
    i++
  }
  return { language, tokens, pairs }
}

export function adjacentPair(syntax, start, end) {
  if (!syntax?.pairs || start !== end) return
  const offset = syntax.pairs.has(start) ? start : start - 1
  const other = syntax.pairs.get(offset)
  if (other !== undefined) return [offset, other]
}

// Emit only text ranges. Renderers never interpret a file as HTML.
export function paintRuns(text, syntax, first, second) {
  const tokens = syntax.tokens.slice()
  if (first !== undefined && second !== undefined) {
    for (const start of [first, second]) tokens.push({ start, end: start + 1, kind: 'pair' })
    tokens.sort((a, b) => a.start - b.start)
  }
  let cursor = 0
  const runs = []
  for (const { start, end, kind } of tokens) {
    if (start > cursor) runs.push({ start: cursor, text: text.slice(cursor, start) })
    runs.push({ start, text: text.slice(start, end), kind })
    cursor = end
  }
  if (cursor < text.length) runs.push({ start: cursor, text: text.slice(cursor) })
  return runs
}
