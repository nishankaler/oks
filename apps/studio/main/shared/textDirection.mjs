// Adapted from packages/shared/src/textDirection.ts, T3 Tools Inc. (MIT). See licenses/T3-Code.txt.

// Hebrew through Arabic Extended-A, their presentation forms, and the
// supplementary right-to-left blocks.
export const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u
export const LETTER = /\p{L}/u
const SENTENCE_END = /(?<=[.!?؟．！？])(?<!\b(?:e[.．]g|i[.．]e)[.．])[\s\u200B]+|\n+/i
// A slash between right-to-left letters joins words; any other slash is part of a path.
const WORD_SEPARATOR = new RegExp(
  `${/[\s\u200B\u2013\u2014]+/.source}|(?<=${RTL_LETTER.source})/(?=${RTL_LETTER.source})`,
  'u'
)

function majority(units, tieDirection) {
  let rtl = 0
  let ltr = 0
  let first
  for (const direction of units) {
    if (!direction) continue
    first ??= direction
    if (direction === 'rtl') rtl += 1
    else ltr += 1
  }
  if (rtl === ltr) return tieDirection ? tieDirection() : first
  return rtl > ltr ? 'rtl' : 'ltr'
}

export function hasRightToLeftLetter(text) {
  return RTL_LETTER.test(text)
}

function wordDirection(word) {
  const letter = LETTER.exec(word)?.[0]
  if (!letter) return undefined
  return RTL_LETTER.test(letter) ? 'rtl' : 'ltr'
}

/**
 * `dir="auto"` misreads Arabic prose that opens with an English term.
 * Each sentence follows its main language by word count, and the text follows most of its
 * sentences, so one long English sentence cannot outvote the Arabic ones around it.
 * Sentence ties use the whole-text word majority, then the first word.
 */
export function textDirection(text) {
  if (!RTL_LETTER.test(text)) return LETTER.test(text) ? 'ltr' : undefined
  return majority(
    text.split(SENTENCE_END).map((sentence) => majority(sentence.split(WORD_SEPARATOR).map(wordDirection))),
    () => majority(text.split(WORD_SEPARATOR).map(wordDirection))
  )
}

/** Closes a `textDirectionIsolate` mark. */
export const POP_DIRECTIONAL_ISOLATE = '\u2069'

/**
 * Opens a Unicode bidi isolate for `text`, for native text that cannot use `<bdi>`, so a value
 * placed after a label keeps the order it has on its own. Close it with `POP_DIRECTIONAL_ISOLATE`.
 */
export function textDirectionIsolate(text) {
  const direction = textDirection(text)
  return direction === 'rtl' ? '\u2067' : direction === 'ltr' ? '\u2066' : '\u2068'
}

export const DIRECTION_MARK = { ltr: '\u200e', rtl: '\u200f' }

/**
 * Native text takes its direction from its first letter. When that disagrees with
 * `textDirection`, a leading mark that the renderer reads first corrects it.
 */
export function withTextDirectionMark(text, direction = textDirection(text)) {
  const first = LETTER.exec(text)?.[0]
  return direction && first && textDirection(first) !== direction ? DIRECTION_MARK[direction] + text : text
}

// A run of tildes is a code fence only where it opens a line, after any quote and list markers;
// anywhere else it is prose. Backticks open code wherever they stand.
const TILDE_FENCE =
  /(?<![^\n\r])[ \t]*(?:(?:>|(?:[-*+]|\d{1,9}[.)])[ \t])[ \t]*)*(?<tildes>~{3,})[\s\S]*?(?:[\n\r][ \t>]*\k<tildes>~*[ \t]*(?=[\n\r]|$)|$)/
    .source
const MARKDOWN_CODE_OR_URL = new RegExp(
  `${TILDE_FENCE}|${/(?<fence>`{3,})[\s\S]*?(?:\k<fence>|$)|(?<span>`{1,2})(?!`)[\s\S]*?(?<!`)\k<span>(?!`)|<https?:\/\/[^\s<>]+>|https?:\/\/\S+/.source}`,
  'gi'
)

function markdownProse(markdown) {
  return markdown.replace(MARKDOWN_CODE_OR_URL, ' ')
}

/**
 * Tilde fences are found by line, so pass the text with its line breaks. `flatten` then reads
 * the prose as one line, for a caller whose text is shown with its line breaks collapsed.
 */
export function markdownProseDirection(markdown, options) {
  const prose = markdownProse(markdown)
  return textDirection(options?.flatten ? prose.replace(/\s+/g, ' ') : prose)
}

/** One direction for Markdown fields shown together; code left open in one cannot hide the next. */
export function markdownFieldsDirection(fields) {
  return textDirection(Array.from(fields, markdownProse).join(' '))
}
