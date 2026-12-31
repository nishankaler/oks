export const outlines = [
  'ring',
  'cushion',
  'bloom',
  'star',
  'jellyfish',
  'heart',
  'droplet',
  'cat',
  'classic',
  'bunny',
  'bear',
  'sprout',
  'cloud',
  'ghost',
  'butterfly',
  'planet',
  'fox',
  'mushroom',
  'axolotl',
  'manta',
]
export const inks = [
  'graphite',
  'blue',
  'violet',
  'rose',
  'amber',
  'teal',
  'lagoon',
  'aurora',
  'sunset',
  'meadow',
  'iris',
  'ember',
]

export const customInk = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value)

// Keep the original sRGB swatch in the account. Match the iOS dots and
// Classic eyes by adjusting only the outline, in linear light.
export function outlineTint(value, dark) {
  if (!customInk(value)) return
  const rgb = [1, 3, 5].map((i) => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  const target = dark ? 0.32 : 0.17
  if (dark ? luma >= target : luma <= target) return value
  const end = dark ? 1 : 0
  const weight = (target - luma) / (end - luma)
  return (
    '#' +
    rgb
      .map((component) => {
        const c = component * (1 - weight) + end * weight
        const adjusted = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
        return Math.round(adjusted * 255)
          .toString(16)
          .padStart(2, '0')
      })
      .join('')
  )
}

export function appearance(styles = [], target = 'default') {
  const value =
    styles.find((row) => row.target === target)?.value ||
    styles.find((row) => row.target === 'default')?.value
  const [shape, ink, extra] = typeof value === 'string' ? value.split('/') : []
  return outlines.includes(shape) && (inks.includes(ink) || customInk(ink)) && extra === undefined
    ? value
    : 'ring/graphite'
}

export function draftKey(id, kind, project) {
  return id || kind + '/' + project
}

export const modelKey = (row) => row.source + '/' + row.model

export function draftModel(models, draft, current) {
  const key = current ? modelKey(current) : draft.model
  return key ? models.find((row) => modelKey(row) === key) : models[0]
}

export function needsReview(draft, current) {
  return !!current && !draft.pending && !!draft.text.trim() && draft.version !== current.version
}

// The subscription outlives an open panel so a pending turn is still visible
// if the same account reopens it. Never attach this listener to a local tool.
export async function sendTurn(studio, owner, body, preview) {
  if (body.op !== 'send' || !studio.accountProgress) return studio.call('accountChat', owner, body)
  const request = crypto.randomUUID()
  const stop = studio.accountProgress((event) => {
    if (event?.owner !== owner || event.request !== request || event.preview?.id !== body.id) return
    preview(event.preview)
  })
  try {
    return await studio.call('accountChat', owner, body, request)
  } finally {
    stop()
  }
}

export function visibleTurn(row, draft) {
  const turn = draft.turn
  if (
    !turn ||
    !draft.pending ||
    draft.running !== turn.id ||
    (row &&
      (row.id !== turn.id ||
        row.version > turn.version ||
        (row.version === turn.version && row.running !== turn.running)))
  )
    return row
  // A poll can see the accepted user message first. Replace just this
  // turn's partial text instead of appending it twice.
  const items = row?.items ?? []
  const index = items.findIndex((item) => item.id === turn.running)
  const previous = index < 0 ? items : items.slice(0, index)
  const addition = [{ type: 'user', id: turn.running, text: draft.text.trim() }]
  if (turn.answer && turn.text) addition.push({ type: 'assistant', id: turn.answer, text: turn.text })
  return { ...row, id: turn.id, running: turn.running, busy: true, items: [...previous, ...addition] }
}

export function branchRequest(row, through) {
  if (
    !row ||
    row.busy ||
    !row.version ||
    !row.id ||
    !through ||
    !['chat', 'agent'].includes(row.kind) ||
    row.items?.[0]?.type !== 'user'
  )
    return
  const index = row.items.findIndex((item) => item.id === through)
  if (
    index < 1 ||
    row.items[index].type !== 'assistant' ||
    row.items[index].status === 'partial' ||
    row.items[index + 1]?.status === 'failed'
  )
    return
  return { op: 'branch', id: crypto.randomUUID(), from: row.id, version: row.version, through }
}

// One store per continuous sign-in, never persisted in the local project library.
// A send may finish after the window closes and reopens on the same thread.
export function accountDrafts() {
  const entries = new Map()
  const listeners = new Set()
  const empty = { title: '', text: '', pending: false }
  const read = (id) => entries.get(id) ?? empty
  function change(id, item) {
    if (item) entries.set(id, item)
    else entries.delete(id)
    for (const listener of listeners) listener()
  }
  return {
    read,
    removedProjects(data) {
      if (!data.loaded) return []
      const existing = new Set(data.records.filter((row) => row.kind === 'project').map((row) => row.id))
      const drafts = []
      for (const [slot, draft] of entries) {
        const [kind, project] = slot.split('/')
        if (!project || existing.has(project) || (!draft.title && !draft.text)) continue
        drafts.push({ slot, kind, project, pending: draft.pending })
      }
      return drafts
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    edit(id, fields, { choice, version } = {}) {
      const draft = read(id)
      if (draft.pending) return
      const next = { ...draft, ...fields }
      // Retain the original allocation and context across polls and failed sends.
      if (choice && !next.model) next.model = modelKey(choice)
      if (version && !draft.text.trim()) next.version = version
      if (!next.text.trim()) delete next.attempt
      change(id, next)
    },
    async send(id, submit, running) {
      const draft = read(id)
      if (draft.pending) throw Error('A request is pending.')
      let pending = { ...draft, pending: true, running }
      change(id, pending)
      try {
        const result = await submit((turn) => {
          // The chat ID can be reused for the next turn in the same window.
          if (!running || turn?.id !== running || read(id) !== pending) return
          pending = { ...pending, turn }
          change(id, pending)
        })
        if (read(id) === pending) change(id)
        return result
      } catch (error) {
        // A dropped response can follow a successful claim. Reuse the new
        // chat ID on manual retry so version zero cannot create a second chat.
        if (read(id) === pending)
          change(id, running && running !== id ? { ...draft, attempt: running } : draft)
        throw error
      }
    },
  }
}
