export const storageKey = 'studio.toolSets.v1'
export const setLimit = 20
export const keyOf = ({ kind, id }) => kind + ':' + id
export const reference = ({ kind, id, name }) => ({ kind, id, name })

// Keep searchable details in memory. Saved references are always projected
// separately, even when a caller supplies a complete plugin or connection.
export function choices(plugins, connections) {
  const result = new Map()
  for (const [kind, rows] of [
    ['plugin', plugins],
    ['connection', connections],
  ]) {
    for (const row of rows || []) {
      if (row.disabled || row.installed === false) continue
      const { id, name, provider, source, tools = [] } = row
      const detail = kind === 'plugin' ? source || 'Instructions' : provider || 'MCP'
      const item = {
        kind,
        id,
        name,
        detail,
        search: [name, kind, detail, ...tools].join(' ').toLowerCase(),
      }
      if (kind === 'connection' && provider) item.provider = provider
      result.set(keyOf(item), item)
    }
  }
  return result
}

export function resolveSet(refs, options) {
  const tags = [],
    issues = []
  for (const ref of refs) {
    const current = options.get(keyOf(ref))
    if (!current || ref.name !== current.name) issues.push({ ref, current })
    else {
      const tag = reference(current)
      if (current.provider) tag.provider = current.provider
      tags.push(tag)
    }
  }
  // A saved set must never turn into a silently reduced selection.
  return { tags: issues.length ? [] : tags, issues }
}

function safeName(value) {
  return (
    typeof value === 'string' &&
    value.trim() &&
    value.length <= 200 &&
    !/[\x00-\x1f\x7f]|(?:^|\s)(?:\/|\.{1,2}\/|~\/|[a-z]:\\)|:\/\/|(?:openkey_p1|ok_live_p1)\.|bearer\s|(?:token|password|api[_-]?key)\s*[:=]/i.test(
      value
    )
  )
}

function validate(sets) {
  if (!Array.isArray(sets) || sets.length > setLimit) throw Error('Save up to 20 tool sets.')
  const names = new Set()
  return sets.map((set) => {
    if (!safeName(set?.name) || set.name.length > 60) throw Error('Use a short, plain name for this set.')
    const name = set.name.trim()
    if (names.has(name.toLowerCase())) throw Error('Choose a different set name.')
    names.add(name.toLowerCase())
    if (!Array.isArray(set.refs) || !set.refs.length)
      throw Error('Choose at least one plugin or connection.')
    const seen = new Set()
    const refs = set.refs.map((item) => {
      if (
        !['plugin', 'connection'].includes(item?.kind) ||
        typeof item.id !== 'string' ||
        !/^[\w-]{1,180}$/.test(item.id) ||
        !safeName(item.name) ||
        seen.has(keyOf(item))
      )
        throw Error('Only unique plugin and connection references with plain names can be saved.')
      seen.add(keyOf(item))
      return reference(item)
    })
    return { name, refs }
  })
}

export function readSets(raw) {
  return raw === null ? [] : validate(JSON.parse(raw))
}

export function editSets(sets, original, replacement) {
  if (!original) return validate([...sets, replacement])
  if (!sets.some((s) => s.name === original)) throw Error('Reopen Tool sets to refresh the saved list.')
  return validate(sets.flatMap((s) => (s.name !== original ? [s] : replacement ? [replacement] : [])))
}

export async function checkedTags(refs, options, sizeOf) {
  const { tags, issues } = resolveSet(refs, options)
  if (issues.length || !tags.length) throw Error('Review your selection before adding it to chat.')
  const size = await sizeOf(tags)
  if (!Number.isSafeInteger(size) || size < 0 || size > 36000)
    throw Error('Choose fewer items to stay within 36,000 characters.')
  return tags
}
