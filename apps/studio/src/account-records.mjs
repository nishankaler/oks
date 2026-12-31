export const outlines = ['ring', 'cushion', 'bloom', 'star', 'jellyfish', 'heart', 'droplet', 'cat']
export const inks = ['graphite', 'blue', 'violet', 'rose', 'amber', 'teal']

export function appearance(styles = [], target = 'default') {
  const value =
    styles.find((row) => row.target === target)?.value ||
    styles.find((row) => row.target === 'default')?.value
  const [shape, ink, extra] = value?.split('/') ?? []
  return outlines.includes(shape) && inks.includes(ink) && extra === undefined ? value : 'ring/graphite'
}

export function draftKey(id, kind, project) {
  return id || kind + '/' + project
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
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    edit(id, fields) {
      if (!read(id).pending) change(id, { ...read(id), ...fields })
    },
    async send(id, submit, running) {
      const draft = read(id)
      if (draft.pending) throw Error('A request is pending.')
      change(id, { ...draft, pending: true, running })
      try {
        const result = await submit()
        change(id)
        return result
      } catch (error) {
        change(id, draft)
        throw error
      }
    },
  }
}
