import { immediateReply } from '../main/shared/immediate-reply.cjs'

const encoder = new TextEncoder()
function visible(text, limit) {
  return (
    typeof text === 'string' &&
    text.trim() &&
    encoder.encode(text).length <= limit &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(text)
  )
}

const cell = (value) =>
  visible(value, 1600) || (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)
const fields = ['type', 'title', 'subtitle', 'rows', 'columns', 'items', 'servings']

// Match main/phone-cards.cjs. Unknown shapes stay available as ordinary code.
// Only explicitly labeled cards enter this parser. Never interpret arbitrary JSON.
export function decodeCard(source) {
  if (typeof source !== 'string' || source.length > 36864 || encoder.encode(source).length > 36864) return
  let card
  try {
    card = JSON.parse(source)
  } catch {
    return
  }
  if (!visible(card?.title, 160) || (card.subtitle != null && !visible(card.subtitle, 400))) return
  if (Object.keys(card).some((key) => !fields.includes(key))) return
  const { type, rows = [], columns = [], items = [], servings } = card
  if (!Array.isArray(columns) || columns.length > 12 || !columns.every((v) => visible(v, 120))) return
  if (!Array.isArray(items) || items.length > 64 || !items.every((v) => visible(v, 2400))) return
  if (
    !Array.isArray(rows) ||
    rows.length > 96 ||
    !rows.every(
      (row) =>
        Array.isArray(row) && row.length >= 2 && row.length <= 12 && row.every((v) => v === '' || cell(v))
    )
  )
    return
  if (servings != null && type !== 'recipe') return
  if (items.length && type !== 'recipe') {
    if (rows.length || columns.length) return
    if (type === 'calc') {
      const result = items.length === 1 && immediateReply(items[0])
      if (result && /^-?\d+(?:\.\d+)?$/.test(result)) return { ...card, result }
      return
    }
    if (['steps', 'callout', 'memory', 'writing', 'output'].includes(type)) return card
    return
  }
  if (!rows.length) return
  if (columns.length) {
    if (columns.length < 2 || !rows.every((row) => row.length === columns.length && cell(row[0]))) return
    if (type === 'comparison' || (['finance', 'sports'].includes(type) && card.subtitle)) return card
    if (columns.length !== 2 || !rows.every((row) => Number.isFinite(row[1]))) return
    if (type === 'bar' || type === 'line') return card
    if (type === 'donut' && rows.length <= 12 && rows.every((row) => row[1] > 0)) return card
    return
  }
  if (type === 'recipe') {
    if (
      !Number.isInteger(servings) ||
      servings < 1 ||
      servings > 100 ||
      !items.length ||
      !items.every((step) => visible(step, 680))
    )
      return
    if (
      rows.every(
        ([qty, unit, name], i) =>
          rows[i].length === 3 &&
          visible(name, 400) &&
          (unit === '' || visible(unit, 480)) &&
          (qty === '' || (/^[0-9.]{1,18}$/.test(qty) && Number(qty) >= 0.0001 && Number(qty) <= 1000000))
      )
    )
      return card
    return
  }
  if (!rows.every((row) => visible(row[0], 400) && row.every(cell))) return
  switch (type) {
    case 'weather':
      if (
        card.subtitle &&
        rows.every(
          ([day, temp, label], i) =>
            rows[i].length === 3 &&
            visible(day, 80) &&
            visible(label, 120) &&
            visible(temp, 48) &&
            /^[-+]?\d+(?:\.\d+)? *°[CF]$/.test(temp) &&
            parseFloat(temp) >= -220 &&
            parseFloat(temp) <= 250
        )
      )
        return card
      return
    case 'places':
      if (
        rows.every(
          (row) =>
            visible(row[1], 500) &&
            (row.length === 2 ||
              (row.length === 4 &&
                Number.isFinite(row[2]) &&
                Math.abs(row[2]) <= 90 &&
                Number.isFinite(row[3]) &&
                Math.abs(row[3]) <= 180))
        )
      )
        return card
      return
    case 'quiz':
      if (
        rows.every(
          (row) =>
            row.length >= 3 &&
            row.length <= 7 &&
            new Set(row.slice(1)).size === row.length - 1 &&
            row.every((v) => visible(v, 680))
        )
      )
        return card
      return
    case 'diagram':
      if (rows.every((row) => row.length === 3)) return card
      return
    case 'clock': {
      if (rows.length > 24) return
      const zones = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])
      if (rows.every((row) => row.length === 2 && zones.has(row[1]))) return card
      return
    }
    case 'stats':
    case 'facts':
    case 'timeline':
    case 'flashcards':
    case 'translation':
    case 'schedule':
    case 'reminder':
    case 'choices':
    case 'tabs':
    case 'widget':
      if (rows.every((row) => row.length === 2 && (type !== 'choices' || visible(row[1], 680)))) return card
      return
    case 'search':
    case 'gallery':
    case 'files':
    case 'song':
    case 'video':
    case 'image':
    case 'edit':
    case 'app':
    case 'site':
    case 'game':
      if (
        rows.every((row) => {
          if (row.length > 3 || !visible(row[1], 1600) || !/^https:\/\//i.test(row[1])) return false
          const url = URL.parse(row[1])
          return url && !url.username && !url.password
        })
      )
        return { ...card, links: true }
  }
}
