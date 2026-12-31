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
  'spiral',
  'lotus',
  'kite',
  'squid',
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
  'glacier',
  'honey',
  'dawn',
  'berry',
  'ocean',
  'lilac',
]

export const colors = {
  graphite: { light: '#242424', dark: '#f5f5f5' },
  blue: { light: '#007aff', dark: '#6ba8ff' },
  violet: { light: '#8541d9', dark: '#bf8cff' },
  rose: { light: '#d62751', dark: '#ff7898' },
  amber: { light: '#b8690d', dark: '#ff9212' },
  teal: { light: '#108571', dark: '#1deec8' },
  lagoon: { light: '#00abb5', dark: '#54f5f5', accentLight: '#1445d6', accentDark: '#5994ff' },
  aurora: { light: '#0fb88c', dark: '#7dffc7', accentLight: '#7a40d6', accentDark: '#c78fff' },
  sunset: { light: '#ff913b', dark: '#ffc978', accentLight: '#db1766', accentDark: '#ff61a3' },
  meadow: { light: '#94bf17', dark: '#d4fa70', accentLight: '#037547', accentDark: '#30db96' },
  iris: { light: '#f052b0', dark: '#fc9ef0', accentLight: '#4a2bcc', accentDark: '#8c7dff' },
  ember: { light: '#f7b00d', dark: '#ffd959', accentLight: '#de2e1a', accentDark: '#ff6354' },
  glacier: { light: '#07899b', dark: '#bcffff', accentLight: '#364ca3', accentDark: '#47c2db' },
  honey: { light: '#d48a09', dark: '#fff290', accentLight: '#984315', accentDark: '#ffa544' },
  dawn: { light: '#7052ca', dark: '#a5adff', accentLight: '#e15674', accentDark: '#ff9c86' },
  berry: { light: '#e13873', dark: '#ffa4bf', accentLight: '#77165a', accentDark: '#ef55a3' },
  ocean: { light: '#185bd3', dark: '#74baff', accentLight: '#008b73', accentDark: '#42f2b0' },
  lilac: { light: '#ac62d0', dark: '#f1bbff', accentLight: '#5939bb', accentDark: '#ae99ff' },
}

export const customInk = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value)

export function inkColors(ink, dark) {
  if (customInk(ink)) return { base: outlineTint(ink, dark) || ink }
  const row = colors[ink] || colors.graphite
  return {
    base: dark ? row.dark : row.light,
    accent: dark ? row.accentDark : row.accentLight,
  }
}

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

// Creating an agent or project is acknowledged only by its complete first
// revision. Keep the user's draft if the service can't confirm these fields.
function confirmsCreation(row, body) {
  if (
    row.kind !== body.op ||
    row.version !== 1 ||
    row.busy !== false ||
    row.running ||
    row.title !== body.title?.trim() ||
    !Array.isArray(row.items) ||
    row.items.length
  )
    return false
  if (body.op === 'project') return true
  return (
    row.model === body.model &&
    row.source === body.source &&
    (row.project ?? '') === (body.project ?? '') &&
    (row.instructions ?? '') === (body.instructions ?? '').trim()
  )
}

// The subscription outlives an open panel so a pending turn is still visible
// if the same account reopens it. Never attach this listener to a local tool.
export async function sendTurn(studio, owner, body, preview) {
  const request = body.op === 'send' && studio.accountProgress ? crypto.randomUUID() : undefined
  const stop =
    request &&
    studio.accountProgress((event) => {
      if (event?.owner !== owner || event.request !== request || event.preview?.id !== body.id) return
      preview(event.preview)
    })
  try {
    const row = request
      ? await studio.call('accountChat', owner, body, request)
      : await studio.call('accountChat', owner, body)
    if (
      !row ||
      row.id !== body.id ||
      ((body.op === 'agent' || body.op === 'project') && !confirmsCreation(row, body)) ||
      (body.op === 'send' &&
        (!Array.isArray(row.items) || !Number.isSafeInteger(row.version) || row.version <= body.version))
    )
      throw Error('Could not verify the saved result. Check the account list before retrying.')
    return row
  } finally {
    stop?.()
  }
}

export function visibleTurn(row, draft) {
  const turn = draft.turn
  if (!turn || !draft.pending || draft.running !== turn.id || (row && row.id !== turn.id)) return row
  if (row && row.version >= turn.version) {
    if (!row.busy || row.running !== turn.running) return row
    // Reopening may load a checkpoint beyond the acceptance version. Only
    // extend that exact in-flight answer, keeping newer or different text.
    const last = row.items.at(-1)
    if (last?.type === 'assistant') {
      if (
        last.id !== turn.answer ||
        last.status !== 'partial' ||
        !turn.text?.startsWith(last.text) ||
        turn.text.length <= last.text.length
      )
        return row
      return { ...row, items: [...row.items.slice(0, -1), { ...last, text: turn.text }] }
    }
    if (!last || (last.id !== turn.running && last.id !== turn.photo)) return row
    if (!turn.answer || !turn.text) return row
    return { ...row, items: [...row.items, { type: 'assistant', id: turn.answer, text: turn.text }] }
  }
  const previous = row?.items ?? []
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
    removedThreads(data) {
      if (!data.loaded) return []
      const existing = new Set(data.records.map((row) => row.id))
      return [...entries].flatMap(([slot, draft]) =>
        !slot.includes('/') && !existing.has(slot) && !draft.pending && draft.text.trim() ? [slot] : []
      )
    },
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
      if (!next.text.trim() && !next.title.trim()) delete next.attempt
      change(id, next)
    },
    async send(id, submit, request) {
      const draft = read(id)
      if (draft.pending) throw Error('A request is pending.')
      const running = id.startsWith('agent/') || id.startsWith('project/') ? undefined : request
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
        // An interrupted create may have committed. Reuse the same ID on
        // manual retry for chats, agents and projects.
        if (read(id) === pending)
          change(id, request && request !== id ? { ...draft, attempt: request } : draft)
        throw error
      }
    },
  }
}
